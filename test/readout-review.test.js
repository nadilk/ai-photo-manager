import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, review } from '../server/db.js';
import { rebuildGroups } from '../server/groups.js';
import { objectReview } from '../server/object-review.js';
import { readoutGraceDays, readoutReason } from '../server/readout-review.js';

const now = Date.UTC(2026, 6, 10);
const cutoff = now - readoutGraceDays * 86400000;
const meter = 'Счётчик воды с показаниями';
const workout = { topicChecks: { workout: 'readout' } };
const scales = { topicChecks: { scale: 'readout' } };

function reason(label, facts = {}, photo = {}) {
  return readoutReason(
    { label, category: 'tech', kind: 'photo', taken_ms: cutoff, ...photo },
    { selection: { purpose: 'record' }, pose: 'not_posed', ...facts },
    now,
  );
}

test('age alone is insufficient and only a reliable capture time starts the grace period', () => {
  assert.equal(reason(meter), 'readout');
  for (const taken_ms of [cutoff + 1, now, now + 100, undefined, null, 0, -1, NaN, Infinity,
    Math.floor(now / 1000), String(cutoff)]) {
    assert.equal(reason(meter, {}, { taken_ms, taken: '2005-01-01', modified: cutoff }), null);
  }
  assert.equal(reason('Счётчик воды на трубе', {}, { taken_ms: Date.UTC(2005, 0, 1) }), null);
  assert.equal(reason('Счётчик воды', { event: 'Показания: 123 м³' }), null);
});

test('reuse visible results even when the caption omits the digits', () => {
  for (const purpose of ['memory', 'record']) {
    const facts = { ...workout, selection: { purpose }, event: 'Тренировка' };
    assert.equal(reason('Экран фитнес-браслета', facts, { category: 'screens' }), 'readout');
    assert.equal(reason('Кухонные весы', { ...scales, selection: { purpose } }), 'readout');
  }
  assert.equal(reason(meter, { observedTopics: ['documents'] }), 'readout');
  assert.equal(reason('Экран тренажёра показывает 5 км', { topicChecks: { workout: 'other' } }), null);
  assert.equal(reason('Кухонные весы', { topicChecks: { scale: 'other' } }), null);
});

test('a measurement belongs to a matching device, including fractional and zero readings', () => {
  for (const label of [
    'Счётчик горячей воды: 00042,7 м³', 'Электросчётчик 127 кВт·ч',
    'На дисплее счётчика газа показания расхода', 'Water meter reading 00142',
    'Электросчётчик показывает потребление электроэнергии', 'На табло водомера расход воды',
    'Датчик давления показывает 0 бар', 'Pressure gauge shows 31 psi',
    'Комнатный термометр показывает 21.5 °C', 'Мультиметр показывает 12,4 В',
    'Табло тренажёра: 287 ккал', 'Экран тренажёра показывает 6 км',
    'Treadmill display: 4.5 km', 'Спидометр показывает 40 км/ч',
  ]) assert.equal(reason(label), 'readout', label);

  for (const label of [
    'Тренажёр в зале', 'Экран тренажёра с результатами', 'Кухонные весы',
    'Часы серии 500', 'На дисплее 4.2 km', 'На табло показания 42',
    'Водомер с синей шкалой', 'Счётчик газа 12345', 'Электросчётчик 230 В',
    'Счётчик для измерения расхода воды', 'Электросчётчик учитывает потребление электроэнергии',
    'Датчик давления на трубе', 'Манометр до 10 бар', 'Мультиметр 600 В',
    'Термометр показывает 37.4 °C', 'Знак 40 км/ч за спидометром',
    'Экран тренажёра мощностью 300 Вт', 'Приборная панель показывает 300 км',
    'Электронный счётчик очков показывает 6', 'Счётчик шагов показывает 1560',
  ]) assert.equal(reason(label), null, label);
});

test('distinguish an exercise result from an activity, venue or scenic background', () => {
  const label = 'Экран тренажёра с результатами в зале';
  assert.equal(reason(label, { ...workout, event: 'Тренировка на беговой дорожке' }), 'readout');
  assert.equal(reason('В спортивном зале табло тренажёра: 245 ккал'), 'readout');
  for (const event of [
    'Панорама города', 'Пейзаж за окном', 'На фоне гор', 'Вид на тренажёрный зал',
    'Общий план спортзала', 'Спортсмен крутит педали', 'Тренируются в зале', 'View of the gym',
  ]) assert.equal(reason(label, { ...workout, event }), null, event);
  assert.equal(reason('Экран тренажёра показывает 6 км на фоне гор'), null);
  assert.equal(reason(label, { topicChecks: { workout: 'readout', scenery: 'landscape' } }), null);
});

test('a reading does not outweigh records, billing, conflicts or personal context', () => {
  for (const label of [
    'Водомер с показаниями и серийным номером', 'Электросчётчик без показаний',
    'Показания счётчика воды не видны', 'На счётчике газа показания отсутствуют',
    'Показания электросчётчика и QR-код', 'Показания счётчика воды в акте приёмки',
    'Экран тренажёра с целью пробежать 5 км', 'Лучшее время на табло тренажёра: 5 км',
    'Счётчик показывает ошибку 40', 'Электросчётчик с наклейкой 100 кВт·ч',
    'Счётчик воды с показаниями в договоре', 'Показания счётчика в квитанции',
    'К оплате по показаниям счётчика 42 м³', 'Invoice for gas meter reading',
    'Скриншот: спидометр в игре показывает 120 км/ч', 'Одометр показывает 15000 км',
    'Спидометр показывает 80 км/ч на трассе',
  ]) assert.equal(reason(label), null, label);
  for (const label of [
    'Экран тренажёра с ошибкой', 'Настройка экрана тренажёра', 'Фото экрана приложения',
    'Экран с личным рекордом', 'Personal best shown on a treadmill display',
    'Медицинский отчёт', 'Данные об уровне глюкозы',
  ]) assert.equal(reason(label, workout), null, label);
  for (const event of ['Путешествие', 'Финиш марафона', 'Маршрут поездки', 'Новый рекорд'])
    assert.equal(reason('Экран трекера', { ...workout, event }), null);
  assert.equal(reason('Напольные весы показывают вес тела', scales), null);
  for (const photo of [
    { manual_category: 'tech' }, { category: 'documents' }, { topics: ['tech', 'documents'] },
    { category: 'portraits' }, { kind: 'video' },
  ]) assert.equal(reason(meter, {}, photo), null);
  for (const facts of [
    { topicChecks: { mobile: 'mobile' } }, { topicChecks: { desktop: 'desktop' } },
    { extraTopics: ['documents'] }, { pose: 'clear' }, { selection: { purpose: 'fragment' } },
  ]) assert.equal(reason(meter, facts), null);
});

test('visibility, readiness and scene protections also apply to independently verified readings', () => {
  const facts = { ...workout, selection: { purpose: 'record' }, pose: 'not_posed' };
  const row = {
    id: 1, category: 'screens', label: 'Экран тренажёра', visible: 0, kind: 'photo',
    analysis_state: 'ready', taken_ms: cutoff, facts: JSON.stringify(facts),
  };
  assert.equal(objectReview([row], now).get(1), 'readout');
  assert.equal(objectReview([row], now - 1).size, 0);
  for (const override of [
    { visible: -1 }, { visible: 1 }, { analysis_state: 'pending' }, { truncated: 1 },
    { duplicate_of: 2 }, { hasFace: 1 }, { suggested: 1 }, { topics: ['travel'] },
    { label: 'Ребёнок и экран тренажёра' },
    { facts: JSON.stringify({ ...facts, detailCheck: 'keepsake' }) },
    { facts: JSON.stringify({ ...facts, observedTopics: ['portraits'] }) },
  ]) assert.equal(objectReview([{ ...row, ...override }], now).size, 0, JSON.stringify(override));
});

test('a stored reason stays subordinate to overrides, including after undo without a regroup', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('synthetic')");
  db.prepare("INSERT INTO photos(source_id,path,name,size,modified,kind,private,category,score," +
    "media_state,analysis_state,taken_ms,label,facts) VALUES(1,'1','1',10,1,'photo',0,'tech',8," +
    "'ready','ready',?,?,?)").run(Date.UTC(2010, 0, 1), meter, JSON.stringify({ selection: { purpose: 'record' } }));
  rebuildGroups(db);
  assert.equal(db.prepare('SELECT utility_reason FROM photos').get().utility_reason, 'readout');
  const queue = db.prepare('SELECT COUNT(*) AS n FROM photos p WHERE ' + review);
  const score = db.prepare('SELECT album_score AS n FROM photos');
  for (const edit of ["decision='keep'", 'favourite=1', "personal='keep'", 'learned_review=0']) {
    db.exec('UPDATE photos SET ' + edit);
    if (edit !== 'learned_review=0') rebuildGroups(db);
    assert.equal(queue.get().n, 0, edit);
    assert.equal(score.get().n, 8, edit);
    db.exec('UPDATE photos SET decision=NULL,favourite=0,personal=NULL,learned_review=NULL');
    assert.equal(queue.get().n, 1, edit);
    assert.equal(score.get().n, 3.5, edit);
  }
  db.prepare("UPDATE photos SET category='screens',label='Экран тренажёра',facts=?").run(
    JSON.stringify({ ...workout, selection: { purpose: 'record' } }));
  rebuildGroups(db);
  assert.equal(queue.get().n, 1);
  db.exec("INSERT INTO faces(photo,vector) VALUES(1,X'00')");
  rebuildGroups(db);
  assert.equal(queue.get().n, 0);
});

test('age and retention are separate from the evidence of a measurement', async () => {
  const { reviewAssessment } = await import('../server/review-policy.js');
  const { applySelection } = await import('../server/selection.js');
  const current = { kind: 'photo', label: 'Напольные весы показывают вес тела', category: 'tech',
    score: 3.5, private: 0, suggested: 1, facts: JSON.stringify({ ...scales,
      selection: { purpose: 'inspection', original: { score: 8, suggested: 0 } } }) };
  const reviewed = reviewAssessment(current, current);
  assert.equal(reviewed.suggested, 0);
  assert.equal(reviewed.score, 8);
  assert.equal(reason(current.label, JSON.parse(reviewed.facts)), null);
  for (const mark of ['private', 'uncertain']) {
    const base = { ...current, facts: JSON.stringify({ privacy: mark }) };
    const scene = { attire: 'ambiguous', setting: 'waterfront', purpose: 'memory' };
    for (const reply of [undefined, 'unclear']) assert.equal(applySelection(base, scene, 'local', reply).private, 1);
  }
});
