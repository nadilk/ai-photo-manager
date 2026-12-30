import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../server/db.js';
import { newExamples, sampleRows } from '../quality/sample.js';

const digest = n => n.toString(16).padStart(64, '0');
function fixture(t, count, file = ':memory:') {
  const db = openDatabase(file);
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('synthetic')");
  const add = db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,
    media_state,analysis_state,digest,private,label)
    VALUES(1,?,'hidden name',1,1,'photo','ready','ready',?,0,'hidden label')`);
  for (let id = 1; id <= count; id++) add.run(String(id), digest(id));
  return db;
}

test('blind samples exclude human and training labels but never filter by the inferred vote', t => {
  const db = fixture(t, 12);
  db.exec(`UPDATE photos SET decision='keep' WHERE id=1;
    UPDATE photos SET decision='discard' WHERE id=2;
    UPDATE photos SET manual_private=0 WHERE id=3;
    UPDATE photos SET manual_category='food' WHERE id=4;
    UPDATE photos SET favourite=1 WHERE id=5;
    UPDATE photos SET series_excluded=1 WHERE id=6;
    UPDATE photos SET review_example='keep' WHERE id=7;
    UPDATE photos SET facts='{"portrait":{"source":"feedback"}}' WHERE id=8;
    INSERT INTO recycled_examples SELECT digest,1,'test','{}','2026-10-01',NULL,NULL FROM photos WHERE id=9;
    UPDATE photos SET learned_review=1 WHERE id=10;
    UPDATE photos SET personal='keep' WHERE id=11;
    UPDATE photos SET kind='video',suggested=1 WHERE id=12`);
  assert.deepEqual(newExamples(sampleRows(db), new Set()), [
    { id: 12, kind: 'video' }, { id: 10, kind: 'photo' }, { id: 11, kind: 'photo' },
  ]);
});

test('unready references and edits to another copy protect all connected bursts', t => {
  const db = fixture(t, 12);
  db.exec(`UPDATE photos SET series_id=1 WHERE id IN (1,2);
    UPDATE photos SET analysis_state='retry' WHERE id=2;
    UPDATE photos SET series_id=2 WHERE id IN (3,4);
    UPDATE photos SET series_id=3 WHERE id IN (5,6);
    UPDATE photos SET digest=(SELECT digest FROM photos WHERE id=4),duplicate_of=4 WHERE id=5;
    UPDATE photos SET digest=(SELECT digest FROM photos WHERE id=6),duplicate_of=6,
      present=0,decision='keep' WHERE id=7;
    UPDATE photos SET private=1,digest=(SELECT digest FROM photos WHERE id=8) WHERE id=9;
    UPDATE photos SET series_id=4 WHERE id IN (10,11);
    UPDATE photos SET digest=(SELECT digest FROM photos WHERE id=11),duplicate_of=11 WHERE id=12`);
  const seen = new Set([digest(2)]);
  assert.deepEqual(newExamples(sampleRows(db), seen), [{ id: 10, kind: 'photo' }]);
  assert.deepEqual([...seen], [digest(2)]);
});

test('CLI keeps the digest checkpoint and reveals only IDs and media kinds', t => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-sample-'));
  const db = fixture(t, 5, join(dir, 'fototeka.sqlite'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  db.exec(`UPDATE photos SET private=1 WHERE id=3;
    UPDATE photos SET analysis_state='pending' WHERE id=4`);
  const checkpoint = join(dir, 'sample-checkpoint.json');
  writeFileSync(checkpoint, JSON.stringify([digest(1)]));
  writeFileSync(join(dir, 'reference.json'), JSON.stringify({ cases: [{ digest: digest(2) }] }));
  const run = (...args) => execFileSync(process.execPath, [
    fileURLToPath(new URL('../quality/sample.js', import.meta.url)), ...args,
  ], { windowsHide: true, encoding: 'utf8',
    env: { ...process.env, PHOTO_DATA_DIR: dir, PHOTO_QUALITY_DIR: dir } });
  assert.deepEqual(JSON.parse(run()), [{ id: 5, kind: 'photo' }]);
  assert.deepEqual(JSON.parse(readFileSync(checkpoint)), [digest(1)]);
  run('--checkpoint');
  assert.deepEqual(JSON.parse(readFileSync(checkpoint)), [digest(1), digest(2), digest(5)]);
  assert.deepEqual(JSON.parse(run()), []);
});
