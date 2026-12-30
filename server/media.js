import { availableParallelism, freemem } from 'node:os';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import exifr from 'exifr';
import sharp from './sharp.js';
import { previewKey } from './db.js';
import { assertSource } from './files.js';
import { videoColor, videoFilter } from './video-color.js';

const execute = promisify(execFile);

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file, { highWaterMark: 2 * 1024 * 1024 }))
    hash.update(bytes);
  return hash.digest('hex');
}

export function captureTime(exif, modified, name = '') {
  let date = exif?.DateTimeOriginal ?? exif?.CreateDate;
  if (!(date instanceof Date && Number.isFinite(date.valueOf()))) {
    const stamp =
      /^(?:IMG[_-]|VID[_-])?(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})(?!\d)/i.exec(name);
    if (stamp) {
      const [, y, m, d, h, min, s] = stamp.map(Number);
      const parsed = new Date(y, m - 1, d, h, min, s);
      if (parsed.getMonth() === m - 1 && parsed.getDate() === d && h < 24 && min < 60 && s < 60)
        date = parsed;
    }
  }
  const valid = date instanceof Date && Number.isFinite(date.valueOf());
  if (!valid) return { taken: new Date(modified).toISOString().slice(0, 19), taken_ms: null };
  const local = new Date(date.valueOf() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19);
  const offset = exif?.OffsetTimeOriginal;
  const offsetTime =
    typeof offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(offset)
      ? Date.parse(local + offset)
      : NaN;
  return { taken: local, taken_ms: Number.isFinite(offsetTime) ? offsetTime : date.valueOf() };
}

export function geoFields(gps, locate) {
  const lat = gps?.latitude ?? null;
  const lon = gps?.longitude ?? null;
  const { country = null, city = null } =
    lat === null || lon === null ? {} : (locate?.(lat, lon) ?? {});
  return { lat, lon, country, city, geo_state: lat === null || lon === null || locate ? 2 : 1 };
}

export async function readGps(photo, input = photo.path) {
  return photo.kind === 'photo' ? exifr.gps(input).catch(() => null) : null;
}

// A small gradient fingerprint compares framing despite JPEG re-encoding.
async function fingerprint(input) {
  const pixels = await sharp(input).resize(9, 8, { fit: 'fill' }).greyscale().raw().toBuffer();
  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      hash = (hash << 1n) | BigInt(pixels[y * 9 + x] > pixels[y * 9 + x + 1]);
    }
  }
  return hash.toString(16).padStart(16, '0');
}

async function detailDensity(input) {
  const { data, info } = await sharp(input)
    .resize(224, 224, { fit: 'inside' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (let y = 1; y < info.height - 1; y++) {
    for (let x = 1; x < info.width - 1; x++) {
      const i = y * info.width + x;
      const laplacian =
        4 * data[i] - data[i - 1] - data[i + 1] - data[i - info.width] - data[i + info.width];
      sum += laplacian ** 2;
    }
  }
  return sum / Math.max(1, (info.width - 2) * (info.height - 2));
}

export function sampleTimes(duration) {
  if (!duration) return [0, 2, 10, 30];
  // A one-frame movie has no timestamp after zero. In short clips the
  // audio track can also extend past the last decodable video frame.
  if (duration < 1) return [...new Set([0, Number((duration * 0.9).toFixed(3))])];
  if (duration < 8) return [0.05, 0.5, 0.9].map((f) => Number((duration * f).toFixed(3)));
  const count = duration < 30 ? 4 : duration < 90 ? 6 : 8;
  return Array.from({ length: count }, (_, i) =>
    Number((duration * (0.05 + (0.9 * i) / (count - 1))).toFixed(3)),
  );
}

export async function videoInfo(ffmpeg, file) {
  const { stderr } = await execute(ffmpeg, ['-nostdin', '-hide_banner', '-i', file], {
    windowsHide: true,
    timeout: 15000,
  }).catch((error) => {
    if (!error.stderr) throw error;
    return error;
  });
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
  const duration = time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : null;
  const created = /creation_time\s*:\s*(\S+)/.exec(stderr)?.[1];
  const codec = /Video: (\w+)/.exec(stderr)?.[1] ?? null;
  return { duration, created, codec, color: videoColor(stderr) };
}

async function videoFrame(ffmpeg, file, position, color, side = 1280, signal) {
  if (!ffmpeg) throw new Error('Для видео укажите путь к FFmpeg в FFMPEG_PATH.');
  const { stdout } = await execute(
    ffmpeg,
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-threads',
      '2',
      '-filter_threads',
      '2',
      '-ss',
      String(position),
      '-i',
      file,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-vf',
      videoFilter(side, color),
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ],
    { signal, windowsHide: true, encoding: 'buffer', timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
  );
  return stdout.length ? stdout : null;
}

async function writePreview(file, bytes) {
  const temp = file + '.tmp';
  try {
    await writeFile(temp, bytes);
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

// Four photos can be prepared concurrently. Share a single source snapshot
// across decoders, EXIF and hashing for common stills, bounded to 12 MiB each.
async function photoInput(photo) {
  if (photo.size > 12 * 1024 ** 2 || !/\.(?:jpe?g|png|webp)$/i.test(photo.path)) return photo.path;
  const bytes = await readFile(photo.path);
  if (bytes.length !== photo.size) throw new Error('Файл изменился. Ожидается повторное сканирование.');
  return bytes;
}

async function renderPreview(photo, ffmpeg, infoVideo) {
  const video = !!infoVideo;
  const input = video
    ? ((await videoFrame(
        ffmpeg,
        photo.path,
        sampleTimes(infoVideo.duration)[0],
        infoVideo.color,
      )) ?? (await videoFrame(ffmpeg, photo.path, 0, infoVideo.color)))
    : await photoInput(photo);
  if (!input) throw new Error('В видео не найден кадр.');
  const decode = (failOn) =>
    sharp(input, { failOn })
      .rotate()
      .flatten({ background: '#121319' })
      .toColourspace('srgb')
      .resize(1440, 1440, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 86 })
      .toBuffer({ resolveWithObject: true });
  let truncated = 0;
  const { info, data: preview } = await decode('error').catch((error) => {
    if (video || !error.message.includes('premature end of JPEG image')) throw error;
    truncated = 1;
    return decode('none');
  });
  const thumb = await sharp(preview)
    .resize(560, 560, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
  return { input, info, truncated, preview, thumb };
}

async function storePreview(photo, previews, { preview, thumb }) {
  const key = path.join(previews, previewKey(photo));
  await Promise.all([writePreview(key + '.jpg', preview), writePreview(key + '.webp', thumb)]);
}

export async function refreshVideoPreview(photo, { previews, ffmpeg }) {
  await assertSource(photo);
  const info = await videoInfo(ffmpeg, photo.path);
  if (info.color !== 'sdr') {
    const result = await renderPreview(photo, ffmpeg, info);
    await assertSource(photo);
    await storePreview(photo, previews, result);
  }
  return info.color;
}

export async function prepareMedia(photo, { previews, ffmpeg, locate }) {
  await assertSource(photo);
  const video = photo.kind === 'video';
  const infoVideo = video ? await videoInfo(ffmpeg, photo.path) : null;
  const result = await renderPreview(photo, ffmpeg, infoVideo);
  const { input, info, truncated, thumb } = result;
  const [exif, gps, meta, digest, signature, focus] = await Promise.all([
    video
      ? { CreateDate: infoVideo.created ? new Date(infoVideo.created) : null }
      : exifr
          .parse(input, { pick: ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal'] })
          .catch(() => null),
    readGps(photo, input),
    sharp(input, { failOn: truncated ? 'none' : 'error' }).metadata(),
    !video && Buffer.isBuffer(input) ? createHash('sha256').update(input).digest('hex') : sha256(photo.path),
    fingerprint(thumb),
    detailDensity(thumb),
  ]);
  await assertSource(photo);
  await storePreview(photo, previews, result);
  return {
    ...captureTime(exif, photo.modified, photo.name),
    ...geoFields(gps, locate),
    digest,
    truncated,
    duration: infoVideo?.duration ?? null,
    codec: infoVideo?.codec ?? null,
    video_color: infoVideo?.color ?? null,
    signature,
    focus,
    width: meta.autoOrient?.width ?? info.width,
    height: meta.autoOrient?.height ?? info.height,
  };
}

export const canPrefetch = () => availableParallelism() >= 8 && freemem() > 4 * 1024 ** 3;

export async function sampleVideo(photo, ffmpeg, signal) {
  await assertSource(photo, signal);
  const color = photo.video_color ?? (await videoInfo(ffmpeg, photo.path)).color;
  const images = [],
    times = [];
  // Limit concurrent seeks on large phone clips. Preserve chronological order
  // and keep unknown-duration probes sequential so they stop at the first EOF.
  const targets = sampleTimes(photo.duration);
  const width = !photo.duration ? 1 : canPrefetch() ? 4 : Math.min(3, Math.ceil(availableParallelism() / 2));
  for (let i = 0; i < targets.length; i += width) {
    signal.throwIfAborted();
    const frames = await Promise.all(targets.slice(i, i + width)
      .map(t => videoFrame(ffmpeg, photo.path, t, color, 448, signal)));
    if (!photo.duration && !frames[0]) break;
    frames.forEach((frame, index) => {
      if (!frame) return;
      images.push(frame.toString('base64'));
      times.push(targets[i + index]);
    });
  }
  // Container duration may be rounded up or include an audio tail. Keep
  // the actual seek time and never substitute a copy of an earlier frame.
  if (photo.duration >= 0.1 && times.at(-1) < photo.duration * 0.85) {
    signal.throwIfAborted();
    const t = Math.ceil(photo.duration * 850) / 1000;
    const frame = await videoFrame(ffmpeg, photo.path, t, color, 448, signal);
    if (frame) {
      images.push(frame.toString('base64'));
      times.push(t);
    }
  }
  if (!images.length || (photo.duration && times.length < 2 && photo.duration > 1))
    throw new Error('Не удалось получить кадры по длительности ролика.');
  await assertSource(photo, signal);
  signal.throwIfAborted();
  return { images, times };
}

export async function modelImage(file) {
  const image = await sharp(file)
    .resize(896, 896, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 86 })
    .toBuffer();
  return image.toString('base64');
}

export async function modelImages(photo, previews) {
  return [await modelImage(path.join(previews, previewKey(photo) + '.jpg'))];
}
