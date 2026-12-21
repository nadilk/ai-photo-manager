// Serve the production bundle without the development API proxy. All media
// and actions are synthetic. No access to the user's library is required.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { recycleBatchSize } from '../shared/library.js';

const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const url = server.resolvedUrls.local[0];
let browser;
try {
  browser = await chromium.launch({ channel: process.env.UI_BROWSER || 'msedge' });
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(5000);
    const errors = [], writes = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const total = 3964;
    const allowRecycle = Promise.withResolvers();
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const { pathname, searchParams: query } = new URL(request.url());
      if (request.method() !== 'GET') {
        writes.push(request.postDataJSON());
        if (writes.at(-1).action === 'recycle') {
          await allowRecycle.promise;
          return route.fulfill({ json: { changed: recycleBatchSize, failedIds: [] } });
        }
        return route.fulfill({ json: { changed: 1 } });
      }
      if (pathname === '/api/events') return route.fulfill({ status: 204 });
      if (pathname === '/api/status')
        return route.fulfill({ json: {
          sources: [{}], total, analyzed: total, review: total, years: [], notifications: [],
          breakdown: ['copies','quality','utility'].map((reason, i) =>
            ({reason, n:[399,2100,1465][i], bytes: 100000000})),
        } });
      if (pathname === '/api/review/selection') query.set('limit', total);
      if (pathname === '/api/photos' || pathname === '/api/review/selection') {
        const offset = Number(query.get('offset'));
        const items = Array.from({ length: Number(query.get('limit')) }, (_, i) => ({
          id: offset+i+1, name: 'IMG-' + (offset+i+1), size: 1048576, modified: 123,
          decision: query.get('scope') === 'discarded' ? 'discard' : null,
          kind:'photo', category:'travel', issue:'blur', score:4.5,
        }));
        return route.fulfill({ json: { items, count:total } });
      }
      return route.fulfill({ contentType:'image/svg+xml',
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="100%" height="100%" fill="#465769"/></svg>' });
    });
    await page.goto(url + '#view=review');
    const select = page.getByRole('button', { name: 'Выбрать на экране' });
    const selected = () => page.locator('.tile.selected').evaluateAll((cards) =>
      cards.map((card) => Number(card.dataset.reviewId)));
    await select.waitFor();
    const capture = async (phase) => {
      if (process.env.UI_CAPTURE) await page.screenshot({ path: '.build/review-' + width + '-' + phase + '.png' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    await capture('start');
    const gridTop = () => page.locator('.tile').first().evaluate((el) => el.getBoundingClientRect().top);
    const before = await gridTop();
    await select.click();
    assert.ok((await selected()).length > 0);
    assert.ok(Math.abs(await gridTop() - before) < 3, 'The grid shifted after selection');
    await page.keyboard.press('Escape');
    await page.locator('.tile').nth(71).scrollIntoViewIfNeeded();
    await page.locator('.tile').nth(80).waitFor({ state: 'attached' });
    await page.locator('.tile').nth(91).evaluate((el) => el.scrollIntoView({block:'center'}));
    const visible = await page.evaluate(() => {
      const top = document.querySelector('.review-toolbar').getBoundingClientRect().bottom;
      return [...document.querySelectorAll('.tile')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= top && r.bottom <= innerHeight;
      }).map((el) => Number(el.dataset.reviewId));
    });
    assert.ok(visible.length && visible.every((id) => id > 72));
    await select.click();
    await capture('selected');
    assert.deepEqual(await selected(), visible);
    await page.locator('.tile').nth(120).evaluate((el) => el.scrollIntoView({block:'center'}));
    assert.deepEqual(await selected(), visible);
    assert.deepEqual(writes, []);
    await page.getByRole('button', { name:'Оставить', exact:true }).click();
    await select.waitFor();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].action, 'keep');
    assert.deepEqual(writes.pop().items.map((item) => item.id), visible);
    await select.click();
    await page.keyboard.press('Escape');
    assert.deepEqual(await selected(), []);
    const check = (id) => page.locator('[data-review-id="' + id + '"] .tile-check');
    await check(93).click();
    await check(89).click({ modifiers:['Shift'] });
    assert.deepEqual(await selected(), [89,90,91,92,93]);
    await page.locator('.reason-grid button').first().click();
    await select.waitFor();
    assert.deepEqual(await selected(), []);
    await check(2).click();
    await page.locator('.search-box input').fill('семья');
    await select.waitFor();
    assert.deepEqual(await selected(), []);
    await page.locator('.review-tabs').getByRole('button', { name:/На удаление/ }).click();
    await check(3).click();
    await page.getByRole('button', { name:'В корзину…' }).click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.locator('.confirm-grid img').count(), 1);
    await dialog.getByRole('button', { name:'Отмена' }).click();
    await dialog.waitFor({ state:'hidden' });
    assert.deepEqual(await selected(), [3]);
    assert.deepEqual(writes, []);
    await page.locator('.select-all').click();
    await page.getByRole('button', { name: 'В корзину…' }).click();
    assert.equal(await dialog.locator('.confirm-grid img').count(), 40);
    await dialog.getByRole('button', { name:'Дальше' }).click();
    assert.equal(await dialog.locator('.confirm-grid img').first().getAttribute('alt'),'IMG-41');
    await dialog.getByRole('button', { name:'Отмена' }).click();
    assert.deepEqual(writes, []);
    await page.getByRole('button', { name:'В корзину…' }).click();
    await dialog.getByRole('button', { name:/Переместить в корзину/ }).click();
    await dialog.getByRole('progressbar').waitFor();
    await dialog.getByRole('button', { name:/Остановить после/ }).click();
    allowRecycle.resolve();
    await dialog.waitFor({ state:'hidden' });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].items.length, recycleBatchSize);
    assert.equal(writes[0].confirm, 'windows-recycle');
    assert.deepEqual(errors, []);
    console.log(width, height, 'OK');
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
