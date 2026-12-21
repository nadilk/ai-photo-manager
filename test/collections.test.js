import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../server/db.js';
import { collections, details, listPhotos } from '../server/catalog.js';
import { rebuildGroups } from '../server/groups.js';
import { reviewSeries, seriesQueue } from '../server/series-review.js';
import { analysisProgress } from '../frontend/progress.js';

function library(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO sources(path) VALUES('lib');
    INSERT INTO photos(id,source_id,path,name,kind,size,modified,private,media_state,
      category,topics,score,signature,width,height,taken_ms)
    SELECT value,1,value,value,'photo',1,1,0,'ready','together','["together"]',
      9,'123456789abcdef0',720,1280,value*2000
    FROM json_each('[1,2,3,4,5,6]')`);
  return db;
}

test('browsing resolves related themes consistently and keeps independent subjects', (t) => {
  const db = library(t);
  db.exec(`UPDATE photos SET topics='["portraits","together","travel","outdoors","animals"]',
    label='Молодая пара у водопада в лесу' WHERE id=1;
    UPDATE photos SET topics='["outdoors","travel"]',label='Храм в парке' WHERE id=2;
    UPDATE photos SET topics='["portraits"]',label='Селфи' WHERE id IN (3,4);
    INSERT INTO faces(photo,vector,x,y,w,h) VALUES(3,X'00',0.2,0.4,0.2,0.2),(3,X'00',0.6,0.4,0.2,0.2);
    UPDATE photos SET manual_category='travel' WHERE id=5;
    UPDATE photos SET private=1 WHERE id=6`);
  assert.deepEqual(details(db, 1).topics, ['together','outdoors','animals']);
  assert.deepEqual(details(db, 2).topics, ['travel']);
  assert.deepEqual(details(db, 3).topics, ['together']);
  assert.deepEqual(details(db, 4).topics, ['portraits']);
  assert.deepEqual(details(db, 5).topics, ['travel']);
  for (const album of collections(db, 'category')) {
    const { count, items } = listPhotos(db, { scope: 'category', key: album.key });
    assert.equal(count, album.count);
    assert.ok(items.some((r) => r.id === album.cover));
    for (const row of items) {
      assert.ok(details(db, row.id).topics.includes(album.key));
      assert.equal(row.category, details(db, row.id).topics[0]);
    }
  }
});

test('covers avoid shared photos, copies and the same burst when an alternative exists', (t) => {
  const db = library(t);
  db.exec(`UPDATE photos SET topics='["animals","outdoors"]',series_id=1,digest='first' WHERE id=1;
    UPDATE photos SET topics='["outdoors"]',signature=printf('%016x',id) WHERE id>1;
    UPDATE photos SET series_id=1 WHERE id=2;
    UPDATE photos SET digest='first' WHERE id=3;
    UPDATE photos SET private=1,score=10 WHERE id=5;
    UPDATE photos SET decision='discard',score=10 WHERE id=6`);
  const albums = collections(db, 'category');
  assert.equal(albums.find((a) => a.key === 'animals').cover, 1);
  assert.equal(albums.find((a) => a.key === 'outdoors').cover, 4);
});

test('a pause nominates a pair, only a verified change splits the scene, and picks stay stable', (t) => {
  const db = library(t);
  db.exec("UPDATE photos SET taken_ms=taken_ms+41000 WHERE id>=4");
  const read = () => collections(db,'series').map((s) => [s.key, s.count, s.picks]);
  rebuildGroups(db);
  assert.deepEqual(read(), [[1,6,1]]);
  const queue = seriesQueue(db, '.');
  assert.deepEqual({ ...queue.next() }, { first: 3, second: 4 });
  db.exec('UPDATE series_checks SET changed=0');
  rebuildGroups(db);
  assert.deepEqual(read(), [[1,6,1]]);
  db.exec('UPDATE series_checks SET changed=1');
  rebuildGroups(db);
  assert.deepEqual(read(), [[2,3,1],[1,3,1]]);
  rebuildGroups(db);
  assert.deepEqual(read(), [[2,3,1],[1,3,1]]);
  assert.equal(queue.next(), undefined);
  db.exec('UPDATE photos SET modified=2 WHERE id=4');
  rebuildGroups(db);
  assert.equal(queue.next().second, 4);
  db.exec('UPDATE photos SET series_excluded=1 WHERE id=4');
  rebuildGroups(db);
  assert.equal(details(db,4).series_id, null);
  assert.equal(details(db,4).series_pick, 0);
  assert.equal(queue.next().second, 5);
  db.exec('UPDATE photos SET series_excluded=0 WHERE id=4');
  rebuildGroups(db);
  assert.equal(queue.next().second, 4);
});

test('a new companion is checked even with one matching person, and private inputs are dropped', async (t) => {
  const db = library(t);
  db.exec(`INSERT INTO people(id) VALUES(1),(2),(3);
    INSERT INTO faces(photo,person,w,h,quality,vector) VALUES
      (1,1,0.25,0.3,7,X'00'),(1,2,0.2,0.3,8,X'00'),
      (2,1,0.25,0.3,7,X'00'),(2,3,0.2,0.3,8,X'00')`);
  const burst = [1,2].map((id) => ({ id, taken_ms:id*8000, topics:['together'] }));
  reviewSeries(db,[burst]).save();
  const queue = seriesQueue(db,'.');
  const pair = queue.next();
  assert.equal(pair.second, 2);
  db.exec('UPDATE photos SET manual_private=1 WHERE id=1');
  await queue.compare(pair, assert.fail, new AbortController().signal);
  assert.equal(queue.next(), undefined);
  const progress = analysisProgress({ seriesPending:3,seriesTotal:12,comparing:true });
  assert.equal(progress.percent,75);
  assert.equal(progress.label,'Проверка серий');
});
