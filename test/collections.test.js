import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../server/db.js';
import { collections, details, listPhotos } from '../server/catalog.js';
import { rebuildGroups } from '../server/groups.js';
import { reviewSeries, seriesQueue } from '../server/series-review.js';
import { analysisProgress } from '../frontend/progress.js';
import { browseTopics } from '../server/topics.js';

test('adult and infant portraits stay together despite a scale difference', () => {
  const topic = (label) => JSON.parse(browseTopics('["portraits"]', label, false));
  for (const caption of ['Мать держит на руках младенца', 'Молодой человек и младенец лежат'])
    assert.deepEqual(topic(caption), ['together']);
  assert.deepEqual(topic('Младенец держит игрушку'), ['portraits']);
  assert.deepEqual(topic('Малыш на кровати'), ['portraits']);
});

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

test('a missed view needs agreement, cannot chain or override conflicting people', (t) => {
  const db = library(t);
  const photos = [1, 2, 3, 4, 5].map((id) => ({ id, taken_ms:id*5000, topics:['travel'] }));
  const original = [photos[0], photos[2], photos[4]];
  const run = () => {
    const result = reviewSeries(db, [original], undefined, photos, () => 0.8);
    result.save();
    return result.series.map((s) => s.map((p) => p.id));
  };
  assert.deepEqual(run(), [[1,3,5]]);
  db.exec('UPDATE series_checks SET changed=1');
  assert.deepEqual(run(), [[1,3,5]]);
  db.exec('UPDATE series_checks SET changed=2');
  for (let i = 0; i < 2; i++) assert.deepEqual(run(), [[1,2,3,5]]);
  db.exec(`INSERT INTO people(id) VALUES(1),(2);
    INSERT INTO faces(photo,person,w,h,quality,vector) VALUES
      (1,1,0.25,0.3,7,X'00'),(2,2,0.25,0.3,8,X'00')`);
  photos[3].topics = ['documents'];
  assert.deepEqual(run(), [[1,3,5]]);
  assert.equal(db.prepare('select count(*) n from series_checks').get().n, 0);
});

test('a weak link between differently coloured objects never needs inference', async (t) => {
  const db = library(t);
  const dir = await mkdtemp(join(tmpdir(), 'palette-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [id, background] of [[1, 'red'], [2, 'blue']])
    await sharp({ create: { width: 90, height: 90, channels: 3, background } })
      .jpeg().toFile(join(dir, id + '-1-1.jpg'));
  db.exec('INSERT INTO series_checks(first,second,scene) VALUES(1,2,5)');
  const queue = seriesQueue(db, dir);
  assert.equal(await queue.compare(queue.next(), assert.fail, new AbortController().signal), false);
  assert.equal(queue.next(), undefined);
});

test('a pause nominates a pair, only a verified change splits the scene, and picks stay stable', (t) => {
  const db = library(t);
  db.exec("UPDATE photos SET taken_ms=taken_ms+41000 WHERE id>=4");
  const read = () => collections(db,'series').map((s) => [s.key, s.count, s.picks]);
  rebuildGroups(db);
  assert.deepEqual(read(), [[1,6,1]]);
  const queue = seriesQueue(db, '.');
  assert.deepEqual({ ...queue.next() }, { first: 3, second: 4, changed: null, scene: 0 });
  db.exec('UPDATE series_checks SET changed=0');
  rebuildGroups(db);
  assert.deepEqual(read(), [[1,6,1]]);
  db.exec('UPDATE series_checks SET changed=1');
  rebuildGroups(db);
  assert.deepEqual(read(), [[1,6,1]]);
  db.exec('UPDATE series_checks SET changed=2');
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

test('a weak scene link after a pause needs two votes, invalidated on subject change', (t) => {
  const db = library(t);
  db.exec(`UPDATE photos SET category='travel', topics='["travel"]';
    UPDATE photos SET taken_ms=taken_ms+30000, signature='fedcba9876543210' WHERE id>3`);
  const save = db.prepare('INSERT INTO vision(photo,embedding) VALUES(?,?)');
  for (let i = 1; i <= 6; i++)
    save.run(i, new Float32Array(i <= 3 ? [1, 0] : [0.85, Math.sqrt(1 - 0.85 ** 2)]));
  const queue = seriesQueue(db, '.');
  rebuildGroups(db);
  assert.deepEqual({ ...queue.next() }, { first: 3, second: 4, changed: null, scene: 1 });
  db.exec('UPDATE series_checks SET changed=1');
  rebuildGroups(db);
  assert.equal(collections(db, 'series').length, 1);
  db.exec('UPDATE series_checks SET changed=2');
  rebuildGroups(db);
  assert.equal(collections(db, 'series').length, 2);
  db.exec(`UPDATE photos SET category='together',topics='["together"]'`);
  rebuildGroups(db);
  assert.deepEqual({ ...queue.next() }, { first: 3, second: 4, changed: null, scene: 0 });
  assert.equal(collections(db, 'series').length, 1);
});

test('a positive comparison survives restart and requires agreement with reversed frames', async (t) => {
  const db = library(t);
  const dir = await mkdtemp(join(tmpdir(), 'series-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [id, background] of [[1, 'red'], [2, 'blue']]) {
    await sharp({ create: { width: 144, height: 160, channels: 3, background } })
      .jpeg().toFile(join(dir, id + '-1-1.jpg'));
  }
  db.exec('INSERT INTO series_checks(first,second) VALUES(1,2)');
  const signal = new AbortController().signal;
  const compare = async (reverse, answer) => {
    const queue = seriesQueue(db, dir);
    return queue.compare(queue.next(), async (image) => {
      const pixel = await sharp(Buffer.from(image, 'base64')).raw().toBuffer();
      assert.ok(pixel[reverse ? 2 : 0] > 240);
      return answer;
    }, signal);
  };
  assert.equal(await compare(false, true), false);
  assert.equal(await compare(true, false), false);
  assert.equal(seriesQueue(db, dir).next(), undefined);
  db.exec('UPDATE series_checks SET changed=NULL');
  assert.equal(await compare(false, true), false);
  assert.equal(await compare(true, true), true);
  assert.equal(seriesQueue(db, dir).next(), undefined);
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

test('reclassifying the subjects discards an obsolete verdict before rechecking the pair', (t) => {
  const db = library(t);
  const queue = seriesQueue(db, '.');
  const check = (topics, labels) => {
    const pair = labels.map((label, i) => ({ id: i + 1, topics, label }));
    reviewSeries(db, [pair], () => true).save();
    const next = queue.next();
    assert.equal(next.changed, null);
    db.exec('UPDATE series_checks SET changed=2');
    return next.scene;
  };
  assert.equal(check(['documents'], ['Лист', 'Страница']), 2);
  assert.equal(check(['tech'], ['Салон автомобиля', 'Приборная панель']), 3);
  assert.equal(check(['everyday'], ['Офис с окнами', 'В коворкинге']), 4);
  assert.equal(check(['tech'], ['Инструменты', 'Кофемашина']), 1);
});
