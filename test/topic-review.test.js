import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, setSetting } from '../server/db.js';
import { completeAnimalSequence, topicsFor } from '../server/topics.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { refineTopics, commitTopicReview } from '../server/topic-review.js';
import { rebuildGroups } from '../server/groups.js';

function card(label, category, ...extraTopics) {
  return {
    label,
    category,
    facts: JSON.stringify({
      observedTopics: [category, ...extraTopics],
      extraTopics,
      pose: 'not_posed',
      issues: [],
    }),
  };
}

const topics = (row) => [row.category, ...JSON.parse(row.facts).extraTopics];

test('joint portraits use both subjects regardless of word order or case', () => {
  for (const label of [
    'Девушка и парень на прогулке',
    'Парень и девушка на прогулке',
    'Женщина с ребёнком на руках',
    'Селфи у моря с подругой',
    'Молодой человек позирует с девушкой',
    'Две женщины стоят на мосту',
  ])
    assert.ok(topicsFor('portraits', label).includes('together'), label);
  for (const label of [
    'Портрет с девушкой',
    'Селфи с чашкой чая',
    'Мужчина с собакой',
    'Женщина с букетом и в шляпе',
    'Парень держит плакат с девушкой',
    'Девушка делает селфи с памятником',
  ])
    assert.ok(!topicsFor('portraits', label).includes('together'), label);
});

test('replaying caption rules keeps group tags, visual checks and personal decisions', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '3');
  const row = card('Женщина с сыном в парке', 'outdoors', 'animals');
  const facts = { ...JSON.parse(row.facts), extraTopics: [], topicChecks: { animals: 'none' } };
  db.exec("INSERT INTO sources(path) VALUES('library')");
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,facts,topics,manual_category,personal,decision,private,score) VALUES
    (1,'test','test','photo',1,1,'ready','ready',?,'outdoors',?,'["outdoors","portraits"]','travel','keep','keep',0,7)`,
  ).run(row.label, JSON.stringify(facts));
  upgradeObservations(db);
  const read = () => db.prepare('SELECT * FROM photos').get();
  const after = read();
  assert.deepEqual(JSON.parse(after.topics), ['outdoors', 'together', 'portraits']);
  assert.deepEqual(JSON.parse(after.facts).extraTopics, ['together']);
  assert.equal(after.analysis_state, 'ready');
  assert.equal(after.personal, 'keep');
  assert.equal(after.decision, 'keep');
  assert.equal(after.manual_category, 'travel');
  assert.equal(after.score, 7);
  upgradeObservations(db);
  assert.deepEqual(read(), after);
});

test('check an unsupported animal tag across a clip, retaining real background wildlife', async () => {
  const clip = card('Санки на снежном склоне', 'outdoors', 'animals');
  const noAnimals = await refineTopics(clip, async (key) => {
    assert.equal(key, 'animals');
    return 'none';
  });
  assert.deepEqual(topics(noAnimals), ['outdoors']);
  assert.deepEqual(JSON.parse(noAnimals.facts).observedTopics, ['outdoors', 'animals']);
  assert.equal(await refineTopics(noAnimals, assert.fail), noAnimals);
  const pond = card('Пруд в парке', 'outdoors', 'animals');
  assert.deepEqual(topics(await refineTopics(pond, async () => 'fish')), ['outdoors', 'animals']);
  const dolphin = card('Дельфин прыгает', 'animals');
  assert.equal(await refineTopics(dolphin, assert.fail), dolphin);
  const quiet = card('Лес осенью', 'outdoors');
  assert.equal(await refineTopics(quiet, assert.fail), quiet);
});

test('neighbours cannot reverse a negative check or spread a theme by time alone', () => {
  const rows = [
    { topics: ['animals'], taken_ms: 1 },
    { topics: ['animals'], taken_ms: 2 },
    { topics: ['portraits'], taken_ms: 3, label: 'Селфи' },
    { topics: ['outdoors'], taken_ms: 4, label: 'Пруд', animalCheck: 'none' },
    { topics: ['outdoors'], taken_ms: 5, label: 'Пруд' },
  ];
  completeAnimalSequence(rows);
  assert.deepEqual(
    rows.map((r) => r.topics.includes('animals')),
    [true, true, false, false, true],
  );
});

test('separate scenery on a backdrop from an outdoor party, and packaging from real food', async () => {
  const party = card('Праздник на фоне пальм', 'celebrations', 'outdoors');
  assert.deepEqual(topics(await refineTopics(party, async () => 'backdrop')), ['celebrations']);
  assert.deepEqual(topics(await refineTopics(party, async () => 'outdoors')), [
    'celebrations',
    'outdoors',
  ]);
  const packet = card('Разноцветные конфеты', 'food');
  const detergent = await refineTopics(packet, async () => 'cleaning');
  assert.deepEqual(topics(detergent), ['everyday']);
  assert.doesNotMatch(detergent.label, /конфет/);
  assert.equal(JSON.parse(detergent.facts).observedLabel, packet.label);
  assert.deepEqual(topics(await refineTopics(packet, async () => 'food')), ['food']);
  assert.deepEqual(
    topics(await refineTopics(card('Букет цветов', 'food'), async () => 'flowers')),
    ['everyday'],
  );
  assert.deepEqual(topicsFor('tech', 'Настройка BIOS компьютера', ['screens']), ['screens']);
  assert.deepEqual(topicsFor('tech', 'Меню UEFI', ['screens']), ['screens']);
  assert.deepEqual(topicsFor('tech', 'Ноутбук на столе', ['screens']), ['tech']);
});

test('upgrade revisits only ambiguous tags, and rejects stale or repeated writes', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '2');
  db.exec("INSERT INTO sources(path) VALUES('test')");
  const insert =
    db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,analysis_state,private,
    label,category,topics,facts,score,personal,decision)
    VALUES(1,?, 'test',1,1,'video','ready','ready',0,?,?,?,?,8,'keep','keep')`);
  for (const [i, row] of [
    card('Горка', 'outdoors', 'animals'),
    card('Снег', 'outdoors'),
    card('Экран UEFI', 'tech', 'screens'),
    card('Упаковка', 'food'),
  ].entries()) {
    insert.run(String(i), row.label, row.category, JSON.stringify(topics(row)), row.facts);
  }
  upgradeObservations(db);
  const read = (id) => db.prepare('SELECT * FROM photos WHERE id=?').get(id);
  assert.equal(read(1).analysis_state, 'retry');
  assert.equal(read(2).analysis_state, 'ready');
  assert.equal(read(3).category, 'screens');
  const before = read(1);
  const result = await refineTopics(before, async () => 'none');
  db.exec(
    "UPDATE photos SET manual_private=1,manual_category='travel',decision='discard' WHERE id=1",
  );
  assert.equal(commitTopicReview(db, before, result), 1);
  assert.equal(commitTopicReview(db, before, result), 0);
  const packet = read(4);
  assert.equal(
    commitTopicReview(db, packet, await refineTopics(packet, async () => 'cleaning')),
    1,
  );
  assert.equal(read(4).personal, null);
  upgradeObservations(db);
  rebuildGroups(db);
  const after = read(1);
  assert.equal(after.analysis_state, 'ready');
  assert.deepEqual(JSON.parse(after.topics), ['outdoors']);
  assert.equal(after.manual_private, 1);
  assert.equal(after.manual_category, 'travel');
  assert.equal(after.score, 8);
  assert.equal(after.personal, 'keep');
  assert.equal(after.decision, 'discard');
});
