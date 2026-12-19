import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newExamples } from '../quality/sample.js';

test('blind sample excludes seen files, whole bursts and duplicates and includes video', () => {
  const rows = [1, 2, 3, 4, 5, 6, 7].map((id) => ({
    id,
    kind: id === 7 ? 'video' : 'photo',
    digest: String(id === 6 ? 5 : id),
    series_id: id <= 2 ? 1 : id <= 4 ? 2 : null,
    label: 'prediction',
    score: 8,
  }));
  const seen = new Set(['2']);
  assert.deepEqual(newExamples(rows, seen), [
    { id: 7, kind: 'video' },
    { id: 3, kind: 'photo' },
    { id: 5, kind: 'photo' },
  ]);
  assert.equal(newExamples(rows, seen, 2).length, 2);
  assert.equal(seen.size, 1);
});
