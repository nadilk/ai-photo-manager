import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { refineTopics } from '../server/topic-review.js';
import { topicsFor } from '../server/topics.js';
import { invertedCloseUp } from '../server/portrait-quality.js';
import { applySelection } from '../server/selection.js';
import { openDatabase } from '../server/db.js';
import { rebuildGroups } from '../server/groups.js';

function portrait(label, extras = [], facts = {}) {
  return {
    label,
    category: 'portraits',
    width: 900,
    height: 1200,
    kind: 'photo',
    private: 0,
    score: 7.2,
    suggested: 0,
    facts: JSON.stringify({
      observedTopics: ['portraits', ...extras],
      extraTopics: extras,
      pose: 'clear',
      issues: [],
      privacy: 'public',
      scores: { composition: 5, lighting: 8, sharpness: 8, moment: 8 },
      ...facts,
    }),
  };
}

test('a face in an editor, article or artwork needs independent evidence of the medium', async () => {
  const selfie = {
    ...portrait('Два человека делают селфи', [], {
      pose: 'not_posed',
      topicChecks: { mobile: 'other' },
    }),
    height: 1800,
  };
  for (const [row, topic, expected] of [
    [selfie, 'editor', 'screens'],
    [portrait('Человек на фотографии', ['documents']), 'article', 'documents'],
    [portrait('Портрет в старинном костюме', ['travel']), 'painting', 'travel'],
  ]) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, topic);
      return topic;
    });
    assert.equal(result.category, expected);
    const facts = JSON.parse(result.facts);
    assert.deepEqual(facts.extraTopics, []);
    assert.equal(facts.observedLabel, row.label);
    assert.equal(await refineTopics(result, assert.fail), result);
    const real = await refineTopics(row, () => 'photo');
    assert.equal(real.category, 'portraits');
    assert.equal(real.label, row.label);
    assert.equal(await refineTopics(real, assert.fail), real);
    await refineTopics({ ...row, manual_private: 1 }, assert.fail);
  }
  const fresh = await refineTopics(
    { ...selfie, facts: JSON.stringify({ ...JSON.parse(selfie.facts), topicChecks: {} }) },
    (key) => (key === 'mobile' ? 'other' : 'editor'),
  );
  assert.equal(fresh.category, 'screens');
});

test('a close face inside a painting cannot reintroduce a portrait after regrouping', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('library')");
  const photo = await refineTopics(
    portrait('Портрет человека в раме', ['travel']),
    () => 'painting',
  );
  db.prepare(
    `INSERT INTO photos(source_id,path,name,size,modified,category,label,facts,private,kind,analysis_state,media_state)
    VALUES(1,'p','p',1,1,'travel',?,?,0,'photo','ready','ready')`,
  ).run(
    photo.label,
    JSON.stringify({ ...JSON.parse(photo.facts), selection: { purpose: 'memory' } }),
  );
  db.exec("INSERT INTO faces(photo,w,h,x,y,vector) VALUES(1,0.4,0.4,0.5,0.5,X'00')");
  rebuildGroups(db);
  assert.deepEqual(JSON.parse(db.prepare('SELECT topics FROM photos').get().topics), ['travel']);
});

test('a workshop implies shared activity but painting supplies and a lone artist do not', () => {
  for (const label of [
    'Дети рисуют в студии',
    'Девушки рисуют на холстах',
    'Мальчики лепят в мастерской',
  ])
    assert.deepEqual(topicsFor('everyday', label), ['together']);
  for (const label of [
    'Девочка рисует в студии',
    'Дети на картине в студии',
    'На экране девушки рисуют в студии',
  ])
    assert.ok(!topicsFor('everyday', label).includes('together'));
});

test('only a badly cropped upside-down close-up gets a framing penalty', async () => {
  const signal = new AbortController().signal;
  const image = await sharp({
    create: { width: 320, height: 320, channels: 3, background: '#888' },
  })
    .jpeg()
    .toBuffer();
  const cut = { x: 0.5, y: 0.4, w: 0.54, h: 0.67 };
  for (const boxes of [[], [cut, cut], [{ ...cut, w: 0.1 }], [{ ...cut, y: 0.5, h: 0.55 }]])
    assert.equal(await invertedCloseUp(image, async () => boxes, signal), false);
  assert.equal(await invertedCloseUp(image, async () => [cut], signal), true);
  const row = portrait('Крупный план лица', [], { issues: ['framing'] });
  const observation = { purpose: 'memory', setting: 'other', attire: 'ordinary' };
  for (const r of [row, { ...row, ...applySelection(row, observation, 'local') }]) {
    const result = await refineTopics(r, (key) => {
      assert.equal(key, 'inverted');
      return 'inverted';
    });
    assert.equal(result.suggested, 1);
    assert.equal(result.score, 4.5);
    assert.equal(JSON.parse(result.facts).scores.composition, 3);
    assert.equal(await refineTopics(result, assert.fail), result);
    assert.equal((await refineTopics(r, () => 'normal')).suggested, 0);
    await refineTopics({ ...r, manual_private: 1 }, assert.fail);
  }
});
