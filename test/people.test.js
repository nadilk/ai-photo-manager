import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db.js';
import { collections } from '../server/catalog.js';
import { editPerson, previewMerge } from '../server/people.js';
import { readGroups, consolidate, match } from '../server/face-groups.js';
import { notificationCenter } from '../server/notifications.js';

function catalog(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO sources(path) VALUES('test');
    INSERT INTO people(id) VALUES(1),(2),(3);
    INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state)
    SELECT 1,key,key,'photo',1,1,0,'ready' FROM json_each('[1,2,3,4,5,6]');`);
  const add = db.prepare('INSERT INTO faces(photo,person,quality,vector) VALUES(?,?,1,?)');
  for (const [n, angle] of [0, 0.8, 0.1, 0.9, 2.9, 3.7].entries()) {
    const vector = new Float32Array([Math.cos(angle), Math.sin(angle)]);
    add.run(n + 1, Math.floor(n / 2) + 1, Buffer.from(vector.buffer));
  }
  return db;
}

test('group consolidation is reversible, stable after undo and excludes co-appearances', (t) => {
  const db = catalog(t);
  assert.equal(consolidate(db, readGroups(db)), 1);
  const combined = collections(db, 'person').find((p) => p.lastMerge);
  assert.equal(combined.count, 4);
  editPerson(db, combined.key, { undo: combined.lastMerge });
  assert.equal(consolidate(db, readGroups(db)), 0);
  assert.equal(collections(db, 'person').length, 3);
  assert.throws(() => editPerson(db, combined.key, { undo: combined.lastMerge }));
  db.exec('DELETE FROM people_locked; UPDATE faces SET photo=1 WHERE photo=3');
  assert.equal(consolidate(db, readGroups(db)), 0);
  const faces = () => db.prepare('SELECT * FROM faces ORDER BY id').all();
  const original = faces();
  editPerson(db, 1, { merge: [3, 2], name: 'Аня' });
  const [album] = collections(db, 'person');
  assert.equal(album.count, 5);
  assert.equal(album.title, 'Аня');
  assert.equal(faces().length, original.length);
  editPerson(db, 1, { undo: album.lastMerge });
  assert.deepEqual(faces(), original);
  assert.equal(collections(db, 'person').length, 3);
});

test('shared photos use independent examples, allow overrides and restore target faces on undo', (t) => {
  const db = catalog(t);
  db.exec(
    'UPDATE faces SET photo=1 WHERE photo=3; UPDATE faces SET quality=2 WHERE photo IN (2,4)',
  );
  const [group] = previewMerge(db, [1, 2]);
  assert.deepEqual(group, { photo: 1, faces: [1, 3], keep: 3 });
  const current = () => db.prepare('SELECT id FROM faces WHERE photo=1 AND person=1').get().id;
  for (const [keep, expected] of [
    [undefined, 3],
    [{ 1: 1 }, 1],
    [{ 1: 5 }, 3],
  ]) {
    editPerson(db, 1, { merge: [2], keep });
    assert.equal(current(), expected);
    editPerson(db, 1, { undo: collections(db, 'person').find((p) => p.key === 1).lastMerge });
    assert.equal(current(), 1);
    assert.equal(db.prepare('SELECT person FROM faces WHERE id=3').get().person, 2);
  }
});

test('manual merge resolves private overlaps without revealing them or accepting hidden overrides', (t) => {
  const db = catalog(t);
  db.exec(`UPDATE people SET name='A'; UPDATE photos SET private=1 WHERE id=1;
    UPDATE faces SET photo=1 WHERE photo=3`);
  assert.deepEqual(previewMerge(db, [1, 2]), []);
  assert.throws(() => previewMerge(db, [1, 1]));
  editPerson(db, 1, { merge: [2], keep: { 1: 1 } });
  assert.equal(db.prepare('SELECT id FROM faces WHERE photo=1 AND person=1').get().id, 3);
  assert.equal(db.prepare('SELECT private FROM photos WHERE id=1').get().private, 1);
});

test('manual multi-merge restores names and exclusions; hiding preserves membership', (t) => {
  const db = catalog(t);
  editPerson(db, 1, { name: 'Анна' });
  editPerson(db, 2, { hidden: true });
  assert.equal(consolidate(db, readGroups(db)), 0);
  assert.equal(collections(db, 'person').length, 2);
  assert.equal(collections(db, 'person', true)[0].key, 2);
  assert.throws(() => editPerson(db, 1, { merge: [2] }));
  editPerson(db, 2, { hidden: false });
  editPerson(db, 1, { merge: [2, 3], name: 'Аня' });
  const [combined] = collections(db, 'person');
  assert.equal(combined.count, 6);
  assert.equal(combined.title, 'Аня');
  editPerson(db, 1, { exclude: 5 });
  editPerson(db, 1, { undo: combined.lastMerge });
  assert.equal(db.prepare('SELECT person FROM faces WHERE photo=5').get().person, null);
  assert.equal(collections(db, 'person')[0].title, 'Анна');
  assert.equal(db.prepare('SELECT count(*) AS n FROM photos').get().n, 6);
});

test('private, discarded and duplicate faces do not support automatic merges', (t) => {
  const db = catalog(t);
  db.exec(
    "UPDATE photos SET private=1 WHERE id=1; UPDATE photos SET decision='discard' WHERE id=3; UPDATE photos SET duplicate_of=1 WHERE id=5",
  );
  const groups = readGroups(db);
  assert.deepEqual(
    [...groups.values()].map((g) => g.count),
    [1, 1, 1],
  );
  assert.equal(consolidate(db, groups), 0);
  assert.equal(match(groups, groups.get(1).center, new Set([1, 2, 3])), null);
});

test('notification acknowledgements persist across restart and reset after recovery', (t) => {
  const db = catalog(t);
  const stats = {
    sources: [],
    selectedModel: 'qwen3.5:9b',
    modelChecked: true,
    modelProblem: 'missing',
    errors: 1,
  };
  let center = notificationCenter(db);
  const [alert, files] = center.active(stats);
  center.mark([alert.id], 'read');
  center.mark([alert.id], 'delivered');
  center = notificationCenter(db);
  center.active({ ...stats, modelProblem: null, modelChecked: false });
  assert.equal(center.active(stats)[0].read, true);
  assert.equal(center.active(stats)[0].delivered, true);
  assert.equal(center.active({ ...stats, errors: 25 })[1].id, files.id);
  assert.equal(center.active({ ...stats, modelProblem: null }).length, 1);
  assert.notEqual(center.active(stats)[0].id, alert.id);
});

test('media notifications avoid exposing command lines and explain broken MP4 containers', async () => {
  const { mediaMessage } = await import('../server/notifications.js');
  const error = {
    message: 'Command failed: ffmpeg.exe -i private.mp4',
    stderr: 'moov atom not found',
  };
  assert.match(mediaMessage(error, 'video'), /исходной копии/);
  assert.doesNotMatch(mediaMessage(error.message, 'video'), /private|ffmpeg/i);
});
