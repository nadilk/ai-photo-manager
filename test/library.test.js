import assert from 'node:assert/strict';
import { test } from 'node:test';
import { libraryStatus, listPhotos, collections } from '../server/catalog.js';
import { openDatabase } from '../server/db.js';
import { partition, rebuildGroups } from '../server/groups.js';
import { captureTime } from '../server/media.js';
import { modelResult, ollama } from '../server/model.js';
import { reuseRows } from '../frontend/library.js';
import {
  applySelection,
  validateSelection,
  needsAttireCheck,
  needsPurposeCheck,
} from '../server/selection.js';
import { buildStories, storiesFor, nameStories } from '../server/stories.js';

test('album value is independent of focus and exposure, manual decisions survive selection', () => {
  const photo = {
    kind: 'photo',
    score: 8.9,
    suggested: 0,
    category: 'everyday',
    facts: JSON.stringify({ scores: { sharpness: 10, lighting: 9 }, privacy: 'public' }),
  };
  const practical = { attire: 'ordinary', setting: 'other', purpose: 'inspection' };
  const result = applySelection(photo, practical, 'local');
  assert.equal(result.score, 3.5);
  assert.equal(result.suggested, 1);
  assert.equal(JSON.parse(result.facts).scores.sharpness, 10);
  const revised = applySelection(
    { ...photo, ...result },
    { ...practical, purpose: 'memory' },
    'local',
  );
  assert.equal(revised.score, photo.score);
  assert.equal(revised.suggested, 0);
  assert.equal(
    applySelection({ ...photo, category: 'documents' }, practical, 'local').suggested,
    0,
  );
  assert.equal(applySelection(photo, { ...practical, purpose: 'fragment' }, 'local').score, 2.5);
  assert.throws(() => validateSelection({ ...practical, purpose: 'unrecognized' }));
});

test('conflicting observations trigger a closer look before changing the album', () => {
  assert.equal(needsAttireCheck({ attire: 'intimate', setting: 'other' }), true);
  assert.equal(needsAttireCheck({ attire: 'swimwear', setting: 'waterfront' }), false);
  assert.equal(needsPurposeCheck('travel', { purpose: 'fragment' }), true);
  assert.equal(needsPurposeCheck('outdoors', { purpose: 'inspection' }), true);
  assert.equal(needsPurposeCheck('travel', { purpose: 'memory' }), false);
});

test('underwear and swimwear depend on the visible setting and the close inspection', () => {
  const photo = { kind: 'photo', score: 7, suggested: 0, facts: '{"privacy":"public"}' };
  const evaluate = (attire, setting, check) =>
    applySelection(photo, { attire, setting, purpose: 'memory' }, 'local', check).private;
  assert.equal(evaluate('underwear', 'other'), 1);
  assert.equal(evaluate('swimwear', 'other', 'underwear'), 1);
  assert.equal(evaluate('swimwear', 'waterfront'), 0);
  assert.equal(evaluate('swimwear', 'other', 'bathing'), 0);
  assert.equal(evaluate('ambiguous', 'other', 'unclear'), 1);
  assert.equal(evaluate('ambiguous', 'other', 'dressed'), 0);
  assert.equal(evaluate('intimate', 'waterfront'), 1);
});

test('nearby stops form one trip, while separate trips and small errands stay apart', () => {
  const episode = {
    city: 'Рим',
    country: 'Италия',
    lat: 41.9,
    lon: 12.48,
    count: 8,
    scenic: 6,
    social: 0,
    named: 4,
    title: 'Прогулка',
    score: 8,
    favourite: 0,
  };
  const at = (key, day, values = {}) => ({
    ...episode,
    key,
    cover: key,
    first: day + 'T10:00:00',
    latest: day + 'T11:00:00',
    ...values,
  });
  const stories = buildStories([
    at(1, '2026-05-01'),
    at(2, '2026-05-02'),
    at(3, '2026-05-03', { city: 'Венеция', lat: 45.4 }),
    at(4, '2026-05-05', { scenic: 0, named: 0 }),
    at(5, '2026-06-01'),
  ]);
  assert.deepEqual(
    stories.map((story) => story.key),
    ['5', '3', '1,2'],
  );
  assert.equal(stories.at(-1).count, 16);
});

test('live catalog updates preserve unchanged rows and pick up changed results', () => {
  const first = { id: 1, label: 'Парк', score: 7 };
  const second = { id: 2, label: 'Здание', score: 6 };
  const gallery = [first, second];
  const key = ({ id }) => id;
  assert.equal(reuseRows(gallery, [{ ...first }, { ...second }], key), gallery);

  const updated = reuseRows(gallery, [{ ...second, score: 8 }, { ...first }], key);
  assert.equal(updated[0].score, 8);
  assert.notEqual(updated[0], second);
  assert.equal(updated[1], first);
  assert.deepEqual(reuseRows(gallery, [{ ...second }], key), [second]);
});

test('uncertain images stay private and a closed-eye defect can enter review', () => {
  const input = {
    caption: 'Групповой портрет',
    category: 'together',
    extraTopics: [],
    portrait: 'blink',
    privacy: 'uncertain',
    event: '',
    scores: { sharpness: 8, lighting: 8, composition: 8, moment: 5 },
    issues: ['eyes'],
  };
  const result = modelResult(input, 'photo');
  assert.equal(result.private, 1);
  assert.equal(result.score, 4.5);
  assert.equal(result.suggested, 1);
  assert.equal(modelResult(input, 'video').suggested, 0);
  assert.throws(() => modelResult({ ...input, issues: ['invented'] }, 'photo'));
  assert.throws(() => ollama('https://example.com'));
});

test('series require visual and temporal proximity, while copies can be far apart', () => {
  const image = {
    kind: 'photo',
    width: 1600,
    height: 900,
    signature: '0123456789abcdef',
    lat: null,
    city: null,
  };
  const photos = [
    { ...image, id: 1, taken_ms: 1000, digest: 'first' },
    { ...image, id: 2, taken_ms: 5000, digest: 'second' },
    { ...image, id: 3, taken_ms: 6000, digest: 'third', signature: 'ffffffffffffffff' },
    { ...image, id: 4, taken_ms: 4e7, digest: 'first' },
  ];
  const result = partition(photos);
  assert.deepEqual(
    result.series.map((items) => items.map(({ id }) => id)),
    [[1, 2]],
  );
  assert.deepEqual(
    result.event.map((items) => items.map(({ id }) => id)),
    [[1, 2, 3]],
  );
  assert.equal(photos[3].duplicate_of, 1);
  assert.equal(captureTime(null, 0).taken_ms, null);
});

test('views and album covers exclude private and unreviewed photos', () => {
  const db = openDatabase(':memory:');
  try {
    db.function('fold', (text) => text.toLocaleLowerCase('ru'));
    db.exec(`
      INSERT INTO sources(path) VALUES ('/photo-library');
      INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,private,label,category,score,facts,
        taken_ms,taken,width,height,signature,city,country,suggested)
      VALUES
        (1,'one','One.jpg',1,0,'photo','ready',0,'Закат','travel',8,'{"event":"Прогулка"}',1,'2026-05-01T12:11:04',100,70,'123456789abcdef0','Рим','Италия',1),
        (1,'two','Two.jpg',1,0,'photo','ready',0,'Свет','travel',9,'{"event":"Прогулка"}',2,'2026-05-01T12:11:05',100,70,'123456789abcdef1','Рим','Италия',0),
        (1,'three','Three.jpg',1,0,'photo','ready',0,'Камень','travel',6,'{"event":"Прогулка"}',3,'2026-05-01T12:11:06',70,100,'123456789abcdef1','Рим','Италия',0),
        (1,'four','Four.jpg',1,0,'photo','ready',1,'Закат','travel',10,'{"event":"Скрыто"}',4,'2026-05-01T12:11:07',100,70,'123456789abcdef1','Рим','Италия',0),
        (1,'five','Five.jpg',1,0,'photo','ready',NULL,'Человек','travel',10,NULL,5,'2026-05-01T12:11:08',100,70,'123456789abcdef2','Рим','Италия',0)
    `);
    rebuildGroups(db);
    assert.equal(libraryStatus(db).total, 5);
    assert.deepEqual(
      listPhotos(db, { q: 'ЗАКАТ' }).items.map(({ id }) => id),
      [1],
    );
    assert.deepEqual(
      listPhotos(db, { scope: 'private' }).items.map(({ id }) => id),
      [4],
    );
    assert.deepEqual(
      listPhotos(db, { scope: 'pending' }).items.map(({ id }) => id),
      [5],
    );
    assert.deepEqual(
      listPhotos(db, { scope: 'review' }).items.map(({ id }) => id),
      [1],
    );
    assert.equal(collections(db, 'category')[0].cover, 2);
    assert.equal(collections(db, 'place')[0].count, 3);
    assert.equal(collections(db, 'event')[0].title, 'Прогулка');
    assert.equal(collections(db, 'series')[0].cover, 2);
    assert.equal(collections(db, 'event')[0].count, 2);
    assert.equal(
      listPhotos(db, { scope: 'story', key: String(collections(db, 'event')[0].key) }).count,
      2,
    );
    db.exec('UPDATE photos SET suggested=1 WHERE id=4');
    assert.equal(libraryStatus(db).privateReview, 1);
    assert.equal(listPhotos(db, { scope: 'private-review' }).items[0].id, 4);
    const id = collections(db, 'event')[0].key;
    db.prepare("UPDATE groups SET custom_title='По Риму' WHERE kind='event' AND id=?").run(id);
    rebuildGroups(db);
    assert.equal(collections(db, 'event')[0].title, 'По Риму');
    db.exec("UPDATE photos SET decision='discard' WHERE id=1");
    assert.deepEqual(
      listPhotos(db, { scope: 'discarded' }).items.map(({ id }) => id),
      [1],
    );
    assert.equal(libraryStatus(db).review, 0);
  } finally {
    db.close();
  }
});

test('photos hidden during title generation cannot contribute to a displayed title', async () => {
  const db = openDatabase(':memory:');
  try {
    db.exec(`
      INSERT INTO sources(path) VALUES ('/albums');
      INSERT INTO groups(kind,id,title) VALUES ('event',1,'Событие');
      INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,private,label,category,
        taken,event_id,facts)
      SELECT 1,value,value,20,1,'photo','ready',0,value,'travel','2026-08-03T10:00:00',1,'{}'
      FROM json_each('["one","two","three","four"]');
    `);
    await nameStories(
      db,
      async () => {
        db.exec('UPDATE photos SET manual_private=1 WHERE id=1');
        return 'Старое название';
      },
      new AbortController().signal,
    );
    assert.equal(storiesFor(db)[0].needsTitle, true);
    assert.equal(storiesFor(db)[0].count, 3);
    await nameStories(db, async () => 'Прогулка летом', new AbortController().signal);
    assert.equal(storiesFor(db)[0].title, 'Прогулка летом');
    db.exec("UPDATE story_titles SET manual='Наш отпуск'");
    assert.equal(storiesFor(db)[0].title, 'Наш отпуск');
  } finally {
    db.close();
  }
});
