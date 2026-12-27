import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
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
  assert.fail('Timed out waiting for result: ' + JSON.stringify(value));
}

test(
  'HTTP catalog watches new files and keeps restricted previews out of the public scope',
  { timeout: 90000 },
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
    const alternative = 'qwen3-vl:4b-instruct';
    let installed = true;
    let vision = true;
    let badCards = 2;
    let runnerFailures = 0;
    let privacy = 'private';
    const fakeModel = createServer(async (req, res) => {
      let payload = '';
      for await (const chunk of req) payload += chunk;
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags')
        return res.end(
          JSON.stringify({ models: installed ? [{ name }, { name: alternative }] : [] }),
        );
      if (req.url === '/api/show')
        return res.end(JSON.stringify({ capabilities: vision ? ['vision'] : [] }));
      if (req.url === '/api/chat' && JSON.parse(payload).format.properties.action)
        return res.end(JSON.stringify({ done: true, message: { content: JSON.stringify({
          evidence: 'Blue field', action: 'keep', applies: true,
        }) } }));
      if (runnerFailures > 0) {
        runnerFailures--;
        res.statusCode = 500;
        return res.end(JSON.stringify({ error: 'dial tcp: /tokenize timed out' }));
      }
      if (badCards-- > 0)
        return res.end(JSON.stringify({ done: true, message: { content: '{}' } }));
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
              extraTopics: [],
              portrait: 'not_posed',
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
        PHOTO_DESKTOP: '1',
        PHOTO_AI_PROFILE: 'embedded',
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
      once(app, 'exit').then(() => assert.fail(stderr || 'Local server stopped.')),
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

    assert.equal((await update('/settings/language', { language: 'ru' }, 'PUT')).status, 204);
    assert.equal((await update('/control', { action: 'pause' })).status, 202);
    // A whole library exceeds the ordinary JSON budget. Nonexistent files
    // must reach version validation and fail without changing the catalogue.
    const bulk = Array.from({ length: 4000 }, (_, id) => ({
      id, size: 1, modified: 2, decision: null,
    }));
    assert.equal((await update('/review', { action: 'discard', items: bulk })).status, 409);
    assert.deepEqual(await json('/review/selection?scope=review'), { items: [] });
    const controller = new AbortController();
    const stream = await request('/events?shared=1', { signal: controller.signal });
    const reader = stream.body.getReader();
    app.stdin.write('OPEN #view=discarded\r\n');
    let messages = '';
    while (!messages.includes('event: navigate\ndata: discarded')) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      messages += new TextDecoder().decode(chunk.value);
    }
    const id = /\nid: (\d+)/.exec(messages)[1];
    assert.equal((await update('/navigation', {id:'old'})).status,204);
    assert.deepEqual(await (await update('/navigation', {id})).json(), {view:'discarded'});
    assert.equal((await update('/navigation', {id})).status,204);
    controller.abort();
    const switchTo = async (profile, expected) => {
      app.stdin.write('AI ' + profile + ' 127.0.0.1:' + fakeModel.address().port + '\r\n');
      return until(
        () => json('/status'),
        (status) => status.selectedModel === expected,
      );
    };
    assert.equal((await update('/control', { action: 'model', model: alternative })).status, 400);
    assert.equal((await switchTo(alternative, alternative)).paused, true);
    const probe = async (expected) => {
      await update('/control', { action: 'check-model' });
      return until(
        () => json('/status'),
        (s) => s.modelChecked && s.modelProblem === expected,
      );
    };
    await probe(null);
    installed = false;
    const missing = await probe('missing');
    assert.equal(missing.paused, true);
    const alert = missing.notifications.find((n) => n.urgent);
    assert.match(alert.message, /qwen3-vl:4b-instruct/);
    assert.equal(alert.action, 'model');
    for (const action of ['read', 'delivered']) {
      assert.equal((await update('/notifications', { ids: [alert.id], action })).status, 204);
    }
    const same = (await probe('missing')).notifications.find((n) => n.urgent);
    assert.equal(same.id, alert.id);
    assert.ok(same.read && same.delivered);
    installed = true;
    vision = false;
    await probe('incompatible');
    vision = true;
    assert.ok(!(await probe(null)).notifications.some((n) => n.urgent));
    assert.equal((await switchTo('embedded', name)).embedded, true);
    for (const tag of ['qwen3-vl:4b-instruct', 'qwen3-vl:8b-instruct']) {
      assert.equal((await switchTo('embedded:' + tag, tag)).embedded, true);
    }
    assert.equal((await switchTo('embedded', name)).embedded, true);
    assert.equal((await update('/sources', { path: library })).status, 201);
    const waiting = await until(
      () => json('/status'),
      (status) => status.prepared === 1,
    );
    assert.equal(waiting.analyzed, 0);
    const pending = (await json('/photos?scope=pending')).items[0];
    assert.equal((await request('/photos/' + pending.id + '/thumb')).status, 404);
    assert.equal((await request('/photos/' + pending.id + '/thumb?access=pending')).status, 200);
    installed = false;
    await probe('missing');
    assert.equal((await update('/control', { action: 'resume' })).status, 202);
    const blocked = await probe('missing');
    assert.equal(blocked.analyzed, 0);
    assert.equal(blocked.errors, 0);
    installed = true;
    await probe(null);
    await until(
      () => json('/status'),
      (s) => s.errors === 1,
    );
    const [failure] = await json('/errors');
    assert.match(failure.error, /Повторите обработку/);
    assert.ok(Number.isInteger(failure.id));
    assert.equal(failure.path, undefined);
    assert.ok(failure.version);
    assert.equal((await update('/errors/reveal', { id: failure.id, version: 'old' })).status, 409);
    assert.equal((await update('/errors/reveal', { path: first })).status, 400);
    assert.equal((await update('/errors/reveal', { id: failure.id + 999 })).status, 409);
    runnerFailures = 2;
    assert.equal((await update('/control', { action: 'retry' })).status, 202);
    const outage = await until(
      () => json('/status'),
      (s) => s.modelProblem === 'runtime',
    );
    assert.equal(runnerFailures, 0);
    assert.equal(outage.errors, 0);
    assert.equal(outage.analyzed, 0);
    assert.match(outage.issue, /временно не отвечает/);
    assert.match(outage.notifications.find((n) => n.urgent).message, /Очередь сохранена/);
    // Release the worker's backoff. The next isolated failure should recover
    // in the same call, without another pause or a file error.
    runnerFailures = 1;
    await update('/control', { action: 'resume' });
    const ready = await until(
      () => json('/status'),
      (status) => status.analyzed === 1,
    );
    assert.equal(ready.private, 1);
    assert.equal(ready.modelProblem, null);
    assert.equal(ready.errors, 0);
    assert.ok(!ready.notifications.some((n) => n.urgent));
    assert.equal((await json('/photos')).count, 0);
    const restricted = (await json('/photos?scope=private')).items[0];
    assert.equal((await request('/photos/' + restricted.id + '/thumb')).status, 404);
    assert.equal((await request('/photos/' + restricted.id + '/thumb?access=private')).status, 200);
    const released = await update(
      '/photos/' + restricted.id + '?access=private',
      { manual_private: false, edit_revision: restricted.edit_revision },
      'PATCH',
    );
    assert.equal(released.status, 200);
    assert.equal((await released.json()).analysis_model, name);
    assert.equal((await json('/photos?q=' + encodeURIComponent('ПЕРВЫЙ'))).count, 1);

    // The gallery edits via PATCH rather than the bulk review endpoint.
    const galleryChoice = async (decision) => update('/photos/' + restricted.id,
      { decision, edit_revision: (await json('/photos/' + restricted.id)).edit_revision }, 'PATCH');
    assert.equal((await update('/photos/' + restricted.id,
      { decision: 'keep', edit_revision: restricted.edit_revision }, 'PATCH')).status, 409);
    assert.equal((await galleryChoice('discard')).status, 200);
    assert.equal((await json('/settings/learning')).marked, 1);
    assert.equal((await update('/settings/language', { language: 'xx' }, 'PUT')).status, 400);
    for (const language of ['en', 'ru']) {
      assert.equal((await update('/settings/language', { language }, 'PUT')).status, 204);
      assert.equal((await json('/status')).language, language);
      const item = await json('/photos/' + restricted.id);
      assert.equal(item.decision, 'discard');
      assert.equal(item.visibility, 0);
      assert.equal(item.label, 'Тестовый фон');
      assert.equal((await json('/settings/learning')).marked, 1);
    }
    assert.equal((await galleryChoice(null)).status, 200);
    assert.equal((await json('/settings/learning')).marked, 0);
    assert.equal((await update('/settings/learning', { enabled: false }, 'PUT')).status, 200);
    assert.equal((await galleryChoice('discard')).status, 200);
    assert.equal((await json('/settings/learning')).marked, 0);
    assert.equal((await galleryChoice(null)).status, 200);
    assert.equal((await update('/settings/learning', { enabled: true }, 'PUT')).status, 200);

    privacy = 'public';
    assert.equal((await switchTo(alternative, alternative)).embedded, false);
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
    assert.equal((await json('/photos/' + restricted.id)).analysis_model, name);
    assert.equal((await json('/photos/' + duplicate.items[0].id)).analysis_model, alternative);
    assert.equal((await stat(first)).mtimeMs, original.mtimeMs);
    assert.equal((await stat(first)).size, original.size);

    // Exercise the real API, worker and SQLite together. An unfinished
    // preview in another tab cannot replace the active rule.
    const route = '/settings/prompt';
    const previewUrl = route + '/preview';
    await update('/control', { action: 'pause' });
    const draft = { prompt: 'Keep blue', visual: true, revision: '0', limit: 150 };
    const opened = await (await update(previewUrl, draft)).json();
    assert.equal(opened.preview.total, 2);
    assert.equal(opened.preview.ready, false);
    assert.equal((await update(previewUrl, draft)).status, 409);
    assert.equal((await json('/status')).progress.stage, 'preview');
    await update('/control', { action: 'resume' });
    await until(() => json('/status'), s => s.personalPreviewReady);
    const trial = (await json(previewUrl)).preview;
    assert.equal(trial.removed, 1);
    assert.equal((await json(route)).prompt, '');
    assert.equal((await update(route, { ...trial, action: 'apply' }, 'PUT')).status, 409);
    const expanded = await (await update(previewUrl, { ...trial, action: 'expand' })).json();
    assert.equal(expanded.preview.done, 2);
    const saved = await (await update(route, { ...expanded.preview, action: 'apply' }, 'PUT')).json();
    assert.equal(saved.checked, 2);
    assert.equal((await json('/photos?scope=review')).count, 0);
    assert.equal((await json(previewUrl)).preview, null);
    assert.equal((await update(route, { prompt: '', revision: saved.revision }, 'PUT')).status, 200);
    assert.equal((await json('/photos?scope=review')).count, 1);

    // A delete outside the app must be picked up by the watcher, without a
    // manual refresh or a new training example for the retained duplicate.
    const data = path.join(temp, 'data');
    const db = new DatabaseSync(path.join(data, 'fototeka.sqlite'), { readOnly: true, timeout: 5000 });
    try {
      const lookup = db.prepare('SELECT id, size, modified, present FROM photos WHERE id=?');
      const copy = lookup.get(duplicate.items[0].id);
      const key = path.join(data, 'previews', `${copy.id}-${copy.size}-${copy.modified}`);
      for (const suffix of ['.jpg', '.webp']) await stat(key + suffix);
      await rm(path.join(library, 'Копия.jpg'));
      await until(() => json('/status'), (s) => s.total === 1);
      await until(() => lookup.get(copy.id), (row) => !row, 30000);
      await until(() => db.prepare('SELECT count(*) n FROM preview_cleanup').get().n, n => n === 0);
      for (const suffix of ['.jpg', '.webp']) await assert.rejects(stat(key + suffix), { code: 'ENOENT' });
      assert.equal(db.prepare('SELECT count(*) n FROM recycled_examples').get().n, 0);
      assert.equal(lookup.get(restricted.id).present, 1);
      assert.equal((await stat(first)).mtimeMs, original.mtimeMs);
    } finally {
      db.close();
    }
  },
);
