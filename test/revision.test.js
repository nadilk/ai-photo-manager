// Run from the source root. Uses a new, synthetic catalog and a fake Recycle Bin.
import { openDatabase, setSetting } from '../server/db.js';
import { sha256 } from '../server/media.js';
import { reviewBatch } from '../server/review.js';
import { videoQueue } from '../server/video-origin.js';
import { rebuildGroups } from '../server/groups.js';
import {
  mkdtempSync,
  mkdirSync,
  statSync,
  utimesSync,
  renameSync,
  existsSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import sharp from 'sharp';
import assert from 'node:assert/strict';

import test from 'node:test';
import { tmpdir } from 'node:os';

test('rescan, failed move and two simultaneous clients protect the user decision', async (t) => {
  const base = process.env.PHOTO_DATA_DIR || tmpdir();
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const media = join(root, 'media'),
    data = join(root, 'catalog');
  mkdirSync(media);
  mkdirSync(data);
  const db = openDatabase(join(data, 'fototeka.sqlite'));
  setSetting(db, 'paused', '1');
  setSetting(db, 'catalogRules', '38');
  db.prepare('INSERT INTO sources(path) VALUES(?)').run(media);
  const facts = JSON.stringify({
    scores: { sharpness: 7, lighting: 7, composition: 7, moment: 7 },
    issues: [],
    extraTopics: [],
    selection: { purpose: 'memory' },
  });
  const seed =
    db.prepare(`insert into photos(source_id,path,name,modified,size,digest,kind,media_state,analysis_state,category,label,private,score,facts,taken,decision,review_example)
 values(1,?,?,?,?,?,'photo','ready','ready','everyday','synthetic fixture',0,7,?,'2024-01-01',?,?)`);
  const file = (n) => join(media, n + '.jpg');
  const item = (id) =>
    db.prepare('SELECT id,edit_revision,size,modified,decision FROM photos WHERE id=?').get(id);
  for (const i of [1, 2, 3]) {
    await sharp({
      create: { width: 128, height: 100, channels: 3, background: { r: i * 64, g: 140, b: 90 } },
    })
      .jpeg()
      .toFile(file(i));
    const st = statSync(file(i)),
      decision = i === 1 ? 'keep' : 'discard';
    seed.run(
      file(i),
      i + '.jpg',
      Math.trunc(st.mtimeMs),
      st.size,
      await sha256(file(i)),
      facts,
      decision,
      decision,
    );
  }
  db.exec(
    "UPDATE photos SET manual_private=1,manual_category='food',favourite=1 WHERE id=1; INSERT INTO albums(title) VALUES('test'); INSERT INTO album_items VALUES(1,1)",
  );
  const request = (id) => ({ action: 'recycle', confirm: 'windows-recycle', items: [item(id)] });
  const renamed = await reviewBatch(db, request(3), 0, async ([f]) => {
    assert.equal(f, file(3));
    renameSync(f, join(root, 'moved.jpg'));
    throw Error('shell failed');
  });
  assert.equal(renamed.changed, 0);
  assert.deepEqual(renamed.uncertain, [3]);
  assert.equal(db.prepare('SELECT count(*) n FROM recycled_examples').get().n, 0);
  const hash = await sha256(file(1));
  utimesSync(file(1), new Date(), new Date(Date.now() - 60000));
  const boot = `
import {registerHooks} from 'node:module';
import {renameSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
const root=process.env.TEST_ROOT;
globalThis.fakeMove=async ([f])=>{
 if(f!==join(root,'media','2.jpg')) throw Error('unexpected path');
 writeFileSync(join(root,'started'),'');
 for(let i=0;i<200&&!existsSync(join(root,'release'));i++) await wait(25);
 renameSync(f,join(root,'staged.jpg'));
 return new Set([2]);
};
registerHooks({resolve(name,context,next){return name==='./recycle.js'?{shortCircuit:true,url:'data:text/javascript,export const recycleFiles=globalThis.fakeMove'}:next(name,context)}});
await import('${new URL('../server/main.js', import.meta.url).href}');`;
  const launch = join(root, 'start.mjs');
  (await import('node:fs')).writeFileSync(launch, boot);
  const srv = spawn(process.execPath, [launch], {
    windowsHide: true,
    env: {
      ...process.env,
      PHOTO_DATA_DIR: data,
      PHOTO_RESOURCES_DIR: data,
      PHOTO_OLLAMA_URL: 'http://127.0.0.1:1',
      PORT: '0',
      PHOTO_DESKTOP: '1',
      PHOTO_AI_PROFILE: 'embedded',
      TEST_ROOT: root,
    },
  });
  srv.stderr.on('data', (buf) => console.log(String(buf).slice(0, 100)));
  try {
    const url =
      String((await once(srv.stdout, 'data'))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/api';
    for (let i = 0; i < 200 && !db.prepare('select scanned_at from sources').get().scanned_at; i++)
      await wait(25);
    assert.ok(db.prepare('select scanned_at from sources').get().scanned_at);
    assert.equal(hash, await sha256(file(1)));
    assert.deepEqual(
      {
        ...db
          .prepare(
            'select decision,favourite,manual_private,manual_category,(select count(*) from album_items) as album_count from photos where id=1',
          )
          .get(),
      },
      {
        decision: 'keep',
        favourite: 1,
        manual_private: 1,
        manual_category: 'food',
        album_count: 1,
      },
    );
    const send = (path, body, method = 'POST') =>
      fetch(url + path, {
        method,
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      });
    const op = send('/review', request(2));
    for (let i = 0; i < 200 && !existsSync(join(root, 'started')); i++) await wait(25);
    assert.ok(existsSync(join(root, 'started')));
    const keep = await send('/photos/2', { decision: 'keep', edit_revision: 0 }, 'PATCH');
    assert.equal(keep.status, 409);
    (await import('node:fs')).writeFileSync(join(root, 'release'), '');
    const events = (await (await op).text())
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    assert.deepEqual(events[0], { processed: 0, checked: 1 });
    assert.equal(events.at(-1).result.changed, 1);
  } finally {
    srv.stdin.end();
    if (srv.exitCode === null) await once(srv, 'exit');
    db.close();
  }
});

test('portrait choices cannot conceal confirmed TV recordings', () => {
  const v = openDatabase(':memory:');
  v.exec("INSERT INTO sources(path) VALUES('synthetic')");
  const add =
    v.prepare(`insert into photos(source_id,path,name,modified,size,digest,duration,kind,media_state,analysis_state,category,label,private,score,facts,taken,decision,review_example)
 values(1,?,'clip',1,2,?,20,'video','ready','ready','portraits','synthetic portrait',0,7,?,?,?,?)`);
  const facts = JSON.stringify({
    scores: { sharpness: 7, lighting: 7, composition: 7, moment: 7 },
    issues: [],
    extraTopics: [],
    selection: { purpose: 'memory' },
  });
  const q = videoQueue(v);
  add.run('a', 'a', facts, '2025-01-01', null, null);
  const a = q.next();
  q.commit(a, { scene: 'playback', evidence: 'display', version: 1, times: [1, 19] });
  const get = () =>
    v.prepare('select category,topics,for_review,learned_review from photos where id=1').get();
  rebuildGroups(v);
  assert.equal(get().for_review, 1);
  for (let i = 1; i <= 5; i++)
    add.run(String(i), String(i), facts, '2025-02-0' + i, 'keep', 'keep');
  rebuildGroups(v);
  assert.equal(get().for_review, 1);
  v.close();
});

test('private visibility is reversible', async () => {
  const x = openDatabase(':memory:');
  x.exec("insert into sources(path) values('fake')");
  x.prepare(
    "insert into photos(source_id,path,name,kind,size,modified,media_state,analysis_state,private,category,score,suggested,facts) values(1,'sample','sample','photo',1,1,'ready','ready',0,'tech',3.5,1,?)",
  ).run(
    JSON.stringify({
      selection: { purpose: 'inspection', observedPurpose: 'inspection', original: { score: 8 } },
      issues: [],
    }),
  );
  const edit = { items: [{ id: 1, edit_revision: 0, modified: 1, size: 1, decision: null }] };
  const outcome = () =>
    x
      .prepare(
        "select manual_private,score,suggested,json_extract(facts,'$.selection.purpose') purpose from photos",
      )
      .get();
  const before = outcome();
  await reviewBatch(x, { ...edit, action: 'hide', filter: { scope: 'all' } }, 0);
  edit.items[0].edit_revision++;
  await reviewBatch(
    x,
    { ...edit, action: 'unhide', filter: { scope: 'private' }, confirm: 'show-in-library' },
    1,
  );
  assert.deepEqual({ ...outcome() }, { ...before, manual_private: 0 });
  x.close();
});

test('rename candidates with equal sizes are matched by digest, ambiguous copies stay separate', async (t) => {
  const { identifyChanges } = await import('../server/rescan.js');
  const { writeFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'rescan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const old = new Map(),
    files = [];
  for (const [i, bytes] of ['AAA', 'BBB', 'CCC', 'CCC'].entries()) {
    const path = join(root, i + '.jpg');
    writeFileSync(path, bytes);
    const photo = { path, size: 3, modified: Math.trunc(statSync(path).mtimeMs), available: true };
    const previous = {
      ...photo,
      path: join(root, 'old' + i + '.jpg'),
      digest: await sha256(path),
      id: i,
    };
    old.set(previous.path, previous);
    files.push(photo);
  }
  await identifyChanges(root, files.reverse(), old, true, root);
  assert.deepEqual(
    files.map((f) => f.verified?.id),
    [undefined, undefined, 1, 0],
  );
});

test('a scan overlapping a completed recycle cannot import stale paths again', async (t) => {
  const { scanSnapshot } = await import('../server/rescan.js');
  const root = mkdtempSync(join(tmpdir(), 'scan-overlap-'));
  const file = join(root, 'catalog.sqlite');
  const reader = openDatabase(file);
  const writer = openDatabase(file);
  t.after(() => {
    reader.close();
    writer.close();
    rmSync(root, { recursive: true, force: true });
  });
  writer.prepare('INSERT INTO sources(path) VALUES(?)').run(root);
  const source = { id: 1, path: root };
  const files = Array.from({ length: 32 }, (_, i) => ({
    path: join(root, i + '.jpg'),
    size: 8,
    modified: 123,
  }));
  for (const item of files) {
    writer
      .prepare(
        `INSERT INTO photos(source_id,path,name,kind,size,modified,decision)
      VALUES(1,?,'test','photo',8,123,'discard')`,
      )
      .run(item.path);
  }
  const snapshot = await scanSnapshot(reader, source, null, async () => {
    // The directory listing was captured before Windows finished moving the files.
    writer.exec("DELETE FROM photos WHERE decision='discard'");
    return { files, complete: true, listed: new Set([root]) };
  });
  const additions = snapshot.files.filter((f) => !snapshot.old.has(f.path));
  assert.equal(additions.length, 0);
  assert.equal(reader.prepare('SELECT count(*) n FROM photos').get().n, 0);
  // A genuine restore on a later walk can be imported normally.
  const restored = await scanSnapshot(reader, source, null, async () => ({ files: [files[0]] }));
  assert.equal(restored.old.has(files[0].path), false);
});
