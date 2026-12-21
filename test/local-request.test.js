import test from 'node:test';
import assert from 'node:assert/strict';
import { localRequest } from '../server/local-request.js';

function allowed(path, headers, method = 'GET') {
  const req = { path, method, get: (key) => headers[key] };
  const res = { set() {}, status: (code) => ({ end: () => code }) };
  return localRequest(req, res, () => 200);
}

test('a link can open the library but cannot navigate to or embed local assets', () => {
  const host = '127.0.0.1:4318';
  const link = {
    host,
    'sec-fetch-site': 'cross-site',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
  };
  assert.equal(allowed('/', link), 200);
  assert.equal(allowed('/', { host }), 200);
  assert.equal(allowed('/', link, 'POST'), 403);
  for (const patch of [
    { 'sec-fetch-dest': 'iframe' },
    { 'sec-fetch-mode': 'no-cors' },
    { origin: 'https://other.example' },
    { host: 'other.example' },
  ])
    assert.equal(allowed('/', { ...link, ...patch }), 403);
  for (const path of ['/api/photos/1/thumb', '/api/status', '/api/photos/1/video', '/index.html']) {
    assert.equal(allowed(path, link), 403);
    assert.equal(allowed(path, { ...link, 'sec-fetch-dest': 'image' }), 403);
    assert.equal(allowed(path, { host, 'sec-fetch-site': 'same-origin' }), 200);
  }
});
