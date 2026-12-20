import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { openDatabase, setSetting } from '../server/db.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { frontal, groupCrops, needsGroupEyes, reviewGroupEyes } from '../server/group-eyes.js';
import { refineTopics, commitTopicReview } from '../server/topic-review.js';

const signal = new AbortController().signal;
const facts = {
  pose: 'clear',
  scores: { moment: 6, sharpness: 8, lighting: 7, composition: 7 },
  selection: { purpose: 'memory' },
  issues: [],
  observedTopics: ['together'],
  extraTopics: ['portraits'],
};
const row = {
  kind: 'photo',
  category: 'together',
  label: 'Семья в студии',
  private: 0,
  score: 7,
  suggested: 0,
  facts: JSON.stringify(facts),
};

test('skip private, candid, damaged, intentional and previously checked group photos', () => {
  assert.equal(needsGroupEyes(row, facts), true);
  for (const changes of [
    { private: 1 },
    { manual_private: 1 },
    { kind: 'video' },
    { label: 'Люди в очках' },
    { suggested: 1 },
    { category: 'portraits' },
  ])
    assert.equal(needsGroupEyes({ ...row, ...changes }, facts), false);
  for (const changes of [
    { groupEyes: [] },
    { pose: 'not_posed' },
    { portrait: { source: 'focus' } },
    { scores: { moment: 9 } },
  ])
    assert.equal(needsGroupEyes(row, { ...facts, ...changes }), false);
});

test('use preview crops only for multiple small faces away from the edges', async () => {
  const flat = await sharp({
    create: { width: 1000, height: 1400, channels: 3, background: '#999' },
  })
    .jpeg()
    .toBuffer();
  const stripes = Buffer.alloc(1000 * 1400);
  for (let i = 0; i < stripes.length; i++) stripes[i] = i % 20 < 10 ? 30 : 200;
  const preview = await sharp(stripes, { raw: { width: 1000, height: 1400, channels: 1 } })
    .jpeg()
    .toBuffer();
  const face = { x: 0.3, y: 0.4, w: 0.1, h: 0.13, landmarks: [10, 20, 50, 20, 30, 40] };
  const boxes = [face, { ...face, x: 0.7 }, { ...face, h: 0.5 }, { ...face, x: 0.01 }];
  const crops = await groupCrops(preview, async () => boxes, signal);
  assert.equal(crops.length, 2);
  assert.equal((await sharp(crops[0]).metadata()).width, 310);
  assert.deepEqual(await groupCrops(flat, async () => boxes, signal), []);
  assert.equal(frontal([0, 0, 10, 10, 0, 10]), true);
  assert.equal(frontal([0, 0, 10, 0, 10, 8]), false);
  assert.deepEqual(await groupCrops(preview, async () => [face], signal), []);
  assert.deepEqual(
    await groupCrops(preview, async () => [...boxes, { ...face, x: 0.01 }], signal),
    [],
  );
  assert.deepEqual(await groupCrops(preview, async () => Array(5).fill(face), signal), []);
});

test('only a positive eye check affects review and its decision survives a catalog replay', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '16');
  db.exec("INSERT INTO sources(path) VALUES('library')");
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,topics,facts,private,decision,personal,score,suggested)
    VALUES(1,'p','p','photo',1,2,'ready','ready',?,'together',
    '["together","portraits"]',?,0,'keep','default',7,0)`,
  ).run(row.label, row.facts);
  upgradeObservations(db);
  const read = () => db.prepare('SELECT * FROM photos').get();
  const pending = read();
  assert.equal(pending.analysis_state, 'retry');
  const updated = await refineTopics(pending, assert.fail);
  const inspect = (answers) =>
    reviewGroupEyes(
      pending,
      updated,
      async () => answers,
      async (x) => x,
      signal,
    );
  const clear = await inspect(['visible', 'unclear']);
  assert.equal(clear.score, 7);
  assert.equal(clear.suggested, 0);
  const result = await inspect(['visible', 'shut', 'visible']);
  assert.equal(commitTopicReview(db, pending, result), 1);
  const after = read();
  assert.equal(after.suggested, 1);
  assert.equal(after.score, 4.5);
  assert.equal(after.decision, 'keep');
  assert.equal(after.personal, 'default');
  assert.deepEqual(JSON.parse(after.facts).groupEyes, ['visible', 'shut']);
  assert.deepEqual(JSON.parse(after.facts).issues, ['eyes']);
  assert.equal(await reviewGroupEyes(after, after, assert.fail, assert.fail, signal), after);
  assert.equal(commitTopicReview(db, pending, clear), 0);
});
