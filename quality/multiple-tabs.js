// Use real HTTP/1.1 sockets. Intercepting the stream in Playwright hides
// the browser's per-origin limit and misses the sixth-tab deadlock.
import express from 'express';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const app = express();
const streams = new Set();
let name = 'Первая версия';
let opened = 0;
let originPending = 2;
let originDeferred = 0;
let updatingSelection = false;
let recommendationsAt = null;
let pending;
app.post('/api/navigation', express.json(), (req,res) => {
  if (!pending || req.body.id !== pending.id) return res.sendStatus(204);
  res.json(pending);
  pending = null;
});
let appVersion;
let rule = { prompt: '', revision: '0', visual: true, checked: 0, pending: 0, skipped: 0, total: 2, scope: 'all' };
let preview = null;
function changed() {
  for (const res of streams) res.write('data: changed\n\n');
}
app.get('/api/settings/learning', (_, res) => res.json({ enabled: false }));
app.get('/api/settings/prompt', (_, res) => res.json(rule));
app.get('/api/settings/prompt/preview', (_, res) => res.json({ preview }));
app.post('/api/settings/prompt/preview', express.json(), (req, res) => {
  if (req.body.revision !== rule.revision || preview) return res.sendStatus(409);
  preview = { ...req.body, id: 'test-preview', total: 2, done: 1, ready: false,
    added: 0, removed: 0, examples: [] };
  res.json({ preview });
  changed();
});
app.put('/api/settings/prompt', express.json(), (req, res) => {
  const { action, id, revision, prompt, visual } = req.body;
  if (!preview?.ready || action !== 'apply' || id !== preview.id || revision !== rule.revision)
    return res.sendStatus(409);
  rule = { ...rule, prompt, visual, checked: 2, revision: '1' };
  preview = null;
  res.json(rule);
  changed();
});
app.get('/api/events', (req, res) => {
  assert.equal(req.query.shared, '1');
  res.type('text/event-stream');
  res.write('data: connected\n\n');
  opened++;
  streams.add(res);
  res.on('close', () => streams.delete(res));
});
app.get('/api/status', (_, res) =>
  res.json({
    sources: [{}],
    total: 1,
    analyzed: 1,
    appVersion, originTotal: 2, originPending, originDeferred, checkingVideos: originPending > 0,
    updatingSelection, recommendationsAt,
    personalRevision: rule.revision,
    personalDelayed: preview && !preview.ready ? 1 : 0,
    personalPreviewId: preview?.id, personalPreviewReady: preview?.ready,
    personalPreviewDone: preview?.done, personalPreviewTotal: preview?.total,
    review: 0,
    years: [],
    notifications: [],
  }),
);
app.get('/api/photos', (_, res) =>
  res.json({
    count: 1,
    items: [{ id: 1, name, kind: 'photo', modified: 1, size: 1024 }],
  }),
);
app.get('/api/photos/1/thumb', (_, res) =>
  res
    .type('image/svg+xml')
    .send('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>'),
);
app.use(express.static('dist'));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({ channel: process.env.UI_BROWSER || 'msedge' });
  const context = await browser.newContext();
  context.setDefaultTimeout(7000);
  const pages = [];
  const errors = [];
  for (let i = 0; i < 8; i++) {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForFunction(() => document.querySelector('.photo-card img')?.naturalWidth > 0);
    pages.push(page);
  }
  assert.equal(opened, 1);
  assert.equal(streams.size, 1);
  async function change(label) {
    name = label;
    changed();
    await Promise.all(
      pages.map((page) => page.getByRole('button', { name, exact: true }).waitFor()),
    );
  }
  originPending = 1;
  await change('Получено обновление');
  await Promise.all(pages.map(page => page.locator('.status-button').filter({ hasText: '50%' }).waitFor()));
  const handover = context.waitForEvent('response', (res) =>
    res.url().endsWith('/api/events?shared=1'),
  );
  await pages.shift().close();
  await handover;
  assert.equal(opened, 2);
  assert.equal(streams.size, 1);
  originPending = 0;
  originDeferred = 1;
  appVersion = '99.1.2';
  await change('Ожидание повторной проверки');
  await Promise.all(pages.map(async page => {
    await page.getByText('Обновить вкладку').waitFor();
    await page.locator('.status-button').filter({ hasText: 'Видео отложены' }).filter({ hasText: '50%' }).waitFor();
  }));
  originDeferred = 0;
  appVersion = undefined;
  updatingSelection = true;
  await change('Пересчёт рекомендаций');
  await Promise.all(pages.map(async page => {
    await page.locator('.status-button').filter({ hasText: 'Обновляем рекомендации' }).waitFor();
    assert.equal(await page.locator('.status-button progress').count(), 0);
  }));
  updatingSelection = false;
  recommendationsAt = Date.now();
  await change('Новый владелец соединения');
  await Promise.all(pages.map(page => page.locator('.status-button').filter({ hasText: '100%' }).waitFor()));
  for (const page of pages.slice(0, 2)) {
    await page.locator('.status-button').click();
    assert.equal(await page.locator('.selection-time time').getAttribute('datetime'), new Date(recommendationsAt).toISOString());
    await page.keyboard.press('Escape');
  }
  // The foreground page need not own the stream. Simulate focus explicitly
  // because headless Chromium treats every test page as focused.
  for (const [i, page] of pages.entries()) {
    await page.evaluate((focused) => {
      document.hasFocus = () => focused;
    }, i === 2);
  }
  const [stream] = streams;
  stream.write('event: navigate\ndata: private-discarded\n\n');
  stream.write('event: navigate\ndata: discarded\n\n');
  await pages[2].getByRole('heading', { name: 'На удаление', exact: true }).waitFor();
  await pages[2].evaluate(() => { document.hasFocus = () => false; });
  async function shortcut(view, id) {
    pending = {view,id};
    stream.write('event: navigate\ndata: '+view+'\nid: '+id+'\n\n');
    await pages[2].waitForTimeout(100);
    await pages[2].evaluate(() => window.dispatchEvent(new Event('focus')));
    await pages[2].waitForURL('**/#view='+view);
    assert.equal(pending,null);
  }
  await shortcut('settings','1');
  await shortcut('review','2');
  await shortcut('discarded','3');
  assert.equal(pages.filter((page) => page.url().includes('#view=')).length, 1);
  const [author, editor] = pages;
  for (const page of [author, editor]) await page.locator('.ai-settings').click();
  await editor.locator('#personal-prompt').fill('Мой черновик');
  await editor.locator('.rule-mode input').uncheck();
  await editor.getByText('По описаниям.', { exact: true }).waitFor();
  await author.locator('#personal-prompt').fill('Оставляй портреты');
  await author.getByLabel('Объём предпросмотра').selectOption('0');
  await author.getByRole('button', { name: 'Начать предпросмотр' }).click();
  await editor.locator('.rule-preview').getByText('Проверено 1 из 2').waitFor();
  await editor.locator('.rule-preview').getByText('Ждут повторной попытки · 1').waitFor();
  const apply = author.getByRole('button', { name: 'Применить ко всей библиотеке' });
  assert.ok(await apply.isDisabled());
  assert.equal(await editor.locator('.rule-changes').count(), 0);
  assert.equal(preview.limit, undefined);
  assert.equal(rule.prompt, '');
  preview.done = 2;
  preview.ready = true;
  preview.examples = [{ id: 1, name: 'sample.jpg', kind: 'photo', change: 'add' }];
  changed();
  await editor.getByText('Предпросмотр готов', { exact: true }).waitFor();
  await editor.locator('.rule-examples button').click();
  await editor.getByRole('dialog', { name: 'Примеры изменений' }).waitFor();
  preview.examples = [];
  changed();
  await editor.getByRole('dialog', { name: 'Примеры изменений' }).waitFor({ state: 'hidden' });
  await apply.click();
  await editor.getByText(/Правило изменилось в другой вкладке/).waitFor();
  assert.equal(await editor.locator('#personal-prompt').inputValue(), 'Мой черновик');
  assert.equal(await editor.locator('.rule-mode input').isChecked(), false);
  assert.ok(await editor.getByRole('button', { name: 'Сохранить правило' }).isDisabled());
  await editor.getByRole('button', { name: 'Отменить', exact: true }).click();
  assert.equal(await editor.locator('#personal-prompt').inputValue(), 'Оставляй портреты');
  assert.equal(await editor.locator('.rule-mode input').isChecked(), true);
  assert.equal(streams.size, 1);
  assert.equal(context.pages().length, 7);
  assert.deepEqual(errors, []);
  console.log('Multiple tabs OK · 8 tabs, 1 stream, live updates after handover');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
