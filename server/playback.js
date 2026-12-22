import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { previewKey } from './db.js';
import { videoInfo } from './media.js';
import { videoFilter } from './video-color.js';

const execute = promisify(execFile);
const jobs = new Map();

const suffixes = ['.jpg', '.webp', '.jpg.tmp', '.webp.tmp', '-2.jpg', '-browser.mp4', '-sdr-browser.mp4'];

// Never let a late conversion recreate a recycled clip.
export async function removePreviews(photo, previews) {
  const key = path.join(previews, previewKey(photo));
  await Promise.all(suffixes.map(async suffix => {
    const file = key + suffix;
    await jobs.get(file)?.catch(() => {});
    await rm(file, { force: true });
    if (suffix.endsWith('.mp4')) await rm(file + '.tmp.mp4', { force: true });
  }));
}

// A seekable local browser copy is only built when native playback fails.
export async function playbackCopy(photo, previews, ffmpeg) {
  const color = photo.video_color ?? (await videoInfo(ffmpeg, photo.path)).color;
  const suffix = color === 'sdr' ? '-browser.mp4' : '-sdr-browser.mp4';
  const output = path.join(previews, previewKey(photo) + suffix);
  if (jobs.has(output)) return jobs.get(output);
  const job = (async () => {
    if (await stat(output).catch(() => null)) return output;
    const tmp = output + '.tmp.mp4';
    const args = [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-threads',
      '3',
      '-i',
      photo.path,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-vf',
      videoFilter(1280, color, true),
      ...(color === 'sdr'
        ? []
        : ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']),
      '-c:v',
      'libx264',
      '-threads',
      '3',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      tmp,
    ];
    try {
      await execute(ffmpeg, args, { windowsHide: true, timeout: 900000 });
      await rename(tmp, output);
      return output;
    } finally {
      await rm(tmp, { force: true });
    }
  })();
  jobs.set(output, job);
  try {
    return await job;
  } finally {
    jobs.delete(output);
  }
}
