import test from 'node:test';
import assert from 'node:assert/strict';
import { getSetting, openDatabase, setSetting } from '../server/db.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { rebuildGroups } from '../server/groups.js';
import { listPhotos } from '../server/catalog.js';
import { modelResult } from '../server/model.js';
import { objectReview } from '../server/object-review.js';
import { refineTopics } from '../server/topic-review.js';
import { applySelection } from '../server/selection.js';
import { reviewAssessment } from '../server/review-policy.js';

const now = Date.UTC(2025, 6, 15);
const day = 86_400_000;
function reason(label, age = 120) {
  return objectReview([{
    id: 1, kind: 'photo', visible: 0, category: 'tech', analysis_state: 'ready',
    taken_ms: age === null ? null : now - age * day, label,
    facts: JSON.stringify({ selection: { purpose: 'memory' } }),
  }], now).get(1);
}

test('a secondary identifier cannot bypass readout protection, but independent damage still counts', () => {
  for (const label of [
    'Водомер показывает 77 м³, на корпусе виден серийный номер',
    'Water meter reading 142 m³ with a barcode',
  ]) {
    for (const age of [null, 1, 89, 90, 150]) assert.equal(reason(label, age), undefined, label);
    assert.equal(reason(label + ', cracked glass'), 'condition');
  }
  assert.equal(reason('На корпусе водомера серийный номер'), 'marking');
  assert.equal(reason('Water meter reading 142 m³', 90), 'readout');
});

test('a caption must assert the specific evidence used for the recommendation', () => {
  for (const label of [
    'Корпус без видимых повреждений', 'Нет трещин и вмятин', 'Неповреждённый дисплей',
    'Маркировка отсутствует', 'Устройство без серийного номера', 'Номер модели не виден',
    'No visible barcode', 'A case without a dent', 'The lid is not broken',
    'Serial number is not readable', 'No barcode or model number',
    'Трещин и вмятин не видно', 'Маркировки и серийного номера нет',
    'На корпусе нет ни трещин, ни вмятин', 'Без маркировки и повреждений',
    'No barcode or dent', 'Neither a dent nor a barcode',
    'Missing serial number', 'Не обнаружено видимых повреждений',
    'Трещин, вмятин и повреждений нет', 'No barcode, dent or serial number',
    'Без трещин, вмятин, царапин и повреждений',
  ]) assert.equal(reason(label), undefined, label);
  for (const label of [
    'Номер модели не виден, на крышке трещина', 'Без трещин, но с вмятиной',
    'The dial is not damaged, but the handle is broken', 'Broken speaker without a barcode',
    'Маркировки и серийного номера нет, но видна вмятина', 'No barcode or dent but a broken handle',
    'На корпусе видна трещина, и маркировки нет', 'No barcode and a broken screen',
    'На корпусе есть трещина и серийный номер не виден',
  ]) assert.equal(reason(label), 'condition', label);
  for (const label of [
    'Штрихкод на коробке без повреждений', 'No barcode, but a serial number on the side',
    'Видна маркировка, и повреждений нет',
  ]) assert.equal(reason(label), 'marking', label);
});

const observation = { attire: 'ordinary', setting: 'other', purpose: 'memory' };
function sample(caption) {
  return { kind: 'photo', ...modelResult({
    caption, category: 'tech', extraTopics: [], event: '', portrait: 'not_posed',
    privacy: 'public', issues: ['framing'],
    scores: { sharpness: 8, lighting: 7, composition: 5, moment: 7 },
  }, 'photo') };
}

test('personal measurements remain records across selection and age checks', () => {
  const inspect = { ...observation, purpose: 'inspection' };
  for (const label of [
    'На дисплее глюкометра 5,6 ммоль/л', 'Пульсоксиметр показывает 98%',
    'Body temperature 36.7 °C', 'Resting heart rate 65 bpm',
    'Blood pressure monitor reading 116/74', 'Напольные весы показывают 68 кг',
  ]) {
    const base = sample(label);
    const result = applySelection(base, inspect, 'local');
    const revised = reviewAssessment(base, { ...base, ...result });
    assert.equal(revised.suggested, base.suggested, label);
    assert.equal(revised.score, base.score, label);
    const facts = JSON.parse(revised.facts);
    assert.equal(facts.selection.purpose, 'record', label);
    assert.equal(facts.selection.observedPurpose, 'inspection');
    const photo = { ...base, ...revised, id: 1, visible: 0, analysis_state: 'ready', taken_ms: now - 365 * day };
    assert.equal(objectReview([photo], now).size, 0);
  }
  for (const label of [
    'Глюкометр с серийным номером 54321', 'Тонометр показывает ошибку 7',
    'Bathroom scale, maximum capacity 150 kg', 'Broken pulse oximeter',
    'Глюкометр со шкалой 1/3', 'Тонометр с уценкой 15%', 'Blood pressure monitor with no visible readings',
  ]) {
    const base = sample(label);
    const result = applySelection(base, inspect, 'local');
    assert.equal(reviewAssessment(base, { ...base, ...result }).suggested, 1, label);
  }
});

test('grouping respects an independent visual decision about the main subject', async t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('test')");
  const insert = db.prepare("INSERT INTO photos(source_id,path,name,size,modified,kind,private,category," +
    "media_state,analysis_state,label,facts,score,suggested) VALUES(1,?,'test',1,1,'photo',0,'tech'," +
    "'ready','ready',?,?,?,?)");
  for (const [path, label, answer] of [
    ['1', 'Кофеварка с маркировкой на корпусе', 'memory'],
    ['2', 'Coffee machine with a product label', 'detail'],
    ['3', 'Broken kettle with a product label', 'memory'],
  ]) {
    const base = await refineTopics(sample(label), topic => {
      assert.equal(topic, 'productDetail');
      return answer;
    });
    assert.equal(JSON.parse(base.facts).topicChecks.productDetail, answer);
    const selected = applySelection(base, observation, 'local');
    const result = reviewAssessment(base, { ...base, ...selected });
    insert.run(path, label, result.facts, result.score, result.suggested);
  }
  rebuildGroups(db);
  rebuildGroups(db);
  assert.deepEqual(listPhotos(db, { scope: 'review' }).items.map(p => p.id).sort(), [2, 3]);
  const rows = db.prepare('SELECT album_score,score,utility_reason FROM photos ORDER BY id').all();
  assert.equal(rows[0].album_score, rows[0].score);
  assert.ok(rows[0].album_score > 3.5);
  assert.equal(rows[1].album_score, 3.5);
  assert.equal(rows[2].utility_reason, 'condition');
});

test('negated damage cannot block a keepsake correction, explicit damage still can', () => {
  for (const [label, expected] of [['Скульптура без трещин', 0], ['Скульптура с трещиной', 1]]) {
    const base = sample(label);
    const result = applySelection(base, { ...observation, purpose: 'inspection' }, 'local');
    const revised = reviewAssessment(base, { ...base, ...result });
    assert.equal(revised.suggested, expected);
    assert.equal(JSON.parse(revised.facts).selection.observedPurpose, 'inspection');
  }
});

test('replaying earlier inspections preserves decisions and privacy without scheduling inference', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '40');
  db.exec("INSERT INTO sources(path) VALUES('synthetic')");
  const base = sample('A sculpture without a barcode');
  const result = applySelection(base, { ...observation, purpose: 'inspection' }, 'local');
  assert.equal(result.suggested, 1);
  const insert = db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,private,category,
    media_state,analysis_state,label,facts,score,suggested,decision,favourite,manual_private,personal)
    VALUES (1,?,'item',1,1,'photo',0,'tech','ready','ready',?,?,?,1,?,?,?,?)`);
  for (const [i, flags] of [
    [null,0,null,null], ['keep',0,null,null], ['discard',0,null,null], [null,1,null,null],
    [null,0,1,null], [null,0,null,'review'],
  ].entries()) insert.run(String(i),base.label,result.facts,result.score,...flags);
  const edits = () => db.prepare('SELECT decision,favourite,manual_private,personal,edit_revision FROM photos ORDER BY id').all();
  const saved = edits();
  upgradeObservations(db);
  rebuildGroups(db);
  assert.equal(getSetting(db, 'catalogRules'), '42');
  assert.deepEqual(edits(), saved);
  assert.equal(db.prepare("SELECT count(*) n FROM photos WHERE analysis_state!='ready'").get().n, 0);
  assert.equal(db.prepare('SELECT facts FROM photos WHERE manual_private=1').get().facts, result.facts);
  assert.deepEqual(listPhotos(db, { scope: 'review' }).items.map(p => p.id), [6]);
  const before = db.prepare('SELECT total_changes() n').get().n;
  upgradeObservations(db);
  assert.equal(db.prepare('SELECT total_changes() n').get().n, before);
});
