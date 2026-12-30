import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';

const execute = promisify(execFile);
const hash = input => createHash('sha256').update(input).digest('hex');
const tag = 'synthetic:1';

async function fixture(t) {
  const build = resolve('.build');
  mkdirSync(build, { recursive: true });
  const dir = mkdtempSync(join(build, 'synthetic-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const suite = join(dir, 'suite'), media = join(suite, 'media'), run = join(dir, 'run');
  mkdirSync(media, { recursive: true });
  const image = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#287' } })
    .jpeg().toBuffer();
  const file = join(media, 'secret-answer.jpg');
  writeFileSync(file, image);
  const item = { id: 'Q001', digest: hash(image), kind: 'photo', split: 'holdout',
    note: 'hidden-annotation', expect: { private: false } };
  const manifest = join(suite, 'reference.json');
  function save(cases = [item], synthetic = true) {
    writeFileSync(manifest, JSON.stringify({ version: 1, synthetic, cases }));
  }
  save();
  const env = { ...process.env, PHOTO_MODEL: tag, PHOTO_OLLAMA_URL: 'http://127.0.0.1:1',
    PHOTO_DATA_DIR: join(dir, 'unused'), PHOTO_QUALITY_DIR: join(dir, 'unused') };
  const cli = (input = suite, output = run, settings = {}) => execute(process.execPath,
    ['quality/synthetic-run.js', input, output], { env: { ...env, ...settings }, windowsHide: true, timeout: 30000 });
  return { dir, suite, media, run, file, item, save, manifest, cli, env };
}

async function mockModel(t, mode) {
  const chats = [];
  let checks = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const send = json => res.end(JSON.stringify(json));
    if (req.url === '/api/tags') {
      const digest = mode === 'changed' && ++checks > 2 ? 'b'.repeat(64) : 'a'.repeat(64);
      return send({ models: [{ name: tag, digest }] });
    }
    if (req.url === '/api/show') {
      if (typeof mode === 'function') mode();
      return send({ capabilities: ['vision'] });
    }
    if (req.url !== '/api/chat') return res.writeHead(404).end();
    chats.push(body);
    const answer = mode === 'incomplete' ? {} : {
      caption: 'Тестовый фон', category: 'everyday', extraTopics: [], privacy: 'public',
      event: '', portrait: 'not_posed', issues: [], attire: 'ordinary', setting: 'other',
      purpose: 'memory', scores: { sharpness: 7, lighting: 8, composition: 7, moment: 7 },
    };
    send({ done: true, message: { content: JSON.stringify(answer) } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { chats, url: 'http://127.0.0.1:' + server.address().port };
}

test('synthetic CLI runs a real worker on isolated copies and produces a complete quality snapshot', async t => {
  const { dir, run, file, item, manifest, cli, env } = await fixture(t);
  const { url, chats } = await mockModel(t);
  await cli(undefined, undefined, { PHOTO_OLLAMA_URL: url });
  assert.ok(chats.some(body => JSON.parse(body).format.properties.scores));
  for (const body of chats) assert.doesNotMatch(body, /hidden-annotation|secret-answer/);
  assert.equal(hash(readFileSync(file)), item.digest);
  assert.equal(existsSync(join(dir, 'unused')), false);
  const quality = join(run, 'quality'), data = join(run, 'data');
  assert.deepEqual(readFileSync(join(quality, 'reference.json')), readFileSync(manifest));
  const snapshot = JSON.parse(readFileSync(join(quality, 'run.json')));
  assert.equal(snapshot.fingerprint, hash(readFileSync(manifest)));
  assert.equal(snapshot.model, tag);
  assert.equal(snapshot.digest, 'a'.repeat(64));
  assert.equal(snapshot.context.reviewLearning, false);
  assert.equal(snapshot.context.ruleMode, 'off');
  const report = JSON.parse(readFileSync(join(quality, 'report.json')));
  assert.deepEqual(report.run, snapshot);
  assert.deepEqual(report.missing, []);
  assert.ok(existsSync(join(quality, 'report.html')));
  const db = new DatabaseSync(join(data, 'fototeka.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('SELECT * FROM photos').get();
    assert.equal(row.analysis_state, 'ready');
    assert.equal(row.decision, null);
    assert.equal(row.path, join(run, 'media', item.digest + '.jpg'));
  } finally {
    db.close();
  }
  const result = await execute(process.execPath, ['quality/run.js'], { windowsHide: true,
    env: { ...env, PHOTO_DATA_DIR: data, PHOTO_QUALITY_DIR: quality } });
  assert.match(result.stdout, /incomplete 0 of 1/);
});

test('preserve camera timestamps without sending filenames or annotation hints to the model', async t => {
  const { media, file, cli, run } = await fixture(t);
  renameSync(file, join(media, 'IMG_20201002_123456-secret-answer.jpg'));
  const { url, chats } = await mockModel(t);
  await cli(undefined, undefined, { PHOTO_OLLAMA_URL: url });
  for (const body of chats) assert.doesNotMatch(body, /secret-answer|20201002/);
  const db = new DatabaseSync(join(run, 'data', 'fototeka.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('SELECT taken_ms,name FROM photos').get();
    assert.equal(row.taken_ms, new Date(2020, 9, 2, 12, 34, 56).valueOf());
    assert.doesNotMatch(row.name, /secret/);
  } finally { db.close(); }
});

test('reject existing output, junctions, hard links and unsafe locations before contacting a model', async t => {
  const { dir, run, suite, file, cli } = await fixture(t);
  await assert.rejects(cli(suite, resolve('quality')), /subdirectory of .build/);
  await assert.rejects(cli(suite, dir), /EEXIST/);
  await assert.rejects(cli(suite, join(suite, 'output')), /outside the reference suite/);
  const alias = join(dir, 'alias');
  symlinkSync(suite, alias, 'junction');
  await assert.rejects(cli(alias), /without links/);
  await assert.rejects(cli(suite, join(alias, 'run')), /without links/);
  assert.equal(existsSync(run), false);
  linkSync(file, join(dir, 'link.jpg'));
  await assert.rejects(cli(), /without links/);
});

test('reject an external URL, implicit configuration, personal cases and changed media', async t => {
  const { run, item, save, file, cli } = await fixture(t);
  await assert.rejects(cli(undefined, undefined, { PHOTO_OLLAMA_URL: '' }), /explicitly/);
  await assert.rejects(cli(undefined, undefined, { PHOTO_MODEL: '' }), /explicitly/);
  await assert.rejects(cli(undefined, undefined, { PHOTO_OLLAMA_URL: 'http://127.0.0.1@remote.invalid' }), { code: 2 });
  save([item], false);
  await assert.rejects(cli(), /explicitly synthetic/);
  save([{ ...item, expect: { personal: 'keep' } }]);
  await assert.rejects(cli(), /Personal rules/);
  assert.equal(existsSync(run), false);
  save();
  writeFileSync(file, 'changed');
  await assert.rejects(cli(), /Unexpected media digest/);
  assert.equal(existsSync(join(run, 'data')), false);
});

test('verify the staged bytes again before sending any images to the model', async t => {
  const { run, item, cli } = await fixture(t);
  const { url, chats } = await mockModel(t, () => {
    writeFileSync(join(run, 'media', item.digest + '.jpg'), 'replaced');
  });
  await assert.rejects(cli(undefined, undefined, { PHOTO_OLLAMA_URL: url }), /changed worker input/);
  assert.equal(chats.length, 0);
  assert.equal(existsSync(join(run, 'quality')), false);
});

for (const mode of ['incomplete', 'changed']) {
  test('never publish a snapshot after ' + mode + ' model output', async t => {
    const { run, cli } = await fixture(t);
    const { url, chats } = await mockModel(t, mode);
    await assert.rejects(cli(undefined, undefined, { PHOTO_OLLAMA_URL: url }), { code: 2 });
    assert.ok(chats.length > 0);
    assert.equal(existsSync(join(run, 'quality')), false);
  });
}
