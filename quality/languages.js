import assert from 'node:assert/strict';
import manifest from '../package.json' with { type: 'json' };
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { fixture } from './ui-fixture.js';

const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
let browser;
try {
  browser = await chromium.launch({ channel: process.env.UI_BROWSER || 'msedge' });
  for (const width of [1440, 1024, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(7000);
    const state = await fixture(page);
    let language = 'en';
    await page.route('**/api/settings/language', async route => {
      language = route.request().postDataJSON().language;
      await route.fulfill({ status: 204 });
    });
    await page.route(url => url.pathname === '/', async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace('lang="ru"', 'lang="' + language + '"');
      await route.fulfill({ response, body });
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const checkVersion = async () => {
      if (width === 390) await button(language === 'ru' ? 'Открыть меню' : 'Open menu').click();
      const version = page.locator('.brand .app-version');
      await version.waitFor();
      assert.equal(await version.textContent(), 'v' + manifest.version);
      assert.ok(await version.evaluate(el => {
        const label = el.getBoundingClientRect();
        const sidebar = el.closest('.sidebar').getBoundingClientRect();
        return label.width > 0 && label.right <= sidebar.right && label.bottom <= sidebar.bottom;
      }));
      if (width === 390) await page.keyboard.press('Escape');
    };
    const nav = async name => {
      if (width === 390) await button('Open menu').click();
      await page.locator('.nav-item').filter({ hasText: name }).click();
      await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    };
    await page.goto(server.resolvedUrls.local[0]);
    await checkVersion();
    await button('Choose folder').click();
    await page.getByLabel('Folder path').fill('D:/Demo');
    await button('Connect folder').click();
    await page.locator('.photo-card').first().click();
    await button('Next photo').waitFor();
    await page.getByText(/This looks like a record of damage/).waitFor();
    await page.getByText(/restore the full album rating/).waitFor();
    await page.keyboard.press('Escape');
    await nav('Review');
    await button('Start review').click();
    await button('Keep').waitFor();
    await page.keyboard.press('Escape');
    await nav('Private');
    assert.equal(await page.locator('.photo-card').count(), 0);
    await button('Show private items').waitFor();
    await nav('AI settings');
    await button('Download again').click();
    await page.getByText('Download this model again?').waitFor();
    await button('Cancel').click();
    await button('Remove').click();
    await page.getByText('Remove this built-in model?').waitFor();
    await button('Cancel').click();
    await page.locator('#personal-prompt').fill('Keep portraits');
    assert.ok(await page.locator('#language').isDisabled());
    await button('Save rule').click();
    await button('Entire library').click();
    await page.locator('#language').selectOption('ru');
    await page.locator('html[lang=ru] #personal-prompt').waitFor();
    await checkVersion();
    await page.waitForFunction(() => document.querySelector('#personal-prompt')?.value === 'Keep portraits');
    await page.locator('#language').selectOption('en');
    await page.locator('html[lang=en] #personal-prompt').waitFor();
    await page.getByText('My selection rules', { exact: true }).first().waitFor();
    assert.deepEqual(state.errors, []);
    await page.close();
    console.log('English gallery, review, private view and language round trip OK', width);
  }
} finally {
  await browser?.close();
  await server.close();
}
