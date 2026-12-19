import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { reviewBatch } from './review.js';
import { playbackCopy } from './playback.js';
import { Worker } from 'node:worker_threads';
import { createServer } from 'node:http';
import { categories } from '../shared/library.js';
import { openDatabase, getSetting, setSetting, previewKey, visibility, transaction } from './db.js';
import { assertSource, contains, folder } from './files.js';
import { libraryStatus, listPhotos, details, collections } from './catalog.js';
import { storiesFor } from './stories.js';
import { ollama, preferredModels } from './model.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const data = path.resolve(process.env.PHOTO_DATA_DIR || path.join(root, 'data'));
const resources = path.resolve(process.env.PHOTO_RESOURCES_DIR || data);
const database = path.join(data, 'fototeka.sqlite');
const previews = path.join(data, 'previews');
const ollamaUrl = process.env.PHOTO_OLLAMA_URL || 'http://127.0.0.1:11434';
const defaultModel = process.env.PHOTO_MODEL;
const modelService = ollama(ollamaUrl);
const parsedPort = Number(process.env.PORT ?? 4318);
const bundledFfmpeg = path.join(resources, 'tools', 'ffmpeg.exe');
const ffmpeg =
  process.env.FFMPEG_PATH ||
  ((await stat(bundledFfmpeg).catch(() => null))?.isFile() ? bundledFfmpeg : 'ffmpeg');
const sample = path.join(root, 'photos');
await mkdir(previews, { recursive: true });
const db = openDatabase(database);
db.function('fold', { deterministic: true }, (value) =>
  value.normalize('NFKC').toLocaleLowerCase('ru'),
);

const app = express();
const server = createServer(app);
const clients = new Set();
let worker;
let visionWorker;
let visionStatus = {};
let status = {};
let notification;
let stopping = false;

function announce() {
  if (notification) return;
  notification = setTimeout(() => {
    notification = null;
    for (const client of clients) client.write('data: changed\n\n');
  }, 500);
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
    console.error('Визуальный индекс:', error.message);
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
      ffmpeg,
      ollamaUrl,
      defaultModel,
    },
  });
  worker.on('message', (update) => {
    status = update;
    announce();
  });
  worker.on('error', (error) => console.error('Фоновый процесс:', error.message));
  worker.on('exit', () => {
    if (stopping) return;
    status = { issue: 'Фоновый процесс перезапускается.' };
    announce();
    setTimeout(startWorker, 3000);
  });
}

function invalid(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  const host = req.get('host');
  if (!host || !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
    return res.status(403).end();
  }
  const origin = req.get('origin');
  if (req.get('sec-fetch-site') === 'cross-site' || (origin && origin !== 'http://' + host)) {
    return res.status(403).end();
  }
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cross-Origin-Resource-Policy', 'same-origin');
  next();
});
app.use('/api', express.json({ limit: '16kb' }));
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/api/status', async (_req, res) => {
  res.json({
    ...libraryStatus(db),
    ...status,
    ...visionStatus,
    indexActive: Boolean(status.scanning || status.preparing),
    paused: getSetting(db, 'paused', '0') === '1',
    selectedModel: getSetting(db, 'model', defaultModel ?? ''),
    sample: Boolean(await stat(sample).catch(() => null)),
  });
});

app.get('/api/events', (_req, res) => {
  res.type('text/event-stream');
  res.set('Connection', 'keep-alive');
  res.flushHeaders();
  clients.add(res);
  res.write('data: connected\n\n');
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
          ? { path: file, name: i ? file : 'Домашняя папка' }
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
app.post('/api/review', async (req, res) => {
  const result = await reviewBatch(db, req.body, requestedVisibility(req));
  worker.postMessage({ type: 'groups' });
  announce();
  res.json(result);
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
app.patch('/api/people/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!collections(db, 'person').some((p) => p.key === id))
    throw invalid('Группа не найдена.', 404);
  transaction(db, () => {
    if (req.body?.exclude) {
      const removed = db
        .prepare(
          `UPDATE faces SET person=NULL WHERE person=? AND photo IN
        (SELECT p.id FROM photos p WHERE p.id=? AND ${visibility}=0 AND p.present AND p.available)`,
        )
        .run(id, Number(req.body.exclude));
      if (!removed.changes) throw invalid('Фото не найдено.');
    } else if (req.body?.merge) {
      const target = Number(req.body.merge);
      if (id === target || !collections(db, 'person').some((p) => p.key === target))
        throw invalid('Выберите другую группу.');
      if (
        db
          .prepare(
            'SELECT 1 FROM faces a JOIN faces b ON a.photo=b.photo WHERE a.person=? AND b.person=?',
          )
          .get(id, target)
      )
        throw invalid('На одном снимке есть оба лица. Проверьте группы.');
      db.prepare('UPDATE faces SET person=? WHERE person=?').run(target, id);
    } else {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > 60) throw invalid('Введите имя до 60 символов.');
      db.prepare('UPDATE people SET name=? WHERE id=?').run(name, id);
    }
    setSetting(db, 'peopleVersion', String(Date.now()));
  });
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
    SELECT p.id,p.size,p.modified,p.kind,p.path,s.path AS root,${visibility} AS visibility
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
  const photo = details(db, id);
  const edits = req.body ?? {};
  if (!photo || photo.visibility !== requestedVisibility(req))
    throw invalid('Снимок не найден.', 404);
  if (edits.decision === 'discard' && (edits.favourite ?? photo.favourite))
    throw invalid('Сначала уберите снимок из избранного.');
  const updates = [];
  const values = [];
  const fields = {
    favourite: (value) => typeof value === 'boolean',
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
  db.prepare(`UPDATE photos SET ${updates.join(',')} WHERE id=?`).run(...values, id);
  worker.postMessage({ type: 'groups' });
  announce();
  res.json(details(db, id));
});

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
  if (!['category', 'place', 'series', 'event', 'person'].includes(kind))
    throw invalid('Раздел не найден.', 404);
  res.json(collections(db, kind));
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
    const models = await modelService.list();
    const checked = await Promise.all(
      models.map(
        async ({ name, size }) =>
          await modelService.confirmVision(name).then(
            () => ({ name, size }),
            () => null,
          ),
      ),
    );
    res.json({ available: checked.filter(Boolean), recommended: preferredModels });
  } catch (error) {
    res.json({ available: [], recommended: preferredModels, issue: error.message });
  }
});

app.post('/api/control', async (req, res) => {
  const { action, model } = req.body ?? {};
  if (action === 'pause' || action === 'resume') {
    setSetting(db, 'paused', action === 'pause' ? '1' : '0');
  } else if (action === 'scan') {
    worker.postMessage({ type: 'scan' });
    return res.status(202).end();
  } else if (action === 'retry') {
    db.exec(`
      UPDATE photos SET media_state='pending', media_error=NULL WHERE media_state='error';
      UPDATE photos SET analysis_state='pending', analysis_error=NULL WHERE analysis_state='error';
    `);
  } else if (action === 'model') {
    if (typeof model !== 'string' || model.length > 140) throw invalid('Выберите модель.');
    if (model)
      await modelService.confirmVision(model).catch((error) => {
        throw invalid(error.message);
      });
    setSetting(db, 'model', model);
  } else {
    throw invalid('Неизвестное действие.');
  }
  worker.postMessage({ type: 'control' });
  announce();
  res.status(202).end();
});

app.get('/api/errors', (_req, res) =>
  res.json(
    db
      .prepare(
        `
  SELECT name, coalesce(media_error,analysis_error) AS error FROM photos
  WHERE present=1 AND available=1 AND (media_state='error' OR analysis_state='error')
  ORDER BY id DESC LIMIT 50
`,
      )
      .all(),
  ),
);

app.use('/api', (_req, res) => res.status(404).json({ error: 'Маршрут не найден.' }));
app.use(express.static(path.join(root, 'dist'), { etag: true, maxAge: '1h', index: false }));
app.get('/', (_req, res) =>
  res.sendFile(path.join(root, 'dist', 'index.html'), { cacheControl: false }),
);
app.use((error, _req, res, _next) => {
  const code = error.statusCode ?? error.status ?? 500;
  if (code >= 500) console.error(error);
  res.status(code).json({ error: code >= 500 ? 'Внутренняя ошибка AI Photo Manager.' : error.message });
});

server.listen(parsedPort, '127.0.0.1', () => {
  console.log(`AI Photo Manager · http://127.0.0.1:${server.address().port}`);
  startWorker();
  if (existsSync(path.join(resources, 'tools', 'clip.onnx'))) startVision();
  else
    visionStatus = {
      visionIssue: 'Для поиска людей и похожих ракурсов установите модели через setup-vision.ps1.',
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
if (process.env.PHOTO_DESKTOP === '1') {
  // The tray owns the input pipe. Closing it stops this instance only.
  process.stdin.once('end', shutdown);
  process.stdin.resume();
}
