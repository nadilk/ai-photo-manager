import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { openDatabase, setSetting } from '../server/db.js';
import { applySelection } from '../server/selection.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { commitTopicReview, refineTopics } from '../server/topic-review.js';
import { reviewVideoMoments } from '../server/video-quality.js';

async function frame(level, stripe = 0) {
  const data = Buffer.alloc(128 * 128, level);
  for (let i = 0; i < data.length; i++) if (i % 16 < 8) data[i] += stripe;
  const raw = { width: 128, height: 128, channels: 1 };
  return (await sharp(data, { raw }).png().toBuffer()).toString('base64');
}
const dark = await frame(1);
const dim = await frame(14, 12);
const lit = await frame(40, 60);
const times = [0.5, 3, 6, 9.5];

function clip(category, label, purpose = 'memory', extra = {}) {
  const row = {
    kind: 'video',
    label,
    category,
    duration: 10,
    suggested: 0,
    score: 6,
    facts: JSON.stringify({
      privacy: 'public',
      observedTopics: [category],
      extraTopics: [],
      sampleTimes: times,
      scores: { sharpness: 4, lighting: 3 },
      issues: purpose === 'memory' ? ['exposure'] : [],
      ...extra,
    }),
  };
  return {
    ...row,
    ...applySelection(row, { attire: 'ordinary', setting: 'other', purpose }, 'local'),
  };
}

test('a visible ending protects a memory while preserving low scores and warnings', async () => {
  for (const [category, label, visible] of [
    ['everyday', 'Взрослый держит младенца', dim],
    ['together', 'Танец', dim],
    ['portraits', 'В машине ночью', dim],
    ['concerts', 'На сцене', dim],
    ['outdoors', 'Прогулка', lit],
  ]) {
    const row = clip(category, label);
    assert.equal(row.suggested, 1);
    const result = await reviewVideoMoments(row, row, () => ({
      times,
      images: [dark, dark, visible, visible],
    }));
    assert.equal(result.suggested, 0);
    assert.equal(result.score, row.score);
    assert.deepEqual(JSON.parse(result.facts).issues, ['exposure']);
    assert.deepEqual(JSON.parse(result.facts).momentCheck.visibleAt, [6, 9.5]);
    assert.equal(await reviewVideoMoments(row, result, assert.fail), result);
  }
});

test('blank, flat, isolated or incomplete samples cannot clear a warning', async () => {
  const row = clip('together', 'Танец');
  for (const frames of [
    { images: [dark, dark, dark, lit], times },
    { images: Array(4).fill(await frame(130)), times },
    { images: [dark, lit, lit, dark], times: [0.5, 3, 3.01, 9.5] },
    { images: Array(4).fill(lit), times: [0.5, 3, 3, 9.5] },
    { images: Array(4).fill(lit), times: [0.5, 3, 4, 5] },
    { images: [lit, lit], times },
  ])
    assert.equal((await reviewVideoMoments(row, row, () => frames)).suggested, 1);
  for (const change of [
    { kind: 'photo' },
    { manual_private: 1 },
    { private: 1 },
    { truncated: 1 },
    clip('tech', 'Проверка', 'inspection'),
    clip('everyday', 'Темнота', 'memory', { darkCheck: { darkFrames: 4 } }),
  ]) {
    const input = { ...row, ...change };
    assert.equal(await reviewVideoMoments(input, input, assert.fail), input);
  }
});

test('purpose conflicts protect wildlife, activity and important records without exempting normal inspections', () => {
  for (const [category, label, observed, expected, extra] of [
    ['outdoors', 'Кусты', 'fragment', 'memory', { observedTopics: ['outdoors', 'animals'] }],
    ['outdoors', 'Кусты', 'fragment', 'fragment'],
    ['everyday', 'Выполняет упражнения с инструктором', 'inspection', 'memory'],
    ['tech', 'Осмотр тренажёра', 'inspection', 'inspection'],
    ['screens', 'Открыто окно чата', 'inspection', 'record'],
    ['screens', 'Загрузка компьютера', 'inspection', 'inspection'],
  ]) {
    const row = clip(category, label, observed, extra);
    const facts = JSON.parse(row.facts);
    assert.equal(facts.selection.purpose, expected);
    assert.equal(facts.selection.observedPurpose, observed);
    assert.equal(row.suggested, Number(observed === expected));
  }
});

test('only public eligible clips are replayed once, preserving personal and manual decisions', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '34');
  db.exec("INSERT INTO sources(path) VALUES('library')");
  const row = clip('together', 'Танец', 'memory', { topicChecks: { portraits: 'unconfirmed' } });
  const cached = JSON.parse(clip('screens', 'Загрузка', 'inspection').facts);
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,topics,facts,private,decision,personal,score,suggested,duration)
    SELECT 1,key,key,'video',1,2,'ready','ready','Танец','together','["together"]',?,key=1,'keep','review',4,1,10
    FROM json_each('[1,2]')`,
  ).run(row.facts);
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,topics,facts,private,score,suggested,duration)
    VALUES(1,'s','s','video',1,2,'ready','ready','Окно чата','screens','["screens"]',?,0,3.5,1,10)`,
  ).run(JSON.stringify(cached));
  upgradeObservations(db);
  const rows = () => db.prepare('SELECT * FROM photos ORDER BY id').all();
  const [before, hidden, screen] = rows();
  assert.equal(before.analysis_state, 'retry');
  assert.equal(hidden.analysis_state, 'ready');
  assert.equal(hidden.suggested, 1);
  assert.equal(screen.suggested, 0);
  assert.equal(screen.score, 6);
  const base = await refineTopics(before, assert.fail);
  const checked = await reviewVideoMoments(before, base, () => ({
    times,
    images: [dark, dim, dark, dim],
  }));
  assert.equal(commitTopicReview(db, before, checked), 1);
  assert.equal(commitTopicReview(db, before, checked), 0);
  const [after] = rows();
  assert.equal(after.suggested, 0);
  assert.equal(after.personal, 'review');
  assert.equal(after.for_review, 1);
  assert.equal(after.decision, 'keep');
  upgradeObservations(db);
  assert.deepEqual(rows()[0], after);
});
