import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, copyFile, stat, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import sharp from 'sharp';

async function until(read, accept, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (accept(value)) return value;
    await setTimeout(150);
  } while (Date.now() < deadline);
  assert.fail('Не дождались результата: ' + JSON.stringify(value));
}

test(
  'HTTP catalog watches new files and keeps restricted previews out of the public scope',
  { timeout: 65000 },
  async (t) => {
    const temp = await mkdtemp(path.join(tmpdir(), 'fototeka-'));
    const library = path.join(temp, 'library');
    await mkdir(library);
    const first = path.join(library, 'Первый.jpg');
    const staged = path.join(temp, 'second.jpg');
    await sharp({ create: { width: 80, height: 65, channels: 3, background: '#336699' } })
      .jpeg()
      .toFile(first);
    const original = await stat(first);

    const name = 'qwen3.5:9b';
    let privacy = 'private';
    const fakeModel = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* Release the request body. */
      }
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['vision'] }));
      res.end(
        JSON.stringify({
          done: true,
          message: {
            content: JSON.stringify({
              purpose: 'memory',
              attire: 'ordinary',
              setting: 'other',
              caption: 'Тестовый фон',
              category: 'everyday',
              event: '',
              privacy,
              scores: { sharpness: 7, lighting: 8, composition: 6, moment: 7 },
              issues: [],
            }),
          },
        }),
      );
    });
    fakeModel.listen(0, '127.0.0.1');
    t.after(() => fakeModel.close());
    await once(fakeModel, 'listening');

    const app = spawn(process.execPath, ['server/main.js'], {
      env: {
        ...process.env,
        PHOTO_DATA_DIR: path.join(temp, 'data'),
        PORT: '0',
        PHOTO_MODEL: name,
        PHOTO_OLLAMA_URL: 'http://127.0.0.1:' + fakeModel.address().port,
      },
      windowsHide: true,
    });
    let stderr = '';
    app.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    t.after(async () => {
      if (app.exitCode === null) {
        const exit = once(app, 'exit');
        app.kill();
        await exit;
      }
      await rm(temp, { recursive: true, force: true, maxRetries: 3 });
    });
    const port = await Promise.race([
      once(app.stdout, 'data').then(([event]) => String(event).match(/127\.0\.0\.1:(\d+)/)?.[1]),
      once(app, 'exit').then(() => assert.fail(stderr || 'Локальный сервер остановился.')),
    ]);
    assert.ok(port);
    const address = 'http://127.0.0.1:' + port + '/api';
    const request = (route, options) => fetch(address + route, options);
    const json = async (route) => (await request(route)).json();
    const update = (route, body, method = 'POST') =>
      request(route, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    assert.equal((await update('/control', { action: 'pause' })).status, 202);
    assert.equal((await update('/sources', { path: library })).status, 201);
    const waiting = await until(
      () => json('/status'),
      (status) => status.prepared === 1,
    );
    assert.equal(waiting.analyzed, 0);
    const pending = (await json('/photos?scope=pending')).items[0];
    assert.equal((await request('/photos/' + pending.id + '/thumb')).status, 404);
    assert.equal((await request('/photos/' + pending.id + '/thumb?access=pending')).status, 200);
    assert.equal((await update('/control', { action: 'resume' })).status, 202);
    const ready = await until(
      () => json('/status'),
      (status) => status.analyzed === 1,
    );
    assert.equal(ready.private, 1);
    assert.equal((await json('/photos')).count, 0);
    const restricted = (await json('/photos?scope=private')).items[0];
    assert.equal((await request('/photos/' + restricted.id + '/thumb')).status, 404);
    assert.equal((await request('/photos/' + restricted.id + '/thumb?access=private')).status, 200);
    const released = await update(
      '/photos/' + restricted.id + '?access=private',
      { manual_private: false },
      'PATCH',
    );
    assert.equal(released.status, 200);
    assert.equal((await released.json()).analysis_model, name);
    assert.equal((await json('/photos?q=' + encodeURIComponent('ПЕРВЫЙ'))).count, 1);

    privacy = 'public';
    await copyFile(first, staged);
    await rename(staged, path.join(library, 'Копия.jpg'));
    await until(
      () => json('/status'),
      (status) => status.total === 2 && status.analyzed === 2,
    );
    const duplicate = await until(
      () => json('/photos?scope=review'),
      ({ count }) => count === 1,
    );
    assert.equal(duplicate.items[0].duplicate_of, restricted.id);
    assert.equal((await stat(first)).mtimeMs, original.mtimeMs);
    assert.equal((await stat(first)).size, original.size);
  },
);
