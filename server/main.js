import { progressSnapshot } from '../shared/progress.js';
import pkg from '../package.json' with { type: 'json' };
import { message } from './messages.js';
import express from 'express';
import { localRequest } from './local-request.js';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, stat, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import sharp from './sharp.js';
import { learningStatus, reviewExample, setLearning } from './review-learning.js';
import { editCollection } from './albums.js';
import { reviewBatch, recycling, clearHistory, assertEditable, privateRevision, cleanRecycled, cleanMissing, migrateRecycled } from './review.js';
import { previewCopies } from './review-copies.js';
import { playbackCopy } from './playback.js';
import { Worker } from 'node:worker_threads';
import { createServer } from 'node:http';
import { categories } from '../shared/library.js';
import { transaction, openDatabase, getSetting, setSetting, previewKey, visibility } from './db.js';
import { assertSource, contains, folder, revealFile } from './files.js';
import { listPhotos, details, collections } from './catalog.js';
import { statusReader } from './status.js';
import { storiesFor } from './stories.js';
import { ollama, readAiProfile, isAiProfile } from './model.js';
import { desktopSettings } from './desktop-settings.js';
import { editPerson, previewMerge } from './people.js';
import { preferences, savePrompt } from './personal.js';
import { changePreview, describePreview } from './personal-preview.js';
import { notificationCenter, mediaMessage } from './notifications.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const data = path.resolve(process.env.PHOTO_DATA_DIR || path.join(root, 'data'));
const resources = path.resolve(process.env.PHOTO_RESOURCES_DIR || data);
const database = path.join(data, 'fototeka.sqlite');
const previews = path.join(data, 'previews');
let ollamaUrl = process.env.PHOTO_OLLAMA_URL || 'http://127.0.0.1:11434';
let modelService = ollama(ollamaUrl);
const desktop = process.env.PHOTO_DESKTOP === '1';
const modelSettings = desktopSettings((line) => console.log('APM_SETTINGS ' + line));
let profile = readAiProfile(desktop ? process.env.PHOTO_AI_PROFILE : process.env.PHOTO_MODEL);
const parsedPort = Number(process.env.PORT ?? 4318);
const bundledFfmpeg = path.join(resources, 'tools', 'ffmpeg.exe');
const ffmpeg =
  process.env.FFMPEG_PATH ||
  ((await stat(bundledFfmpeg).catch(() => null))?.isFile() ? bundledFfmpeg : 'ffmpeg');
const sample = path.join(root, 'photos');
await mkdir(previews, { recursive: true });
const db = openDatabase(database);
migrateRecycled(db);
await cleanRecycled(db, previews);
setInterval(() => void cleanRecycled(db, previews), 60000).unref();
// Keep the analysis language of libraries created before language selection.
if (!getSetting(db, 'language', '')) {
  const existing = db.prepare('SELECT 1 FROM sources LIMIT 1').get();
  const locale = Intl.DateTimeFormat().resolvedOptions().locale;
  setSetting(db, 'language', existing || locale.startsWith('ru') ? 'ru' : 'en');
}
const language = () => getSetting(db, 'language', 'ru');
const translate = value => message(value, language());
const notifications = notificationCenter(db);
db.function('fold', { deterministic: true }, (value) =>
  value.normalize('NFKC').toLocaleLowerCase('ru'),
);

const app = express();
const server = createServer(app);
const clients = new Set();
let pendingNavigation;
let navigationId = 0;
let worker;
let visionWorker;
let visionStatus = {};
let status = { updatingSelection: true };
let notification;
let stopping = false;

function announce() {
  if (notification) return;
  notification = setTimeout(() => {
    notification = null;
    for (const client of clients) client.write('data: changed\n\n');
  }, 500);
}

// A background tab closes its stream. If the tray restores the last hidden
// window, deliver the shortcut as soon as that window reconnects.
function navigateFromTray(view) {
  const id = String(++navigationId);
  const message = 'event: navigate\ndata: ' + view + '\nid: ' + id + '\n\n';
  pendingNavigation = { id, view, message, expires: Date.now() + 5000 };
  for (const client of clients) client.write(message);
}

function startVision() {
  visionWorker = new Worker(new URL('./vision-index.js', import.meta.url), {
    workerData: { database, previews, tools: path.join(resources, 'tools') },
  });
  let last = 0;
  visionWorker.on('message', (update) => {
    visionStatus = update;
    if (Date.now() - last > 30000 || (!update.visionActive && last)) {
      if (last || update.visionActive) worker.postMessage({ type: 'groups' });
      last = update.visionActive ? Date.now() : 0;
    }
    if (update.visionActive) announce();
  });
  visionWorker.on('error', (error) => {
    console.error('Visual index:', error.message);
    visionStatus = { visionIssue: 'Не удалось запустить анализ лиц и серий.' };
    announce();
  });
}

function startWorker() {
  worker = new Worker(new URL('./worker.js', import.meta.url), {
    workerData: {
      database,
      previews,
      geography: path.join(resources, 'geography'),
      tools: path.join(resources, 'tools'),
      ffmpeg,
      ollamaUrl,
      photoModel: profile.model,
    },
  });
  worker.on('message', (update) => {
    if (update.type === 'missing') {
      // Give temporary moves and sync clients time to restore a file.
      const { candidates } = update;
      setTimeout(async () => {
        if (stopping) return;
        try {
          if (await cleanMissing(db, previews, candidates)) announce();
        } catch {
          console.warn('Missing file cleanup deferred until the next scan.');
        }
      }, 10000).unref();
      return;
    }
    status = update;
    announce();
  });
  worker.on('error', (error) => console.error('Worker:', error.message));
  worker.on('exit', () => {
    if (stopping) return;
    status = { updatingSelection: true, issue: 'Фоновый процесс перезапускается.' };
    announce();
    setTimeout(startWorker, 3000);
  });
}

function invalid(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

app.disable('x-powered-by');
app.use(localRequest);
// Review carries one version tuple per explicitly selected item.
app.post(['/api/review', '/api/albums'], express.json({ limit: '8mb' }));
app.use('/api', express.json({ limit: '16kb' }));
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const readStatus = statusReader(db);
app.get('/api/status', async (_req, res) => {
  const catalog = readStatus();
  const stats = {
    ...catalog,
    recycling: recycling(),
    updateIdle: desktop && clients.size === 0 && !recycling() && !status.running &&
      !status.scanning && !status.preparing && !status.updatingSelection && !visionStatus.visionActive,
    ...status,
    ...visionStatus,
    indexActive: Boolean(status.scanning || status.preparing),
    personalPreviewIssue: Boolean(catalog.personalPreviewId && !catalog.personalPreviewReady && status.personalIssue),
    selectedModel: profile.model,
    embedded: desktop && profile.embedded,
    desktop,
  };
  const items = notifications.active(stats).map(item => ({
    ...item, title: message(item.title, stats.language), message: message(item.message, stats.language),
  }));
  stats.sources = catalog.sources.map(source => source.warning
    ? { ...source, warning: message(source.warning, stats.language) } : source);
  if (stats.issue) stats.issue = message(stats.issue, stats.language);
  if (stats.visionIssue) stats.visionIssue = message(stats.visionIssue, stats.language);
  if (stats.modelProblem && items[0]?.urgent) stats.issue = items[0].title;
  res.json({
    ...stats,
    appVersion: pkg.version,
    progress: progressSnapshot(stats),
    notifications: items,
    sample: Boolean(await stat(sample).catch(() => null)),
  });
});

app.post('/api/notifications', (req, res) => {
  const { ids, action } = req.body ?? {};
  if (!['read', 'delivered'].includes(action) || !Array.isArray(ids) || ids.length > 100)
    throw invalid('Проверьте выбранные уведомления.');
  if (notifications.mark(ids, action)) announce();
  res.status(204).end();
});

// Foreground activation and event delivery can occur in either order. Keep
// only the latest shortcut and let exactly one visible tab consume it.
app.post('/api/navigation', (req, res) => {
  if (!desktop || !pendingNavigation || pendingNavigation.expires <= Date.now() ||
      req.body?.id !== pendingNavigation.id) return res.status(204).end();
  const { view } = pendingNavigation;
  pendingNavigation = null;
  res.json({ view });
});

app.get('/api/events', (req, res) => {
  // Stop pre-upgrade tabs from immediately reclaiming every connection
  // when the desktop service restarts. 204 ends EventSource retries.
  if (req.query.shared !== '1') return res.status(204).end();
  res.type('text/event-stream');
  res.set('Connection', 'keep-alive');
  res.flushHeaders();
  clients.add(res);
  res.write('data: connected\n\n');
  if (pendingNavigation?.expires > Date.now()) res.write(pendingNavigation.message);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  res.on('close', () => {
    clients.delete(res);
    clearInterval(ping);
  });
});

app.post('/api/sources', async (req, res) => {
  let directory;
  try {
    directory = await folder(req.body?.sample === true ? sample : req.body?.path);
  } catch (error) {
    throw invalid(error.code ? 'Папка недоступна. Проверьте путь.' : error.message);
  }
  if (contains(data, directory))
    throw invalid('Выберите папку с оригиналами вне папки данных AI Photo Manager.');
  if (
    db
      .prepare('SELECT path FROM sources')
      .all()
      .some(({ path: other }) => contains(other, directory) || contains(directory, other))
  ) {
    throw invalid('Эта папка уже подключена или пересекается с подключённой.', 409);
  }
  const result = db.prepare('INSERT INTO sources(path) VALUES (?)').run(directory);
  worker.postMessage({ type: 'scan' });
  announce();
  res.status(201).json({ id: result.lastInsertRowid, path: directory });
});

app.delete('/api/sources/:id', (req, res) => {
  const id = Number(req.params.id);
  if (recycling()) throw invalid('Эти файлы уже обрабатываются.', 409);
  const removed = db
    .prepare("SELECT id,size,modified FROM photos WHERE source_id=? AND media_state='ready'")
    .all(id);
  db.prepare('DELETE FROM sources WHERE id=?').run(id);
  worker.postMessage({ type: 'scan', removed });
  announce();
  res.status(204).end();
});

app.get('/api/folders', async (req, res) => {
  const { readdir } = await import('node:fs/promises');
  if (!req.query.path) {
    const { homedir } = await import('node:os');
    const candidates =
      process.platform === 'win32'
        ? [homedir(), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => letter + ':\\')]
        : [homedir(), '/'];
    const dirs = await Promise.all(
      candidates.map(async (file, i) =>
        (await stat(file).catch(() => null))?.isDirectory()
          ? { path: file, name: i ? file : translate('Домашняя папка') }
          : null,
      ),
    );
    return res.json({ path: null, parent: null, folders: dirs.filter(Boolean) });
  }
  try {
    const dir = await folder(req.query.path);
    const entries = await readdir(dir, { withFileTypes: true });
    res.json({
      path: dir,
      parent: path.dirname(dir) === dir ? null : path.dirname(dir),
      folders: entries
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => ({ name, path: path.join(dir, name) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true })),
    });
  } catch {
    throw invalid('Не удалось открыть папку.', 404);
  }
});

app.get('/api/photos', (req, res) => res.json(listPhotos(db, req.query)));
app.get('/api/review/selection', (req, res) =>
  res.json(listPhotos(db, req.query, { selection: true })),
);
app.get('/api/review/copies', (_req, res) => res.json(previewCopies(db)));
// Deciding on consecutive frames shouldn't rebuild every series between keystrokes.
let reviewTimer;
function updateGroupsAfterReview() {
  clearTimeout(reviewTimer);
  reviewTimer=setTimeout(()=>{ if (!stopping) worker.postMessage({ type: 'groups' }); },1200);
  reviewTimer.unref();
}
app.post('/api/review', async (req, res) => {
  const live = req.body?.action === 'recycle' && req.get('Accept') === 'application/x-ndjson';
  function send(data) {
    if (res.destroyed) return;
    if (!res.headersSent) res.type('application/x-ndjson');
    res.write(JSON.stringify(data) + '\n');
  }
  const result = await reviewBatch(db, req.body, requestedVisibility(req), undefined, previews,
    live ? send : undefined);
  updateGroupsAfterReview();
  announce();
  if (live) {
    send({ result });
    res.end();
  } else res.json(result);
});
app.get('/api/faces/:id', async (req, res) => {
  const f = db
    .prepare(
      `SELECT p.id,p.size,p.modified,f.x,f.y,f.w,f.h FROM faces f JOIN photos p ON p.id=f.photo
    WHERE f.id=? AND f.person IS NOT NULL AND ${visibility}=0 AND p.available AND p.present AND coalesce(p.decision,'')!='discard'`,
    )
    .get(Number(req.params.id));
  if (!f) throw invalid('Портрет недоступен.', 404);
  const img = sharp(path.join(previews, previewKey(f) + '.webp'));
  const { width, height } = await img.metadata();
  const size = Math.min(width, height, Math.round(Math.max(f.w * width, f.h * height) * 1.6));
  const left = Math.max(0, Math.min(width - size, Math.round(f.x * width - size / 2)));
  const top = Math.max(0, Math.min(height - size, Math.round(f.y * height - size * 0.55)));
  res
    .type('webp')
    .send(
      await img.extract({ left, top, width: size, height: size }).resize(260).webp().toBuffer(),
    );
});
app.post('/api/people/merge-preview', (req, res) => {
  res.json(previewMerge(db, req.body?.ids));
});
app.patch('/api/people/:id', (req, res) => {
  editPerson(db, Number(req.params.id), req.body);
  announce();
  res.status(204).end();
});
app.get('/api/photos/:id', (req, res) => {
  const photo = details(db, Number(req.params.id));
  if (!photo || photo.visibility !== requestedVisibility(req))
    throw invalid('Снимок не найден.', 404);
  res.json(photo);
});

function requestedVisibility(req) {
  return req.query.access === 'private' ? 1 : req.query.access === 'pending' ? -1 : 0;
}

app.get('/api/photos/:id/:asset', async (req, res, next) => {
  const video = req.params.asset === 'video';
  const extensions = { thumb: '.webp', preview: '.jpg' };
  const extension = Object.hasOwn(extensions, req.params.asset) && extensions[req.params.asset];
  const photo =
    (extension || video) &&
    db
      .prepare(
        `
    SELECT p.id,p.size,p.modified,p.kind,p.video_color,p.path,s.path AS root,${visibility} AS visibility
    FROM photos p JOIN sources s ON s.id=p.source_id
    WHERE p.id=? AND p.present=1 AND p.available=1 AND p.media_state='ready'
  `,
      )
      .get(Number(req.params.id));
  if (!photo || photo.visibility !== requestedVisibility(req)) return res.status(404).end();
  if (video) {
    if (photo.kind !== 'video') return res.status(404).end();
    await assertSource(photo).catch(() => {
      throw invalid('Видео недоступно. Обновите папку.', 409);
    });
    const file =
      req.query.convert === '1' ? await playbackCopy(photo, previews, ffmpeg) : photo.path;
    const current = details(db, photo.id);
    if (
      current?.visibility !== photo.visibility ||
      current.modified !== photo.modified ||
      current.size !== photo.size
    )
      return res.status(404).end();
    return res.sendFile(file, { cacheControl: false, lastModified: false });
  }
  res.sendFile(
    previewKey(photo) + extension,
    { root: previews, cacheControl: false, lastModified: false },
    (error) => {
      if (error && !res.headersSent) next(invalid('Превью недоступно.', 404));
    },
  );
});

app.patch('/api/photos/:id', (req, res) => {
  const id = Number(req.params.id);
  const result = transaction(db, () => editPhoto(req, id));
  worker.postMessage({ type: 'groups' });
  announce();
  res.json(result);
});

function editPhoto(req, id) {
  const photo = details(db, id);
  const { edit_revision, ...edits } = req.body ?? {};
  if (!photo || photo.visibility !== requestedVisibility(req))
    throw invalid('Снимок не найден.', 404);
  assertEditable(photo, edit_revision);
  if (edits.decision === 'discard' && (edits.favourite ?? photo.favourite))
    throw invalid('Сначала уберите снимок из избранного.');
  const updates = [];
  const values = [];
  const fields = {
    favourite: (value) => typeof value === 'boolean',
    series_excluded: (value) =>
      photo.kind === 'photo' && photo.visibility === 0 && typeof value === 'boolean',
    manual_private: (value) => value === null || typeof value === 'boolean',
    manual_category: (value) =>
      value === null || (typeof value === 'string' && Object.hasOwn(categories, value)),
    decision: (value) => [null, 'keep', 'discard'].includes(value),
  };
  for (const [field, value] of Object.entries(edits)) {
    if (!Object.hasOwn(fields, field) || !fields[field](value))
      throw invalid('Недопустимое изменение.');
    updates.push(field + '=?');
    values.push(typeof value === 'boolean' ? Number(value) : value);
  }
  if (!updates.length) throw invalid('Укажите изменение.');
  if (Object.hasOwn(edits, 'decision') && photo.decision !== edits.decision) {
    updates.push('review_example=?');
    values.push(photo.visibility === 0 ? reviewExample(db, photo, edits.decision) : null);
  }
  if (Object.hasOwn(edits, 'manual_private') && photo.facts) {
    const row = db.prepare('SELECT * FROM photos WHERE id=?').get(id);
    const hide = Boolean(edits.manual_private ?? row.private);
    const revised = hide !== Boolean(photo.visibility) && privateRevision(row, hide);
    if (revised) {
      updates.push('score=?', 'suggested=?', 'facts=?');
      values.push(revised.score, revised.suggested, revised.facts);
    }
  }
  if (edits.series_excluded) updates.push('series_id=NULL', 'series_pick=0');
  // A gallery edit supersedes earlier bulk decisions, including A → B → A.
  clearHistory(db, [id]);
  db.prepare(`UPDATE photos SET ${updates.join(',')} WHERE id=?`).run(...values, id);
  return details(db, id);
}

app.get('/api/collections/:kind', (req, res) => {
  const { kind } = req.params;
  if (kind === 'story') {
    const stories = storiesFor(db).map(
      ({ key, title, covers, count, travel, location, first, latest }) => ({
        key,
        title,
        covers,
        count,
        travel,
        location,
        first,
        latest,
      }),
    );
    return res.json(stories);
  }
  if (!['category', 'place', 'series', 'event', 'person', 'album'].includes(kind))
    throw invalid('Раздел не найден.', 404);
  res.json(collections(db, kind, req.query.hidden === '1'));
});

app.post('/api/albums', (req, res) => {
  const result = editCollection(db, req.body);
  announce();
  res.json(result);
});

app.patch('/api/stories/:key', (req, res) => {
  const { key } = req.params;
  const title = req.body?.title?.trim?.();
  if (!title || title.length > 90) throw invalid('Введите название до 90 символов.');
  if (!storiesFor(db).some((story) => story.key === key)) throw invalid('Событие не найдено.', 404);
  db.prepare(
    `INSERT INTO story_titles(key,manual) VALUES (?,?)
    ON CONFLICT(key) DO UPDATE SET manual=excluded.manual`,
  ).run(key, title);
  announce();
  res.json({ title });
});

app.patch('/api/events/:id', (req, res) => {
  const title = req.body?.title?.trim?.();
  if (!title || title.length > 90) throw invalid('Введите название до 90 символов.');
  const result = db
    .prepare("UPDATE groups SET custom_title=? WHERE kind='event' AND id=?")
    .run(title, Number(req.params.id));
  if (!result.changes) throw invalid('Событие не найдено.', 404);
  announce();
  res.json({ title });
});

app.get('/api/models', async (_req, res) => {
  try {
    await modelService.confirmVision(profile.model);
    res.json({ ready: true });
  } catch (error) {
    res.json({ ready: false, issue: error.message });
  }
});

if (desktop) {
  const localize = state => ({
    ...state, stage: translate(state.stage), error: translate(state.error),
  });
  app.get('/api/settings/models', (_req, res) => res.json(localize(modelSettings.get())));
  app.post('/api/settings/models', (req, res) => {
    if (!req.is('application/json')) throw invalid('Ожидается JSON.');
    res.json(localize(modelSettings.command(req.body ?? {})));
  });
}

app.get('/api/settings/learning', (_req, res) => res.json(learningStatus(db)));
app.put('/api/settings/learning', (req, res) => {
  const saved = setLearning(db, req.body?.enabled);
  worker.postMessage({ type: 'groups' });
  announce();
  res.json(saved);
});

app.put('/api/settings/language', (req, res) => {
  const value = req.body?.language;
  if (!['en', 'ru'].includes(value)) throw invalid('Unsupported language');
  setSetting(db, 'language', value);
  announce();
  res.status(204).end();
});

app.get('/api/settings/prompt', (_req, res) => res.json(preferences(db, true)));
app.put('/api/settings/prompt', (req, res) => {
  savePrompt(db, req.body?.prompt, req.body?.visual !== false, req.body ?? {});
  worker.postMessage({ type: 'personal' });
  announce();
  res.json(preferences(db, true));
});

app.get('/api/settings/prompt/preview', (_req, res) => {
  res.json({ preview: describePreview(db, status.personalIssue) });
});
app.post('/api/settings/prompt/preview', (req, res) => {
  changePreview(db, req.body ?? {}, preferences(db));
  worker.postMessage({ type: 'personal', preview: true });
  announce();
  res.json({ preview: describePreview(db) });
});

app.post('/api/control', async (req, res) => {
  const { action } = req.body ?? {};
  if (action === 'check-model') {
    worker.postMessage({ type: 'check-model' });
    return res.status(202).end();
  }
  if (action === 'pause' || action === 'resume') {
    setSetting(db, 'paused', action === 'pause' ? '1' : '0');
  } else if (action === 'scan') {
    worker.postMessage({ type: 'scan' });
    return res.status(202).end();
  } else if (action === 'retry') {
    db.exec(`
      UPDATE photos SET media_state='pending', media_error=NULL WHERE media_state='error';
      UPDATE photos SET analysis_state='retry', analysis_error=NULL WHERE analysis_state='error';
    `);
  } else {
    throw invalid('Неизвестное действие.');
  }
  worker.postMessage({ type: 'control' });
  announce();
  res.status(202).end();
});

const errored = "p.present=1 AND p.available=1 AND (p.media_state='error' OR p.analysis_state='error')";
app.get('/api/errors', (req, res) => {
  const rows = db.prepare(`
    SELECT p.id,p.name,p.kind,p.size,p.modified,${visibility} AS access,
      coalesce(p.media_error,p.analysis_error) AS error FROM photos p
    WHERE ${errored} AND (${visibility}!=1 OR ?=1)
    ORDER BY p.id DESC LIMIT 50`).all(requestedVisibility(req));
  res.json(rows.map((row) => ({
    id: row.id, name: row.name, version: previewKey(row), private: row.access === 1,
    error: translate(mediaMessage(row.error, row.kind)),
  })));
});

app.post('/api/errors/reveal', async (req, res) => {
  const id = req.body?.id;
  if (!req.is('application/json') || !Number.isSafeInteger(id) || id <= 0)
    throw invalid('Выберите файл из списка ошибок.');
  const photo = db.prepare(`SELECT p.id,p.path,p.size,p.modified,s.path AS root
    FROM photos p JOIN sources s ON s.id=p.source_id WHERE p.id=? AND ${errored}
    AND (${visibility}=1)=?`).get(id, Number(requestedVisibility(req) === 1));
  if (!photo || previewKey(photo) !== req.body.version)
    throw invalid('Обновите список файлов с ошибками.', 409);
  await revealFile(photo);
  res.status(204).end();
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Маршрут не найден.' }));
app.use(express.static(path.join(root, 'dist'), { etag: true, maxAge: '1h', index: false }));
app.get('/', async (_req, res) => {
  const page = await readFile(path.join(root, 'dist', 'index.html'), 'utf8');
  res.set('Cache-Control', 'no-store').send(page.replace('lang="ru"', 'lang="' + language() + '"'));
});
app.use((error, _req, res, _next) => {
  if (res.headersSent) return res.end();
  const code = error.statusCode ?? error.status ?? 500;
  if (code >= 500) console.error(error);
  res
    .status(code)
    .json({ error: translate(code >= 500 ? 'Внутренняя ошибка AI Photo Manager.' : error.message) });
});

server.listen(parsedPort, '127.0.0.1', () => {
  console.log(`AI Photo Manager · http://127.0.0.1:${server.address().port}`);
  startWorker();
  if (existsSync(path.join(resources, 'tools', 'clip.onnx'))) startVision();
  else
    visionStatus = {
      visionIssue: 'Для поиска людей и похожих ракурсов установите модели через scripts/setup-vision.ps1.',
    };
});
async function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const client of clients) client.end();
  server.close();
  server.closeAllConnections();
  await worker?.terminate();
  await visionWorker?.terminate();
  db.close();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, shutdown);
if (desktop) {
  // Only the tray owns this pipe. No HTTP request can supply a model host.
  createInterface({ input: process.stdin }).on('line', (line) => {
    const open = /^OPEN #view=(review|discarded|settings)$/.exec(line);
    if (open && !stopping) return navigateFromTray(open[1]);
    if (line.startsWith('SETTINGS ') && !stopping) {
      modelSettings.update(line.slice('SETTINGS '.length));
      return;
    }
    const match = /^AI ([\w.:-]+) (127\.0\.0\.1:\d{1,5})$/.exec(line);
    if (!match || stopping || Number(match[2].split(':')[1]) > 65535) return;
    if (!isAiProfile(match[1])) return;
    const next = readAiProfile(match[1]);
    if (ollamaUrl === 'http://' + match[2] && profile.model === next.model && profile.embedded === next.embedded) {
      worker.postMessage({ type: 'check-model' });
      return;
    }
    ollamaUrl = 'http://' + match[2];
    modelService = ollama(ollamaUrl);
    profile = next;
    status = { ...status, modelChecked: false, modelProblem: null, issue: null };
    worker.postMessage({ type: 'profile', ollamaUrl, photoModel: profile.model });
    announce();
  });
  process.stdin.once('end', shutdown);
}
