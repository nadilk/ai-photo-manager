import test from 'node:test';
import assert from 'node:assert/strict';
import { analysisProgress } from '../frontend/progress.js';
import { fileCount } from '../frontend/library.js';

const library = {
  total: 100,
  analyzed: 59,
  errors: 1,
  offline: 9,
  videosPending: 10,
  running: true,
  secondsPhoto: 3,
  secondsVideo: 12,
};

test('analysis counts only processable files and includes video cost', () => {
  assert.deepEqual(analysisProgress(library), {
    total: 90,
    done: 59,
    left: 31,
    percent: 66,
    label: 'Идёт анализ',
    eta: 'Осталось около 3 мин',
  });
  assert.equal(analysisProgress({ total: 17826, analyzed: 17825 }).percent, 99);
  assert.equal(analysisProgress({ total: 6, errors: 6 }).percent, 0);
  assert.equal(analysisProgress({ total: 6, offline: 1, analyzed: 5 }).label, 'Есть пропуски');
});

test('ETA waits for samples and is hidden on pause, completion or errors', () => {
  for (const state of [{ paused: true }, { issue: 'offline' }, { naming: true }, { analyzed: 90 }])
    assert.equal(analysisProgress({ ...library, ...state }).eta, '');
  assert.match(analysisProgress({ ...library, secondsVideo: null }).eta, /Оцениваем/);
  assert.match(analysisProgress({ ...library, videosPending: 0, secondsVideo: null }).eta, /2 мин/);
  assert.equal(analysisProgress({ ...library, paused: true }).label, 'На паузе');
});

test('Russian library counts use the correct forms', () => {
  assert.equal(fileCount(1), '1 файл');
  assert.equal(fileCount(22), '22 файла');
  assert.equal(fileCount(12), '12 файлов');
  assert.equal(fileCount(2, true), '2 папки');
});
