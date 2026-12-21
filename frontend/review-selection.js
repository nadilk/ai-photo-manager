import { reviewLimit } from '../shared/library.js';

export function eligible(photo, series) {
  return !photo.favourite && (!series || (!photo.series_pick && photo.decision !== 'keep'));
}

// Use the actual visible area below the sticky toolbar, never the API page.
// A sliver of a card at the bottom is not enough to judge the photo.
export function onScreen(cards, top, bottom) {
  const ids = new Set();
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (rect.top >= bottom) break;
    if (rect.height > 0 && rect.top >= top && rect.bottom <= bottom)
      ids.add(Number(card.dataset.reviewId));
  }
  return ids;
}

// Never silently truncate a range, or change a selection on scroll.
export function extendSelection(current, additions) {
  const ids = new Set(current);
  for (const photo of additions) {
    ids.add(photo.id);
    if (ids.size > reviewLimit) return null;
  }
  return [...ids];
}

export function toggleReview(photos, current, id, anchor, series) {
  const end = photos.findIndex((p) => p.id === id);
  if (end < 0 || photos[end].favourite) return current;
  if (current.includes(id)) return current.filter((value) => value !== id);
  if (anchor != null && current.includes(anchor)) {
    const start = photos.findIndex((p) => p.id === anchor);
    if (start >= 0) {
      const range = photos.slice(Math.min(start, end), Math.max(start, end) + 1);
      return extendSelection(current, range.filter((p) => eligible(p, series)));
    }
  }
  return extendSelection(current, [photos[end]]);
}
