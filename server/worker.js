import { parentPort, workerData } from 'node:worker_threads';
import { scanSnapshot, identifyChanges, acceptMove } from './rescan.js';
import { removePreviews } from './playback.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assertSource, mediaKind, watchFolder } from './files.js';
import { getSetting, setSetting, openDatabase, previewKey, transaction } from './db.js';
import { loadGeography } from './geography.js';
import {
  geoFields,
  prepareMedia,
  readGps,
  modelImages,
  sampleVideo,
  canPrefetch,
  refreshVideoPreview,
} from './media.js';
import { ollama, ModelUnavailable } from './model.js';
import { monitorModel } from './model-monitor.js';
import { mediaMessage } from './notifications.js';
import { rebuildGroups } from './groups.js';
import { seriesQueue } from './series-review.js';
import {
  applySelection,
  needsAttireCheck,
  needsPurposeCheck,
  needsFramingCheck,
  resolvePurpose,
  reviewDetail,
  reviewScreenClip,
  temporaryPurpose,
} from './selection.js';
import { inspectVideoOrigin, videoQueue } from './video-origin.js';
import { mediaPrefetch, pendingMedia, sameMedia } from './media-prefetch.js';
import { informationConflict } from './object-review.js';
import { recordQueue } from './record-value.js';
import { reviewAssessment } from './review-policy.js';
import { upgradeObservations } from './upgrade-observations.js';
import { commitTopicReview, refineTopics, standingFace, videoGroup } from './topic-review.js';
import { possibleTaskbar, reviewBacklight, reviewGlare, reviewMotion } from './photo-quality.js';
import { reviewDarkClip, reviewLens, reviewVideoMoments } from './video-quality.js';
import { faceBoxes, photoBoxes, groupCrops, reviewEyes } from './group-eyes.js';
import { invertedCloseUp } from './portrait-quality.js';
import { soloCrops } from './eye-shape.js';
import { preferenceQueue } from './personal.js';
import { nameStories, storiesFor } from './stories.js';

const { database, previews, geography, ffmpeg, ollamaUrl } = workerData;
const data = path.dirname(database);
const db = openDatabase(database);
const boxes = faceBoxes(db);
// Earlier versions only decoded the first two seconds and had no codec metadata.
db.exec(`UPDATE photos SET media_state='pending',analysis_state='pending',facts=NULL,private=NULL,label=NULL,
  score=NULL,suggested=0,analysis_model=NULL WHERE kind='video' AND media_state='ready' AND codec IS NULL`);
let photoModel = workerData.photoModel;
upgradeObservations(db);
const language = () => getSetting(db, 'language', 'ru');
let modelService = ollama(ollamaUrl, language);
// Country and city names are grouping keys. Keep one notation throughout
// a library even when the user later switches the caption language.
let placeLanguage = getSetting(db, 'placeLanguage', null);
if (!placeLanguage && db.prepare('SELECT 1 FROM photos WHERE country IS NOT NULL LIMIT 1').get()) {
  placeLanguage = 'ru';
  setSetting(db, 'placeLanguage', placeLanguage);
}
const geographicLookup = loadGeography(geography, () => {
  if (!placeLanguage) {
    placeLanguage = language();
    setSetting(db, 'placeLanguage', placeLanguage);
  }
  return placeLanguage;
}).catch(() => null);
const watchers = new Map();
let lastGroupingDay;
let currentScan;
let scanAgain;
let preparing = false;
let analyzing = false;
let controller;
let grouping;
let titlesPending = false;
let waitUntil = 0;
let monitor;
let status = { scanning: false, preparing: false, running: false, model: null, issue: null,
  updatingSelection: true };

function publish(update = {}) {
  status = { ...status, ...update };
  status.recordPending = records.remaining;
  status.recordTotal = records.total;
  parentPort.postMessage(status);
}

function queueGroups(immediate = false) {
  if (immediate && grouping) {
    clearTimeout(grouping);
    grouping = null;
  }
  if (grouping) return;
  if (!status.updatingSelection) publish({ updatingSelection: true, selectionFailed: false });
  grouping = setTimeout(
    () => {
      grouping = null;
      try {
        rebuildGroups(db, records);
        titlesPending = true;
        publish({ updatingSelection: false, selectionFailed: false });
      } catch (error) {
        publish({ updatingSelection: false, selectionFailed: true });
        console.error('Grouping:', error.message);
      }
    },
    immediate
      ? 150
      : db.prepare('SELECT count(*) AS n FROM photos').get().n <= 3000
        ? 3500
        : preparing
          ? 25000
          : 15000,
  );
}

const scanSource = db.prepare('SELECT * FROM sources WHERE id = ?');
const addPhoto = db.prepare(`
  INSERT INTO photos(source_id,path,name,size,modified,kind,available) VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const replace = db.prepare(`
  UPDATE photos SET size=?, modified=?, available=?, present=1, media_state='pending', analysis_state='pending',
    media_error=NULL, analysis_error=NULL, width=NULL, height=NULL, taken=NULL, taken_ms=NULL, lat=NULL, lon=NULL,
    country=NULL, city=NULL, geo_state=0, digest=NULL, signature=NULL, focus=NULL, facts=NULL, label=NULL, category=NULL, analysis_model=NULL,
    private=NULL, score=NULL, suggested=0, duplicate_of=NULL, series_id=NULL, series_pick=0, event_id=NULL,
    duration=NULL,codec=NULL,manual_private=NULL, manual_category=NULL, decision=NULL, favourite=0, series_excluded=0, video_color=NULL, topics=NULL, personal=NULL, personal_reason=NULL
  WHERE id=?
`);

function clearPreview(photo) {
  void removePreviews(photo, previews).catch(() => {});
}

async function scan() {
  if (currentScan) {
    scanAgain = true;
    return;
  }
  cancelFrames();
  const day = Math.floor(Date.now() / 86400000);
  if (lastGroupingDay !== day) records.resetFailures();
  const firstScan = lastGroupingDay == null;
  let dirty = lastGroupingDay !== day || status.selectionFailed;
  currentScan = true;
  publish({ scanning: true });
  try {
    const sources = db.prepare('SELECT * FROM sources').all();
    for (const [id, watcher] of watchers) {
      if (!sources.some((source) => source.id === id)) {
        watcher.close();
        watchers.delete(id);
      }
    }
    for (const source of sources) {
      if (!watchers.has(source.id)) {
        const watcher = watchFolder(source.path, () => requestScan(preparing ? 25000 : 1400), data);
        if (watcher) {
          watchers.set(source.id, watcher);
          watcher.on('close', () => watchers.delete(source.id));
        }
      }
      try {
        const { files, complete, listed, old } = await scanSnapshot(db, source, data);
        if (!scanSource.get(source.id)) continue;
        await identifyChanges(source.path, files, old, complete, previews, listed);
        if (!scanSource.get(source.id)) continue;
        const outdated = [];
        transaction(db, () => {
          for (const file of files) {
            const kind = mediaKind(file.path);
            if (!kind || file.deferred) continue;
            if (file.unverified) {
              const row = file.unverified;
              old.delete(row.path);
              if (row.available) {
                db.prepare('UPDATE photos SET available=0 WHERE id=?').run(row.id);
                dirty = true;
              }
              continue;
            }
            if (file.verified) {
              old.delete(file.verified.path);
              acceptMove(db, file);
              if (file.verified.modified !== file.modified) outdated.push(file.verified);
              dirty = true;
              continue;
            }
            const previous = old.get(file.path);
            const available = Number(file.available);
            old.delete(file.path);
            if (previous?.present && previous.size === file.size && previous.modified === file.modified &&
                previous.available === available) continue;
            dirty = true;
            if (!previous) {
              addPhoto.run(
                source.id,
                file.path,
                path.basename(file.path),
                file.size,
                file.modified,
                kind,
                available,
              );
            } else if (previous.size !== file.size || previous.modified !== file.modified) {
              replace.run(file.size, file.modified, available, previous.id);
              outdated.push(previous);
            } else if (previous.available !== available || !previous.present) {
              db.prepare('UPDATE photos SET available = ?, present = 1 WHERE id = ?').run(
                available,
                previous.id,
              );
            }
          }
          const missing = db.prepare('UPDATE photos SET present=0 WHERE id=? AND present=1');
          for (const photo of old.values()) {
            if (photo.deferred) {
              db.prepare('UPDATE photos SET available=0,present=1 WHERE id=?').run(photo.id);
              if (photo.available || !photo.present) dirty = true;
              continue;
            }
            if (complete || listed.has(path.dirname(photo.path))) {
              if (missing.run(photo.id).changes) dirty = true;
            }
          }
          db.prepare('UPDATE sources SET scanned_at=?, warning=? WHERE id=?').run(
            Date.now(),
            complete ? null : 'Некоторые подпапки недоступны.',
            source.id,
          );
        });
        // Include previously hidden rows so cleanup survives restarts and upgrades.
        const candidates = [...old.values()].filter(p => !p.deferred && listed.has(path.dirname(p.path)));
        if (candidates.length) parentPort.postMessage({ type: 'missing', candidates });
        for (const photo of outdated) clearPreview(photo);
      } catch {
        db.prepare('UPDATE sources SET warning=? WHERE id=?').run(
          'Папка сейчас недоступна.',
          source.id,
        );
      }
      publish();
      void prepare();
    }
  } finally {
    currentScan = false;
    publish({ scanning: false });
    lastGroupingDay = day;
    if (dirty) queueGroups(firstScan && !analyzing);
    if (scanAgain) {
      scanAgain = false;
      requestScan();
    }
  }
}

let debounce;
function requestScan(wait = 1400) {
  if (debounce) return;
  debounce = setTimeout(() => {
    debounce = null;
    void scan();
  }, wait);
}

const toPrepare = db.prepare(`
  SELECT p.*, s.path AS root FROM photos p JOIN sources s ON s.id = p.source_id
  WHERE p.present=1 AND p.available=1 AND p.media_state='pending'
  AND p.kind=? ORDER BY p.modified DESC,p.id DESC LIMIT ?
`);
const saveMedia = db.prepare(`
  UPDATE photos SET media_state='ready', media_error=NULL,truncated=$truncated,
    taken=$taken, taken_ms=$taken_ms, lat=$lat, lon=$lon, width=$width, height=$height,
    country=$country, city=$city, geo_state=$geo_state, digest=$digest, signature=$signature, focus=$focus,duration=$duration,codec=$codec,video_color=$video_color
  WHERE id=$id AND modified=$modified AND size=$size AND present=1 AND available=1
`);
const mediaError = db.prepare(`
  UPDATE photos SET media_state='error', media_error=?
  WHERE id=? AND modified=? AND size=? AND present=1 AND available=1
`);

const inProgress = new Set();
async function prepare(kind) {
  if (!kind) return Promise.all(['photo', 'video'].map(prepare));
  if (inProgress.has(kind)) return;
  inProgress.add(kind);
  preparing = true;
  try {
    const locate = await geographicLookup;
    let batch;
    while ((batch = toPrepare.all(kind, kind === 'video' ? 1 : 4)).length) {
      publish({ preparing: true });
      await Promise.all(
        batch.map(async (photo) => {
          try {
            const info = await prepareMedia(photo, { previews, ffmpeg, locate });
            if (
              !saveMedia.run({ ...info, id: photo.id, modified: photo.modified, size: photo.size })
                .changes
            ) {
              clearPreview(photo);
            }
          } catch (error) {
            mediaError.run(mediaMessage(error, photo.kind), photo.id, photo.modified, photo.size);
          }
        }),
      );
      queueGroups();
      void analyze();
    }
    if (kind === 'photo') await repairGeography(locate);
    if (kind === 'video') void repairVideoPreviews();
  } finally {
    inProgress.delete(kind);
    preparing = !!inProgress.size;
    publish({ preparing });
    if (toPrepare.get(kind, 1)) queueMicrotask(() => void prepare(kind));
  }
}

// Existing libraries keep their ratings, analysis and usable previews throughout the upgrade.
// Each successful probe is its own checkpoint. Failed files are retried on the next scan.
let repairingVideo = false;
async function repairVideoPreviews() {
  if (repairingVideo || getSetting(db, 'paused', '0') === '1') return;
  repairingVideo = true;
  let cursor = 0,
    failed = 0;
  try {
    const next = db.prepare(`SELECT p.id,p.path,p.modified,p.size,s.path AS root
      FROM photos p JOIN sources s ON s.id=p.source_id
      WHERE p.id>? AND p.kind='video' AND p.video_color IS NULL AND p.media_state='ready'
      AND p.available AND p.present ORDER BY p.id LIMIT 1`);
    const mark = db.prepare(`UPDATE photos SET video_color=? WHERE id=? AND modified=? AND size=?
      AND video_color IS NULL AND media_state='ready' AND present AND available`);
    let photo;
    while ((photo = next.get(cursor))) {
      if (getSetting(db, 'paused', '0') === '1') return;
      cursor = photo.id;
      try {
        const color = await refreshVideoPreview(photo, { previews, ffmpeg });
        const changed = mark.run(color, photo.id, photo.modified, photo.size).changes;
        if (!changed && !db.prepare('SELECT 1 FROM photos WHERE id=? AND modified=? AND size=?')
          .get(photo.id, photo.modified, photo.size)) clearPreview(photo);
        if (changed && color !== 'sdr')
          publish();
      } catch (error) {
        failed++;
        console.warn('Video preview', photo.id, mediaMessage(error, 'video'));
      }
    }
    if (failed !== (status.previewErrors ?? 0)) publish({ previewErrors: failed });
  } finally {
    repairingVideo = false;
  }
}

async function repairGeography(locate) {
  const next = db.prepare(`
    SELECT p.*,s.path AS root FROM photos p JOIN sources s ON s.id=p.source_id
    WHERE p.present=1 AND p.available=1 AND p.media_state='ready' AND p.geo_state < ?
    ORDER BY p.id LIMIT 12
  `);
  const save = db.prepare(`
    UPDATE photos SET lat=$lat, lon=$lon, country=$country, city=$city, geo_state=$geo_state
    WHERE id=$id AND modified=$modified AND size=$size AND present=1 AND available=1
  `);
  let batch;
  while ((batch = next.all(locate ? 2 : 1)).length) {
    publish({ preparing: true });
    await Promise.all(
      batch.map(async (photo) => {
        let gps = { latitude: photo.lat, longitude: photo.lon };
        if (!photo.geo_state) {
          gps = await assertSource(photo).then(
            () => readGps(photo),
            () => null,
          );
        }
        save.run({
          ...geoFields(gps, locate),
          id: photo.id,
          modified: photo.modified,
          size: photo.size,
        });
      }),
    );
    queueGroups();
  }
}

const nextPending = pendingMedia(db);
const costs = { photo: [], video: [], origin: [], personal: [] };
function recordTime(kind, start, count = 1) {
  const entries = costs[kind];
  entries.push((Date.now() - start) / 1000 / count);
  if (entries.length > 60) entries.shift();
  const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  if (costs.photo.length >= 10 || costs.video.length >= 3 || costs.origin.length >= 3 || costs.personal.length >= 5)
    publish({
      secondsPersonal: costs.personal.length >= 5 ? mean(costs.personal) : null,
      secondsPhoto: costs.photo.length ? mean(costs.photo) : null,
      secondsOrigin: costs.origin.length >= 3 ? mean(costs.origin) : null,
      secondsVideo: costs.video.length ? mean(costs.video) : null,
    });
}
// This fallback runs on every idle poll. The general media queue can
// contain the entire catalog, even when no legacy selections remain.
const pendingSelection = db.prepare(`
  SELECT p.*,s.path AS root FROM photos p INDEXED BY missing_selection
  JOIN sources s ON s.id=p.source_id WHERE media_state='ready' AND analysis_state='ready'
    AND available=1 AND present=1 AND facts IS NOT NULL AND json_type(facts,'$.selection') IS NULL
  ORDER BY event_id IN (SELECT event_id FROM photos WHERE private=1 AND event_id IS NOT NULL) DESC,
    taken DESC,p.id DESC LIMIT 1
`);
let sinceVideo = 7;
let completed = 0;
const retryPhoto = db.prepare(
  "SELECT p.*,s.path AS root FROM photos p JOIN sources s ON s.id=p.source_id WHERE analysis_state='retry' AND media_state='ready' AND present=1 AND available=1 ORDER BY p.id LIMIT 1",
);
function nextPhoto() {
  return retryPhoto.get() || nextPending(completed, sinceVideo) || pendingSelection.get();
}
const exactAnalysis = db.prepare(`
  SELECT label,category,analysis_model,private,score,suggested,facts
  FROM photos WHERE digest=? AND kind=? AND analysis_state='ready' AND analysis_model=?
  AND present=1 AND manual_private IS NULL AND manual_category IS NULL
  AND coalesce(json_extract(facts,'$.language'),'ru')=?
  AND json_type(facts,'$.selection') IS NOT NULL LIMIT 1
`);
function cachedAnalysis(row, name) {
  return !row.facts && row.digest && exactAnalysis.get(row.digest, row.kind, name, language());
}
const saveAnalysis = db.prepare(`
  UPDATE photos SET analysis_state='ready', analysis_error=NULL,
    label=$label, category=$category, private=$private, score=$score, suggested=$suggested, facts=$facts,
    analysis_model=$analysis_model,topics=$topics,personal=NULL,personal_reason=NULL
  WHERE id=$id AND modified=$modified AND size=$size AND present=1 AND available=1
`);
const analysisError = db.prepare(`
  UPDATE photos SET analysis_state='error', analysis_error=?
  WHERE id=? AND modified=? AND size=? AND present=1 AND available=1
`);
const retainVideo = db.prepare(`UPDATE photos SET analysis_state='ready',
    facts=json_remove(facts,'$.pendingVideo','$.pendingTopics')
    WHERE id=? AND modified=? AND size=? AND facts=? AND analysis_state='retry'`);

function watchModel() {
  monitor?.stop();
  monitor = monitorModel(modelService, photoModel, (problem) => {
    if (problem) controller?.abort();
    waitUntil = 0;
    publish({
      modelChecked: true,
      modelProblem: problem,
      issue: problem ? 'Проверьте настройки локального анализа.' : null,
    });
    if (!problem) void analyze();
  });
}

const records = recordQueue(db);
const videos = videoQueue(db);
const personalQueue = preferenceQueue(db);
const seriesChecks = seriesQueue(db, previews);
let personalBatches = 0;
let ruleTiming;
let flushPersonal = true;
const inputs = mediaPrefetch(async (row, signal) => row.kind === 'video'
  ? sampleVideo(row, ffmpeg, signal)
  : { images: await modelImages(row, previews) });
let recent;
function cancelFrames() {
  inputs.cancel();
  recent = null;
}
function prefetch(row, name, signal) {
  if (signal.aborted || currentScan || preparing || !canPrefetch()) return;
  try {
    const origin = row.analysis_state === 'ready';
    const next = origin ? videos.next(row.id)
      : nextPending(completed + 1, row.kind === 'video' ? 0 : sinceVideo + 1, row.id);
    if (!next || (row.digest && next.digest === row.digest)) return;
    if (origin ? videos.cached(next, name) : next.facts || cachedAnalysis(next, name)) return;
    inputs.start(next);
  } catch (error) {
    // A lookup failure for a future job must never fail the current one.
    console.warn('Media prefetch', error.code ?? error.name);
  }
}
async function videoSamples(row, signal) {
  await assertSource(row, signal);
  signal.throwIfAborted();
  if (sameMedia(recent?.row, row)) return recent.frames;
  recent = null;
  const frames = await inputs.read(row, signal);
  recent = { row, frames };
  return frames;
}
async function visualImages(row, signal) {
  if (row.kind === 'video') return (await videoSamples(row, signal)).images;
  return modelImages(row, previews);
}
async function preferenceImages(row) {
  try {
    return await modelImages(row, previews);
  } catch (error) {
    // A missing preview must not prevent the rest of a batch from completing.
    console.warn('Personal rule preview', row.id, error.code);
    return null;
  }
}
function nextWork() {
  const photo = nextPhoto();
  if (!photo || personalBatches < 3) {
    const batch = personalQueue.next(!photo || flushPersonal);
    if (batch) return { batch };
  }
  if (photo) return photo;
  const pair = seriesChecks.next();
  if (pair) return { pair };
  const clip = videos.next();
  if (clip) return { clip };
  const record = records.next();
  if (!record && status.recordPending) publish();
  return record ? { record } : null;
}
async function checkRecord(row, decoded, service, name, signal) {
  const changed = await records.inspect(row, () => decoded ?? inputs.read(row, signal),
    images => service.recordValue(name, images, signal), signal);
  if (changed) queueGroups();
}

async function analyze() {
  if (!status.modelChecked || (status.modelProblem && status.modelProblem !== 'runtime')) return;
  if (analyzing || Date.now() < waitUntil || getSetting(db, 'paused', '0') === '1') return;
  const first = nextWork();
  if (!first) {
    if (!titlesPending || grouping || preparing) return;
    titlesPending = false;
    if (!storiesFor(db).some((story) => story.needsTitle)) return;
  }
  analyzing = true;
  const service = modelService;
  const name = photoModel;
  try {
    if (!first) {
      controller = new AbortController();
      publish({ naming: true, running: true, model: name, issue: null });
      await nameStories(
        db,
        (samples, signal) => service.nameStory(name, samples, signal),
        controller.signal,
      );
      if (!controller.signal.aborted) publish({ modelProblem: null });
      return;
    }
    let photo;
    while (
      service === modelService &&
      getSetting(db, 'paused', '0') !== '1' &&
      (photo = nextWork())
    ) {
      inputs.select(photo.clip ?? photo.record ?? photo);
      publish({ running: true, model: name, issue: null, personalizing: !!photo.batch,
        comparing: !!photo.pair, checkingVideos: !!photo.clip });
      controller = new AbortController();
      try {
        if (photo.record) {
          await checkRecord(photo.record, null, service, name, controller.signal);
          if (status.modelProblem) publish({ modelProblem: null });
          continue;
        }
        if (photo.clip) {
          const { signal } = controller;
          const clip = photo.clip;
          const start = Date.now();
          await checkOrigin(clip, null, service, name, signal);
          recordTime('origin', start);
          if (status.modelProblem) publish({ modelProblem: null });
          continue;
        }
        if (photo.pair) {
          const { signal } = controller;
            const regroup = await seriesChecks.compare(
            photo.pair,
            (image, mode, reverse) => service.compareSubjects(name, image, signal, mode, reverse),
            signal,
          );
            if (regroup) queueGroups();
          continue;
        }
        if (photo.batch) {
          personalBatches++;
          const start = Date.now();
          const timing = [photo.batch.preview, photo.batch.visual, photo.batch.rows[0].kind].join('/');
          if (timing !== ruleTiming) {
            ruleTiming = timing;
            costs.personal.length = 0;
            publish({ secondsPersonal: null });
          }
          if (photo.batch.cached) await new Promise(resolve => setImmediate(resolve));
          const result = photo.batch.cached ?? await service.personalize(
            name,
            photo.batch,
            controller.signal,
            photo.batch.visual ? row => visualImages(row, controller.signal) : preferenceImages,
          );
          controller.signal.throwIfAborted();
          if (personalQueue.commit(photo.batch, result)) {
            if (!photo.batch.cached) recordTime('personal', start, photo.batch.rows.length);
            // A default verdict does not change ranking, picks or training.
            if (!photo.batch.preview && photo.batch.rows.some((_, i) => result['item' + i] !== 'default'))
              queueGroups();
          }
          flushPersonal = false;
          publish({ personalIssue: personalQueue.retrying, personalDelayed: personalQueue.delayedCount, modelProblem: null });
          continue;
        }
        const start = Date.now();
        personalBatches = 0;
        const retry = photo.analysis_state === 'retry' && JSON.parse(photo.facts);
        const topicsOnly = retry?.pendingTopics && !retry?.pendingVideo;
        let decoded;
        const assessed = await assessPhoto(photo, name, controller.signal, topicsOnly, frames => { decoded = frames; });
        const result = reviewAssessment(photo, assessed);
        controller.signal.throwIfAborted();
        if (status.modelProblem) publish({ modelProblem: null });
        if (topicsOnly) {
          commitTopicReview(db, photo, result);
          queueGroups();
          continue;
        }
        completed++;
        sinceVideo = photo.kind === 'video' ? 0 : sinceVideo + 1;
        const saved = saveAnalysis.run({
          ...result,
          topics: JSON.stringify([
            result.category,
            ...(JSON.parse(result.facts).extraTopics ?? []),
          ]),
          id: photo.id,
          modified: photo.modified,
          size: photo.size,
        });
        queueGroups();
        // Share decoded frames on the initial pass. A cancelled optional check
        // leaves the now-ready video eligible for the normal background queue.
        if (saved.changes && !result.suggested &&
            (result.category === 'documents' || JSON.parse(result.facts).selection?.purpose === 'record')) {
          const record = records.current(photo.id);
          if (sameMedia(photo, record))
            await checkRecord(record, decoded, service, name, controller.signal);
        }
        const ready = saved.changes && photo.kind === 'video' && decoded && videos.current(photo.id);
        if (ready && sameMedia(photo, ready)) {
          try {
            await checkOrigin(ready, decoded, service, name, controller.signal);
          } catch (error) {
            if (controller.signal.aborted || error instanceof ModelUnavailable) throw error;
            videos.commit(photo, null);
          }
        }
        recordTime(photo.kind, start);
        if (completed % 40 === 0 && titlesPending) {
          publish({ naming: true });
          try {
            await nameStories(
              db,
              (samples, signal) => service.nameStory(name, samples, signal),
              controller.signal,
              3,
            );
          } catch (error) {
            if (!controller.signal.aborted) console.error('Event title:', error.message);
          } finally {
            publish({ naming: false });
          }
        }
      } catch (error) {
        if (controller.signal.aborted) break;
        if (photo.batch) {
          personalQueue.defer(photo.batch);
          publish({ personalIssue: true, personalDelayed: personalQueue.delayedCount });
          if (error instanceof ModelUnavailable) throw error;
          continue;
        }
        if (error instanceof ModelUnavailable) throw error;
        if (photo.clip) {
          videos.commit(photo.clip, null);
          continue;
        }
        if (photo.pair) {
          console.warn('Frame comparison', photo.pair.second, error.message);
          seriesChecks.skip(photo.pair);
          continue;
        }
        if (photo.analysis_state === 'retry' && JSON.parse(photo.facts)?.pendingVideo) {
          retainVideo.run(photo.id, photo.modified, photo.size, photo.facts);
          console.warn('Video reanalysis', photo.id, error.message);
          continue;
        }
        analysisError.run(error.message.slice(0, 200), photo.id, photo.modified, photo.size);
      } finally {
        controller = null;
      }
    }
  } catch (error) {
    if (!first) titlesPending = true;
    if (controller?.signal.aborted || service !== modelService) return;
    waitUntil = Date.now() + 15000;
    if (error instanceof ModelUnavailable) {
      await monitor.check();
      if (service !== modelService || (status.modelProblem && status.modelProblem !== 'runtime'))
        return;
      publish({ modelProblem: 'runtime', issue: error.message });
    } else publish({ issue: error.message });
  } finally {
    cancelFrames();
    service.endPass();
    analyzing = false;
    controller = null;
    if (grouping && !preparing) queueGroups(true);
    publish({ running: false, checkingVideos: false, naming: false, personalizing: false, comparing: false });
    if (service !== modelService) void analyze();
  }
}

let faceDetector;
async function getFaceDetector() {
  if (!faceDetector) {
    const { openFaceDetector } = await import('./vision.js');
    faceDetector = await openFaceDetector(workerData.tools);
  }
  return faceDetector;
}

async function checkVideoGroup(loadImages, signal, target) {
  try {
    return await videoGroup(await loadImages(), await getFaceDetector(), signal, target);
  } catch (error) {
    signal.throwIfAborted();
    console.warn('Video face check:', error.message);
    return 'unavailable';
  }
}

async function checkOrigin(clip, frames, service, name, signal) {
  let origin = videos.cached(clip, name);
  if (!origin) {
    if (!frames) {
      frames = await videoSamples(clip, signal);
      if (!videos.current(clip.id)) return;
      prefetch(clip, name, signal);
    }
    origin = await inspectVideoOrigin(frames, clip.duration, (topic, images) =>
      withRetry(() => service.checkTopic(name, images, signal, topic), signal));
  }
  await assertSource(clip, signal);
  signal.throwIfAborted();
  if (!videos.commit(clip, { ...origin, model: name })) return;
  if (origin.evidence || clip.previousOrigin) queueGroups();
  if (origin.scene === 'record') {
    const record = records.current(clip.id);
    if (sameMedia(clip, record)) await checkRecord(record, frames, service, name, signal);
  }
}

async function assessPhoto(photo, name, signal, topicsOnly, onDecoded) {
  const exact = cachedAnalysis(photo, name);
  if (exact) return exact;
  // On replay, a failed optional check must not invalidate a ready clip.
  // All checks share the same decoded samples during a normal analysis.
  let frames, images, decoding;
  // Cache a failed read for this job too. Independent optional checks must
  // not each launch another series of FFmpeg seeks on an unreadable source.
  function loadImages() {
    return decoding ??= decodeImages();
  }
  async function decodeImages() {
    if (photo.kind === 'video') {
      frames = await videoSamples(photo, signal);
      onDecoded(frames);
    }
    images = frames?.images ?? (await inputs.read(photo, signal)).images;
    if (!frames && !topicsOnly) onDecoded({ images });
    return images;
  }
  if (!photo.facts || (!topicsOnly && photo.kind === 'video')) await loadImages();
  if (!photo.facts && photo.analysis_state === 'pending') prefetch(photo, name, signal);
  const resampling = frames && JSON.parse(photo.facts)?.pendingVideo;
  if (resampling && frames.times.at(-1) < photo.duration * 0.85)
    throw new Error('Конец ролика недоступен, сохранена исходная оценка.');
  const initial =
    photo.facts && !resampling
      ? photo
      : await withRetry(
          (retry) => modelService.analyze(name, images, photo.kind, signal, retry),
          signal,
        );
  const thumbnail = path.join(previews, previewKey(photo) + '.webp');
  const thumb = topicsOnly || frames ? null : await readFile(thumbnail);
  const getBoxes = photoBoxes(
    () => boxes(photo.id),
    async () => {
      const detect = await getFaceDetector();
      return detect(thumb ?? thumbnail);
    },
  );
  // An optional observation can fail independently. A cancellation or model
  // outage must still interrupt the job. Required cataloguing, selection and
  // privacy checks never use this fallback.
  async function optional(stage, check, previous) {
    signal.throwIfAborted();
    try {
      return await check();
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ModelUnavailable) throw error;
      console.warn('Optional check', stage, photo.id, error?.code ?? error?.name);
      return previous;
    }
  }
  async function checkScene(topic) {
    const samples = await loadImages();
    return withRetry(() => modelService.checkTopic(name, samples, signal, topic), signal);
  }
  const base = await refineTopics(
    {
      ...initial,
      kind: photo.kind,
      width: photo.width,
      height: photo.height,
      manual_private: photo.manual_private,
    },
    topic => optional(topic, async () => {
      if (topic === 'standingPortrait' && !standingFace(await getBoxes())) return 'scene';
      if (topic === 'inverted' &&
          !(await invertedCloseUp(thumb ?? thumbnail, await getFaceDetector(), signal)))
        return 'normal';
      if (topic === 'desktop' && !(await possibleTaskbar(thumb ?? thumbnail))) return 'no_strip';
      if (photo.kind === 'video' && ['together', 'portraits', 'soloPortrait'].includes(topic))
        return checkVideoGroup(loadImages, signal, topic);
      return checkScene(topic);
    }),
  );
  async function reviewQuality(result) {
    if (photo.kind === 'photo') {
      const image = thumb ?? thumbnail;
      result = await optional('glare', () => reviewGlare(photo, result, image), result);
      result = await optional('detail', () => reviewDetail(photo, result, checkScene), result);
      result = await optional('backlight', () =>
        reviewBacklight(photo, result, image, checkScene, async () => (await getBoxes())[0]), result);
      result = await optional('motion', () => reviewMotion(photo, result, checkScene), result);
      return optional('eyes', () => reviewEyes(
        photo,
        result,
        getBoxes,
        async (face, observeOnly) => {
          const file = path.join(previews, previewKey(photo) + '.jpg');
          const detect = await getFaceDetector();
          return face
            ? soloCrops(file, face, detect, signal, observeOnly)
            : groupCrops(file, detect, signal);
        },
        (crop) =>
          withRetry(
            () => modelService.checkTopic(name, [crop.toString('base64')], signal, 'eyelids'),
            signal,
          ),
        signal,
      ), result);
    }
    const loadFrames = async () => {
      await loadImages();
      return frames;
    };
    result = await optional('screenContent', () =>
      reviewScreenClip(photo, result, () => checkScene('screenContent')), result);
    result = await optional('dark', () => reviewDarkClip(photo, result, thumbnail, loadFrames), result);
    result = await optional('moments', () => reviewVideoMoments(photo, result, loadFrames), result);
    return optional('lens', () => reviewLens(photo, result, loadFrames, (samples) =>
      withRetry(() => modelService.checkLens(name, samples, signal), signal),
    ), result);
  }
  if (topicsOnly) return reviewQuality(base);
  const samples = frames ? images : [thumb.toString('base64')];
  const observation = await withRetry(
    () => modelService.inspect(name, samples, signal, photo.kind),
    signal,
  );
  const initialPurpose = observation.purpose;
  let verification;
  const facts = JSON.parse(base.facts);
  const checkFraming = needsFramingCheck(photo.kind, base.category, facts, observation.purpose);
  // A second opinion can only change the proposed purpose to memory.
  // Avoid it when both possible outcomes already resolve to memory.
  const checkPurpose =
    (needsPurposeCheck(base.category, observation) || (frames && temporaryPurpose(observation.purpose))) &&
    (checkFraming || resolvePurpose(base, observation.purpose, facts) !== 'memory' ||
      resolvePurpose(base, 'memory', facts) !== 'memory');
  if (needsAttireCheck(observation) || checkPurpose || checkFraming) {
    const full = await loadImages();
    if (needsAttireCheck(observation)) {
      verification = await withRetry(() => modelService.checkAttire(name, full, signal), signal);
    }
    if (
      checkFraming &&
      (await withRetry(() => modelService.checkFraming(name, full, signal), signal)) === 'fragment'
    )
      observation.purpose = 'fragment';
    if (
      checkPurpose &&
      (await withRetry(() => modelService.checkPurpose(name, full, signal, photo.kind), signal)) ===
        'memory'
    ) {
      observation.purpose = 'memory';
    }
  }
  observation.initialPurpose = initialPurpose;
  const selected = applySelection({ ...base, kind: photo.kind }, observation, name, verification);
  if (photo.truncated) {
    const facts = JSON.parse(selected.facts);
    facts.issues = ['truncated', ...facts.issues];
    selected.suggested = 1;
    selected.facts = JSON.stringify(facts);
  }
  const observationFacts = JSON.parse(selected.facts);
  if (frames) observationFacts.sampleTimes = frames.times;
  if (!selected.suggested && !photo.decision && !photo.favourite &&
      informationConflict({ ...photo, category: base.category, label: base.label, private: selected.private },
        observationFacts)) {
    observationFacts.informationCheck = await optional('information', () =>
      modelService.confirmsInformation(name, samples, signal, photo.kind), null);
  }
  if (frames || observationFacts.informationCheck !== undefined)
    selected.facts = JSON.stringify(observationFacts);
  return reviewQuality({
    label: base.label,
    category: base.category,
    analysis_model: resampling ? name : (photo.analysis_model ?? name),
    ...selected,
  });
}

async function withRetry(action, signal) {
  try {
    return await action();
  } catch (error) {
    if (signal.aborted || error instanceof ModelUnavailable) throw error;
    return action(true);
  }
}

parentPort.on('message', ({ type, removed = [], photoModel: model, ollamaUrl: host, preview }) => {
  if (['profile','control','scan','personal'].includes(type)) cancelFrames();
  if (type === 'check-model') {
    void monitor.check();
    return;
  }
  if (type === 'profile') {
    controller?.abort();
    modelService = ollama(host, language);
    photoModel = model;
    costs.personal.length = costs.origin.length = costs.video.length = costs.photo.length = 0;
    waitUntil = 0;
    publish({
      issue: null,
      modelProblem: null,
      modelChecked: false,
      model: null,
      secondsPersonal: null,
      secondsPhoto: null,
      secondsVideo: null,
      secondsOrigin: null,
    });
    watchModel();
    return;
  }
  if (type === 'scan') {
    if (removed.length) queueGroups();
    for (const photo of removed) clearPreview(photo);
    requestScan();
  }
  if (type === 'groups') queueGroups(true);
  if (type === 'personal') {
    if (status.personalizing) controller?.abort();
    flushPersonal = true;
    costs.personal.length = 0;
    publish({ personalIssue: false, personalDelayed: 0, secondsPersonal: null });
    if (!preview) queueGroups();
    void analyze();
  }
  if (type === 'control') {
    controller?.abort();
    waitUntil = 0;
    if (status.modelProblem) void monitor.check();
    else publish({ issue: null });
    void prepare();
    void analyze();
  }
});

watchModel();
setInterval(requestScan, 120000);
setInterval(() => void analyze(), 5000);
void scan();
void prepare();
