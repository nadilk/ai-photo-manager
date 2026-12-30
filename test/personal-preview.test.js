import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, review, visibility } from '../server/db.js';
import { preferences, preferenceQueue, ruleStatus, savePrompt } from '../server/personal.js';
import { changePreview, describePreview } from '../server/personal-preview.js';
import { progressSnapshot } from '../shared/progress.js';

const plan = { prompt: 'Keep sunsets', visual: true, revision: '0' };
function catalog(t, file = ':memory:') {
  const db = openDatabase(file);
  t.after(() => db.close());
  db.exec(`INSERT INTO sources(path) VALUES('test');
    INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,analysis_state,
      private,category,score,suggested,label,facts)
    SELECT 1,'test/'||key,value,10,1,'photo','ready','ready',0,'tech',8,0,value,'{}'
      FROM json_each('["add","remove","kept","star","private","primary","copy"]');
    UPDATE photos SET suggested=1 WHERE id IN (2,6);
    UPDATE photos SET decision='keep' WHERE id=3;
    UPDATE photos SET favourite=1 WHERE id=4;
    UPDATE photos SET private=1 WHERE id=5;
    UPDATE photos SET digest='same' WHERE id IN (6,7);
    UPDATE photos SET duplicate_of=6 WHERE id=7;`);
  return db;
}
const queued = db => db.prepare(`SELECT id FROM photos p WHERE ${visibility}=0 AND ${review}
  ORDER BY id`).all().map(row => row.id);
const change = (db, body) => changePreview(db, body, preferences(db));
const apply = (db, preview) => savePrompt(db, preview.prompt, preview.visual, { ...preview, action: 'apply' });
function finish(queue) {
  let batch, n = 0;
  while ((batch = queue.next(true))) {
    assert.ok(++n <= 200);
    queue.commit(batch, Object.fromEntries(batch.rows.map((p, i) =>
      ['item' + i, [2, 7].includes(p.id) ? 'keep' : 'review'])));
  }
  return n;
}

test('project the actual public queue including sibling changes, preserve human edits and apply once', t => {
  const db = catalog(t);
  change(db, plan);
  const trial = describePreview(db);
  assert.equal(trial.total, 7);
  assert.throws(() => apply(db, trial), { status: 409 });
  assert.throws(() => change(db, plan), { status: 409 });
  assert.throws(() => savePrompt(db, ''), { status: 409 });
  assert.equal(finish(preferenceQueue(db)), 7);
  const preview = describePreview(db);
  assert.deepEqual([preview.ready, preview.added, preview.removed], [true, 2, 2]);
  assert.deepEqual({ ...preview.matches }, { review: 4, keep: 2 });
  assert.deepEqual(preview.examples.map(e => e.id), [1, 2, 6, 7]);
  assert.deepEqual(queued(db), [2, 7]);
  db.exec("UPDATE photos SET decision='discard' WHERE id=1");
  assert.equal(describePreview(db).added, 1);
  assert.equal(describePreview(db).matches.review, 3);
  assert.equal(apply(db, preview).pending, 0);
  assert.deepEqual(queued(db), [6]);
  assert.equal(db.prepare('SELECT sum(favourite) + count(decision) + sum(private) n FROM photos').get().n, 4);
  assert.throws(() => apply(db, preview), { status: 409 });
  assert.equal(describePreview(db), null);
});

test('a sample can change an unsampled primary and still respects keep votes outside the sample', t => {
  const db = catalog(t);
  db.exec("UPDATE photos SET kind='video' WHERE id<>7");
  change(db, { ...plan, prompt: 'Keep photos of sunsets', limit: 150 });
  const queue = preferenceQueue(db);
  const batch = queue.next(true);
  assert.equal(batch.rows[0].id, 7);
  assert.equal(describePreview(db).matches, null);
  queue.commit(batch, { item0: 'keep' });
  const preview = describePreview(db);
  assert.equal(preview.total, 1);
  assert.deepEqual(preview.examples.map(e => [e.id, e.change]), [[6,'add'],[7,'remove']]);
  db.exec(`INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,analysis_state,
    digest,duplicate_of,decision) VALUES (1,'other','other','video',1,1,0,'ready','ready','same',6,'keep')`);
  assert.deepEqual(describePreview(db).examples.map(e => e.id), [7]);
  db.exec('UPDATE photos SET manual_private=1 WHERE id=7');
  assert.equal(describePreview(db).ready, false);
});

test('preview shows both directions, caps examples and counts all public matches', t => {
  const db = catalog(t);
  db.exec(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<20)
    INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,analysis_state,suggested)
    SELECT 1,'more'||n,'item','photo',1,1,0,'ready','ready',n=20 FROM nums`);
  change(db, { ...plan, limit: 150 });
  db.exec(`INSERT INTO rule_preview SELECT id,iif(id=27,'keep','review'),NULL FROM photos`);
  const preview = describePreview(db);
  assert.deepEqual([preview.matches.review,preview.matches.keep], [25,1]);
  assert.deepEqual([preview.added, preview.removed], [20,1]);
  assert.equal(preview.examples.length, 6);
  assert.ok(preview.examples.some(e => e.change === 'remove' && e.id === 27));
});

test('trial survives reopen, cannot apply a sample, expanding reuses work and includes arrivals', t => {
  const dir = mkdtempSync(join(tmpdir(), 'apm-trial-'));
  const file = join(dir, 'test.sqlite');
  const db = catalog(t, file);
  db.exec(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<160)
    INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,analysis_state,private,label)
    SELECT 1,'new'||n,'file',1,1,'video','ready','ready',0,'clip' FROM nums`);
  change(db, { ...plan, limit: 150 });
  const queue = preferenceQueue(db);
  const first = queue.next(false);
  queue.commit(first, { item0: 'default' });
  const next = openDatabase(file);
  t.after(() => next.close());
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const after = preferenceQueue(next);
  const status = ruleStatus(next);
  assert.equal(status.personalPreviewDone, 1);
  assert.equal(status.personalPreviewTotal, 150);
  const p = progressSnapshot({ ...status, running: true, secondsPersonal: 2 });
  assert.deepEqual([p.stage, p.done, p.left, p.seconds], ['preview', 1, 149, 298]);
  assert.equal(finish(after), 149);
  const sample = describePreview(db);
  assert.throws(() => apply(db, sample), { status: 409 });
  change(db, { ...sample, action: 'expand' });
  assert.throws(() => change(db, { ...sample, action: 'cancel' }), { status: 409 });
  assert.equal(finish(after), 17);
  const expanded = describePreview(db);
  db.exec("UPDATE photos SET modified=2 WHERE id=2");
  assert.throws(() => apply(db, expanded), { status: 409 });
  assert.equal(finish(after), 1);
  const complete = describePreview(db);
  assert.equal(complete.total, 167);
  assert.equal(apply(db, complete).pending, 0);
});

test('cancel, late writes, delayed retry, replacement and new-only coverage', t => {
  const db = catalog(t);
  const rule = savePrompt(db, plan.prompt, true, { action: 'new' });
  assert.equal(ruleStatus(db).personalSkipped, 7);
  const resumed = savePrompt(db, plan.prompt, true, { ...rule, action: 'resume' });
  const queue = preferenceQueue(db);
  queue.commit(queue.next(true), { item0: 'keep' });
  const active = queue.next(true);
  change(db, resumed);
  assert.equal(describePreview(db).done, 1);
  assert.equal(queue.commit(active, { item0: 'review' }), false);
  const replaced = queue.next(true);
  db.exec("UPDATE photos SET label='new' WHERE id=2");
  queue.commit(replaced, { item0: 'review' });
  assert.equal(describePreview(db).done, 1);
  const pending = queue.next(true);
  queue.defer(pending);
  assert.notEqual(queue.next(true).rows[0].id, pending.rows[0].id);
  change(db, { ...describePreview(db), action: 'cancel' });
  assert.equal(queue.commit(pending, { item0: 'review' }), false);
  assert.equal(queue.next(true).rows[0].id, 2);
  assert.equal(preferences(db).pending, 6);
  assert.equal(db.prepare('SELECT count(*) n FROM rule_preview').get().n, 0);
});

test('text previews ignore missing captions and react to new eligible files', t => {
  const db = catalog(t);
  db.exec('UPDATE photos SET label=NULL WHERE id=1');
  change(db, { ...plan, visual: false });
  assert.equal(finish(preferenceQueue(db)), 1);
  const preview = describePreview(db);
  assert.equal(preview.done, 6);
  db.exec("UPDATE photos SET label='returned' WHERE id=1");
  assert.throws(() => apply(db, preview), { status: 409 });
  assert.equal(finish(preferenceQueue(db)), 1);
  assert.equal(apply(db, describePreview(db)).pending, 0);
});

test('full text preview includes the loss of an old rule on files without captions', t => {
  const db = catalog(t);
  const rule = savePrompt(db, 'Save documents');
  db.exec("UPDATE photos SET personal='keep', label=NULL");
  change(db, { ...rule, visual: false });
  const preview = describePreview(db);
  assert.equal(preview.total, 0);
  assert.deepEqual(preview.examples.map(p => p.id), [2, 7]);
  apply(db, preview);
  assert.deepEqual(queued(db), [2, 7]);
});

test('an open, completed preview lets new arrivals use the current rule', t => {
  const db = catalog(t);
  const rule = savePrompt(db, 'Old rule');
  change(db, { ...rule, prompt: 'New rule', limit: 150 });
  const queue = preferenceQueue(db);
  for (let i = 0; i < 7; i++) queue.commit(queue.next(true), { item0: 'default' });
  const preview = describePreview(db);
  assert.ok(preview.ready);
  assert.equal(progressSnapshot(ruleStatus(db)).stage, 'personal');
  const active = queue.next(true);
  assert.equal(active.prompt, 'Old rule');
  queue.commit(active, { item0: 'keep' });
  assert.equal(preferences(db).pending, 6);
  assert.equal(describePreview(db).done, 7);
});

test('a failed caption batch yields to other files and retries individually', t => {
  const db = catalog(t);
  db.exec("UPDATE photos SET label=printf('%0400d',id)");
  savePrompt(db, 'x'.repeat(1400), false);
  const queue = preferenceQueue(db);
  const failed = queue.next(true);
  assert.equal(failed.rows.length, 5);
  queue.defer(failed);
  assert.equal(queue.delayedCount, 5);
  assert.equal(queue.next(true).rows[0].id, 6);
  const later = Date.now() + 61000;
  t.mock.method(Date, 'now', () => later);
  assert.equal(queue.next(true).rows.length, 1);
});

test('a completed trial avoids repeat inference only for files already in the active scope', t => {
  const db = catalog(t);
  const active = savePrompt(db, plan.prompt);
  change(db, { ...active, limit: 150 });
  const queue = preferenceQueue(db);
  for (let i = 0; i < 7; i++)
    queue.commit(queue.next(true), { item0: 'keep', reason: 'Evidence' });
  assert.equal(preferences(db).pending, 7);
  const batch = queue.next(true);
  assert.equal(batch.rows.length, 7);
  assert.equal(batch.cached.item0, 'keep');
  db.exec("UPDATE photos SET label='replaced' WHERE id>1");
  queue.commit(batch, batch.cached);
  assert.equal(db.prepare('SELECT personal_reason FROM photos WHERE id=1').get().personal_reason, 'Evidence');
  assert.equal(preferences(db).pending, 6);
  change(db, { ...describePreview(db), action: 'cancel' });
  assert.equal(queue.next(true).cached, undefined);
  const stopped = savePrompt(db, plan.prompt, true, { ...active, action: 'stop' });
  change(db, { ...stopped, limit: 150 });
  assert.equal(finish(queue), 6);
  assert.equal(ruleStatus(db).personalSkipped, 6);
});

test('unchanged rules retain answers outside the ready set when previewing and applying', t => {
  const db = catalog(t);
  const active = savePrompt(db, plan.prompt, false);
  db.exec(`UPDATE photos SET personal='keep';
    UPDATE photos SET analysis_state='retry' WHERE id=2;
    UPDATE photos SET label=NULL WHERE id=7;`);
  change(db, active);
  const preview = describePreview(db);
  assert.deepEqual([preview.ready, preview.added, preview.removed], [true, 0, 0]);
  apply(db, preview);
  assert.deepEqual(queued(db), []);
});

test('a single explicit medium limits both queues, while multi-part instructions stay intact', async t => {
  const { ruleMedia } = await import('../shared/rule-media.js');
  for (const text of ['Keep photos of the ocean', 'Проверяй фотографии зданий.',
    'Предлагай на удаление фото объявлений']) assert.equal(ruleMedia(text), 'photo');
  for (const text of ['Review videos from the road', 'Оставляй видео с концертов'])
    assert.equal(ruleMedia(text), 'video');
  for (const text of ['Keep photos and videos', 'Оставляй фото. Проверяй объявления',
    'Оставляй фото и видео природы', 'Review screenshots', 'Keep photos except receipts',
    'Do not keep videos', 'Предлагай на разбор фото с видео на экране'])
    assert.equal(ruleMedia(text), null);
  const db = catalog(t);
  db.exec("UPDATE photos SET kind='video' WHERE id IN (1,2)");
  const photos = savePrompt(db, 'Оставляй фотографии зданий.');
  assert.equal(photos.pending, 5);
  const queue = preferenceQueue(db);
  assert.equal(queue.next(true).rows[0].id, 3);
  change(db, { ...photos, prompt: 'Keep videos', limit: 150 });
  assert.equal(describePreview(db).total, 2);
  assert.equal(queue.next(true).rows[0].kind, 'video');
  const stale = queue.next(true);
  assert.equal(queue.commit({ ...stale, prompt: 'Keep everything' }, { item0: 'review' }), false);
  assert.equal(queue.commit({ ...stale, visual: false }, { item0: 'review' }), false);
});
