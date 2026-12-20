import test from 'node:test';
import assert from 'node:assert/strict';
import { ollama, ModelUnavailable } from '../server/model.js';

const api = ollama('http://127.0.0.1:11434');

test('a rejected screenshot needs a replacement description or stays uncertain', async (t) => {
  const answers = [
    { scene: 'physical', caption: '  Фрукты на столе  ' },
    { scene: 'physical', caption: ' ' },
    { scene: 'screen', caption: 'Игнорировать' },
  ];
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.deepEqual(JSON.parse(body).format.required, ['scene', 'caption']);
    return Response.json({ done: true, message: { content: JSON.stringify(answers.shift()) } });
  });
  const check = () => api.checkTopic('local', ['abc'], new AbortController().signal, 'medium');
  assert.deepEqual(await check(), { scene: 'physical', caption: 'Фрукты на столе' });
  assert.deepEqual(await check(), { scene: 'unclear' });
  assert.deepEqual(await check(), { scene: 'screen' });
});

test('recover a dropped inference without resending earlier analysis or changing the payload', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    calls.push([url.pathname, body]);
    if (calls.length === 1) throw new TypeError('socket closed');
    return Response.json({ done: true, message: { content: '{"scene":"food"}' } });
  });
  assert.equal(
    await api.checkTopic('local', ['abc'], new AbortController().signal, 'food'),
    'food',
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
});

test('pausing during recovery cancels the next inference', async (t) => {
  const controller = new AbortController();
  const fake = t.mock.method(globalThis, 'fetch', async () => {
    setTimeout(() => controller.abort(), 40);
    return Response.json({ error: 'unavailable' }, { status: 503 });
  });
  await assert.rejects(api.checkTopic('local', [], controller.signal, 'food'), {
    name: 'AbortError',
  });
  assert.equal(fake.mock.callCount(), 1);
});

test('a missing model and a failed metadata check reach the monitor immediately', async (t) => {
  const fake = t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json({}, { status: url.pathname === '/api/tags' ? 500 : 404 }),
  );
  await assert.rejects(api.list(), ModelUnavailable);
  await assert.rejects(
    api.checkTopic('local', [], new AbortController().signal, 'food'),
    ModelUnavailable,
  );
  assert.equal(fake.mock.callCount(), 2);
});
