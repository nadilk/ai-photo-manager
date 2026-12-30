import assert from 'node:assert/strict';
import test from 'node:test';
import { getSetting, openDatabase, setSetting } from '../server/db.js';
import { listPhotos } from '../server/catalog.js';
import { rebuildGroups } from '../server/groups.js';
import { modelResult } from '../server/model.js';
import { objectReview } from '../server/object-review.js';
import { readoutGraceDays } from '../server/readout-review.js';
import { privateRevision } from '../server/review.js';
import { reviewAssessment } from '../server/review-policy.js';
import { applySelection } from '../server/selection.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { eligibleVideo } from '../server/video-origin.js';

const now = Date.UTC(2026, 0, 20);
const cutoff = now - readoutGraceDays * 86400000;
const measured = 'Pulse oximeter displaying oxygen saturation';
const ordinary = 'A gas meter shows 17 cubic meters';
const tag = 'A sticker with a model number on the machine casing';

function observation(kind, caption, purpose = 'inspection', options = {}) {
  const base = modelResult({ caption, category: purpose === 'record' ? 'documents' : 'tech',
    extraTopics: purpose === 'record' ? ['tech'] : [], event: '', portrait: 'not_posed',
    issues: [], privacy: 'public', scores: { sharpness: 9, lighting: 7, composition: 7, moment: 6 } }, kind);
  const row = { id: 1, kind, visible: 0, analysis_state: 'ready', duration: kind === 'video' ? 8 : null,
    taken_ms: cutoff, ...base };
  Object.assign(row, applySelection(row, { attire: 'ordinary', setting: 'other', purpose }, 'fixture'));
  const facts = { ...JSON.parse(row.facts), ...(kind === 'video' && {sampleTimes: [0, 4, 7.5]}), ...options };
  return { ...row, facts: JSON.stringify(facts) };
}
const revise = row => reviewAssessment(row, row);
const reason = row => objectReview([row], now).get(row.id);

for (const kind of ['photo', 'video']) {
  test(kind + ' honors positive personal results, even when digits were not transcribed', () => {
    for (const label of [measured, 'Тонометр отображает артериальное давление',
      'Body weight 72 kg', 'Пульс в покое 60 уд/мин', 'Body temperature 37.2 °C']) {
      const row = revise(observation(kind, label));
      assert.equal(row.suggested, 0, label);
      assert.equal(reason(row), undefined, label);
      const { selection } = JSON.parse(row.facts);
      assert.equal(selection.purpose, 'record');
      assert.equal(selection.observedPurpose, 'inspection');
      assert.equal(row.score, selection.original.score);
      assert.equal(revise(row), row);
      if (kind === 'video') assert.equal(eligibleVideo(label, row.category, row.facts), 0);
    }
    for (const label of ['Тонометр не показывает артериальное давление', 'An empty pulse oximeter',
      'Glucometer shows error 8', 'Ремонт глюкометра', 'The scale shows a battery level',
      'Пульсоксиметр показывает уровень заряда', 'Тонометр с серийным номером показывает 12',
      'Broken blood pressure monitor reading 115/80', 'Body weight scale rated 180 kg']) {
      assert.equal(revise(observation(kind, label)).suggested, 1, label);
    }
    for (const topicChecks of [{ scale: 'other' }, { mobile: 'mobile' }, { article: 'article' }])
      assert.equal(revise(observation(kind, measured, 'inspection', { topicChecks })).suggested, 1);
  });

  test(kind + ' ordinary measurements wait for reliable age, protected records do not expire', () => {
    const row = revise(observation(kind, ordinary));
    assert.equal(row.suggested, 0);
    assert.equal(reason(row), 'readout');
    for (const taken_ms of [null, cutoff + 1, now, now + 1000, 0])
      assert.equal(reason({ ...row, taken_ms }), undefined);
    for (const changes of [{ manual_category: 'tech' }, { hasFace: 1 }, { topics: ['documents'] },
      { label: ordinary + ' on an invoice' }, { label: ordinary + ' with a barcode' }])
      assert.equal(reason({ ...row, ...changes }), undefined);
  });

  test(kind + ' requires independent evidence before suggesting a physical identifier for review', () => {
    const row = observation(kind, tag, 'record');
    assert.equal(reason(row), 'marking');
    for (const label of ['Blood pressure monitor reading 124/80 with a barcode',
      'Medical report with a serial number', 'Название модели и штрихкод на гарантийном талоне'])
      assert.equal(reason(observation(kind, label, 'memory')), undefined, label);
    for (const label of ['A sticker on the machine', 'Barcode on a contract', 'A device serial number',
      'A label without a barcode on the device', 'A product label on the panel', 'A nameplate on the casing',
      tag + ' and a warranty card', tag + ' in a museum', 'Invoice with ' + tag,
      'Этикетка на корпусе без серийного номера', 'Паспорт и наклейка со штрихкодом на корпусе'])
      assert.equal(reason({ ...row, label }), undefined, label);
    for (const flags of [{ manual_category: 'documents' }, { visible: 1 }, { hasFace: 1 },
      { taken_ms: null }, { taken_ms: cutoff + 1 }, { duplicate_of: 1 }, { truncated: 1 },
      { topics: ['travel'] }]) assert.equal(reason({ ...row, ...flags }), undefined);
    for (const facts of [{ event: 'Wedding' }, { observedTopics: ['documents'] }, { pose: 'clear' },
      { topicChecks: { productDetail: 'memory' } }, { topicChecks: { textCard: 'card' } }])
      assert.equal(reason(observation(kind, tag, 'record', facts)), undefined);
  });
}

test('partial, long and technically flawed clips preserve independent evidence', () => {
  for (const sampleTimes of [[], [0, 1], [4, 7], [0, 8, 7], null]) {
    assert.equal(reason(observation('video', tag, 'record', { sampleTimes })), undefined);
    assert.equal(revise(observation('video', measured, 'inspection', { sampleTimes })).suggested, 1);
  }
  const long = { ...observation('video', ordinary, 'inspection', { sampleTimes: [1, 20, 59] }), duration: 60 };
  assert.equal(revise(long).suggested, 1);
  const blurred = observation('video', measured, 'inspection', { issues: ['blur'] });
  assert.equal(revise(blurred), blurred);
  const memory = observation('video', ordinary, 'memory');
  assert.equal(reason(memory), undefined);
});

test('a hidden inspection recovers the updated policy when explicitly restored', () => {
  const row = observation('video', measured);
  const hidden = { ...row, ...privateRevision(row), manual_private: 1 };
  assert.equal(revise(hidden), hidden);
  const restored = privateRevision(hidden, false);
  assert.equal(restored.suggested, 0);
  assert.equal(JSON.parse(restored.facts).selection.purpose, 'record');
});


test('upgrade replays cached outcomes and regrouping respects side effects of manual actions', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '41');
  setSetting(db, 'reviewLearning', '0');
  db.exec("INSERT INTO sources(path) VALUES('synthetic')");
  const insert = db.prepare(`INSERT INTO photos(id,source_id,path,name,size,modified,kind,category,
      analysis_state,media_state,taken_ms,duration,private,score,suggested,label,facts,
      decision,favourite,manual_private,manual_category,personal)
    VALUES(?,1,?,'capture',4,1,?,?,'ready','ready',?,?,0,?,?,?,?,?,?,?,?,?)`);
  const items = [
    ['video', measured, 'inspection'], ['video', ordinary, 'inspection'], ['photo', tag, 'record'],
    ['photo', tag, 'record', 'keep'], ['photo', tag, 'record', 'discard'],
    ['video', measured, 'inspection', 'discard'], ['photo', tag, 'record', null, 1],
    ['photo', tag, 'record', null, 0, 1], ['photo', tag, 'record', null, 0, null, 'documents'],
    ['video', measured, 'inspection', null, 0, null, null, 'review'],
    ['photo', tag, 'record', null, 0, null, null, 'keep'], ['photo', tag, 'record'],
    ['video', measured, 'inspection', null, 0, 1],
  ];
  items.forEach(([kind, caption, purpose, decision = null, favourite = 0, hidden = null,
    category = null, rule = null], i) => {
    const o = observation(kind, caption, purpose);
    insert.run(i+1, String(i), kind, o.category, Date.UTC(2020, 0, i+1), o.duration, o.score,
      o.suggested, caption, o.facts, decision, favourite, hidden, category, rule);
  });
  db.exec("INSERT INTO faces(photo,vector) VALUES(12,x'00')");
  const edits = () => db.prepare(`SELECT id,decision,manual_private,manual_category,personal,
    favourite,edit_revision,analysis_state FROM photos ORDER BY id`).all();
  const before = edits();
  const queue = () => listPhotos(db, { scope:'review' }).items.map(p => p.id).sort((a,b) => a-b);
  const fetch = id => db.prepare('SELECT * FROM photos WHERE id=?').get(id);
  const unchanged = fetch(13).facts;
  for (const pass of [1,2]) {
    upgradeObservations(db);
    rebuildGroups(db);
    assert.equal(getSetting(db, 'catalogRules'), '42');
    assert.deepEqual(queue(), [2,3,10], 'pass ' + pass);
    assert.deepEqual(edits(), before);
    assert.equal(fetch(13).facts, unchanged);
    assert.equal(fetch(1).suggested, 0);
    assert.equal(fetch(2).utility_reason, 'readout');
    assert.equal(fetch(3).utility_reason, 'marking');
    assert.equal(fetch(12).utility_reason, null);
    assert.equal(fetch(3).category, 'documents');
  }
  db.exec('UPDATE photos SET decision=NULL WHERE id=4');
  assert.deepEqual(queue(), [2,3,4,10]);
  db.exec("INSERT INTO faces(photo,vector) VALUES(3,x'00')");
  rebuildGroups(db);
  assert.deepEqual(queue(), [2,4,10]);
});
