import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, setSetting, transaction } from '../server/db.js';
import { rebuildGroups } from '../server/groups.js';
import { statusReader } from '../server/status.js';
import { progressSnapshot } from '../shared/progress.js';

test('status follows local edits, worker commits and restart, without caching rolled back changes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'apm-status-'));
  const path = join(dir, 'catalog.sqlite');
  let db = openDatabase(path);
  const worker = openDatabase(path);
  t.after(() => { db.close(); worker.close(); rmSync(dir, { recursive: true, force: true }); });
  const read = statusReader(db);
  const empty = read();
  assert.strictEqual(read(), empty);
  worker.exec(`INSERT INTO sources(path) VALUES('test');
    INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,analysis_state,
      category,score,label,facts,suggested,taken)
    VALUES(1,'x','x','photo',1,1,0,'ready','ready','everyday',7,'test',
      '{"selection":{"purpose":"memory"}}',1,'2025-01-02')`);
  const active = read();
  assert.deepEqual([active.review, active.analyzed, active.sources[0].count, active.years], [1, 1, 1, ['2025']]);
  assert.equal(active.breakdown[0].n, active.review);
  assert.strictEqual(read(), active);
  db.exec('UPDATE photos SET favourite=1');
  assert.equal(read().review, 0);
  assert.throws(() => transaction(db, () => {
    setSetting(db, 'paused', '1');
    assert.equal(read().paused, true);
    throw new Error('Rollback');
  }), /Rollback/);
  assert.equal(read().paused, false);
  worker.exec('UPDATE photos SET manual_private=1');
  assert.deepEqual(read().years, []);
  assert.equal(read().private, 1);
  assert.equal(read().recommendationsAt, null);
  rebuildGroups(worker);
  const stamp = read().recommendationsAt;
  assert.ok(stamp > 0);
  db.close();
  db = openDatabase(path);
  const reopened = statusReader(db)();
  assert.equal(reopened.recommendationsAt, stamp);
  assert.equal(reopened.favourites, 0);
  assert.equal(reopened.review, 0);
});

test('deferred clips expire individually without writes, even with an overdue retry', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO sources(path) VALUES('test');
    INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,analysis_state,category,label,facts)
    SELECT 1,value,'clip','video',1,1,0,'ready','ready','tech','clip','{"selection":{"purpose":"memory"}}'
      FROM json_each('[1,2,3]');
    INSERT INTO video_origin(photo,retry_at) VALUES(1,90),(2,110),(3,130)`);
  const read = statusReader(db);
  function counts(now) {
    const s = read(now);
    return [s.originPending, s.originDeferred, s.originRetryAt];
  }
  assert.deepEqual(counts(100), [1, 2, 110]);
  assert.deepEqual(counts(110), [2, 1, 130]);
  assert.deepEqual(counts(130), [3, 0, null]);
  assert.deepEqual(counts(100), [1, 2, 110]);
});

test('selection refresh never impersonates inference or a completed queue', () => {
  const stats = { total: 5, analyzed: 5, updatingSelection: true };
  const p = progressSnapshot(stats);
  assert.deepEqual([p.stage, p.total, p.percent], ['selection', 0, 0]);
  assert.equal(progressSnapshot({ ...stats, language: 'en' }).label, 'Updating suggestions');
  assert.equal(progressSnapshot({ ...stats, analyzed: 4, running: true }).stage, 'analysis');
  assert.equal(progressSnapshot({ ...stats, originPending: 1, originTotal: 1 }).stage, 'videos');
  assert.equal(progressSnapshot({ ...stats, personalizing: true, personalPending: 0 }).stage, 'selection');
  assert.equal(progressSnapshot({ ...stats, updatingSelection: false, selectionFailed: true }).stage, 'selectionFailed');
  assert.equal(progressSnapshot({ updatingSelection: true }).stage, 'empty');
  assert.equal(progressSnapshot({ ...stats, updatingSelection: false, personalSkipped: 4 }).stage, 'done');
});
