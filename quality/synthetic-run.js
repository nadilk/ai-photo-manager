// node quality/synthetic-run.js .build/suite .build/new-run
// Use generated test media only. Never open an existing catalog.
import { createHash } from 'node:crypto';
import {
  constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, utimesSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { libraryStatus } from '../server/catalog.js';
import { getSetting, openDatabase, setSetting } from '../server/db.js';
import { contains, mediaKind } from '../server/files.js';
import { captureTime, sha256 } from '../server/media.js';
import { ollama } from '../server/model.js';
import { evaluate, predictions, qualityContext, validateReference } from './reference.js';
import { printMetrics } from './metrics.js';
import { freezeRun } from './benchmark.js';

const project = realpathSync.native(path.resolve(import.meta.dirname, '..'));
const build = path.join(project, '.build');
const language = 'ru';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// Reject junctions even if a later path component points back into .build.
function checked(file, directory = false) {
  const info = lstatSync(file);
  check(!info.isSymbolicLink() && !path.relative(file, realpathSync.native(file)) &&
    (directory ? info.isDirectory() : info.isFile() && info.nlink === 1),
  'Expected a local path without links.');
  return info;
}

function insideBuild(arg, create = false) {
  const target = path.resolve(arg);
  check(contains(build, target) && target !== build, 'Use a subdirectory of .build.');
  const parts = path.relative(build, target).split(path.sep);
  check(parts.every(part => part && !/[:\\]|[. ]$/.test(part)), 'Invalid local path.');
  checked(build, true);
  if (create) parts.pop();
  let parent = build;
  for (const part of parts) {
    parent = path.join(parent, part);
    checked(parent, true);
  }
  return target;
}

function createDirectory(dir) {
  insideBuild(dir, true);
  mkdirSync(dir);
  checked(dir, true);
  return dir;
}

async function copySuite(suite, run, cases) {
  const source = path.join(suite, 'media');
  checked(source, true);
  const files = readdirSync(source);
  check(files.length === cases.length, 'Media count differs from the reference set.');
  const expected = new Map(cases.map(item => [item.digest, item.kind]));
  const media = createDirectory(path.join(run, 'media'));
  const copies = new Map();
  for (const name of files) {
    const file = path.join(source, name);
    const { mtime } = checked(file);
    const kind = mediaKind(file);
    check(kind, 'Unexpected file in media directory.');
    const digest = await sha256(file);
    check(expected.get(digest) === kind, 'Unexpected media digest, kind or duplicate.');
    expected.delete(digest);
    // The application uses a camera timestamp when EXIF is missing. Keep
    // that signal, stripping all other text (including any clues to labels).
    const capture = captureTime(null, 0, name);
    const stamp = capture.taken_ms == null ? '' : capture.taken.replace(/[-:]/g, '').replace('T', '_') + '-';
    const filename = stamp + digest + path.extname(file).toLowerCase();
    const copy = path.join(media, filename);
    checked(media, true);
    copyFileSync(file, copy, constants.COPYFILE_EXCL);
    checked(copy);
    utimesSync(copy, mtime, mtime);
    copies.set(filename, { digest, modified: checked(copy).mtimeMs });
  }
  return { media, copies };
}

// Verify the actual worker input after probing the local service. Never start
// inference on a partial, extra or changed copy, even if the source was valid.
async function verifyCopies(media, copies) {
  insideBuild(media);
  const expected = new Map(copies);
  for (const name of readdirSync(media)) {
    const file = path.join(media, name);
    const { mtimeMs } = checked(file);
    const digest = await sha256(file);
    const copy = expected.get(name);
    check(copy?.digest === digest && copy.modified === mtimeMs, 'Unexpected or changed worker input.');
    expected.delete(name);
  }
  check(!expected.size, 'Incomplete worker input.');
}

async function processMedia(db, workerData, count) {
  const worker = new Worker(new URL('../server/worker.js', import.meta.url), {
    workerData, stderr: true, env: { ...process.env, PHOTO_DATA_DIR: path.dirname(workerData.database) },
  });
  let state = {}, failure, lastCount = -1;
  // Production can recover a card from a failed optional check. A controlled
  // measurement must not treat that fallback as a fully observed result.
  createInterface({ input: worker.stderr }).on('line', line => {
    if (/^(Optional check|Frame comparison|Video face check|Video reanalysis)\b/.test(line))
      failure = new Error('A worker check failed.');
  });
  worker.on('message', message => {
    if (message.type) return;
    state = message;
    if (state.issue || state.modelProblem || state.selectionFailed || state.previewErrors)
      failure = new Error('Worker reported an analysis or model failure.');
  });
  worker.on('error', error => { failure = error; });
  worker.on('exit', () => { failure ??= new Error('Unexpected worker exit.'); });
  const deadline = Date.now() + (5 + count) * 60000;
  try {
    while (Date.now() < deadline) {
      await delay(200);
      if (failure) throw failure;
      const status = libraryStatus(db);
      check(!status.errors && !status.offline && !status.originDeferred &&
        !status.sources.some(s => s.warning), 'An input or a video check failed.');
      if (lastCount !== status.analyzed) {
        lastCount = status.analyzed;
        console.log('Analyzed', lastCount, '/', count);
      }
      if (state.scanning !== false || state.preparing || state.running || state.recordPending || state.updatingSelection) continue;
      check(status.total === count, 'Incomplete media scan.');
      if (state.modelChecked && status.analyzed === count && !status.originPending &&
          !status.seriesPending && getSetting(db, 'recommendationsAt')) return;
    }
    throw new Error('Analysis did not finish in time.');
  } finally {
    await worker.terminate();
  }
}

async function runSynthetic(args) {
  check(args.length === 2, 'Usage: node quality/synthetic-run.js <suiteDir> <newRunDir>');
  const { PHOTO_MODEL: model, PHOTO_OLLAMA_URL: address } = process.env;
  check(model && address, 'Set PHOTO_MODEL and PHOTO_OLLAMA_URL explicitly.');
  const endpoint = new URL(address);
  if (endpoint.hostname === 'localhost') endpoint.hostname = '127.0.0.1';
  const service = ollama(endpoint);
  const suite = insideBuild(args[0]);
  const run = insideBuild(args[1], true);
  check(!contains(suite, run), 'Keep the run outside the reference suite.');
  const manifest = path.join(suite, 'reference.json');
  checked(manifest);
  const bytes = readFileSync(manifest);
  const reference = JSON.parse(bytes);
  check(reference.synthetic === true, 'Only explicitly synthetic reference sets are supported.');
  const cases = validateReference(reference);
  check(cases.every(item => item.expect.personal === undefined), 'Personal rules are disabled.');
  const fingerprint = createHash('sha256').update(bytes).digest('hex');

  createDirectory(run);
  const { media, copies } = await copySuite(suite, run, cases);
  const inputs = createHash('sha256').update(JSON.stringify([...copies].sort())).digest('hex');
  const modelDigest = async () => (await service.list()).find(entry => entry.name === model)?.digest;
  const digest = await modelDigest();
  check(typeof digest === 'string' && digest, 'A local model with a digest is required.');
  await service.confirmVision(model);
  await verifyCopies(media, copies);
  const data = createDirectory(path.join(run, 'data'));
  const previews = createDirectory(path.join(data, 'previews'));
  const database = path.join(data, 'fototeka.sqlite');
  const tools = path.join(project, 'data', 'tools');
  writeFileSync(database, '', { flag: 'wx' });
  const db = openDatabase(database);
  const startedAt = new Date();
  let context;
  try {
    setSetting(db, 'language', language);
    setSetting(db, 'reviewLearning', '0');
    db.prepare('INSERT INTO sources(path) VALUES(?)').run(media);
    await processMedia(db, {
      database, previews, tools, ffmpeg: path.join(tools, 'ffmpeg.exe'),
      geography: path.join(data, 'geo'), ollamaUrl: endpoint.origin, photoModel: model,
    }, cases.length);
    context = qualityContext(db);
    const rows = predictions(db, cases, context);
    check(!context.reviewLearning && context.ruleMode === 'off' &&
      !db.prepare(`SELECT 1 FROM photos WHERE decision IS NOT NULL OR favourite OR
        manual_private IS NOT NULL OR manual_category IS NOT NULL OR learned_review IS NOT NULL
        OR personal IS NOT NULL`).get(), 'Unexpected personal data.');
    check(rows.size === cases.length && [...rows.values()].every(row => row.model === model) &&
      !evaluate(cases, rows).missing.length, 'Missing or incomplete reference observations.');
  } finally {
    db.close();
  }
  const finishedAt = new Date();
  check(await modelDigest() === digest, 'Model changed during the run.');
  await verifyCopies(media, copies);
  const quality = createDirectory(path.join(run, 'quality'));
  writeFileSync(path.join(quality, 'run.json'), JSON.stringify({
    version: 1, model, digest, language, fingerprint, inputs, startedAt, finishedAt,
    elapsedMs: finishedAt - startedAt, cases: cases.length, context, node: process.version,
    app: JSON.parse(readFileSync(path.join(project, 'package.json'))).version,
  }, null, 2), { flag: 'wx' });
  writeFileSync(path.join(quality, 'reference.json'), bytes, { flag: 'wx' });
  return run;
}

try {
  const run = await runSynthetic(process.argv.slice(2));
  const report = freezeRun(run);
  printMetrics(report.metrics);
  console.log('Failed checks', report.failed.length, 'of', report.checked.length);
  console.log('Completed', run);
} catch (error) {
  console.error('Synthetic run failed:', error.message);
  process.exitCode = 2;
}
