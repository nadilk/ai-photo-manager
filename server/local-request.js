// A link from another site may open the shell. Only the resulting local
// document can request the library, including thumbnails and event streams.
export function localRequest(req, res, next) {
  const host = req.get('host');
  if (!host || !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
    return res.status(403).end();
  }
  const origin = req.get('origin');
  const openLibrary =
    req.method === 'GET' &&
    req.path === '/' &&
    req.get('sec-fetch-mode') === 'navigate' &&
    req.get('sec-fetch-dest') === 'document';
  if (
    (origin && origin !== 'http://' + host) ||
    (req.get('sec-fetch-site') === 'cross-site' && !openLibrary)
  ) {
    return res.status(403).end();
  }
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cross-Origin-Resource-Policy', 'same-origin');
  res.set('X-Frame-Options', 'DENY');
  return next();
}
