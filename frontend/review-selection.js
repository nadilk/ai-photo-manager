export function eligible(photo, series) {
  return !photo.favourite && (!series || (!photo.series_pick && photo.decision !== 'keep'));
}

// Never silently truncate a range, or change a selection on scroll.
export function extendSelection(current, additions) {
  const ids = new Set(current);
  for (const photo of additions) ids.add(photo.id);
  return [...ids];
}

export function toggleReview(photos, current, id, anchor, series, gallery = false) {
  const end = photos.findIndex((p) => p.id === id);
  if (end < 0 || (!gallery && photos[end].favourite)) return current;
  if (current.includes(id)) return current.filter((value) => value !== id);
  if (anchor != null && current.includes(anchor)) {
    const start = photos.findIndex((p) => p.id === anchor);
    if (start >= 0) {
      const range = photos.slice(Math.min(start, end), Math.max(start, end) + 1);
      return extendSelection(current, range.filter((p) => gallery || eligible(p, series)));
    }
  }
  return extendSelection(current, [photos[end]]);
}
