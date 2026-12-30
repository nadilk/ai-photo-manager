import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, setSetting } from '../server/db.js';
import { ModelUnavailable, ollama } from '../server/model.js';
import { recordQueue, recordValueVersion } from '../server/record-value.js';
import { capturePurpose, needsRecordValue, objectReview } from '../server/object-review.js';
import { rebuildGroups } from '../server/groups.js';
import { listPhotos } from '../server/catalog.js';
import { originVersion } from '../server/video-origin.js';
import { isMeasurement, readoutGraceDays } from '../server/readout-review.js';
import { progressSnapshot } from '../shared/progress.js';
import { reviewReason } from '../shared/library.js';

const today = Date.UTC(2027, 5, 1);
const cutoff = today - readoutGraceDays * 86400000;
const observed = { observedTopics: ['screens'], extraTopics: [], pose: 'not_posed',
  selection: { observedPurpose: 'record', purpose: 'record' }, sampleTimes: [0, 4, 7.5] };
const base = { id: 1, label: 'Current service status', category: 'screens', kind: 'photo',
  analysis_state: 'ready', visible: 0, digest: 'abc', taken_ms: cutoff, facts: JSON.stringify(observed) };
const transient = { ...base, recordValue: 'transient' };
const reason = p => objectReview([p], today).get(p.id);

test('a possible archival use vetoes expiry and incomplete model answers are rejected', async t => {
  const service = ollama('http://127.0.0.1:11434');
  let answer;
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json(answer));
  async function classify(archive, expiry, reason = 'stop') {
    answer = { done: true, done_reason: reason, message: { content: JSON.stringify({ archive, expiry }) } };
    return service.recordValue('local', ['first', 'last'], new AbortController().signal);
  }
  for (const expiry of ['one_use', 'status', 'unknown']) {
    assert.equal(await classify('possible', expiry), 'durable');
    assert.equal(await classify('absent', expiry), expiry === 'unknown' ? 'uncertain' : 'transient');
  }
  assert.equal(calls.mock.callCount(), 6);
  const body = JSON.parse(calls.mock.calls[0].arguments[1].body);
  assert.deepEqual(body.messages[0].images, ['first', 'last']);
  assert.deepEqual(body.format.required, ['archive', 'expiry']);
  await assert.rejects(classify(undefined, 'status'));
  await assert.rejects(classify('absent', 'other'));
  await assert.rejects(classify('absent', 'one_use', 'length'));
});

test('only an unambiguous short-lived record can age into Review', () => {
  for (const kind of ['photo', 'video']) {
    const row = { ...transient, kind, duration: 8 };
    assert.equal(reason(row), 'transient');
    assert.equal(reason({ ...row, taken_ms: cutoff + 1 }), undefined);
    assert.equal(needsRecordValue({ ...row, taken_ms: today }), true);
    for (const recordValue of [undefined, 'uncertain', 'durable', 'unknown', true])
      assert.equal(reason({ ...row, recordValue }), undefined);
    for (const flags of [{ hasFace: 1 }, { visible: 1 }, { visible: -1 }, { duplicate_of: 2 },
      { truncated: 1 }, { manual_category: 'documents' }, { category: 'celebrations' },
      { analysis_state: 'pending' }, { taken_ms: null }, { taken_ms: 0 }]) {
      assert.equal(needsRecordValue({ ...row, ...flags }), false, JSON.stringify(flags));
      assert.equal(reason({ ...row, ...flags }), undefined);
    }
    for (const overrides of [{ screenContent: 'chat' }, { screenContent: 'code' },
      { screenContent: 'page' }, { observedLabel: 'Переписка в чате' }, { observedLabel: 'Payment receipt' }, { event: 'Medical appointment' },
      { observedTopics: ['tech','portraits'] }, { pose: 'clear' }, { extraTopics: ['animals'] },
      { topicChecks: { productDetail: 'memory' } }, { detailCheck: 'activity' },
      { selection: { purpose: 'record' } }, { selection: { purpose: 'memory', observedPurpose: 'record' } },
      { selection: { purpose: 'record', observedPurpose: 'inspection' } }]) {
      const candidate = { ...row, facts: JSON.stringify({ ...observed, ...overrides }) };
      assert.equal(needsRecordValue(candidate), false);
      assert.equal(reason(candidate), undefined);
    }
    for (const label of ['Hospital discharge', 'Insurance claim', 'Выписка со счёта',
      'Именной сертификат', 'Vacation with family', 'Личный рекорд', 'Имя на дипломе']) {
      assert.equal(reason({ ...row, label }), undefined, label);
    }
  }
  for (const duration of [null, 0, 15, 31])
    assert.equal(reason({ ...transient, kind: 'video', duration }), undefined);
  for (const flags of [{ decision: 'keep' }, { favourite: 1 }, { learned_review: 0 },
    { personal: 'keep' }, { personal: 'review' }])
    assert.equal(needsRecordValue({ ...base, ...flags }), false);
});

test('legacy generated columns can be replaced before installing record triggers', t => {
  const root = mkdtempSync(join(tmpdir(), 'record-migration-'));
  const file = join(root, 'legacy.sqlite');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE photos (
    id INTEGER PRIMARY KEY, source_id INTEGER, path TEXT, name TEXT, size INTEGER, modified INTEGER,
    kind TEXT, available INTEGER, present INTEGER, media_state TEXT, analysis_state TEXT,
    taken TEXT, taken_ms INTEGER, digest TEXT, facts TEXT, label TEXT, category TEXT,
    private INTEGER, score REAL, suggested INTEGER, duplicate_of INTEGER, series_id INTEGER,
    event_id INTEGER, favourite INTEGER, manual_private INTEGER, manual_category TEXT, decision TEXT,
    for_review INTEGER AS (suggested), album_score REAL AS (score));
    INSERT INTO photos(id,decision,score,favourite) VALUES(1,'keep',8,1)`);
  old.close();
  const db = openDatabase(file);
  try {
    const row = db.prepare('SELECT decision,album_score,favourite,utility_reason FROM photos').get();
    assert.deepEqual({ ...row }, { decision: 'keep', album_score: 8, favourite: 1, utility_reason: null });
  } finally {
    db.close();
  }
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'record-'));
  const path = join(root, 'demo.jpg');
  writeFileSync(path, 'synthetic');
  const stat = statSync(path);
  const db = openDatabase(':memory:');
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  setSetting(db, 'reviewLearning', '0');
  db.prepare('INSERT INTO sources(path) VALUES(?)').run(root);
  db.prepare(`INSERT INTO photos(source_id, path, name, size, modified, kind, media_state,
    analysis_state, private, digest, label, category, facts, taken_ms, score, personal)
    VALUES(1,?,'demo',?,?,'photo','ready','ready',0,?,?,?,?,?,8,'default')`).run(
    path, stat.size, Math.trunc(stat.mtimeMs), base.digest, base.label, base.category, base.facts, Date.UTC(2021,0,1));
  db.exec("INSERT INTO rule_preview(photo,action) VALUES(1,'keep')");
  const records = recordQueue(db);
  const regroup = () => rebuildGroups(db, records);
  const read = () => db.prepare('SELECT * FROM photos WHERE id=1').get();
  const run = (check, signal = new AbortController().signal) =>
    records.inspect(records.next(), () => ({ images: ['synthetic'] }), check, signal);
  regroup();
  return { db, records, regroup, read, run };
}

test('backfill preserves the ready result, previews, overrides and the ability to undo', async t => {
  const { db, records, regroup, read, run } = fixture(t);
  assert.equal(records.remaining, 1);
  const raw = read();
  assert.equal(await run(() => 'transient'), true);
  assert.deepEqual(read(), raw);
  regroup();
  assert.equal(records.remaining, 0);
  assert.equal(read().utility_reason, 'transient');
  assert.equal(read().personal, 'default');
  assert.equal(read().score, 8);
  assert.equal(db.prepare('SELECT action FROM rule_preview').get().action, 'keep');
  const list = () => listPhotos(db, { scope: 'review' }).items;
  assert.equal(reviewReason(list()[0]), 'Разовая запись');
  for (const change of ["decision='keep'", "decision='discard'", 'favourite=1', "personal='keep'", 'learned_review=0']) {
    db.exec('UPDATE photos SET ' + change);
    assert.equal(list().length, 0);
    db.exec("UPDATE photos SET decision=NULL, favourite=0, personal='default', learned_review=NULL");
    assert.equal(list().length, 1);
  }
  db.exec('UPDATE photos SET taken_ms=NULL');
  assert.equal(read().utility_reason, null);
  regroup();
  assert.equal(list().length, 0);
  db.exec('UPDATE photos SET taken_ms=1609459200000');
  regroup();
  assert.equal(list().length, 1);
  db.exec("UPDATE photos SET digest='different'");
  assert.equal(db.prepare('SELECT count(*) n FROM record_value').get().n, 0);
  assert.equal(read().utility_reason, null);
});

test('a late answer cannot override a concurrent edit or changed media', async t => {
  for (const edit of ["decision='keep'", 'manual_private=1', "manual_category='tech'",
    'favourite=1', "personal='keep'", 'modified=modified+1', 'available=0']) {
    const { db, run } = fixture(t);
    assert.equal(await run(() => { db.exec('UPDATE photos SET ' + edit); return 'transient'; }), false);
    assert.equal(db.prepare('SELECT count(*) n FROM record_value').get().n, 0, edit);
  }
});

test('failed or cancelled value checks preserve analysis, abstentions are cached', async t => {
  const { db, records, regroup, read, run } = fixture(t);
  await assert.rejects(run(() => { throw new ModelUnavailable('offline'); }), ModelUnavailable);
  assert.equal(records.remaining, 1);
  const controller = new AbortController();
  await assert.rejects(run(() => { controller.abort(); return 'transient'; }, controller.signal),
    { name: 'AbortError' });
  assert.equal(records.remaining, 1);
  assert.equal(await run(() => { throw new Error('optional'); }), false);
  assert.equal(read().analysis_state, 'ready');
  regroup();
  assert.equal(records.remaining, 0);
  records.resetFailures();
  regroup();
  assert.equal(await run(() => 'uncertain'), false);
  regroup();
  assert.equal(read().utility_reason, null);
  assert.equal(records.remaining, 0);
  db.prepare('UPDATE record_value SET version=?').run(recordValueVersion-1);
  regroup();
  assert.equal(records.remaining, 1);
});

test('selection uses a live count only after the main queue is complete', () => {
  const stats = { total: 30, analyzed: 30, recordPending: 3, recordTotal: 5, running: true };
  const p = progressSnapshot(stats);
  assert.deepEqual([p.stage,p.done,p.total,p.left,p.percent], ['records',2,5,3,40]);
  assert.equal(progressSnapshot({ ...stats, originDeferred: 1 }).stage, 'records');
  assert.equal(progressSnapshot({ ...stats, analyzed: 10 }).stage, 'analysis');
  assert.equal(progressSnapshot({ ...stats, recordPending: 0 }).stage, 'done');
});

test('purpose and shelf life are distinct, original observations stay available', () => {
  const memory = { purpose: 'memory', observedPurpose: 'memory' };
  const facts = { ...observed, informationCheck: true, selection: memory, observedTopics: ['documents'] };
  const p = { ...base, category: 'documents', facts: JSON.stringify(facts) };
  for (const row of [p, { ...p, kind: 'video', duration: 8 }]) {
    assert.equal(capturePurpose(row, facts), 'record');
    assert.equal(needsRecordValue(row), true);
    assert.equal(reason(row), undefined);
    assert.equal(reason({ ...row, recordValue: 'durable' }), undefined);
    assert.equal(reason({ ...row, recordValue: 'transient' }), 'transient');
    for (const changes of [{ hasFace: 1 }, { manual_category: 'everyday' },
      { truncated: 1 }, { label: 'Handmade painting' }, { visible: 1 }])
      assert.equal(capturePurpose({ ...row, ...changes }, facts), 'memory');
    for (const changes of [{ informationCheck: false }, { informationCheck: undefined }, { pose: 'clear' }, { event: 'Graduation' },
      { observedTopics: ['documents', 'travel'] }, { detailCheck: 'keepsake' },
      { selection: { ...memory, initialPurpose: 'fragment' } }])
      assert.equal(capturePurpose(row, { ...facts, ...changes }), 'memory');
    assert.equal(needsRecordValue({ ...row, label: 'Payment receipt' }), false);
    assert.equal(needsRecordValue({ ...row, facts: JSON.stringify({
      ...facts, selection: { purpose: 'record', observedPurpose: 'inspection' },
    }) }), true);
  }
  assert.equal(memory.purpose, 'memory');
});

test('only a current, complete independent video observation can resolve a screen conflict', () => {
  const facts = { ...observed, informationCheck: true,
    selection: { purpose: 'memory', observedPurpose: 'memory', initialPurpose: 'memory' } };
  const origin = { version: originVersion, scene: 'record', times: [0, 4, 7.5] };
  const p = { ...base, kind: 'video', duration: 8, origin: JSON.stringify(origin), facts: JSON.stringify(facts) };
  assert.equal(capturePurpose(p, facts), 'record');
  assert.equal(needsRecordValue(p), true);
  assert.equal(reason({ ...p, recordValue: 'transient' }), 'transient');
  for (const change of [{ times: [0, 1] }, { version: originVersion - 1 },
    ...['personal', 'uncertain', 'accident', 'playback'].map(scene => ({ scene }))]) {
    const row = { ...p, origin: JSON.stringify({ ...origin, ...change }) };
    assert.equal(capturePurpose(row, facts), 'memory');
    assert.equal(needsRecordValue(row), false);
    assert.equal(reason({ ...row, recordValue: 'transient' }), undefined);
  }
  assert.equal(capturePurpose({ ...p, kind: 'photo' }, facts), 'memory');
  assert.equal(capturePurpose(p, { ...facts, observedTopics: ['tech'] }), 'memory');
  assert.equal(capturePurpose(p, { ...facts, sampleTimes: [0, 1] }), 'memory');
});

test('a digital medium alone determines neither retention nor a physical reading', () => {
  for (const label of ['Скриншот приложения', 'Снимок экрана телефона', 'Phone app screenshot']) {
    const p = { ...base, label };
    assert.equal(needsRecordValue(p), true);
    assert.equal(reason(p), undefined);
    assert.equal(reason({ ...p, recordValue: 'uncertain' }), undefined);
    assert.equal(reason({ ...p, recordValue: 'transient' }), 'transient');
    for (const text of ['Payment receipt', 'Insurance certificate', 'Учебная презентация',
      'Переписка', 'договор', 'Показания глюкометра 5 ммоль/л']) {
      const protectedRow = { ...p, label: label + ' ' + text };
      assert.equal(needsRecordValue(protectedRow), false);
      assert.equal(reason({ ...protectedRow, recordValue: 'transient' }), undefined);
    }
    assert.equal(isMeasurement({ ...p, label: label + ' pressure gauge reading 7 bar' }, observed), false);
    assert.equal(needsRecordValue({ ...p, category: 'tech' }), false);
  }
});

test('pause during an inline record check restores it to the queue and respects edits on resume', async t => {
  const { db } = fixture(t);
  const records = recordQueue(db);
  const p = records.current(1);
  assert.equal(records.remaining, 0);
  const controller = new AbortController();
  await assert.rejects(records.inspect(p, () => ({ images: ['sample'] }), () => {
    controller.abort();
    return 'transient';
  }, controller.signal), { name: 'AbortError' });
  assert.equal(records.remaining, 1);
  assert.equal(records.total, 1);
  assert.equal(records.next().id, 1);
  db.exec("UPDATE photos SET decision='keep'");
  assert.equal(records.next(), undefined);
  assert.equal(records.remaining, 0);
});

test('reusable guidance vetoes both a new time check and a cached transient answer', () => {
  for (const kind of ['photo', 'video']) {
    const row = { ...transient, kind, duration: 8 };
    for (const text of ['Правила сборки', 'Памятка туриста', 'Руководство по эксплуатации',
      'Пошаговый рецепт', 'Safety guidelines', 'Maintenance manual', 'Step-by-step tutorial']) {
      for (const input of [{ label: text }, { facts: JSON.stringify({ ...observed, event: text }) },
        { facts: JSON.stringify({ ...observed, observedLabel: text }) }]) {
        assert.equal(needsRecordValue({ ...row, ...input }), false);
        assert.equal(reason({ ...row, ...input }), undefined);
      }
    }
    assert.equal(reason({ ...row, label: 'Сервер отправил уведомление' }), 'transient');
  }
});
