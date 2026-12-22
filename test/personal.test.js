import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase, setSetting } from '../server/db.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { refineTopics, commitTopicReview } from '../server/topic-review.js';
import { listPhotos, details, collections, libraryStatus } from '../server/catalog.js';
import {
  preferences,
  savePrompt,
  preferenceQueue,
  preferenceRequest,
  matchPreferences,
  revisitReadouts,
} from '../server/personal.js';
import { reviewReason } from '../shared/library.js';

test('only direct evidence from an individual caption can activate a personal rule', async () => {
  const rows = ['Дом', 'Кран', 'Электросчётчик с показаниями', 'Гараж', 'Квитанция'].map(
    (label) => ({ kind: 'photo', label }),
  );
  const batch = { rows, prompt: 'Снимки показаний на разбор, квитанции оставить' };
  const answers = [
    { matches: [2, 3, 4, 5] },
    { evidence: 'Электросчётчик', action: 'review' },
    { evidence: 'электросчетчик', action: 'review' },
    { evidence: '', action: 'keep' },
    { evidence: 'Квитанция', action: 'keep' },
  ];
  const decisions = await matchPreferences('local', batch, async ({ messages }) => {
    const data = JSON.parse(messages[1].content);
    if (answers.length === 4)
      assert.deepEqual(data, { правило: batch.prompt, описание: 'Фото: Кран' });
    return answers.shift();
  });
  assert.deepEqual(Object.values(decisions), ['default', 'default', 'review', 'default', 'keep']);
  assert.equal(reviewReason({ ...rows[2], personal: 'review' }), rows[2].label);
  await assert.rejects(matchPreferences('local', batch, async () => ({ matches: [0] })));
  const empty = await matchPreferences('local', batch, async () => ({ matches: [] }));
  assert.ok(Object.values(empty).every((action) => action === 'default'));
});

test('a measured readout can reach confirmation despite a shortlist miss, never bypass it', async () => {
  const rows = [
    'Табло тренажёра показывает 380 ккал',
    'Спидометр показывает 40 км/ч',
    'Дисплей велосипеда показывает 15 км/ч',
    'Часы серии 500 с кабелем',
    'Ячейка номер 60',
    'Бегун рядом с тренажёром',
    'Экран тренажёра с логотипом',
    'Безопасная скорость 40 км/ч на знаке',
  ].map((label) => ({ kind: 'photo', label }));
  const prompt = 'Показания приборов на разбор, результаты тренировок сохраняй';
  const answers = [
    { matches: [2] },
    { action: 'keep', evidence: 'Табло тренажёра' },
    { action: 'review', evidence: 'Спидометр' },
    { action: 'review', evidence: 'Спидометр' },
  ];
  const result = await matchPreferences('local', { rows, prompt }, async () => answers.shift());
  assert.equal(answers.length, 0);
  assert.deepEqual(Object.values(result), ['keep', 'review', ...Array(6).fill('default')]);
  const unrelated = await matchPreferences(
    'local',
    { rows, prompt: 'Показания только водяных счётчиков' },
    async (body) => {
      assert.ok(body.format.properties.matches);
      return { matches: [] };
    },
  );
  assert.ok(Object.values(unrelated).every((value) => value === 'default'));
});

test('a sensor caption can trigger a gauge check but a bare sensor is not a reading', async () => {
  const photo = { kind: 'photo', visibility: 0, label: 'Датчик давления на трубе' };
  const rows = [
    photo,
    { ...photo, label: 'Датчик температуры в упаковке' },
    { ...photo, visibility: 1 },
    { ...photo, kind: 'video' },
  ];
  const checked = [];
  const answers = [{ matches: [] }, { action: 'review', evidence: 'Датчик давления' }];
  const result = await matchPreferences(
    'local',
    { prompt: 'Показания приборов на удаление', rows },
    async () => answers.shift(),
    async (row) => {
      checked.push(row);
      return row === photo;
    },
  );
  assert.deepEqual(checked, rows.slice(0, 2));
  assert.deepEqual(Object.values(result), ['review', 'default', 'default', 'default']);
});

test('analog gauges need visual evidence and separate confirmation of the personal instruction', async () => {
  const photo = { kind: 'photo', label: 'Приборная панель автомобиля', visibility: 0 };
  const rows = [
    photo,
    { ...photo, label: 'Манометр на трубе' },
    { ...photo, label: 'Руль и приборная панель' },
    { ...photo, label: 'Манометр в коробке' },
    { ...photo, visibility: 1 },
    { ...photo, kind: 'video' },
    { ...photo, label: 'Автомобиль у подъезда' },
  ];
  const answers = [
    { matches: [] },
    { action: 'review', evidence: 'Приборная панель' },
    { action: 'keep', evidence: 'Манометр' },
    { action: 'review', evidence: 'Спидометр' },
  ];
  const verified = [];
  const result = await matchPreferences(
    'local',
    { rows, prompt: 'Показания приборов на разбор, манометры сохраняй' },
    async () => answers.shift(),
    async (row) => {
      verified.push(row.label);
      return row !== rows[3];
    },
  );
  assert.deepEqual(
    verified,
    rows.slice(0, 4).map((r) => r.label),
  );
  assert.deepEqual(Object.values(result), [
    'review',
    'keep',
    'default',
    'default',
    'default',
    'default',
    'default',
  ]);
  assert.equal(answers.length, 0);
  const unrelated = await matchPreferences(
    'local',
    { rows, prompt: 'Сохраняй портреты' },
    async () => ({ matches: [] }),
    assert.fail,
  );
  assert.ok(Object.values(unrelated).every((v) => v === 'default'));
});

test('a watch model is not a numeric reading, even when shortlisted', async () => {
  const rows = [{ kind: 'photo', label: 'Часы серии 500 с кабелем' }];
  const ask = async (body) => {
    if (body.format.properties.matches) return { matches: [1] };
    assert.match(body.messages[0].content, /номер модели/);
    return { action: 'default', evidence: '' };
  };
  const result = await matchPreferences(
    'local',
    { rows, prompt: 'Сохраняй показания приборов' },
    ask,
  );
  assert.equal(result.item0, 'default');
});

test('readout migration only requeues missed public matches under a relevant preference', (t) => {
  const db = library(t);
  db.exec("UPDATE photos SET label='Спидометр показывает 15 км/ч' WHERE id<>2");
  const prepare = () =>
    db.exec(
      "UPDATE photos SET personal=CASE id WHEN 3 THEN 'keep' WHEN 4 THEN 'review' ELSE 'default' END",
    );
  const actions = () =>
    db
      .prepare('SELECT personal FROM photos ORDER BY id')
      .all()
      .map((r) => r.personal);
  savePrompt(db, 'Сохраняй поездки', false);
  prepare();
  revisitReadouts(db);
  assert.deepEqual(actions(), ['default', 'default', 'keep', 'review', 'default']);
  savePrompt(db, 'Сохраняй фото измерительных приборов', false);
  prepare();
  revisitReadouts(db);
  assert.deepEqual(actions(), [null, 'default', 'keep', 'review', 'default']);
  assert.equal(details(db, 3).decision, 'keep');
});

function library(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO sources(path) VALUES('test');
    INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,analysis_state,private,category,score,suggested,label,topics,facts,event_id)
    SELECT 1,'path/'||key,'file'||key,1000,1,'photo','ready','ready',0,'tech',8,0,value,'["tech"]','{"issues":[]}',1
    FROM json_each('["meter","receipt","portrait","friend","private"]');
    INSERT INTO groups(kind,id,title) VALUES('event',1,'Test');
    UPDATE photos SET suggested=1 WHERE id=2;
    UPDATE photos SET decision='keep' WHERE id=3;
    UPDATE photos SET favourite=1 WHERE id=4;
    UPDATE photos SET private=1 WHERE id=5;`);
  return db;
}

test('scale measurements need visible digits and independent personal confirmation', async (t) => {
  const db = library(t);
  savePrompt(db, 'Показания приборов на разбор, показания весов сохраняй', false);
  setSetting(db, 'catalogRules', '16');
  db.exec(`UPDATE photos SET personal='default',label='Фрукты на электронных весах';
    UPDATE photos SET category='food',topics='["food"]',facts='{"observedTopics":["food"],"topicChecks":{"food":"other"}}' WHERE id=1;
    UPDATE photos SET label='Весы без батареек' WHERE id=2;
    UPDATE photos SET label='На весенней улице' WHERE id=3;
    UPDATE photos SET kind='video' WHERE id=4`);
  upgradeObservations(db);
  const pending = db.prepare("SELECT * FROM photos WHERE analysis_state='retry' ORDER BY id").all();
  assert.deepEqual(
    pending.map((p) => p.id),
    [1, 2],
  );
  for (const row of pending) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'scale');
      return row.id === 1 ? 'readout' : 'other';
    });
    assert.equal(commitTopicReview(db, row, result), 1);
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  assert.equal(db.prepare('SELECT category FROM photos WHERE id=1').get().category, 'tech');
  const batch = preferenceQueue(db).next(true);
  assert.deepEqual(
    batch.rows.map((p) => p.id),
    [1],
  );
  const ask = async (body) => {
    if (body.format.properties.matches) return { matches: [] };
    assert.deepEqual(body.format.properties.evidence.enum, ['', 'электронных весах']);
    return { action: 'keep', evidence: 'электронных весах' };
  };
  assert.deepEqual(await matchPreferences('local', batch, ask), { item0: 'keep' });
  assert.deepEqual(
    await matchPreferences('local', { ...batch, prompt: 'Сохранять пейзажи' }, ask),
    { item0: 'default' },
  );
});

test('measured workout results reuse visual evidence without overriding personal choices', async (t) => {
  const db = library(t);
  savePrompt(db, 'Показания приборов на разбор, результаты тренировок сохраняй', false);
  setSetting(db, 'catalogRules', '12');
  db.exec(`UPDATE photos SET label='Экран фитнес-трекера с результатами тренировки',
    personal=CASE id WHEN 3 THEN 'keep' WHEN 4 THEN 'review' ELSE 'default' END;
    UPDATE photos SET label='Экран тренажёра в зале' WHERE id=2`);
  upgradeObservations(db);
  const rows = db.prepare("SELECT * FROM photos WHERE analysis_state='retry' ORDER BY id").all();
  assert.deepEqual(
    rows.map((r) => r.id),
    [1, 2, 3, 4],
  );
  for (const row of rows) {
    const out = await refineTopics(row, (key) => {
      assert.equal(key, 'workout');
      return row.id === 2 ? 'other' : 'readout';
    });
    assert.equal(commitTopicReview(db, row, out), 1);
    assert.equal(await refineTopics(out, assert.fail), out);
  }
  assert.deepEqual(
    db
      .prepare('SELECT personal FROM photos ORDER BY id')
      .all()
      .map((r) => r.personal),
    [null, 'default', 'keep', 'review', 'default'],
  );
  assert.deepEqual(JSON.parse(db.prepare('SELECT topics FROM photos WHERE id=1').get().topics), [
    'screens',
    'tech',
  ]);
  assert.equal(details(db, 3).decision, 'keep');
  const batch = preferenceQueue(db).next(true);
  assert.equal(batch.rows[0].workout, 'readout');
  const ask = async (body) => {
    if (body.format.properties.matches) return { matches: [] };
    assert.deepEqual(body.format.properties.evidence.enum, ['', 'Экран фитнес-трекера']);
    return { action: 'keep', evidence: 'Экран фитнес-трекера' };
  };
  assert.deepEqual(await matchPreferences('local', batch, ask, assert.fail), { item0: 'keep' });
  assert.deepEqual(
    await matchPreferences('local', { ...batch, prompt: 'Сохраняй портреты' }, ask, assert.fail),
    { item0: 'default' },
  );
});

test('personal advice is local, reversible and subordinate to visibility and human choices', (t) => {
  const db = library(t);
  const queue = preferenceQueue(db);
  const review = (scope) => listPhotos(db, { scope }).items.map((p) => p.id);
  assert.deepEqual(preferences(db), { prompt: '', pending: 0, visual: true, stopped: false, revision: '0' });
  assert.equal(queue.next(true), null);
  assert.deepEqual(review('review'), [2]);
  assert.deepEqual(savePrompt(db, '  Review meter photos  ', false), {
    prompt: 'Review meter photos', visual: false, stopped: false, revision: '1',
    pending: 5,
  });
  const batch = queue.next(true);
  const message = preferenceRequest('local', batch.prompt, batch.rows);
  assert.doesNotMatch(JSON.stringify(message), /path\/|file1/);
  assert.throws(() => queue.commit(batch, { item0: 'review' }));
  assert.equal(preferences(db).pending, 5);
  queue.commit(batch, {
    item0: 'review',
    item1: 'keep',
    item2: 'review',
    item3: 'review',
    item4: 'review',
  });
  assert.equal(preferences(db).pending, 0);
  assert.deepEqual(review('review'), [1]);
  assert.deepEqual(review('private-review'), [5]);
  assert.equal(libraryStatus(db).review, 1);
  assert.equal(details(db, 1).score, 3.5);
  assert.equal(details(db, 3).score, 8);
  assert.equal(details(db, 4).score, 8);
  assert.equal(details(db, 5).visibility, 1);
  assert.equal(collections(db, 'event')[0].count, 3);
  savePrompt(db, '', false);
  assert.deepEqual(review('review'), [2]);
  assert.equal(details(db, 1).score, 8);
  assert.equal(details(db, 3).decision, 'keep');
  assert.equal(details(db, 4).favourite, 1);
});

test('stale prompts, invalid output and replaced files cannot receive obsolete recommendations', (t) => {
  const db = library(t);
  const queue = preferenceQueue(db);
  assert.throws(() => savePrompt(db, 42));
  assert.throws(() => savePrompt(db, 'x'.repeat(1501)));
  savePrompt(db, 'One', false);
  const old = queue.next(true);
  savePrompt(db, 'Two', false);
  const decisions = Object.fromEntries(old.rows.map((_, i) => ['item' + i, 'review']));
  assert.equal(queue.commit(old, decisions), false);
  const current = queue.next(true);
  assert.throws(() => queue.commit(current, { ...decisions, item0: 'delete' }));
  db.exec('UPDATE photos SET modified=2 WHERE id=1;UPDATE photos SET manual_private=1 WHERE id=2');
  queue.commit(current, decisions);
  assert.equal(details(db, 1).personal, null);
  assert.equal(details(db, 2).personal, null);
  assert.equal(preferences(db).pending, 2);
});

test('visual rules inspect each image, including uncaptioned items, and preserve private decisions', async t => {
  const { visualRequest, visualResult } = await import('../server/personal.js');
  const db = library(t);
  db.exec('UPDATE photos SET label=NULL WHERE id=1');
  const prompt = 'Предлагай на разбор синие квадраты. Оставляй красные круги.';
  const queue = preferenceQueue(db);
  assert.equal(savePrompt(db, prompt).pending, 5);
  const first = queue.next(false);
  assert.ok(first.visual);
  assert.equal(first.rows.length, 1);
  assert.equal(first.rows[0].label, null);
  const frames = Array.from({ length: 8 }, (_, i) => 'frame-' + i);
  const request = visualRequest('local', prompt, frames, true, false);
  assert.deepEqual(request.messages[1].images, frames);
  assert.equal(JSON.parse(request.messages[1].content).rule, prompt);
  assert.equal(request.truncate, false);
  assert.equal(request.shift, false);
  assert.equal(visualRequest('local', 'Keep concerts', ['one'], false, true).messages[1].images.length, 1);
  assert.throws(() => visualRequest('local', prompt, [], false, false));
  assert.throws(() => visualResult({ applies: true, action: 'delete', evidence: 'blue' }));
  assert.deepEqual(visualResult({ applies: true, action: 'review', evidence: ' ' }), { item0: 'default' });
  queue.defer(first);
  assert.equal(queue.next(false).rows[0].id, 2);
  const result = visualResult({ applies: true, action: 'review', evidence: 'Синий квадрат' });
  assert.equal(queue.commit(first, result), true);
  assert.equal(details(db, 1).personalReason, 'Синий квадрат');
  for (let i = 2; i <= 5; i++) queue.commit(queue.next(false), result);
  assert.equal(details(db, 3).decision, 'keep');
  assert.equal(details(db, 4).favourite, 1);
  assert.equal(details(db, 5).visibility, 1);
  assert.equal(preferences(db).pending, 0);
  savePrompt(db, prompt, false);
  assert.equal(details(db, 1).personalReason, null);
  savePrompt(db, prompt);
  assert.equal(queue.commit(first, result), false);
  assert.equal(preferences(db).pending, 5);
});

test('an upgrade never silently schedules a full-library visual pass', t => {
  const db = library(t);
  setSetting(db, 'personalPrompt', 'Keep concerts');
  assert.equal(preferences(db).visual, false);
  db.exec("UPDATE photos SET personal='keep'");
  assert.equal(preferences(db).pending, 0);
  assert.equal(savePrompt(db, 'Keep concerts', true).pending, 5);
});

test('stopping a recheck retains finished choices and still checks new arrivals after restart', t => {
  const db = library(t);
  const rule = 'Keep concerts';
  const queue = preferenceQueue(db);
  const { revision } = savePrompt(db, rule);
  queue.commit(queue.next(false), { item0: 'keep' });
  const running = queue.next(false);
  const stopped = savePrompt(db, rule, true, { action: 'stop', revision });
  assert.equal(stopped.pending, 0);
  assert.equal(queue.commit(running, { item0: 'review' }), false);
  assert.equal(details(db, 1).personal, 'keep');
  const restart = preferenceQueue(db);
  assert.equal(restart.next(false), null);
  db.exec(`INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,analysis_state,private)
    VALUES(1,'new','new',1,1,'photo','ready','ready',0)`);
  assert.equal(restart.next(false).rows[0].id, 6);
  assert.throws(() => savePrompt(db, rule, true, { action: 'stop', revision }));
  const resumed = savePrompt(db, rule, true, { action: 'resume', revision: stopped.revision });
  assert.equal(resumed.pending, 5);
  assert.equal(savePrompt(db, 'Keep trips', true, { action: 'new' }).pending, 0);
  assert.equal(details(db, 1).personal, null);
  assert.equal(details(db, 3).decision, 'keep');
});
