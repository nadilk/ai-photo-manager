import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../server/db.js';
import { listPhotos } from '../server/catalog.js';
import { reviewBatch } from '../server/review.js';
import { previewCopies } from '../server/review-copies.js';
import { lastReview } from '../server/review-history.js';
import { sha256 } from '../server/media.js';

function library(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("insert into sources(path) values('D:/')");
  const add =
    db.prepare(`insert into photos(source_id,path,name,kind,modified,size,private,media_state,duplicate_of,digest,suggested,taken)
 values(1,?,'same.jpg',?,1,4,?,'ready',?,?,1,'2024-04-01')`);
  for (const [id, dup, access] of [
    [1, null, 0],
    [2, 1, 0],
    [3, 1, 1],
    [4, 1, 0],
    [5, 1, 0],
    [6, null, 0],
  ]) {
    add.run(
      'D:/' + id,
      id === 6 ? 'video' : 'photo',
      access,
      dup,
      (id === 6 ? 'f' : 'a').repeat(64),
    );
  }
  db.exec("update photos set favourite=1 where id=4; update photos set decision='keep' where id=5");
  return db;
}
const item = (id) => ({ id, edit_revision: 0, size: 4, modified: 1, decision: null });
const snapshots = (db) =>
  db.prepare('select id,decision,copy_keeper from photos order by id').all();

test('bulk selection honours the exact filter and rejects changes without adding new arrivals', async (t) => {
  const db = library(t);
  const select = (filter) => listPhotos(db, filter, { selection: true }).items;
  const filter = { scope: 'review', reason: 'copies', kind: 'photo', year: '2024' };
  const items = select(filter);
  assert.deepEqual(items.map((p) => p.id), [2]);
  assert.deepEqual(select({ ...filter, year: '2023' }), []);
  assert.deepEqual(select({ scope: 'private-review' }).map((p) => p.id), [3]);
  assert.deepEqual(select({ scope: 'review', kind: 'video' }).map((p) => p.id), [6]);
  assert.deepEqual(select({ scope: 'all' }).map(p => p.id), [1, 2, 4, 5, 6]);
  db.exec('UPDATE photos SET favourite=0 WHERE id=4');
  const command = { action: 'discard', filter, items };
  await assert.rejects(reviewBatch(db, command, 1));
  const result = await reviewBatch(db, command, 0);
  assert.equal(result.changed, 1);
  assert.deepEqual(select({ scope: 'discarded' }).map((p) => p.id), [2]);
  assert.equal(select(filter)[0].id, 4);
  await reviewBatch(db, { action: 'undo', undoId: result.undo.id }, 0);
  const before = snapshots(db);
  const both = select(filter);
  db.exec('UPDATE photos SET duplicate_of=NULL WHERE id=4');
  await assert.rejects(reviewBatch(db, { ...command, items: both }, 0));
  assert.deepEqual(snapshots(db), before);
});

test('explicit duplicate plan protects hidden and kept items, validates every group, and reverses in one step', async (t) => {
  const db = library(t);
  const before = snapshots(db),
    plan = previewCopies(db);
  assert.deepEqual(
    plan.groups[0].files.map((p) => p.id),
    [1, 2],
  );
  assert.ok(!JSON.stringify(plan).includes('digest'));
  const command = { action: 'copies', revision: plan.revision, keep: [2] };
  for (const keep of [[1, 2], [1, 1], [], [3], [4], [5], [6]])
    await assert.rejects(reviewBatch(db, { ...command, keep }, 0));
  await assert.rejects(reviewBatch(db, command, 1));
  assert.deepEqual(snapshots(db), before);
  const result = await reviewBatch(db, command, 0);
  assert.equal(result.discarded, 1);
  assert.equal(snapshots(db)[0].copy_keeper, 2);
  assert.equal(snapshots(db)[1].decision, 'keep');
  await assert.rejects(reviewBatch(db, command, 0));
  await reviewBatch(db, { action: 'undo', undoId: result.undo.id }, 0);
  assert.deepEqual(snapshots(db), before);
  db.exec('update photos set favourite=1 where id=1');
  const fresh = previewCopies(db);
  assert.ok(fresh.groups[0].fixed);
  await assert.rejects(reviewBatch(db, { ...command, revision: fresh.revision }, 0));
  await assert.rejects(reviewBatch(db, { ...command, keep: [1] }, 0));
});
test('undo is atomic, private, ordered, and checks the actual file version', async (t) => {
  const db = library(t);
  const a = await reviewBatch(db, { action: 'discard', items: [item(1), item(2)] }, 0);
  const b = await reviewBatch(db, { action: 'keep', items: [item(6)] }, 0);
  assert.equal(lastReview(db, 1), null);
  await assert.rejects(reviewBatch(db, { action: 'undo', undoId: a.undo.id }, 0));
  await assert.rejects(reviewBatch(db, { action: 'undo', undoId: b.undo.id }, 1));
  await reviewBatch(db, { action: 'undo', undoId: b.undo.id }, 0);
  assert.equal(snapshots(db)[5].decision, null);
  db.exec('update photos set modified=9 where id=2');
  await assert.rejects(reviewBatch(db, { action: 'undo', undoId: a.undo.id }, 0));
  assert.deepEqual(
    snapshots(db)
      .slice(0, 2)
      .map((x) => x.decision),
    ['discard', 'discard'],
  );
  assert.equal(lastReview(db, 0), null);
});
test('review filter counts and bytes respect year, media, privacy, and reason', (t) => {
  const db = library(t);
  const rows = listPhotos(db, { scope: 'review', year: '2024', kind: 'photo' });
  assert.equal(rows.bytes, 8);
  assert.equal(rows.count, 2);
  assert.equal(rows.media.find((r) => r.kind === 'video').n, 1);
  assert.equal(rows.breakdown.find((r) => r.reason === 'copies').n, 1);
  const filtered = listPhotos(db, { scope: 'review', reason: 'copies', kind: 'video' });
  assert.equal(filtered.count, 0);
  assert.equal(filtered.media.length, 1);
  assert.equal(filtered.media[0].kind, 'photo');
  assert.equal(listPhotos(db, { scope: 'review', year: '2022' }).bytes, 0);
});
test('a surviving copy replaced at the same path blocks recycling the staged twin', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'apm-copies-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = library(t);
  db.prepare('update sources set path=?').run(root);
  for (const id of [1, 2]) {
    const path = join(root, id + '.jpg');
    await writeFile(path, 'test');
    db.prepare('update photos set path=?,modified=?,digest=? where id=?').run(
      path,
      Math.trunc((await stat(path)).mtimeMs),
      await sha256(path),
      id,
    );
  }
  await reviewBatch(db, { action: 'copies', revision: previewCopies(db).revision, keep: [1] }, 0);
  const survivor = join(root, '1.jpg');
  await writeFile(survivor, 'nope');
  db.prepare('update photos set modified=? where id=1').run(
    Math.trunc((await stat(survivor)).mtimeMs),
  );
  const doomed = listPhotos(db, { scope: 'discarded' }).items;
  let calls = 0;
  const result = await reviewBatch(
    db,
    { action: 'recycle', items: doomed, confirm: 'windows-recycle' },
    0,
    () => calls++,
  );
  assert.equal(calls, 0);
  assert.deepEqual(result.failedIds, [2]);
  assert.equal(result.changed, 0);
});

test('two files with one name can have different recycling outcomes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'apm-mixed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = library(t);
  db.prepare('update sources set path=?').run(root);
  for (const id of [1, 2]) {
    const path = join(root, id + '.jpg');
    await writeFile(path, 'test');
    db.prepare("update photos set path=?,modified=?,digest=?,decision='discard' where id=?").run(
      path,
      Math.trunc((await stat(path)).mtimeMs),
      await sha256(path),
      id,
    );
  }
  const items = listPhotos(db, { scope: 'discarded' }).items;
  const calls = [];
  const result = await reviewBatch(
    db,
    { action: 'recycle', items, confirm: 'windows-recycle' },
    0,
    async (paths, options) => {
      calls.push([paths.slice().sort(), options.glob]);
      await rm(join(root, '1.jpg'));
      return new Set([1]); // Only Windows' first receipt arrived.
    },
  );
  assert.deepEqual(calls, [[[join(root, '1.jpg'), join(root, '2.jpg')], false]]);
  assert.equal(result.changed, 1);
  assert.deepEqual(result.failedIds, [2]);
  assert.deepEqual(
    listPhotos(db, { scope: 'discarded' }).items.map((p) => p.id),
    [2],
  );
});

test('moving a selection checks scope and versions, preserves manual edits and protects favorites', async t => {
  const db = library(t);
  const filter = { scope: 'all', kind: 'photo' };
  const items = listPhotos(db, filter, { selection: true }).items;
  assert.deepEqual(items.map(p => p.id), [1, 2, 4, 5]);
  const hide = { action: 'hide', filter, items };
  await assert.rejects(reviewBatch(db, { ...hide, action: 'discard' }, 0));
  await assert.rejects(reviewBatch(db, hide, 1));
  db.exec("UPDATE photos SET modified=3 WHERE id=5");
  await assert.rejects(reviewBatch(db, hide, 0));
  assert.equal(listPhotos(db, { scope: 'private' }).count, 1);
  db.exec("UPDATE photos SET modified=1,manual_category='animals' WHERE id=5");
  const before = snapshots(db);
  await assert.rejects(reviewBatch(db, hide, 0));
  hide.items = listPhotos(db, filter, { selection: true }).items;
  assert.equal((await reviewBatch(db, hide, 0)).changed, 4);
  assert.equal(listPhotos(db, { scope: 'all' }).count, 1);
  const unhide = { action: 'unhide', filter: { scope: 'private' },
    items: listPhotos(db, {scope: 'private'}, {selection:true}).items.filter(p => p.id !== 3) };
  await assert.rejects(reviewBatch(db, unhide, 1));
  await assert.rejects(reviewBatch(db, { ...unhide, confirm: 'show-in-library' }, 0));
  assert.equal((await reviewBatch(db, { ...unhide, confirm: 'show-in-library' }, 1)).changed, 4);
  assert.deepEqual(snapshots(db), before);
  assert.equal(db.prepare('SELECT favourite FROM photos WHERE id=4').get().favourite, 1);
  assert.equal(db.prepare('SELECT manual_category FROM photos WHERE id=5').get().manual_category, 'animals');
  const discard = { action: 'discard', filter, items: listPhotos(db, filter, {selection:true}).items.filter(p => !p.favourite) };
  assert.equal((await reviewBatch(db, discard, 0)).changed, 3);
  assert.equal(listPhotos(db, { scope: 'discarded' }).count, 3);
  assert.equal(listPhotos(db, { scope: 'private-discarded' }).count, 0);
});

test('File Explorer is launched only for the original version of a local file', async t => {
  const { revealFile } = await import('../server/files.js');
  const { EventEmitter } = await import('node:events');
  const root = await mkdtemp(join(tmpdir(), 'reveal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'Файл, test.mp4');
  await writeFile(path, 'fake');
  const photo = { path, root, modified: Math.trunc((await stat(path)).mtimeMs), size: 4 };
  let count = 0;
  const launch = (program, args, options) => {
    count++;
    assert.match(program, /explorer\.exe$/i);
    assert.deepEqual(args, ['/select,', path]);
    assert.equal(options.shell, false);
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  await revealFile(photo, launch);
  await writeFile(path, 'new version');
  await assert.rejects(revealFile(photo, launch), { statusCode: 409 });
  await rm(path);
  await assert.rejects(revealFile(photo, launch), { statusCode: 409 });
  assert.equal(count, 1);
});
