import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { openDatabase, setSetting } from '../server/db.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import {
  needsEyeCheck,
  faceBoxes,
  photoBoxes,
  groupCrops,
  reviewEyes,
} from '../server/group-eyes.js';
import { frontal, possibleBlink, soloCrops } from '../server/eye-shape.js';
import { refineTopics, commitTopicReview } from '../server/topic-review.js';

const signal = new AbortController().signal;

test('first analysis can check a face before indexing without detecting it twice', async () => {
  const face = { x: 0.5, y: 0.4, w: 0.08, h: 0.12 };
  let calls = 0;
  const boxes = photoBoxes(
    () => [],
    async () => {
      calls++;
      return [face];
    },
  );
  const photo = { ...row, category: 'portraits' };
  assert.equal(calls, 0);
  const result = await reviewEyes(
    photo,
    photo,
    boxes,
    (f) => {
      assert.deepEqual(f, face);
      return ['crop'];
    },
    () => 'shut',
    signal,
  );
  assert.equal(result.suggested, 1);
  assert.deepEqual(await boxes(), [face]);
  assert.equal(calls, 1);
  assert.deepEqual(await photoBoxes(() => [face], assert.fail)(), [face]);
  await reviewEyes(
    { ...photo, manual_private: 1 },
    photo,
    assert.fail,
    assert.fail,
    assert.fail,
    signal,
  );
});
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
  assert.equal(needsEyeCheck(row, facts, assert.fail), true);
  for (const changes of [
    { private: 1 },
    { manual_private: 1 },
    { kind: 'video' },
    { label: 'Люди в очках' },
    { suggested: 1 },
    { category: 'everyday', label: 'Мальчик спит' },
  ])
    assert.equal(needsEyeCheck({ ...row, ...changes }, facts, assert.fail), false);
  for (const changes of [
    { groupEyes: [] },
    { pose: 'not_posed' },
    { portrait: { source: 'focus' } },
    { scores: { moment: 9 } },
  ])
    assert.equal(needsEyeCheck(row, { ...facts, ...changes }, assert.fail), false);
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
    reviewEyes(
      pending,
      updated,
      assert.fail,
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
  assert.equal(
    await reviewEyes(after, after, assert.fail, assert.fail, assert.fail, signal),
    after,
  );
  assert.equal(commitTopicReview(db, pending, clear), 0);
});

test('closed eyes on a turned portrait are observable without assuming a missed pose', async () => {
  const evidence = { ...facts, pose: 'not_posed', observedTopics: ['portraits'], extraTopics: [] };
  const input = {
    ...row,
    label: 'Девушка стоит у стены',
    category: 'portraits',
    facts: JSON.stringify(evidence),
  };
  const face = { x: 0.53, y: 0.3, w: 0.16, h: 0.17 };
  const boxes = () => [face];
  assert.ok(needsEyeCheck(input, evidence, boxes));
  for (const answer of ['shut', 'unclear', 'visible']) {
    const result = await reviewEyes(
      input,
      input,
      boxes,
      (target, observeOnly) => {
        assert.equal(target, face);
        assert.equal(observeOnly, true);
        return ['crop'];
      },
      () => answer,
      signal,
    );
    const updated = JSON.parse(result.facts);
    assert.deepEqual(updated.issues, answer === 'shut' ? ['eyes'] : []);
    assert.deepEqual(updated.scores, evidence.scores);
    assert.deepEqual(updated.soloEyes, [answer]);
    assert.equal(result.score, input.score);
    assert.equal(result.suggested, 0);
    assert.equal(needsEyeCheck(result, updated, assert.fail), false);
  }
  for (const patch of [
    { category: 'everyday' },
    { label: 'Парень стоит в очках' },
    { private: 1 },
    { label: 'Ребёнок спит' },
  ])
    assert.equal(needsEyeCheck({ ...input, ...patch }, evidence, assert.fail), false);
  for (const faces of [[], [face, face], [{ ...face, w: 0.025 }]])
    assert.equal(
      needsEyeCheck(input, evidence, () => faces),
      false,
    );
});

test('a turned face requires separated landmarks and is never passed to the scoring path', async () => {
  const preview = await sharp({
    create: { width: 1000, height: 1000, channels: 3, background: '#888' },
  })
    .jpeg()
    .toBuffer();
  const face = { x: 0.5, y: 0.4, w: 0.17, h: 0.17 };
  const detect = async () => [{ landmarks: [160, 275, 300, 281, 150, 400] }];
  assert.equal((await soloCrops(preview, face, detect, signal, true)).length, 1);
  assert.deepEqual(await soloCrops(preview, face, detect, signal), []);
  const profile = async () => [{ landmarks: [200, 270, 250, 280, 170, 390] }];
  assert.deepEqual(await soloCrops(preview, face, profile, signal, true), []);
});

test('only a measurable narrow lid on a frontal crop warrants visual inspection', async () => {
  const landmarks = [200, 240, 440, 240, 320, 360];
  const patch = (width, height, grey = 25) => {
    const pixels = Buffer.alloc(320 * 320, 180);
    for (const x of [100, 220])
      for (let y = 120 - height; y <= 120 + height; y++)
        pixels.fill(grey, y * 320 + x - width, y * 320 + x + width + 1);
    return pixels;
  };
  assert.equal(possibleBlink(patch(22, 3), landmarks), true);
  assert.equal(possibleBlink(patch(10, 10), landmarks), false);
  assert.equal(possibleBlink(patch(22, 3, 150), landmarks), false);
  assert.equal(possibleBlink(patch(22, 3), [200, 240, 440, 240, 420, 370]), false);
  assert.equal(possibleBlink(patch(22, 3), [10, 240, 250, 240, 130, 360]), false);
  const preview = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: '#999' },
  })
    .jpeg()
    .toBuffer();
  const face = { x: 0.5, y: 0.4, w: 0.09, h: 0.12 };
  assert.deepEqual(await soloCrops(preview, { ...face, y: 0.01 }, assert.fail, signal), []);
  assert.deepEqual(
    await soloCrops(preview, face, async () => [{ landmarks }, { landmarks }], signal),
    [],
  );
});

test('a single distant face is scored only after visual confirmation and is checked once', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '24');
  db.exec("INSERT INTO sources(path) VALUES('lib')");
  const single = { ...facts, observedTopics: ['portraits'], extraTopics: [] };
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,topics,facts,private,score,suggested,decision) VALUES(1,'p','a','photo',1,1,'ready','ready',
      'Портрет на лужайке','portraits','["portraits"]',?,0,8,0,'keep')`,
  ).run(JSON.stringify(single));
  db.exec("INSERT INTO faces(photo,x,y,w,h,vector) VALUES(1,0.5,0.3,0.08,0.12,X'00')");
  const boxes = faceBoxes(db);
  upgradeObservations(db);
  const current = db.prepare('SELECT * FROM photos').get();
  assert.equal(current.analysis_state, 'retry');
  const result = await refineTopics(current, assert.fail);
  const inspect = (answer) =>
    reviewEyes(
      current,
      result,
      boxes,
      (face) => {
        assert.equal(face.w, 0.08);
        return ['crop'];
      },
      () => answer,
      signal,
    );
  for (const answer of ['visible', 'unclear']) {
    const safe = await inspect(answer);
    assert.equal(safe.score, 8);
    assert.equal(safe.suggested, 0);
  }
  for (const invalid of [
    [],
    [...boxes(1), ...boxes(1)],
    [{ x: 0.5, w: 0.3, h: 0.4 }],
    [{ x: 0.1, w: 0.08, h: 0.12 }],
  ])
    assert.equal(
      needsEyeCheck(current, single, () => invalid),
      false,
    );
  assert.equal(
    needsEyeCheck(current, { ...single, extraTopics: ['together'] }, assert.fail),
    false,
  );
  const blink = await inspect('shut');
  assert.equal(commitTopicReview(db, current, blink), 1);
  const saved = db.prepare('SELECT * FROM photos').get();
  assert.equal(saved.decision, 'keep');
  assert.equal(saved.suggested, 1);
  assert.equal(saved.score, 4.5);
  const checked = JSON.parse(saved.facts);
  assert.deepEqual(checked.issues, ['eyes']);
  assert.equal(checked.portrait.originalScore, 8);
  assert.equal(checked.portrait.source, 'soloEyes');
  assert.equal(
    await reviewEyes(saved, saved, assert.fail, assert.fail, assert.fail, signal),
    saved,
  );
});
