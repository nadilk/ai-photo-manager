// Offline release guard: evidence is synthetic and the expected decisions
// are independent of Qwen. No reference images or model downloads in CI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, setSetting } from '../server/db.js';
import { modelResult } from '../server/model.js';
import { applySelection } from '../server/selection.js';
import { reviewAssessment } from '../server/review-policy.js';
import { inspectVideoOrigin, videoQueue } from '../server/video-origin.js';
import { rebuildGroups } from '../server/groups.js';
import { listPhotos } from '../server/catalog.js';
import { evaluate, predictions, validateReference } from '../quality/reference.js';

async function matrix(db) {
  setSetting(db, 'reviewLearning', '0');
  db.exec("INSERT INTO sources(path) VALUES('synthetic')");
  const insert = db.prepare(`INSERT INTO photos(id,source_id,path,name,size,modified,kind,media_state,
    analysis_state,analysis_model,category,label,digest,duration,private,score,suggested,facts)
    VALUES(?,1,?,'item',1,1,?,'ready','ready','fixture',?,?,?,?,?,?,?,?)`);
  const cases = [];
  async function add(kind, { purpose = 'memory', privacy = false, blur = false,
    times = [0, 5, 9], origin, confirmation, primary, system = primary }) {
    const id = cases.length + 1;
    const digest = String(id).padStart(64, '0');
    const video = kind === 'video';
    const initial = { kind, duration: video ? 10 : null, ...modelResult({
      caption: 'A desk in a room', category: 'everyday', extraTopics: [], event: '',
      portrait: 'not_posed', privacy: privacy ? 'private' : 'public',
      issues: blur ? ['blur'] : [],
      scores: { sharpness: blur ? 2 : 8, lighting: 8, composition: 7, moment: 7 },
    }, kind) };
    const selected = applySelection(initial, { attire: 'ordinary', setting: 'other', purpose }, 'fixture');
    if (video) selected.facts = JSON.stringify({ ...JSON.parse(selected.facts), sampleTimes: times });
    const result = reviewAssessment(initial, { ...initial, ...selected });
    insert.run(id, String(id), kind, initial.category, initial.label, digest, initial.duration,
      result.private, result.score, result.suggested, result.facts);
    if (origin) {
      const queue = videoQueue(db);
      const clip = queue.current(id);
      assert.ok(clip);
      const evidence = await inspectVideoOrigin({ times, images: times.map(String) }, 10,
        async question => question === 'videoOrigin' ? origin : confirmation);
      assert.equal(queue.commit(clip, { ...evidence, model: 'fixture' }), 1);
    }
    cases.push({ id: 'Q' + id, digest, kind, split: 'regression',
      expect: { primary, system, review: system, private: privacy, queue: system && !privacy } });
  }

  for (const kind of ['photo', 'video']) {
    for (const privacy of [false, true]) {
      await add(kind, { privacy, primary: false });
      await add(kind, { privacy, blur: true, primary: true });
    }
    await add(kind, { purpose: 'accidental', primary: true });
    await add(kind, { purpose: 'record', primary: false });
  }
  await add('video', { times: [0, 2], blur: true, primary: false });
  for (const [origin, confirmation] of [['playback', 'display'], ['accident', 'empty']]) {
    await add('video', { origin, confirmation, primary: false, system: true });
    await add('video', { origin, confirmation: 'other', primary: false });
    await add('video', { origin, confirmation, times: [0, 2], primary: false });
  }
  return validateReference({ version: 1, cases });
}

test('offline photo/video selection matrix covers analysis, evidence, grouping and public visibility', async t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const cases = await matrix(db);
  const ids = cases.filter(c => c.expect.queue).map(c => Number(c.id.slice(1)));
  for (const round of [1, 2]) {
    rebuildGroups(db);
    const result = evaluate(cases, predictions(db, cases));
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.failed, [], 'regression at pass ' + round + ': ' + result.failed.join(', '));
    assert.equal(result.checked.length, cases.length * 5);
    assert.deepEqual(listPhotos(db, { scope: 'review' }).items.map(r => r.id).sort((a,b) => a-b), ids);
  }
  // User protection must not be mistaken for an improvement to the algorithm.
  for (const change of ["decision='keep'", 'favourite=1', "personal='keep'", 'learned_review=0']) {
    db.exec('UPDATE photos SET ' + change);
    const results = predictions(db, cases);
    for (const item of cases) {
      const row = results.get(item.id);
      assert.equal(row.queue, false);
      assert.equal(row.system, item.expect.system);
      assert.equal(row.adjusted, true);
    }
    db.exec('UPDATE photos SET decision=NULL,favourite=0,personal=NULL,learned_review=NULL');
  }
});
