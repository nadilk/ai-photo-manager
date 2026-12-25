import { test } from 'node:test';
import assert from 'node:assert/strict';
import { objectReview } from '../server/object-review.js';
import { openDatabase } from '../server/db.js';
import { rebuildGroups } from '../server/groups.js';
import { details, listPhotos } from '../server/catalog.js';
import { reviewReason } from '../shared/library.js';

function shot(id, overrides = {}) {
  const { purpose = 'memory', issues = ['framing'], composition = 6, ...fields } = overrides;
  return {
    id, source_id: 1, taken_ms: id * 10000, visible: 0, kind: 'photo',
    category: 'tech', analysis_state: 'ready', label: 'Панель управления стиральной машины',
    facts: JSON.stringify({
      scores: { sharpness: 9, lighting: 8, moment: 7, composition }, issues,
      pose: 'not_posed', selection: { purpose },
    }),
    ...fields,
  };
}

test('different views count across photos and short clips without requiring a specific product', () => {
  const rows = [
    shot(1), shot(2, { kind: 'video', duration: 12 }),
    shot(3, { label: 'Дисплей на панели управления стиральной машины' }),
  ];
  assert.deepEqual([...objectReview(rows).keys()].sort(), [1, 2, 3]);
  assert.equal(objectReview(rows.slice(1)).size, 0);
  const wide = shot(1, { label: 'A vacuum cleaner', embedding: [1, 0] });
  const close = shot(2, { label: 'Dust filter', embedding: [0.92, 0.39] });
  const side = shot(3, { label: 'Brush head', embedding: [0.95, 0.31] });
  assert.equal(objectReview([wide, close, side]).size, 3);
  assert.equal(objectReview([wide, close, { ...side, embedding: [0, 1] }]).size, 0);
});

test('similar surroundings, isolated shots, copies and personal scenes do not supply evidence', () => {
  const a = shot(1), b = shot(2, { digest: 'same' });
  for (const exclusion of [
    { hasFace: 1 }, { visible: 1 }, { visible: -1 }, { source_id: 2 },
    { topics: ['animals'] }, { topics: ['travel'] }, { manual_category: 'portraits' },
    { digest: 'same' }, { duplicate_of: 1 }, { kind: 'video', duration: 120 },
    { taken_ms: 7200000 }, { label: 'Ребёнок у панели управления стиральной машины' },
    { label: 'Панель управления стиральной машины в музее' },
    { label: 'Панель управления стиральной машины в подарок' },
  ]) assert.equal(objectReview([a, b, shot(3, exclusion)]).size, 0, JSON.stringify(exclusion));
  assert.equal(objectReview([a, b, shot(3)].map((p, i) => ({
    ...p, lat: 40 + i, lon: 60,
  }))).size, 0);
  assert.equal(objectReview(['Printer', 'Speaker', 'Camera'].map((word, i) =>
    shot(i, { label: word + ' sitting on a white wooden table' }))).size, 0);
  assert.equal(objectReview([1, 2, 3].map(i => shot(i, { issues: [], composition: 9 }))).size, 0);
});

test('physical markings and damage differ from paperwork, private shots and intentional details', () => {
  const labels = ['Серийный номер на корпусе', 'Model number on the back of a router'];
  for (const label of labels) {
    const record = shot(1, { label, purpose: 'record', composition: 9, issues: [] });
    assert.equal(objectReview([record]).get(1), 'marking');
    for (const category of ['documents', 'screens', 'portraits', 'travel'])
      assert.equal(objectReview([{ ...record, category }]).size, 0);
    assert.equal(objectReview([{ ...record, visible: 1 }]).size, 0);
  }
  assert.equal(objectReview([shot(1, { category: 'everyday', label: 'Трещина на дверце шкафа' })]).get(1), 'condition');
  assert.equal(objectReview([shot(1, { label: 'Broken dial on a coffee maker' })]).get(1), 'condition');
  assert.equal(objectReview([shot(1, { label: 'Gift with a product label' })]).size, 0);
  assert.equal(objectReview([shot(1, { label: 'Receipt with serial number' })]).size, 0);
});

test('catalog re-evaluates existing media, respects overrides and restores priority when evidence disappears', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('local')");
  const insert = db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,private,category,
    media_state,analysis_state,taken_ms,label,facts,score)
    VALUES(1,?,'file',10,1,'photo',0,'tech','ready','ready',?,?,?,8.2)`);
  for (const p of [shot(1), shot(2), shot(3)]) insert.run(String(p.id), p.taken_ms, p.label, p.facts);
  const queue = () => listPhotos(db, { scope: 'review', reason: 'utility' });
  assert.equal(queue().count, 0);
  rebuildGroups(db);
  assert.equal(queue().count, 3);
  assert.equal(reviewReason(queue().items[0]), 'Несколько кадров одного предмета');
  assert.equal(details(db, 1).visualScore, 8.2);
  assert.equal(details(db, 1).score, 3.5);
  assert.equal(details(db, 1).purpose, 'memory');
  for (const edit of ["decision='keep'", 'favourite=1', "personal='keep'", 'learned_review=0']) {
    db.exec('UPDATE photos SET ' + edit + ' WHERE id=1');
    assert.equal(queue().count, 2);
    assert.equal(details(db, 1).score, 8.2);
    db.exec('UPDATE photos SET decision=NULL,favourite=0,personal=NULL,learned_review=NULL WHERE id=1');
  }
  db.exec('UPDATE photos SET manual_private=1 WHERE id=3');
  assert.equal(details(db, 3).utilityReason, null);
  rebuildGroups(db);
  assert.equal(queue().count, 0);
  assert.equal(details(db, 1).score, 8.2);
  assert.equal(details(db, 1).utilityReason, null);
});
