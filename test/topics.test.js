import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../server/db.js';
import { collections, details, listPhotos } from '../server/catalog.js';
import { rebuildGroups } from '../server/groups.js';
import { topicsFor, completeAnimalSequence } from '../server/topics.js';
import { softPortraits, checkSeriesFocus } from '../server/portrait-quality.js';
import { modelResult } from '../server/model.js';

test('topics overlap for fish and wildlife and distinguish props and shows from parties', () => {
  assert.deepEqual(topicsFor('outdoors', 'Пруд с золотыми рыбками.'), ['outdoors', 'animals']);
  assert.deepEqual(topicsFor('celebrations', 'Дельфин прыгает над водой во время шоу.'), [
    'animals',
  ]);
  assert.deepEqual(topicsFor('animals', 'Два резиновых утёнка в воде.'), ['everyday']);
  assert.deepEqual(topicsFor('together', 'Селфи с собакой', ['animals', 'animals']), [
    'together',
    'animals',
    'portraits',
  ]);
  assert.deepEqual(topicsFor('travel', 'Карпаты и горные склоны'), ['travel']);
  assert.deepEqual(topicsFor('documents', 'Экран ноутбука с настройками.'), ['screens']);
  const shot = (taken_ms, topics, manual_category = null) => ({
    taken_ms,
    topics,
    manual_category,
    label: 'Бассейн',
  });
  const series = [
    shot(1, ['animals']),
    shot(200, ['outdoors']),
    shot(400, ['travel'], 'travel'),
    shot(60000, ['outdoors']),
  ];
  completeAnimalSequence(series);
  assert.deepEqual(
    series.map((p) => p.topics.includes('animals')),
    [true, true, false, false],
  );
});

test('collection covers, album membership and card details agree after reindexing', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO sources(path) VALUES('lib');
    INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,category,label)
    SELECT 1,key,key,'photo',1,1,0,'ready',value,'Пруд с рыбками'
    FROM json_each('["outdoors","pets","family","friends","pets","pets","pets"]');
    UPDATE photos SET private=1 WHERE id=5;
    UPDATE photos SET manual_category='tech' WHERE id=6;
    UPDATE photos SET decision='discard' WHERE id=7;`);
  rebuildGroups(db);
  rebuildGroups(db);
  const albums = collections(db, 'category');
  assert.equal(albums.find((p) => p.key === 'animals').count, 4);
  assert.equal(albums.find((p) => p.key === 'together').count, 2);
  for (const item of albums) {
    const result = listPhotos(db, { scope: 'category', key: item.key });
    assert.equal(result.count, item.count);
    assert.ok(result.items.some((p) => p.id === item.cover));
    for (const p of result.items) assert.ok(details(db, p.id).topics.includes(item.key));
  }
  assert.deepEqual(details(db, 6).topics, ['tech']);
});

test('clear portrait defects override generous scores for photos only', () => {
  const card = {
    category: 'portraits',
    extraTopics: ['together'],
    caption: 'Селфи',
    event: '',
    privacy: 'public',
    scores: { moment: 9, lighting: 7, composition: 7, sharpness: 8 },
    issues: [],
    portrait: 'blink_and_smear',
  };
  const result = modelResult(card, 'photo');
  assert.equal(result.score, 3.5);
  assert.equal(result.suggested, 1);
  assert.deepEqual(JSON.parse(result.facts).issues, ['eyes', 'blur']);
  assert.equal(modelResult(card, 'video').score, 7.8);
  assert.equal(modelResult(card, 'video').suggested, 0);
  assert.equal(
    modelResult({ ...card, portrait: 'not_posed', issues: ['blur'] }, 'photo').score,
    4.5,
  );
});

test('eye detail compares similar scale and the same person, preserving intentional moments', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const rows = [90, 201, 195, 200].map((eye_detail, i) => ({
    eye_detail,
    id: i + 1,
    w: 0.24,
    person: 1,
    taken_ms: i * 1000,
  }));
  assert.deepEqual([...softPortraits(rows)], [1]);
  for (const change of [{ w: 0.1 }, { person: 2 }, { taken_ms: 50000 }])
    assert.equal(softPortraits([{ ...rows[0], ...change }, ...rows.slice(1)]).size, 0);
  db.exec(`INSERT INTO sources(path) VALUES('lib');
    INSERT INTO people(id) VALUES(1);
    INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,taken_ms)
    SELECT 1,key,key,'photo',1,1,0,'ready',key*1000 FROM json_each('[1,2,3,4]');`);
  for (const row of rows)
    db.prepare("INSERT INTO faces(photo,person,w,eye_detail,vector) VALUES(?,1,0.24,?,X'00')").run(
      row.id,
      row.eye_detail,
    );
  const photos = rows.map(({ id }) => ({
    id,
    kind: 'photo',
    label: 'Селфи',
    score: 8,
    suggested: 0,
    facts: '{"scores":{"sharpness":8},"issues":[]}',
  }));
  photos[0].label = 'Пара целуется';
  checkSeriesFocus(db, [photos], photos);
  assert.equal(photos[0].score, 8);
  photos[0].label = 'Селфи';
  checkSeriesFocus(db, [photos], photos);
  assert.equal(photos[0].score, 4.5);
  checkSeriesFocus(db, [], photos);
  assert.equal(photos[0].score, 8);
});
