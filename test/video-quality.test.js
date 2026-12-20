import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedMoments, reviewLens, reviewDarkClip } from '../server/video-quality.js';
import { sampleTimes } from '../server/media.js';
import sharp from 'sharp';
import { openDatabase, setSetting } from '../server/db.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { refineTopics, commitTopicReview } from '../server/topic-review.js';
import { applySelection, reviewScreenClip } from '../server/selection.js';
import { listPhotos } from '../server/catalog.js';
import { reviewReason } from '../shared/library.js';

const frames = { images: ['a', 'b', 'c', 'd'], times: [0.1, 1.2, 2.3, 3.4] };

test('short videos avoid the audio-only tail and migration retries only incomplete samples', (t) => {
  assert.deepEqual(sampleTimes(0.2), [0, 0.18]);
  assert.deepEqual(sampleTimes(3.6), [0.18, 1.8, 3.24]);
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '25');
  db.exec("INSERT INTO sources(path) VALUES('lib')");
  const add =
    db.prepare(`INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    facts,private,decision,duration,analysis_error) VALUES (1,?,'x','video',1,2,'ready',?,?,?,'keep',?,?)`);
  const error = 'Не удалось получить кадры по длительности ролика.';
  add.run('one', 'error', null, null, 0.03, error);
  add.run('other', 'error', null, null, 0.03, 'another error');
  add.run('long', 'error', null, null, 40, error);
  add.run('missing', 'ready', JSON.stringify({ sampleTimes: [0.2, 2] }), 0, 4, null);
  add.run('private', 'ready', JSON.stringify({ sampleTimes: [0.2, 2] }), 1, 4, null);
  add.run('ok', 'ready', JSON.stringify({ sampleTimes: [0.2, 2, 3.6] }), 0, 4, null);
  upgradeObservations(db);
  const queued = db.prepare("SELECT * FROM photos WHERE analysis_state='retry' ORDER BY id").all();
  assert.deepEqual(
    queued.map((x) => x.path),
    ['one', 'missing'],
  );
  assert.equal(queued[0].analysis_error, null);
  assert.equal(queued[1].decision, 'keep');
  assert.deepEqual(JSON.parse(queued[1].facts), { sampleTimes: [0.2, 2], pendingVideo: 1 });
  // A later catalog upgrade must not resample a complete one-frame clip.
  db.exec(
    "UPDATE photos SET analysis_state='ready',facts='{\"sampleTimes\":[0]}' WHERE path='one'",
  );
  setSetting(db, 'catalogRules', '26');
  upgradeObservations(db);
  assert.equal(
    db.prepare("SELECT analysis_state FROM photos WHERE path='one'").get().analysis_state,
    'ready',
  );
});

test('an underexposed movie requires persistent darkness through the final sample', async () => {
  const frame = async (background) =>
    sharp({ create: { width: 96, height: 96, channels: 3, background } })
      .png()
      .toBuffer();
  const dark = await frame('#030303'),
    lit = await frame('#666666');
  const row = {
    kind: 'video',
    private: 0,
    duration: 3.6,
    category: 'outdoors',
    score: 5.4,
    suggested: 0,
    facts: JSON.stringify({
      selection: { purpose: 'memory' },
      scores: { sharpness: 4, lighting: 5 },
      sampleTimes: frames.times,
      issues: ['blur'],
    }),
  };
  const all = { images: frames.times.map(() => dark.toString('base64')), times: frames.times };
  const checked = await reviewDarkClip(row, row, dark, () => all);
  assert.equal(checked.suggested, 1);
  assert.equal(checked.score, 4.5);
  assert.deepEqual(JSON.parse(checked.facts).issues, ['blur', 'exposure']);
  assert.equal(await reviewDarkClip(row, checked, null, assert.fail), checked);
  for (const sample of [
    { ...all, images: all.images.with(-1, lit.toString('base64')) },
    { ...all, times: [0, 0, 1, 3.5] },
    { ...all, times: [0, 0.2, 1, 2] },
  ])
    assert.equal((await reviewDarkClip(row, row, dark, () => sample)).suggested, 0);
  assert.equal((await reviewDarkClip(row, row, lit, assert.fail)).score, 5.4);
  for (const patch of [
    { private: 1 },
    { kind: 'photo' },
    { category: 'concerts' },
    { suggested: 1 },
  ]) {
    const input = { ...row, ...patch };
    assert.equal(await reviewDarkClip(input, input, null, assert.fail), input);
  }
});
const verify = async (images) =>
  images.length > 1 || ['b', 'd'].includes(images[0]) ? 'blocked' : 'clear';

function screenClip(overrides = {}) {
  const row = {
    kind: 'video',
    category: 'screens',
    label: 'Экран компьютера с окном программы',
    score: 7,
    suggested: 0,
    ...overrides,
    facts: JSON.stringify({
      privacy: 'public',
      observedTopics: ['screens', 'tech'],
      extraTopics: [],
      sampleTimes: frames.times,
      scores: { sharpness: 6 },
      issues: ['blur'],
    }),
  };
  const input = { attire: 'ordinary', setting: 'other', purpose: 'record' };
  return { ...row, ...applySelection(row, input, 'local') };
}

test('blurred monitor clips need positive log evidence and preserve contrary evidence', async () => {
  const row = screenClip();
  for (const answer of ['chat', 'page', 'code', 'other']) {
    const checked = await reviewScreenClip(row, row, () => answer);
    assert.equal(checked.score, row.score);
    assert.equal(checked.suggested, 0);
    assert.equal(JSON.parse(checked.facts).selection.purpose, 'record');
    assert.equal(await reviewScreenClip(row, checked, assert.fail), checked);
  }
  const alter = (changes) => JSON.stringify({ ...JSON.parse(row.facts), ...changes });
  for (const change of [
    { private: 1 },
    { manual_private: 1 },
    { kind: 'photo' },
    { category: 'documents' },
    { label: 'Транзакция в банковском приложении' },
    { label: 'Открытый чат' },
    { facts: alter({ issues: [] }) },
    { facts: alter({ observedTopics: ['screens', 'tech', 'documents'] }) },
    { facts: alter({ observedTopics: ['screens'] }) },
    { facts: alter({ selection: { purpose: 'memory' } }) },
  ]) {
    const input = { ...row, ...change };
    assert.equal(await reviewScreenClip(input, input, assert.fail), input);
  }
  const low = screenClip({ score: 2 });
  assert.equal((await reviewScreenClip(low, low, () => 'log')).score, 2);
});

test('screen recheck keeps the original observation, applies to review only and respects keep', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '19');
  db.exec("INSERT INTO sources(path) VALUES('library')");
  const row = screenClip();
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
      label,category,topics,facts,private,decision,personal,score)
    SELECT 1,key,key,'video',1,2,'ready','ready',?,'screens','["screens"]',?,key=2,value,'default',7
    FROM json_each('[null,"keep",null]')`,
  ).run(row.label, row.facts);
  upgradeObservations(db);
  const queued = db.prepare("SELECT * FROM photos WHERE analysis_state='retry' ORDER BY id").all();
  assert.deepEqual(
    queued.map((x) => x.id),
    [1, 2],
  );
  for (const before of queued) {
    const base = await refineTopics(before, assert.fail);
    const checked = await reviewScreenClip(before, base, () => 'log');
    assert.equal(commitTopicReview(db, before, checked), 1);
    const facts = JSON.parse(checked.facts);
    assert.equal(facts.selection.observedPurpose, 'record');
    assert.equal(facts.selection.original.score, 7);
    assert.deepEqual(facts.sampleTimes, frames.times);
    assert.equal(checked.score, 3.5);
    assert.equal(await reviewScreenClip(before, checked, assert.fail), checked);
  }
  const items = listPhotos(db, { scope: 'review', reason: 'utility' }).items;
  assert.deepEqual(
    items.map((item) => item.id),
    [1],
  );
  assert.equal(reviewReason(items[0]), 'Журнал программы');
  assert.equal(db.prepare('SELECT decision FROM photos WHERE id=2').get().decision, 'keep');
});

test('a lens warning needs two isolated confirmations at different times', async () => {
  assert.deepEqual(await blockedMoments(frames, verify), [1.2, 3.4]);
  assert.deepEqual(await blockedMoments({ ...frames, times: [0, 1, 2, 1] }, verify), []);
  assert.deepEqual(
    await blockedMoments(frames, async (images) =>
      images.length > 1 || images[0] === 'a' ? 'blocked' : 'clear',
    ),
    [],
  );
  let calls = 0;
  assert.deepEqual(
    await blockedMoments(frames, () => {
      calls++;
      return 'clear';
    }),
    [],
  );
  assert.equal(calls, 1);
  assert.deepEqual(await blockedMoments({ images: ['a'], times: [1] }, assert.fail), []);
});

test('lens checks skip private footage and reuse samples without penalizing the clip', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '9');
  db.exec(`INSERT INTO sources(path) VALUES('library');
    INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
      label,category,topics,facts,private,decision,personal,score)
    SELECT 1,key,key,value,1,2,'ready','ready','Селфи','portraits','["portraits"]',
      '{"observedTopics":["portraits"],"extraTopics":[],"topicChecks":{"together":"unconfirmed"},"observedIssues":["blur"],"issues":["blur"],"sampleTimes":[0.1,1.2,2.3,3.4]}',
      key=2,'keep','keep',7 FROM json_each('["video","photo","video","video"]');
    UPDATE photos SET facts=json_set(facts,'$.issues',json('[]')) WHERE id=4`);
  upgradeObservations(db);
  const queued = db.prepare("SELECT * FROM photos WHERE analysis_state='retry'").all();
  assert.deepEqual(
    queued.map((r) => r.id),
    [1],
  );
  const [row] = queued;
  const ready = await refineTopics(row, assert.fail);
  const reviewed = await reviewLens(row, ready, async () => frames, verify);
  assert.equal(commitTopicReview(db, row, reviewed), 1);
  const current = db.prepare('SELECT * FROM photos WHERE id=1').get();
  const facts = JSON.parse(current.facts);
  assert.deepEqual(facts.lensCheck.blockedAt, [1.2, 3.4]);
  assert.deepEqual(facts.sampleTimes, frames.times);
  assert.deepEqual(facts.observedIssues, ['blur']);
  assert.deepEqual(facts.issues, ['blur', 'obstruction']);
  assert.equal(current.personal, 'keep');
  assert.equal(current.decision, 'keep');
  assert.equal(current.score, 7);
  assert.equal(current.suggested, 0);
  assert.equal(await reviewLens(current, current, assert.fail, assert.fail), current);
});
