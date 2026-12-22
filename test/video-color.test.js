import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { videoColor, videoFilter } from '../server/video-color.js';
import { prepareMedia, refreshVideoPreview, sampleVideo, videoInfo } from '../server/media.js';
import { playbackCopy } from '../server/playback.js';
import { previewKey } from '../server/db.js';
import { image } from '../frontend/library.js';
import { mediaMessage } from '../server/notifications.js';

test('container failures retain the recovery advice without displaying paths', () => {
  assert.throws(
    () => videoColor('private-path.mp4: moov atom not found'),
    (error) => {
      const message = mediaMessage(error, 'video');
      assert.match(message, /восстановить/);
      assert.doesNotMatch(message, /private-path/);
      return true;
    },
  );
  assert.throws(() => videoColor('Stream #0:0: Audio: aac'), /не найден видеопоток/);
});

test('only the selected stream and explicit HDR transfer function trigger tone mapping', () => {
  const stream = 'Stream #0:0: Video: hevc, yuv420p10le(tv, ';
  assert.equal(videoColor(stream + 'reserved/bt2020/smpte2084)'), 'pq');
  assert.equal(videoColor(stream + 'bt2020nc/bt2020/arib-std-b67)'), 'hlg');
  assert.equal(videoColor(stream + 'bt2020nc/bt2020/bt709)\n' + stream + 'smpte2084)'), 'sdr');
  assert.throws(() => videoColor('Audio: aac'));
  assert.doesNotMatch(videoFilter(1280, 'sdr'), /tonemap/);
  const original = { id: 4, modified: 5, visibility: 1 };
  const updated = { ...original, video_color: 'pq' };
  assert.equal(image(updated, 'video'), image(original, 'video'));
  assert.match(image(updated), /access=private&v=5&hdr=1/);
});

const ffmpeg = process.env.FFMPEG_PATH || path.resolve('data/tools/ffmpeg.exe');
for (const [rate, count, expected] of [
  [30, 1, [0]],
  [5, 7, [0.07, 0.7, 1.19]],
])
  test(
    `sampling ${count} frames at ${rate} fps uses available timestamps, including short tails`,
    { skip: !existsSync(ffmpeg) },
    async (t) => {
      const root = await mkdtemp(path.join(tmpdir(), 'single-video-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      const file = path.join(root, 'still.mkv');
      execFileSync(
        ffmpeg,
        [
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=128x96:rate=' + rate,
          '-frames:v',
          String(count),
          '-c:v',
          'ffv1',
          file,
        ],
        { windowsHide: true },
      );
      const { size, mtimeMs } = await stat(file);
      const photo = {
        id: 1,
        path: file,
        root,
        kind: 'video',
        name: 'still.mkv',
        size,
        modified: Math.trunc(mtimeMs),
      };
      const info = await prepareMedia(photo, { ffmpeg, previews: root });
      assert.ok(Math.abs(info.duration - count / rate) < 0.01);
      const frames = await sampleVideo({ ...photo, ...info }, ffmpeg, new AbortController().signal);
      assert.deepEqual(frames.times, expected);
      assert.equal(frames.images.length, expected.length);
    },
  );

for (const [color, transfer] of [
  ['pq', 'smpte2084'],
  ['hlg', 'arib-std-b67'],
  ['sdr', 'bt709'],
]) {
  test(
    `${color} indexing, cache upgrade, sampling and browser copy`,
    { skip: !existsSync(ffmpeg) },
    async (t) => {
      const root = await mkdtemp(path.join(tmpdir(), 'photo-test-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      const file = path.join(root, 'sample.mkv');
      execFileSync(
        ffmpeg,
        [
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          // Newer FFmpeg versions take transfer metadata from the source frames.
          'testsrc2=size=128x96:rate=12:duration=2,format=yuv420p10le,' +
            'setparams=color_primaries=bt2020:color_trc=' + transfer + ':colorspace=bt2020nc',
          '-pix_fmt',
          'yuv420p10le',
          '-c:v',
          'ffv1',
          '-color_trc',
          transfer,
          '-colorspace',
          'bt2020nc',
          '-color_primaries',
          'bt2020',
          file,
        ],
        { windowsHide: true },
      );
      const { mtimeMs, size } = await stat(file);
      const photo = {
        root,
        path: file,
        id: 1,
        name: 'sample.mkv',
        kind: 'video',
        modified: Math.trunc(mtimeMs),
        size,
      };
      const options = { ffmpeg, previews: root };
      const info = await prepareMedia(photo, options);
      assert.equal(info.video_color, color);
      const key = path.join(root, previewKey(photo));
      const original = await readFile(key + '.webp');
      if (color !== 'sdr') await rm(key + '.webp');
      const before = await stat(key + '.jpg');
      assert.equal(await refreshVideoPreview(photo, options), color);
      if (color === 'sdr') assert.equal((await stat(key + '.jpg')).mtimeMs, before.mtimeMs);
      assert.deepEqual(await readFile(key + '.webp'), original);
      const frames = await sampleVideo({ ...photo, ...info }, ffmpeg, new AbortController().signal);
      assert.equal(frames.images.length, 3);
      assert.equal((await sharp(Buffer.from(frames.images[0], 'base64')).metadata()).width, 128);
      const copy = await playbackCopy({ ...photo, ...info }, root, ffmpeg);
      assert.equal((await videoInfo(ffmpeg, copy)).color, 'sdr');
      await assert.rejects(refreshVideoPreview({ ...photo, size: size + 1 }, options));
    },
  );
}
