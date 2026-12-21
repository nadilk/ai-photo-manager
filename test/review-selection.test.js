import test from 'node:test';
import assert from 'node:assert/strict';
import { eligible, extendSelection, toggleReview } from '../frontend/review-selection.js';

test('series ranges skip picks, favourites and retained shots in both directions', () => {
  const photos = [
    { id: 1 },
    { id: 2, favourite: 1 },
    { id: 3, decision: 'keep' },
    { id: 4, series_pick: 2 },
    { id: 5 },
    { id: 6 },
  ];
  assert.deepEqual(
    photos.filter((p) => eligible(p, true)).map((p) => p.id),
    [1, 5, 6],
  );
  assert.deepEqual(toggleReview(photos, [6], 1, 6, true), [6, 1, 5]);
  assert.deepEqual(toggleReview(photos, [1], 6, 1, true), [1, 5, 6]);
  assert.deepEqual(toggleReview(photos, [1], 2, null, false), [1]);
  assert.deepEqual(toggleReview(photos, [1], 6, 5, false), [1, 6]);
  assert.deepEqual(toggleReview(photos, [6], 6, null, false), []);
});

test('a range across many pages is never truncated and leaves the original untouched', () => {
  const photos = Array.from({ length: 4000 }, (_, id) => ({ id }));
  const current = [0];
  assert.equal(toggleReview(photos, current, 3999, 0, false).length, 4000);
  assert.equal(extendSelection(current, photos).length, 4000);
  assert.deepEqual(current, [0]);
});
