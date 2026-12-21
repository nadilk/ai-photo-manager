// A failed lazy image stays broken across Vue updates when its URL is unchanged.
// Retry only that image, keeping the exact access scope and version.
const retries = new WeakMap();
const delays = [500, 2000];

export function retryThumbnail({ target }) {
  if (!(target instanceof HTMLImageElement)) return;
  const src = target.getAttribute('src');
  if (!/^\/api\/(?:photos\/\d+\/thumb|faces\/\d+)(?:\?|$)/.test(src)) return;
  const previous = retries.get(target);
  const count = previous?.src === src ? previous.count : 0;
  if (count >= delays.length) return;
  const attempt = { src, count: count + 1 };
  retries.set(target, attempt);
  setTimeout(() => {
    if (
      target.isConnected &&
      retries.get(target) === attempt &&
      !target.naturalWidth &&
      target.getAttribute('src') === src
    )
      target.src = src;
  }, delays[count]);
}
