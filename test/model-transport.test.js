import test from 'node:test';
import assert from 'node:assert/strict';
import { ollama, ModelUnavailable } from '../server/model.js';

const api = ollama('http://127.0.0.1:11434');

test('series compare complete pages and vehicle areas independently, abstaining on ambiguity', async (t) => {
  const signal = new AbortController().signal;
  const answers = ['body', 'signed', 'signed', 'body', 'id', 'rear', 'cockpit', 'cockpit', 'cockpit', 'other'];
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    requests.push(JSON.parse(body).messages[0]);
    return Response.json({ done: true, message: { content: JSON.stringify({ scene: answers.shift() }) } });
  });
  const compare = (mode, reverse = false) =>
    api.compareSubjects('local', reverse ? ['b', 'a'] : ['a', 'b'], signal, mode, reverse);
  assert.ok(await compare('page'));
  assert.ok(await compare('page', true));
  assert.deepEqual(requests.map((q) => q.images), [['a'], ['b'], ['b'], ['a']]);
  assert.notEqual(requests[0].content, requests[2].content);
  assert.equal(await compare('page'), false);
  assert.ok(await compare('vehicle'));
  assert.equal(await compare('vehicle'), false);
  assert.equal(await compare('vehicle'), false);
  assert.equal(answers.length, 0);
});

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

test('only adjacent identical scene questions and exact visual rule inputs share answers', async t => {
  const local = ollama('http://127.0.0.1:11434');
  const signal = new AbortController().signal;
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    count++;
    const data = JSON.parse(body);
    const answer = data.format.properties.scene ? { scene: 'body' } :
      { applies: true, action: 'review', evidence: 'Blue square' };
    return Response.json({ done: true, message: { content: JSON.stringify(answer) } });
  });
  await local.compareSubjects('local', ['a', 'b'], signal, 'page');
  await local.compareSubjects('local', ['b', 'c'], signal, 'page');
  assert.equal(count, 3);
  await local.compareSubjects('local', ['c', 'd'], signal, 'page', true);
  assert.equal(count, 5);
  const batch = { rows: [{ kind: 'photo' }], visual: true, prompt: 'Blue', revision: '1' };
  const ask = (overrides, image = 'a') => local.personalize('local',
    { ...batch, ...overrides }, signal, () => [image]);
  await ask({});
  await ask({});
  assert.equal(count, 6);
  await ask({}, 'b');
  await ask({ revision: '2' });
  await ask({ prompt: 'Green' });
  assert.equal(count, 9);
});

test('a partial response cannot finish the required caption', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ done: false, message: { content: '{}' } }));
  await assert.rejects(api.analyze('local', ['a'], 'photo', new AbortController().signal), /не завершила/);
});
