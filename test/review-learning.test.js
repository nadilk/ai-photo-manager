import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../server/db.js';
import { listPhotos } from '../server/catalog.js';
import { rebuildGroups } from '../server/groups.js';
import { migrateRecycled, reviewBatch } from '../server/review.js';
import { learningStatus, setLearning } from '../server/review-learning.js';
import { reviewReason } from '../shared/library.js';

const scores = { sharpness: 6, lighting: 5, composition: 6, moment: 7 };

function library(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('local')");
  const add = db.prepare(`INSERT INTO photos(source_id,path,name,kind,size,modified,category,private,
    media_state,analysis_state,taken,label,facts,score,suggested,digest)
    VALUES(1,?,'example',?,1,1,'screens',0,'ready','ready',?,?,?,6,?,?)`);
  let counter = 0;
  function insert({ kind = 'photo', label = 'Экран компьютера с таблицей', issues = ['framing'],
    values = scores, suggested = 0, day = counter + 1, purpose = 'record' } = {}) {
    const facts = JSON.stringify({ selection: { purpose }, scores: values, issues });
    const taken = '2026-01-' + String(day).padStart(2, '0');
    return add.run(String(++counter), kind, taken, label, facts, suggested, String(counter)).lastInsertRowid;
  }
  const read = (id) => db.prepare('SELECT * FROM photos WHERE id=?').get(id);
  const vote = (action, ...ids) => reviewBatch(db, { action, items: ids.map(read) }, 0);
  const recalc = () => rebuildGroups(db);
  return { db, insert, read, vote, recalc };
}

test('individual manual marks are reversible half votes, even outside the suggested list', async (t) => {
  const { db, insert, read, vote, recalc } = library(t);
  const target = insert();
  for (let i = 0; i < 9; i++) await vote('discard', insert());
  recalc();
  assert.equal(read(target).learned_review, null);
  const last = await vote('discard', insert());
  recalc();
  assert.equal(read(target).for_review, 1);
  assert.equal(read(target).score, 6);
  assert.equal(read(target).suggested, 0);
  assert.equal(learningStatus(db).marked, 10);
  const queue = listPhotos(db, { scope: 'review', reason: 'learned' });
  assert.equal(queue.count, 1);
  assert.equal(reviewReason(queue.items[0]), 'По вашим решениям');
  assert.equal(listPhotos(db, { scope: 'review', reason: 'quality' }).count, 0);
  await reviewBatch(db, { action: 'undo', undoId: last.undo.id }, 0);
  recalc();
  assert.equal(read(target).for_review, 0);
  db.exec("UPDATE photos SET present=0,decision=NULL,review_example='recycled' WHERE id=2");
  migrateRecycled(db);
  assert.equal(read(2), undefined);
  recalc();
  assert.equal(read(target).for_review, 1);
  const restored = insert();
  db.prepare("UPDATE photos SET digest='2' WHERE id=?").run(restored);
  assert.equal(db.prepare('SELECT count(*) n FROM recycled_examples').get().n, 0);
  recalc();
  assert.equal(read(target).for_review, 0);
});

test('all four measurements, issues, intent, subject and type constrain a recommendation', async (t) => {
  const { db, insert, read, vote, recalc } = library(t);
  const target = insert({ suggested: 1 });
  const protectedIds = [
    ...Object.keys(scores).map((k) => insert({ suggested: 1, values: { ...scores, [k]: scores[k] - 3 } })),
    insert({ suggested: 1, issues: ['exposure'] }), insert({ suggested: 1, purpose: 'memory' }),
    insert({ suggested: 1, label: 'Экран смартфона с таблицей' }),
    insert({ suggested: 1, kind: 'video' }),
  ];
  for (let i = 0; i < 5; i++) await vote('keep', insert({ suggested: 1 }));
  recalc();
  assert.equal(read(target).for_review, 0);
  assert.equal(read(target).suggested, 1);
  assert.equal(learningStatus(db).spared, 1);
  for (const id of protectedIds) assert.equal(read(id).for_review, 1);
  setLearning(db, false);
  assert.equal(read(target).for_review, 1);
  const disabled = insert();
  await vote('discard', disabled);
  assert.equal(read(disabled).review_example, null);
  setLearning(db, true);
  recalc();
  assert.equal(read(target).for_review, 0);
  db.exec("UPDATE photos SET personal='review' WHERE id=1");
  assert.equal(read(target).for_review, 1);
  assert.equal(read(target).learned_review, null);
});

test('independent shooting days only, excluding bursts, conflicts, copies, bulk and private', async (t) => {
  const { db, insert, read, vote, recalc } = library(t);
  const target = insert({ suggested: 1, kind: 'video' });
  const video = (day) => insert({ day, kind: 'video', suggested: 1 });
  for (let i = 2; i <= 6; i++) await vote('keep', video(i));
  await vote('discard', video(6));
  await vote('keep', video(2));
  await vote('keep', video(7), video(8));
  const duplicate = video(9);
  db.prepare('UPDATE photos SET duplicate_of=1 WHERE id=?').run(duplicate);
  await vote('keep', duplicate);
  const hidden = video(10);
  await vote('keep', hidden);
  db.prepare('UPDATE photos SET manual_private=1 WHERE id=?').run(hidden);
  const member = video(11);
  db.prepare('UPDATE photos SET series_id=3 WHERE id=?').run(member);
  await vote('keep', member);
  recalc();
  assert.equal(read(target).for_review, 1);
  await vote('keep', video(12));
  recalc();
  assert.equal(read(target).for_review, 0);
  db.exec('UPDATE photos SET modified=2 WHERE id=3');
  recalc();
  assert.equal(read(target).for_review, 1);
});

test('a similar caption cannot outweigh a different visual subject or protect a damaged file', async (t) => {
  const { db, insert, read, vote, recalc } = library(t);
  const add = (v) => {
    const id = insert({ suggested: 1, issues: [] });
    db.prepare('INSERT INTO vision(photo,embedding) VALUES(?,?)').run(id, new Float32Array(v));
    return id;
  };
  const target = add([1, 0]), different = add([0, 1]);
  for (let i = 0; i < 5; i++) await vote('keep', add([1, 0]));
  recalc();
  assert.equal(read(target).for_review, 0);
  assert.equal(read(different).for_review, 1);
  db.exec('UPDATE photos SET truncated=1 WHERE id=1');
  recalc();
  assert.equal(read(target).for_review, 1);
});
