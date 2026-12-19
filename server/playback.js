import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { previewKey } from './db.js';

const execute = promisify(execFile);
const jobs = new Map();

// A seekable local browser copy is only built when native playback fails.
export async function playbackCopy(photo, previews, ffmpeg) {
  const output = path.join(previews, previewKey(photo) + '-browser.mp4');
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
      "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30,format=yuv420p",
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
