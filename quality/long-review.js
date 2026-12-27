// Exercise production Vue + SQLite queries and decisions. The API is local to
// this test, all photos are invented, and Windows recycle is never invoked.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { openDatabase, transaction } from '../server/db.js';
import { listPhotos, details, libraryStatus } from '../server/catalog.js';
import { reviewBatch } from '../server/review.js';
import { previewCopies } from '../server/review-copies.js';

const db = openDatabase(':memory:');
db.prepare('insert into sources(path) values(?)').run('D:/Снимки');
const insert =
  db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,private,
    score,suggested,label,taken,digest,duplicate_of,facts) VALUES(1,?,?,?,?,?,'ready',0,4,1,?,?,?,?,?)`);
transaction(db, () => {
  for (let id = 1; id <= 4000; id++) {
    const name = 'IMG_' + id + '.jpg';
    const duplicate = id > 3600 ? id - 3600 : null;
    const subject = duplicate || id;
    insert.run(
      'D:/Снимки/' + (duplicate ? 'Архив/' : 'Камера/') + name,
      name,
      subject * 1024,
      123,
      id > 400 && id < 700 ? 'video' : 'photo',
      'Городской пейзаж, вечерняя прогулка по набережной. '.repeat(3),
      '2024-05-10',
      String(subject).padStart(64, '0'),
      duplicate,
      JSON.stringify({
        issues: ['blur'],
        selection: { purpose: 'memory' },
        scores: { moment: 4, sharpness: 3, lighting: 6, composition: 7 },
      }),
    );
  }
});
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
let browser;
try {
  browser = await chromium.launch({ channel: process.env.UI_BROWSER || 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 80));
  });
  let lists = 0;
  await page.route('**/api/**', async (r) => {
    const req = r.request(),
      { pathname, searchParams } = new URL(req.url());
    const send = (json) => r.fulfill({ json });
    if (pathname === '/api/events') return r.fulfill({ status: 204 });
    if (pathname === '/api/status') return send(libraryStatus(db));
    if (pathname === '/api/photos') {
      lists++;
      return send(listPhotos(db, Object.fromEntries(searchParams)));
    }
    if (pathname === '/api/review/selection')
      return send(listPhotos(db, Object.fromEntries(searchParams), { selection: true }));
    if (pathname === '/api/review/copies') return send(previewCopies(db));
    if (pathname === '/api/review') {
      const body = req.postDataJSON();
      assert.notEqual(body.action, 'recycle');
      return send(await reviewBatch(db, body, 0, () => assert.fail()));
    }
    const match = /^\/api\/photos\/(\d+)$/.exec(pathname);
    if (match) return send(details(db, Number(match[1])));
    if (/\/(thumb|preview)$/.test(pathname))
      return r.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="540"><rect width="100%" height="100%" fill="#465769"/></svg>',
      });
    errors.push(pathname);
    return r.fulfill({ status: 404 });
  });
  const loc = (s) => page.locator(s);
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => btn(name).click();
  const shot = async (name) => {
    if (process.env.UI_CAPTURE) await page.screenshot({ path: '.build/long-' + name + '.png' });
  };
  const current = (id) => page.getByRole('dialog', { name: 'IMG_' + id + '.jpg' }).waitFor();
  const key = (k) => page.keyboard.press(k);
  await page.goto(server.resolvedUrls.local[0] + '#view=review');
  await loc('.select-all').click();
  const selectedCount = (n) =>
    page.waitForFunction(
      (n) =>
        document
          .querySelector('.batch-tools strong')
          ?.textContent.replace(/\s/g, '')
          .startsWith('Выбрано' + n + '·'),
      n,
    );
  // 400 originals stay outside the queue while no peer is protected.
  await selectedCount(3600);
  assert.ok((await loc('.tile').count()) < 4000);
  await loc('.tile-check').first().click();
  await selectedCount(3599);
  await loc('.batch-tools .caution').click();
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 1);
  assert.equal(libraryStatus(db).discarded, 3599);
  assert.equal(db.prepare('select count(*) n from photos where id<=400 and decision is null').get().n, 400);
  assert.equal(db.prepare('select decision from photos where id=4000').get().decision, null);
  await click('Отменить решение');
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 73);
  assert.equal(libraryStatus(db).review, 3600);
  await click('Начать разбор');
  await current(4000);
  for (const [width, height] of [
    [390, 844],
    [1024, 640],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await shot('viewer-' + width);
    assert.ok(
      await loc('.decision-row').evaluate(
        (el) =>
          el.getBoundingClientRect().bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1,
      ),
    );
  }
  await click('Пропустить');
  await current(3999);
  await click('Закрыть');
  await page.reload();
  await click('Продолжить разбор');
  await current(3999);
  const before = lists,
    start = performance.now();
  for (let i = 0; i < 100; i++) {
    await key(i % 2 ? 'k' : 'd');
    await current(3998 - i);
  }
  console.log(
    '100 decisions, ms',
    Math.round(performance.now() - start),
    'list queries',
    lists - before,
  );
  assert.ok(lists - before <= 3);
  // Keeping 50 copies lets the 50 corresponding originals be reviewed for blur.
  assert.equal(libraryStatus(db).review, 3600 - 100 + 50);
  assert.equal(libraryStatus(db).discarded, 50);
  await btn('Список на удаление · 50').waitFor();
  await key('Control+z');
  await current(3900);
  await loc('dialog').getByRole('button', { name: 'Отменить решение' }).click();
  await current(3901);
  await btn('Список на удаление · 49').waitFor();
  await click('Закрыть');
  await page.reload();
  await click('Отменить решение');
  await page.waitForFunction(() =>
    document.querySelector('.gallery-toolbar').textContent.replace(/\s/g, '').includes('3551'),
  );
  assert.equal(libraryStatus(db).review, 3551);
  await loc('.reason-grid button').first().click();
  await click('Сравнить копии');
  await loc('.copy-list article').first().waitFor();
  await loc('.copy-list article').first().locator('input[type=radio]').last().check();
  await shot('copies');
  await loc('.copy-list article').nth(1).locator('input[type=checkbox]').uncheck();
  const n = await loc('.copy-list article').count();
  await loc('dialog .primary-button').click();
  await loc('dialog').waitFor({ state: 'hidden' });
  assert.equal(db.prepare('select decision from photos where id=1').get().decision, 'discard');
  assert.equal(db.prepare('select decision from photos where id=3601').get().decision, 'keep');
  assert.equal(
    db.prepare('select count(*) n from photos where copy_keeper is not null').get().n,
    n - 1,
  );
  await click('Отменить решение');
  await page.waitForFunction(() => document.querySelectorAll('.tile').length > 1);
  assert.equal(libraryStatus(db).review, 3551);
  await click('Сбросить фильтры');
  await loc('.largest-video').click();
  assert.equal(await page.getByLabel('Тип файла').inputValue(), 'video');
  assert.equal(await page.getByLabel('Сортировка').inputValue(), 'size');
  await loc('.photo-card').first().waitFor();
  assert.equal(await loc('.tile').first().getAttribute('data-review-id'), '699');
  await shot('large');
  await key('Control+a');
  await selectedCount(299);
  await loc('.batch-tools .caution').click();
  await btn('Отменить решение').waitFor();
  await page.waitForFunction(() => !document.querySelector('.tile'));
  assert.equal(
    db.prepare("select count(*) n from photos where kind='video' and decision='discard'").get().n,
    299,
  );
  await click('Отменить решение');
  await loc('.tile').first().waitFor();
  assert.equal(libraryStatus(db).review, 3551);
  assert.deepEqual(errors, []);
  console.log('Long review OK · 4000 items');
} finally {
  await browser?.close();
  await server.close();
  db.close();
}
