import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm, stat, rename, readFile, truncate, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { openDatabase, previewKey } from '../server/db.js';
import { partition, choosePicks } from '../server/groups.js';
import { sampleTimes, sha256, captureTime, prepareMedia } from '../server/media.js';
import { applySelection } from '../server/selection.js';
import { cleanMissing, reviewBatch } from '../server/review.js';
import { listPhotos, collections } from '../server/catalog.js';

test('a longer burst tolerates reframing but separates scene changes and distant locations', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    kind: 'photo',
    width: i % 2 ? 720 : 1280,
    height: i % 2 ? 1280 : 720,
    score: 9 - i / 10,
    focus: 45,
    taken_ms: 10000 * i,
    lat: 41,
    lon: i === 9 ? 13 : 12,
    signature: i % 2 ? 'ffffffffffffffff' : '0000000000000000',
    embedding: i === 8 ? [0, 0, 1] : i % 2 ? [0.91, 0.415, 0] : [1, 0, 0],
  }));
  const { series } = partition(rows);
  assert.equal(series.length, 1);
  assert.equal(series[0].length, 8);
  assert.deepEqual(
    choosePicks(series[0]).map((x) => x.id),
    [1, 2],
  );
  assert.equal(captureTime(undefined, 0, '20261101_145830.jpg').taken, '2026-11-01T14:58:30');
});

test('video samples cover the ending and a sensitive observation cannot be overruled by a public frame', () => {
  const times = sampleTimes(180);
  assert.ok(times.length >= 4 && times[0] < 20 && times.at(-1) > 160);
  const base = { kind: 'video', score: 7, category: 'travel', facts: '{"privacy":"private"}' };
  assert.equal(
    applySelection(
      base,
      { attire: 'swimwear', setting: 'waterfront', purpose: 'memory' },
      'test',
      'bathing',
    ).private,
    1,
  );
});

test('people search and portraits exclude hidden photos, pending media and discarded shots', () => {
  const db = openDatabase(':memory:');
  try {
    db.function('fold', (s) => s.toLowerCase());
    db.exec(`INSERT INTO sources(path) VALUES('local');
 INSERT INTO people(name) VALUES('Оля');
 INSERT INTO photos(source_id,path,name,kind,size,modified,private,decision,media_state)
 SELECT 1,key,key,'photo',20,1,value,CASE WHEN key=4 THEN 'discard' END,'ready'
 FROM json_each('[0,1,null,0,0]');
 INSERT INTO faces(photo,person,quality,vector) SELECT id,1,id,X'00' FROM photos;`);
    const people = collections(db, 'person');
    assert.equal(people[0].cover, 4);
    assert.equal(people[0].count, 2);
    assert.deepEqual(
      listPhotos(db, { scope: 'person', key: 1, q: 'ОЛЯ' }).items.map((p) => p.id),
      [4, 1],
    );
  } finally {
    db.close();
  }
});

test('recycling requires an explicit second decision and rejects content replacement at the same path', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'album-check-'));
  const db = openDatabase(':memory:');
  try {
    const file = path.join(folder, 'test[1].jpg');
    await writeFile(file, 'original');
    const modified = Math.trunc((await stat(file)).mtimeMs);
    db.prepare('insert into sources(path) values(?)').run(folder);
    db.prepare(
      `insert into photos(source_id,path,name,size,modified,kind,media_state,private,digest)
 values(1,?,'test',8,?,'photo','ready',0,?)`,
    ).run(file, modified, await sha256(file));
    const item = { id: 1, size: 8, modified, edit_revision: 0, decision: null };
    const request = { items: [item], action: 'recycle', confirm: 'windows-recycle' };
    let calls = 0;
    const simulate = async ([src], options) => {
      assert.equal(options.glob, false);
      calls++;
      await rename(src, src + '.staged');
      return new Set([1]);
    };
    await assert.rejects(reviewBatch(db, request, 0, simulate));
    await reviewBatch(db, { ...request, action: 'discard' }, 0, simulate);
    const feedback = () => db.prepare('SELECT review_example FROM photos WHERE id=1').get().review_example;
    assert.equal(feedback(), 'discard');
    item.edit_revision++;
    item.decision = 'discard';
    await assert.rejects(reviewBatch(db, { ...request, confirm: '' }, 0, simulate));
    await assert.rejects(reviewBatch(db, request, 1, simulate));
    await writeFile(file, 'modified');
    await utimes(file, new Date(modified), new Date(modified));
    assert.equal((await reviewBatch(db, request, 0, simulate)).changed, 0);
    assert.equal(feedback(), 'discard');
    assert.equal(calls, 0);
    await writeFile(file, 'original');
    await utimes(file, new Date(modified), new Date(modified));
    const key = path.join(folder, '1-8-' + modified);
    const previews = ['.webp','.jpg','-2.jpg','-browser.mp4','-sdr-browser.mp4','-browser.mp4.tmp.mp4'];
    for (const suffix of previews) await writeFile(key + suffix, 'test');
    db.exec("INSERT INTO vision(photo,embedding) VALUES(1,x'00000000'); INSERT INTO faces(photo,x,y,w,h,quality,vector) VALUES(1,0,0,1,1,1,x'00')");
    assert.equal((await reviewBatch(db, request, 0, simulate, folder)).changed, 1);
    for (const suffix of previews) await assert.rejects(stat(key + suffix), { code: 'ENOENT' });
    for (const table of ['vision', 'faces', 'preview_cleanup', 'recycled_examples'])
      assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
    assert.equal(db.prepare('SELECT * FROM photos WHERE id=1').get(), undefined);
    assert.equal(await readFile(file + '.staged', 'utf8'), 'original');
    assert.equal(listPhotos(db, { scope: 'discarded' }).count, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM review_history').get().n, 0);
  } finally {
    db.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('external cleanup rechecks the directory, the file and the catalog before purging a missing video', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'album-missing-'));
  const db = openDatabase(':memory:');
  try {
    const folder = path.join(root, 'camera');
    const file = path.join(folder, 'clip.mp4');
    db.prepare('INSERT INTO sources(path) VALUES(?)').run(root);
    db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,present,private,decision)
      VALUES(1,?,'clip.mp4',4,42,'video',0,1,'keep')`).run(file);
    db.exec(`INSERT INTO albums(title) VALUES('Clips');
      INSERT INTO album_items VALUES(1,1);
      INSERT INTO collection_options(kind,key,cover) VALUES('album','1',1);
      INSERT INTO review_history(access,action,changes) VALUES(1,'keep','[{"id":1}]');
      INSERT INTO vision(photo,embedding) VALUES(1,x'00');`);
    const row = db.prepare('SELECT * FROM photos').get();
    const preview = path.join(root, previewKey(row) + '-browser.mp4');
    await writeFile(preview, 'cached');
    const check = () => cleanMissing(db, root, [row]);
    assert.equal(await check(), 0, 'parent unavailable');
    await mkdir(folder);
    await writeFile(file, 'back');
    assert.equal(await check(), 0, 'restored before the next scan');
    assert.equal(await readFile(file, 'utf8'), 'back');
    await rm(file);
    db.exec('UPDATE photos SET present=1');
    assert.equal(await check(), 0, 'stale scan');
    db.exec('UPDATE photos SET present=0');
    assert.equal(await cleanMissing(db, root, [{ ...row, modified: 41 }]), 0, 'different version');
    assert.equal(await readFile(preview, 'utf8'), 'cached');
    assert.equal(db.prepare('SELECT decision FROM photos').get().decision, 'keep');
    assert.equal(await check(), 1);
    await assert.rejects(stat(preview), { code: 'ENOENT' });
    for (const table of ['photos', 'album_items', 'vision', 'review_history', 'preview_cleanup', 'recycled_examples'])
      assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
    assert.equal(db.prepare('SELECT cover FROM collection_options').get().cover, null);
    assert.equal(await check(), 0, 'already cleaned');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a single source read preserves orientation, EXIF, GPS and exact content digest', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'album-input-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = 'rotated.JPG';
  const file = path.join(root, name);
  await sharp({ create: { width: 96, height: 64, channels: 3, background: '#215a76' } })
    .jpeg().withMetadata({ orientation: 6 }).withExif({
      IFD2: { DateTimeOriginal: '2025:06:22 10:05:14', OffsetTimeOriginal: '+05:00' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '12/1 30/1 0/1',
        GPSLongitudeRef: 'W', GPSLongitude: '23/1 15/1 0/1' },
    }).toFile(file);
  const { size, mtimeMs } = await stat(file);
  const photo = { id: 1, root, name, size, modified: Math.trunc(mtimeMs), path: file, kind: 'photo' };
  const result = await prepareMedia(photo, { previews: root });
  assert.deepEqual([result.width, result.height], [64, 96]);
  assert.deepEqual([result.lat, result.lon], [12.5, -23.25]);
  assert.equal(result.taken_ms, Date.parse('2025-06-22T10:05:14+05:00'));
  assert.equal(result.digest, await sha256(file));
  const preview = await sharp(path.join(root, previewKey(photo) + '.jpg')).metadata();
  assert.deepEqual([preview.width, preview.height], [64, 96]);
});

test('a freshly indexed private photo can be moved immediately and only a successful move purges its previews', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'album-fresh-'));
  const db = openDatabase(':memory:');
  try {
    const file = path.join(root, 'fresh.jpg');
    const jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#5187aa' } })
      .jpeg().toBuffer();
    await writeFile(file, jpeg);
    const modified = Math.trunc((await stat(file)).mtimeMs);
    const item = { id: 1, size: jpeg.length, modified, edit_revision: 0, decision: null };
    const photo = { ...item, root, path: file, name: 'fresh.jpg', kind: 'photo' };
    const { digest } = await prepareMedia(photo, { previews: root });
    const previews = ['.webp', '.jpg'].map(suffix => path.join(root, previewKey(photo) + suffix));
    db.prepare('INSERT INTO sources(path) VALUES(?)').run(root);
    db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,private,digest)
      VALUES(1,?,?,?,?, 'photo','ready',1,?)`).run(file, photo.name, item.size, modified, digest);
    await reviewBatch(db, { items: [item], action: 'discard' }, 1);
    item.edit_revision++;
    item.decision = 'discard';
    const request = { items: [item], action: 'recycle', confirm: 'windows-recycle' };
    const blocked = async () => { throw new Error('busy'); };
    assert.deepEqual((await reviewBatch(db, request, 1, blocked, root)).failedIds, [1]);
    for (const preview of previews) assert.ok((await stat(preview)).size > 0);
    assert.equal(db.prepare('SELECT decision FROM photos WHERE id=1').get().decision, 'discard');
    const staged = file + '.staged';
    const move = async ([src]) => { await rename(src, staged); return new Set([1]); };
    assert.equal((await reviewBatch(db, request, 1, move, root)).changed, 1);
    assert.deepEqual(await readFile(staged), jpeg);
    // Windows permits renaming a memory-mapped JPEG, but shrinking it fails
    // while the decoder still holds a mapping. Probe only the staged test copy.
    await truncate(staged, 0);
    for (const preview of previews) await assert.rejects(stat(preview), { code: 'ENOENT' });
    for (const table of ['photos', 'preview_cleanup', 'recycled_examples', 'review_history'])
      assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
