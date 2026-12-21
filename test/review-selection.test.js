import test from 'node:test';
import assert from 'node:assert/strict';
import { eligible, extendSelection, onScreen, toggleReview } from '../frontend/review-selection.js';
import { reviewLimit } from '../shared/library.js';

test('viewport excludes covered or partially visible cards after infinite scroll', () => {
  const cards = [60, 160, 260, 360, 460].map((top, i) => ({
    dataset: { reviewId: String(240 + i) },
    getBoundingClientRect: () => ({ top, height: 100, bottom: top + 100 }),
  }));
  assert.deepEqual([...onScreen(cards, 120, 440)], [241,242]);
});

test('series ranges skip picks, favourites and retained shots in both directions', () => {
  const photos = [{id: 1}, {id: 2, favourite: 1}, {id: 3, decision:'keep'},
    {id: 4, series_pick: 2}, {id: 5}, {id: 6}];
  assert.deepEqual(photos.filter((p) => eligible(p, true)).map((p) => p.id), [1,5,6]);
  assert.deepEqual(toggleReview(photos, [6], 1, 6, true), [6,1,5]);
  assert.deepEqual(toggleReview(photos, [1], 6, 1, true), [1,5,6]);
  assert.deepEqual(toggleReview(photos, [1], 2, null, false), [1]);
  assert.deepEqual(toggleReview(photos, [1], 6, 5, false), [1,6]);
  assert.deepEqual(toggleReview(photos, [6], 6, null, false), []);
});

test('a range exceeding the server limit leaves the previous selection intact', () => {
  const photos = Array.from({ length: reviewLimit + 1 }, (_, id) => ({ id }));
  const current = [0];
  assert.equal(toggleReview(photos, current, reviewLimit, 0, false), null);
  assert.equal(extendSelection(current, photos.slice(0, reviewLimit)).length, reviewLimit);
  assert.deepEqual(current, [0]);
});
