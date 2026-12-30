import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../server/db.js';
import { mediaPrefetch, pendingMedia } from '../server/media-prefetch.js';

const photo = { id: 1, kind: 'photo', root: 'a', path: 'a/p.jpg', digest: 'A', modified: 1, size: 5 };
const signal = new AbortController().signal;

test('forecast follows the existing date and media rotation without reserving a file', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`
    INSERT INTO sources(path) VALUES('a');
    INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,taken) VALUES
      (1,'a/p','p',5,1,'photo','ready','01'), (1,'a/q','q',5,1,'photo','ready','02'),
      (1,'a/v','v',5,1,'video','ready','03'), (1,'a/w','w',5,1,'video','ready','04');
  `);
  const next = pendingMedia(db);
  assert.equal(next(0, 7).id, 3);
  assert.equal(next(1, 0, 3).id, 2);
  assert.equal(next(2, 1, 2).id, 1);
  assert.equal(next(5, 4).id, 1);
  assert.equal(next(8, 7).id, 4);
  db.exec("UPDATE photos SET analysis_state='ready' WHERE kind='photo'");
  assert.equal(next(1, 0, 3).id, 4);
  db.exec("UPDATE photos SET present=0 WHERE id=4");
  assert.equal(next(1, 0, 3), undefined);
  assert.equal(next(1, 0).id, 3);
});

test('reuse only the matching revision and fall back on a speculative read failure', async () => {
  let calls = 0;
  const inputs = mediaPrefetch(async () => ++calls);
  inputs.start(photo);
  inputs.start({ ...photo });
  assert.equal(await inputs.read({ ...photo }, signal), 1);
  for (const change of [{ id: 2 }, { digest: 'B' }, { size: 7 }, { modified: 3 }, { path: 'b' },
    { root: 'c' }, { duration: 1 }, { video_color: 'hdr' }]) {
    inputs.start(photo);
    const speculative = calls;
    assert.equal(await inputs.read({ ...photo, ...change }, signal), speculative + 1);
  }
  const failed = mediaPrefetch(async (_, active) => {
    if (active !== signal) throw new Error('temporary');
    return 'fresh';
  });
  failed.start(photo);
  assert.equal(await failed.read(photo, signal), 'fresh');
});

test('pause, a higher-priority job and a rescan discard even late decoder results', async () => {
  let background;
  const inputs = mediaPrefetch(async (_, active) => {
    background = active;
    return active === signal ? 'fresh' : 'stale';
  });
  inputs.start(photo);
  inputs.select({ batch: true });
  assert.ok(background.aborted);
  inputs.start(photo);
  const pause = new AbortController();
  const interrupted = inputs.read(photo, pause.signal);
  pause.abort();
  assert.ok(background.aborted);
  await assert.rejects(interrupted, { name: 'AbortError' });
  inputs.start(photo);
  const reading = inputs.read(photo, signal);
  inputs.cancel();
  assert.ok(background.aborted);
  assert.equal(await reading, 'fresh');
});

test('a video removed or replaced after prefetch cannot supply obsolete frames', async t => {
  const base = process.env.PHOTO_DATA_DIR || tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'prefetch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'clip.mp4');
  await writeFile(path, 'first');
  const { size, mtimeMs } = await stat(path);
  const row = { id: 1, kind: 'video', root, path, size, modified: Math.trunc(mtimeMs) };
  const frames = { images: ['frame'], times: [0] };
  const inputs = mediaPrefetch(async () => frames);
  inputs.start(row);
  assert.equal(await inputs.read(row, signal), frames);
  inputs.start(row);
  await writeFile(path, 'replacement');
  await assert.rejects(inputs.read(row, signal), /изменился/);
  inputs.start(row);
  await rm(path);
  await assert.rejects(inputs.read(row, signal), { code: 'ENOENT' });
});
