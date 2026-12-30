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

const card = {
  caption: 'A green valley', event: '', category: 'outdoors', extraTopics: [],
  portrait: 'not_posed', privacy: 'public', issues: [],
  scores: { sharpness: 7, lighting: 6, composition: 7, moment: 8 },
};
const verdict = { purpose: 'memory', attire: 'ordinary', setting: 'other' };
const answer = value => Response.json({ done: true, message: { content: JSON.stringify(value) } });

test('descending series reuse either side while preserving independent votes', async t => {
  const local = ollama('http://127.0.0.1:11434');
  const frames = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const data = JSON.parse(body);
    const [frame] = data.messages[0].images;
    frames.push(frame);
    const page = data.format.properties.scene.enum.includes('body');
    return answer({ scene: page ? (frame === 'c' ? 'signed' : 'body') : 'rear' });
  });
  const pair = (ids, reverse = false, name = 'local', mode = 'page') =>
    local.compareSubjects(name, [...ids], new AbortController().signal, mode, reverse);
  assert.ok(await pair('cd'));
  assert.ok(await pair('dc', true));
  assert.ok(await pair('bc'));
  assert.ok(await pair('cb', true));
  assert.equal(await pair('ab'), false);
  assert.deepEqual(frames.splice(0), ['c', 'd', 'd', 'c', 'b', 'b', 'a']);
  await pair('ab');
  await pair('bc', false, 'other');
  await pair('cd', false, 'other', 'vehicle');
  await pair('bc', false, 'other', 'vehicle');
  local.endPass();
  await pair('ab', false, 'other', 'vehicle');
  assert.deepEqual(frames, ['a', 'b', 'b', 'c', 'c', 'd', 'b', 'a', 'b']);
});

test('timeouts, cancellation and invalid votes never publish partial series answers', async t => {
  const local = ollama('http://127.0.0.1:11434');
  const frames = [];
  let controller;
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const [frame] = JSON.parse(body).messages[0].images;
    frames.push(frame);
    if (frame === 'timeout') throw new DOMException('deadline', 'TimeoutError');
    if (frame === 'stop') controller.abort();
    return answer({ scene: frame === 'bad' ? 'invalid' : 'body' });
  });
  for (const [frame, error] of [
    ['timeout', ModelUnavailable],
    ['stop', { name: 'AbortError' }],
    ['bad', /уточнить/],
  ]) {
    controller = new AbortController();
    const compare = (pair, signal) => local.compareSubjects('local', pair, signal, 'page');
    await assert.rejects(compare(['a', frame], controller.signal), error);
    await compare(['b', 'a'], new AbortController().signal);
    await assert.rejects(compare(['a', 'c'], AbortSignal.abort()), { name: 'AbortError' });
    assert.deepEqual(frames.splice(0), ['a', frame, 'b', 'a']);
    local.endPass();
  }
});

test('only byte-identical primary inputs share observations within a pass', async t => {
  let language = 'ru';
  const local = ollama('http://127.0.0.1:11434', () => language);
  const fake = t.mock.method(globalThis, 'fetch', async (_, { body }) =>
    answer(JSON.parse(body).format.properties.scores ? card : verdict));
  const signal = new AbortController().signal;
  const main = (frames, model = 'local', retry = false) =>
    local.analyze(model, frames, 'video', signal, retry);
  const first = await main(['a','b']);
  first.private = 1;
  assert.equal((await main(['a','b'])).private, 0);
  const initial = await local.inspect('local', ['a','b'], signal, 'video');
  initial.purpose = 'fragment';
  assert.equal((await local.inspect('local', ['a','b'], signal, 'video')).purpose, 'memory');
  assert.equal(fake.mock.callCount(), 2);
  await local.inspect('local', ['a','b'], signal, 'photo');
  await main(['b','a']);
  await main(['a','c']);
  await main(['a','b'], 'other');
  language = 'en';
  assert.equal(JSON.parse((await main(['a','b'])).facts).language, 'en');
  await main(['a','b'], 'local', true);
  await main(['a','b'], 'local', true);
  assert.equal(fake.mock.callCount(), 9);
  await assert.rejects(local.inspect('local', ['a','b'], AbortSignal.abort(), 'video'), { name: 'AbortError' });
  local.endPass();
  await main(['a','b']);
  assert.equal(fake.mock.callCount(), 10);
});

test('a long pass evicts old observations and retains the most recent inputs', async t => {
  const local = ollama('http://127.0.0.1:11434');
  const fake = t.mock.method(globalThis, 'fetch', async () => answer(verdict));
  for (let i = 0; i <= 256; i++) await local.inspect('local', [String(i)]);
  await local.inspect('local', ['256']);
  assert.equal(fake.mock.callCount(), 257);
  await local.inspect('local', ['0']);
  assert.equal(fake.mock.callCount(), 258);
});

test('invalid and cancelled answers never enter the observation cache', async t => {
  const local = ollama('http://127.0.0.1:11434');
  const stop = new AbortController();
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++n === 1) return answer({ ...verdict, purpose: 'unknown' });
    if (n === 2) stop.abort();
    return answer(verdict);
  });
  await assert.rejects(local.inspect('local', ['x'], stop.signal), /Неполный/);
  await assert.rejects(local.inspect('local', ['x'], stop.signal), { name: 'AbortError' });
  assert.deepEqual(await local.inspect('local', ['x']), verdict);
  assert.equal(n, 3);
});

test('a model refresh retires pending observations and the shared frame of a series', async t => {
  const local = ollama('http://127.0.0.1:11434');
  const signal = new AbortController().signal;
  const wait = Promise.withResolvers();
  const second = Promise.withResolvers();
  const frames = [];
  let inspections = 0;
  t.mock.method(globalThis, 'fetch', async (url, {body}) => {
    if (url.pathname === '/api/show') return Response.json({ capabilities: ['vision'] });
    const data = JSON.parse(body);
    if (data.format.properties.purpose) {
      if (++inspections === 1) await wait.promise;
      return answer(verdict);
    }
    frames.push(data.messages.at(-1).images[0]);
    if (frames.length === 2) {
      second.resolve();
      await wait.promise;
      return answer({ scene: 'signed' });
    }
    return answer({ scene: 'body' });
  });
  const old = local.inspect('local', ['a'], signal);
  const pair = local.compareSubjects('local', ['a','b'], signal, 'page');
  await second.promise;
  await local.confirmVision('local');
  wait.resolve();
  await Promise.all([old, pair]);
  await local.inspect('local', ['a'], signal);
  assert.equal(inspections, 2);
  assert.equal(await local.compareSubjects('local', ['b','c'], signal, 'page'), false);
  assert.deepEqual(frames, ['a','b','b','c']);
});

test('subject confirmation reuses frames without replacing the original privacy or purpose vote', async t => {
  const local = ollama('http://127.0.0.1:11434');
  const requests = [];
  const first = { attire: 'underwear', setting: 'other', purpose: 'memory' };
  const second = { attire: 'ordinary', setting: 'other', purpose: 'record' };
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    requests.push(JSON.parse(body).messages);
    const answer = requests.length === 1 ? first : second;
    return Response.json({ done: true, message: { content: JSON.stringify(answer) } });
  });
  const args = ['local', ['one', 'two'], new AbortController().signal, 'video'];
  assert.deepEqual(await local.inspect(...args), first);
  assert.equal(await local.confirmsInformation(...args), true);
  assert.deepEqual(await local.inspect(...args), first);
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0][0].content, requests[1][0].content);
  assert.deepEqual(requests[0][1], requests[1][1]);
});
