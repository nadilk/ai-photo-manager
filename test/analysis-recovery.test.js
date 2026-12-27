import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { openDatabase, previewKey, setSetting } from '../server/db.js';
import { modelResult } from '../server/model.js';
import { refineTopics } from '../server/topic-review.js';
import { upgradeObservations } from '../server/upgrade-observations.js';

const caption = 'Скриншот с телефона';
const raw = {
  caption, category: 'portraits', extraTopics: [], privacy: 'public', portrait: 'not_posed',
  scores: { sharpness: 7, lighting: 6, composition: 7, moment: 7 }, event: '', issues: [],
};
const photo = { ...modelResult(raw, 'photo'), kind: 'photo' };

test('resolve a generic screenshot before deciding whether a portrait check is still relevant', async () => {
  for (const [medium, label, expected, category] of [
    [{ scene: 'screen' }, caption, ['medium'], 'screens'],
    [{ scene: 'physical', caption: 'Портрет в парке' }, caption, ['medium'], 'portraits'],
    [{ scene: 'unclear' }, caption, ['medium', 'screenPortrait'], 'portraits'],
    [{ scene: 'screen' }, 'Скриншот, человек перед монитором', ['medium', 'screenPortrait'], 'portraits'],
    [{ scene: 'physical', caption: 'Человек смотрит на экран телевизора' },
      caption, ['medium', 'screenPortrait'], 'portraits'],
  ]) {
    const calls = [];
    const result = await refineTopics({ ...photo, label }, topic => {
      calls.push(topic);
      return topic === 'medium' ? medium : 'clearFace';
    });
    assert.deepEqual(calls, expected, medium.caption ?? label);
    assert.equal(result.category, category);
    if (medium.scene === 'physical') {
      assert.equal(result.label, medium.caption);
      assert.equal(JSON.parse(result.facts).observedLabel, label);
    }
    assert.equal(await refineTopics(result, assert.fail), result);
  }
});

test('a corrected caption can introduce a new topic check on the same pass', async () => {
  const calls = [];
  const result = await refineTopics({
    ...modelResult({ ...raw, category: 'tech' }, 'photo'), kind: 'photo',
  }, topic => {
    calls.push(topic);
    return topic === 'medium' ? { scene: 'physical', caption: 'Экран тренажёра' } : 'readout';
  });
  assert.deepEqual(calls, ['medium', 'workout']);
  assert.equal(JSON.parse(result.facts).topicChecks.workout, 'readout');
});

// Run the real queue, retries and SQLite commits. The worker replaces fetch
// before importing the service, so no requests reach a running model.
async function syntheticWorker() {
  const { parentPort, workerData: data } = await import('node:worker_threads');
  globalThis.fetch = async (url, options) => {
    if (url.pathname === '/api/tags') return Response.json({ models: [{ name: data.photoModel }] });
    if (url.pathname === '/api/show') return Response.json({ capabilities: ['vision'] });
    if (url.pathname !== '/api/chat') throw new Error('Unexpected model route');
    const fields = JSON.parse(options.body).format.properties;
    const stage = fields.scores ? 'catalog' : fields.attire ? 'selection' : fields.caption ? 'medium' :
      fields.features ? 'detail' : fields.scene?.enum.includes('clearFace') ? 'portrait' : 'attire';
    parentPort.postMessage({ stage });
    if (data.mode === 'offline' && stage === 'medium') return new Response(null, { status: 404 });
    if (data.mode === 'pause' && stage === 'medium')
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
    const answer = {
      catalog: data.raw,
      selection: { attire: data.mode === 'attire' ? 'ambiguous' : 'ordinary', setting: 'other', purpose: 'memory' },
      portrait: { scene: 'clearFace' },
    }[stage];
    return Response.json({ done: true, message: { content: stage === data.mode ? '{}' : JSON.stringify(answer ?? {}) } });
  };
  await import(data.entry);
}

async function analyze(t, mode) {
  const base = process.env.PHOTO_DATA_DIR || tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'analysis-test-'));
  const media = join(root, 'media'), previews = join(root, 'previews');
  const database = join(root, 'database', 'test.sqlite');
  await Promise.all([media, previews, join(root, 'database')].map(dir => mkdir(dir)));
  const db = openDatabase(database);
  let worker;
  t.after(async () => {
    await worker?.terminate();
    db.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const file = join(media, 'test.jpg');
  const image = sharp({ create: { width: 128, height: 128, channels: 3, background: '#888' } });
  await image.jpeg().toFile(file);
  const { size, mtimeMs } = await stat(file);
  const modified = Math.trunc(mtimeMs);
  const key = join(previews, previewKey({ id: 1, size, modified }));
  await image.jpeg().toFile(key + '.jpg');
  await image.webp().toFile(key + '.webp');
  upgradeObservations(db);
  db.prepare('INSERT INTO sources(path) VALUES(?)').run(media);
  db.prepare("INSERT INTO photos(source_id,path,name,size,modified,kind,media_state) " +
    "VALUES(1,?,'test.jpg',?,?,'photo','ready')").run(file, size, modified);
  if (mode === 'replay') {
    const facts = { ...JSON.parse(photo.facts), selection: { purpose: 'record' }, pendingTopics: 1 };
    db.prepare("UPDATE photos SET analysis_state='retry',private=0,category='screens',label=?,facts=?," +
      "score=8,decision='keep',favourite=1").run(caption, JSON.stringify(facts));
  }
  const calls = [];
  const row = db.prepare('SELECT * FROM photos WHERE id=1');
  worker = new Worker('(' + syntheticWorker.toString() + ')()', {
    eval: true, stderr: true,
    workerData: { database, previews, geography: root, mode, photoModel: 'synthetic',
      entry: new URL('../server/worker.js', import.meta.url).href,
      raw: { ...raw, caption: 'Скриншот, крупный план лица' }, ollamaUrl: 'http://127.0.0.1:1' },
  });
  worker.stderr.resume();
  await new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', status => {
      if (status.stage) {
        calls.push(status.stage);
        if (mode === 'pause' && status.stage === 'medium') {
          setSetting(db, 'paused', '1');
          worker.postMessage({ type: 'control' });
        }
      } else if (mode === 'pause' && calls.includes('medium') && !status.running) resolve();
      else if (status.modelProblem === 'runtime' || ['ready', 'error'].includes(row.get().analysis_state)) resolve();
    });
  });
  return { calls, saved: row.get() };
}

test('recoverable topic and detail failures do not skip selection or lighting', { timeout: 15000 }, async t => {
  const { calls, saved } = await analyze(t, 'optional');
  assert.deepEqual(calls, ['catalog', 'medium', 'medium', 'portrait', 'selection', 'detail', 'detail']);
  assert.equal(saved.analysis_state, 'ready');
  const facts = JSON.parse(saved.facts);
  assert.equal(facts.topicChecks.medium, undefined);
  assert.equal(facts.faceCrop, undefined);
  assert.equal(facts.backlightCheck.answer, 'not_candidate');
  assert.equal(facts.selection.purpose, 'memory');
});

test('a failed optional topic on replay preserves the card and user choices', { timeout: 15000 }, async t => {
  const { calls, saved } = await analyze(t, 'replay');
  assert.deepEqual(calls, ['medium', 'medium', 'portrait']);
  assert.equal(saved.analysis_state, 'ready');
  assert.equal(saved.decision, 'keep');
  assert.equal(saved.favourite, 1);
  assert.equal(saved.score, 8);
  assert.equal(JSON.parse(saved.facts).pendingTopics, undefined);
});

for (const stage of ['catalog', 'selection', 'attire', 'offline', 'pause']) {
  test('an interrupted or incomplete analysis cannot publish a card for ' + stage, { timeout: 15000 }, async t => {
    const { calls, saved } = await analyze(t, stage);
    const interrupted = stage === 'offline' || stage === 'pause';
    assert.equal(saved.analysis_state, interrupted ? 'pending' : 'error');
    assert.equal(saved.private, null);
    if (interrupted) assert.deepEqual(calls, ['catalog', 'medium']);
    else assert.deepEqual(calls.slice(-2), [stage, stage]);
  });
}
