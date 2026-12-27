import assert from 'node:assert/strict';
import test from 'node:test';
import { matchPreferences } from '../server/personal.js';

const photo = { kind: 'photo', visibility: 0 };

for (const english of [false, true]) {
  const lang = english ? 'EN' : 'RU';
  const prompt = english
    ? 'Review instrument readings. Keep kitchen scale readings and workout results.'
    : 'Показания приборов на разбор. Сохраняй показания кухонных весов и результаты тренировок.';
  const scale = english ? 'Kitchen scales' : 'Кухонные весы';
  const workout = english ? 'Fitness tracker display' : 'Экран фитнес-трекера';
  const gauge = english ? 'Pressure gauge' : 'Манометр';

  test(lang + ' confirmation separates measurement facts from owner exceptions', async () => {
    const rows = [
      { ...photo, label: scale, scale: 'readout' },
      { ...photo, label: workout, workout: 'readout' },
      { ...photo, label: gauge },
      { ...photo, label: english ? 'Digital scales' : 'Электронные весы', scale: 'readout' },
    ];
    const requests = [];
    const answers = [
      { action: 'keep', evidence: scale },
      { action: 'keep', evidence: workout },
      { action: 'review', evidence: gauge },
      { action: 'default', evidence: '' },
    ];
    const result = await matchPreferences('local', { prompt, rows }, async (body) => {
      if (body.format.properties.matches) return { matches: [] };
      const [system, user] = body.messages;
      assert.match(system.content, english ? /exceptions take priority/i : /исключения приоритетны/i);
      assert.doesNotMatch(system.content, /сначала примени основное|ответь review|исключения .*не применяются/i);
      const data = JSON.parse(user.content);
      assert.equal(data.rule ?? data.правило, prompt);
      assert.deepEqual(Object.keys(data).sort(), english
        ? ['description', 'kind', 'readings', 'rule'] : ['readings', 'описание', 'правило']);
      requests.push(data.readings);
      return answers.shift();
    }, async row => {
      assert.equal(row.label, gauge);
      return true;
    }, english);
    assert.deepEqual(requests, [{ weight: true }, { workout: true }, { gauge: true }, { weight: true }]);
    assert.deepEqual(Object.values(result), ['keep', 'keep', 'review', 'default']);
  });

  test(lang + ' a shortlist hit does not imply a verified measurement', async () => {
    const rows = [
      { ...photo, label: scale, scale: 'other' },
      { ...photo, label: workout, workout: 'other' },
      { ...photo, label: gauge },
      { ...photo, label: scale, scale: 'readout', visibility: 1 },
      { ...photo, label: workout, workout: 'readout', kind: 'video' },
      { ...photo, label: english ? 'Speedometer shows 50 mph' : 'Спидометр показывает 50 км/ч' },
    ];
    const readings = [];
    const result = await matchPreferences('local', { prompt, rows }, async body => {
      if (body.format.properties.matches) return { matches: [1, 2, 3, 4, 5, 6] };
      readings.push(JSON.parse(body.messages[1].content).readings);
      return { action: 'default', evidence: '' };
    }, async row => {
      assert.equal(row.label, gauge);
      return false;
    }, english);
    assert.deepEqual(readings, [
      { weight: false }, { workout: false }, { gauge: false }, undefined, undefined, undefined,
    ]);
    assert.ok(Object.values(result).every(action => action === 'default'));
  });
}

test('evidence is literal and cannot match only part of a different word', async () => {
  const rows = ['Скотч', 'Carpet', 'Скотч и кот', 'A car.', 'XX (1.5)', 'XX (1a5)']
    .map(label => ({ ...photo, label }));
  const quotes = ['кот', 'car', 'кот', 'car', 'XX (1.5)', 'XX (1.5)'];
  const result = await matchPreferences('local', { rows, prompt: 'Кот, car, XX (1.5) на разбор' },
    async body => body.format.properties.matches ? { matches: [1, 2, 3, 4, 5, 6] }
      : { action: 'review', evidence: quotes.shift() });
  assert.deepEqual(Object.values(result), ['default', 'default', 'review', 'review', 'review', 'default']);
});

test('confirmed subjects skip redundant shortlisting but still require the owner decision', async () => {
  const rows = [{ ...photo, label: 'Экран фитнес-трекера', workout: 'readout' }];
  let calls = 0;
  const result = await matchPreferences('local', { prompt: 'Показания приборов на разбор', rows },
    async body => {
      calls++;
      assert.ok(body.format.properties.action);
      return { action: 'default', evidence: '' };
    }, assert.fail);
  assert.equal(calls, 1);
  assert.equal(result.item0, 'default');
});
