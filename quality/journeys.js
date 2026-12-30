import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { fixture } from './ui-fixture.js';

async function checkBackdrop(page, dialog) {
  const heading = dialog.locator('h2');
  await heading.waitFor();
  const { x, y, width, height } = await heading.boundingBox();
  const line = y + height / 2;
  const drag = async (from, to) => {
    await page.mouse.move(from, line);
    await page.mouse.down();
    await page.mouse.move(to, line, { steps: 8 });
    await page.mouse.up();
    assert.ok(await dialog.isVisible(), 'Dragging across the dialog edge must not dismiss it');
  };
  const right = page.viewportSize().width - 3;
  await drag(x + width - 5, 3);
  assert.ok((await page.evaluate(() => window.getSelection().toString())).trim().length);
  await drag(3, x + 4);
  await drag(x + 2, right);
  await drag(3, right);
  if (page.viewportSize().width <= 760) await page.touchscreen.tap(3, Math.round(line));
  else await page.mouse.click(3, line);
  await dialog.waitFor({ state: 'hidden' });
}

async function audit(page, url, width, state) {
  const loc = (selector) => page.locator(selector);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const search = loc('.search-box input');
  const dialog = loc('dialog[open]');
  const card = loc('.photo-card').first();
  const menu = async () => {
    if (width <= 760) await click('Открыть меню');
  };
  const nav = async (label) => {
    await menu();
    await loc('.nav-item').filter({ hasText: label }).click();
    await page.getByRole('heading', { name: label, exact: true, level: 1 }).waitFor();
  };
  const check = async (phase) => {
    assert.deepEqual(state.errors, []);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.equal(overflow, 0, phase + ' overflow');
    if (process.env.UI_CAPTURE)
      await page.screenshot({ path: '.build/ui-' + width + '-' + phase + '.png' });
  };
  let interrupted;
  await page.route(/\/api\/photos\/\d+\/thumb(\?|$)/, (route) => {
    if (!interrupted) {
      interrupted = route.request().url();
      return route.fulfill({ status: 503 });
    }
    return route.fallback();
  });
  await page.goto(url.replace(/\/$/, ''));
  await click('Выбрать папку');
  await checkBackdrop(page, dialog);
  await click('Выбрать папку');
  await page.getByLabel('Путь к папке').fill('D:/Альбом');
  await click('Подключить папку');
  await card.waitFor();
  await page.waitForFunction(
    () => document.querySelector('.photo-card img[loading=eager]')?.naturalWidth > 0,
  );
  await page.waitForFunction(
    (src) =>
      [...document.querySelectorAll('.photo-card img')].some(
        (img) => img.src === src && img.naturalWidth > 0,
      ),
    interrupted,
  );
  await check('library');
  await click('Выбрать');
  await card.click();
  await loc('.photo-card').nth(1).click({ modifiers: ['Shift'] });
  assert.equal(await loc('.tile.selected').count(), 2);
  await check('selected');
  await click('В альбом');
  await loc('#album-name').fill('Поездка');
  await dialog.getByRole('button', { name: 'Создать альбом' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await nav('Мои альбомы');
  await loc('.album-card').filter({ hasText: 'Поездка' }).click();
  await click('Выбрать');
  assert.equal(await loc('.tile').count(), 2);
  await loc('.photo-card').nth(1).click();
  await check('cover-choice');
  await click('Сделать обложкой');
  await dialog.getByRole('button', { name: 'Сделать обложкой' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(state.writes.at(-1).body.action, 'cover');
  assert.equal(state.writes.at(-1).body.items[0].id, 2);
  await click('Настройки альбома');
  await click('Удалить альбом');
  await dialog.getByRole('button', { name: 'Удалить альбом' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await nav('Все снимки');
  await click('Выбрать');
  await card.click();
  await loc('.photo-card').nth(1).click();
  await click('В приватное');
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  await click('В приватное');
  await click('В приватное · 2');
  await button('Выбрать').waitFor();
  assert.equal(state.writes.at(-1).body.action, 'hide');
  await nav('Приватное');
  await click('Показать приватное');
  await click('Выбрать');
  await card.click();
  await loc('.photo-card').nth(1).click();
  await click('В общую ленту');
  await click('В общую ленту · 2');
  await button('Выбрать').waitFor();
  assert.equal(state.writes.at(-1).body.confirm, 'show-in-library');
  await nav('Все снимки');
  await click('Выбрать');
  await page.keyboard.press('Control+a');
  await loc('.tile.selected').first().waitFor();
  await page.keyboard.press('Escape');
  assert.doesNotMatch(await loc('.status-button').innerText(), /100%/);
  await loc('.status-button').click();
  await loc('.task-warning').first().click();
  await dialog.getByText('failed.mp4').waitFor();
  state.offline = true;
  await click('Показать в проводнике');
  await dialog.getByText('Диск отключён').waitFor();
  state.offline = false;
  await click('Показать в проводнике');
  await dialog.getByText('Диск отключён').waitFor({ state: 'hidden' });
  assert.deepEqual(state.writes.at(-1), { path: '/errors/reveal', method: 'POST', body: { id: 27, version: '27-20-30' } });
  await check('errors');
  await click('Повторить обработку');
  await dialog.waitFor({ state: 'hidden' });
  await loc('.status-button progress').waitFor();
  await loc('.status-button').click();
  await click('Пауза');
  await click('Продолжить');
  await button('Пауза').waitFor();
  await page.keyboard.press('Escape');
  await click('Компактная сетка');
  await loc('.photo-grid.compact').waitFor();
  await click('Крупная сетка');
  await page.getByLabel('Сортировка').selectOption('score');
  await card.waitFor();
  assert.ok(state.requests.some((r) => r.includes('sort=score')));
  await click('Лучшие');
  await page.getByLabel('Год съёмки').selectOption('2024');
  await search.fill('нет');
  await click('Сбросить фильтры');
  await card.click();
  await page.getByText(/Похоже, здесь снимали повреждение/).waitFor();
  await page.getByText(/вернёт полную оценку для альбома/).waitFor();
  await checkBackdrop(page, dialog);
  await card.click();
  await click('На весь экран');
  await loc('.lightbox-stage.expanded').waitFor();
  await page.keyboard.press('f');
  await loc('.lightbox-stage.expanded').waitFor({ state: 'hidden' });
  state.delay = true;
  await click('В избранное');
  await page.keyboard.press('ArrowRight');
  await page.getByRole('dialog', { name: 'Фото 2.jpg' }).waitFor();
  await loc('.tile-favourite.saved').first().waitFor({ state: 'attached' });
  assert.equal(await dialog.getAttribute('aria-label'), 'Фото 2.jpg');
  state.delay = false;
  await click('Закрыть');
  await nav('Избранное');
  await card.click();
  await click('Убрать из избранного');
  await page.getByText(/откройте снимок и нажмите/).waitFor();
  await nav('Все снимки');
  await loc('.tile').first().hover();
  await loc('.tile-favourite').first().click();
  await loc('.tile-favourite.saved').first().waitFor();
  assert.equal(await dialog.count(), 0);
  await loc('.tile-favourite.saved').first().click();
  await loc('.tile-favourite.saved').first().waitFor({ state: 'detached' });
  await nav('Видео');
  await card.click();
  await click('Воспроизвести видео');
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.querySelector('video').paused);
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('video').currentTime >= 5);
  await page.keyboard.press('m');
  assert.ok(await loc('video').evaluate((v) => v.muted));
  await loc('.speed').click();
  assert.notEqual(await loc('video').evaluate((v) => v.playbackRate), 1);
  await check('player');
  await click('Закрыть');
  await nav('Приватное');
  assert.equal(await loc('.tile').count(), 0);
  await click('Показать приватное');
  await card.waitFor();
  assert.match(await card.locator('img').getAttribute('src'), /access=private/);
  await click('Скрыть снимки');
  assert.equal(await loc('.tile').count(), 0);
  await click('Показать приватное');
  await card.waitFor();
  await nav('На разбор');
  await page.goBack();
  await button('Показать приватное').waitFor();
  assert.equal(await loc('.tile').count(), 0);
  await nav('На разбор');
  await card.click();
  await page.keyboard.press('k');
  await page.getByRole('dialog', { name: 'Фото 2.jpg' }).waitFor();
  await page.keyboard.press('d');
  await page.getByRole('dialog', { name: 'Фото 4.jpg' }).waitFor();
  await click('Список на удаление · 2');
  await dialog.waitFor({ state: 'hidden' });
  assert.match(page.url(), /#view=discarded$/);
  await loc('.review-tabs').getByText('Приватное').click();
  await button('Показать приватное').waitFor();
  assert.match(page.url(), /#view=private-discarded$/);
  assert.equal(await loc('.tile').count(), 0);
  await nav('На удаление');
  await loc('.tile-check').first().click();
  await click('Вернуть');
  await loc('.tile-check').last().click();
  await click('В корзину…');
  await click('Переместить в корзину');
  await page.getByText('Здесь пока пусто').waitFor();
  assert.equal(state.writes.at(-1).body.confirm, 'windows-recycle');
  await nav('Темы');
  await search.fill('Парк 209');
  await loc('.album-card').click();
  await loc('.back-button').click();
  await loc('.album-card').first().waitFor();
  assert.equal(await search.inputValue(), 'Парк 209');
  await nav('Места');
  await search.fill('россия Омск');
  await loc('.album-card').click();
  assert.match(page.url(), /city=/);
  await loc('.back-button').click();
  await loc('.album-card').waitFor();
  await click('Вся страна');
  assert.doesNotMatch(page.url(), /city=/);
  for (const [name, selector] of [
    ['События', '.story'],
    ['Серии', '.album-card'],
    ['Люди', '.portrait-photo'],
  ]) {
    await nav(name);
    const list = loc(selector);
    await list.first().waitFor();
    if (name === 'События') await loc('.story-tabs button').nth(1).click();
    assert.equal(await list.count(), 60);
    await list.nth(59).scrollIntoViewIfNeeded();
    const target = list.nth(92);
    await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const position = await target.evaluate((el) => el.getBoundingClientRect().top);
    await target.click();
    await card.waitFor();
    if (name === 'События') {
      await click('Переименовать');
      await dialog.getByLabel('Название', { exact: true }).fill('Вечерняя прогулка');
      await click('Сохранить');
      await page.getByRole('heading', { name: 'Вечерняя прогулка' }).waitFor();
    }
    await loc('.back-button').click();
    await target.waitFor();
    await page.waitForFunction((sel) => document.activeElement.matches(sel), selector);
    assert.ok(
      Math.abs(position - (await target.evaluate((el) => el.getBoundingClientRect().top))) < 4,
    );
    await check(name);
  }
  await search.fill('Парк 208');
  await loc('.portrait-name').click();
  await dialog.getByLabel('Имя человека').fill('Мария');
  await dialog.locator('.primary-button').click();
  await page.getByText(/По этому имени/).waitFor();
  await search.fill('мария');
  await loc('.portrait .hide').first().click();
  await page.getByText(/По этому имени/).waitFor();
  await click('Скрытые');
  await click('Вернуть в список');
  await page.getByText('Скрытых людей нет.').waitFor();
  await click('Все люди');
  await click('Объединить портреты');
  await loc('.portrait-photo').nth(0).click();
  await loc('.portrait-photo').nth(1).click();
  await click('Объединить');
  await click('Выбрать лицо 2');
  await dialog.locator('.primary-button').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(state.writes.at(-1).body.keep, { 1: 2 });
  await click('Разделить');
  await click('Отменить объединение');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(state.writes.at(-1).body.undo, 123);
  await loc('.bell').click();
  await loc('.incidents button').click();
  await click('Проверить модель');
  await loc('.choices input:enabled').first().waitFor();
  assert.equal(await dialog.count(), 0);
  assert.match(page.url(), /view=settings/);
  await check('settings');
  assert.equal(await loc('.choices label').count(), 4);
  await click('Удалить');
  await page.getByText(/Анализ продолжится/).waitFor();
  await click('Отмена');
  assert.equal(state.models.choices[0].installed, true);
  await click('Скачать заново');
  await click('Начать загрузку');
  await loc('.choices input:enabled').first().waitFor();
  assert.equal(state.writes.at(-1).body.action, 'redownload');
  const fourth = loc('.choice').nth(2);
  assert.equal(await fourth.locator('input').isDisabled(),true);
  await fourth.getByRole('button',{name:'Скачать',exact:true}).click();
  await fourth.locator('input:enabled').waitFor();
  assert.equal(state.writes.at(-1).body.action,'download');
  assert.equal(state.models.active,'embedded');
  await fourth.locator('label').click();
  await click('Использовать модель');
  await loc('.choices label').nth(2).locator('.current').waitFor();
  await click('Удалить');
  await click('Удалить модель');
  await fourth.getByRole('button',{name:'Скачать',exact:true}).waitFor();
  assert.equal(state.models.choices[2].installed, false);
  await loc('.choices label').first().click();
  await click('Использовать модель');
  await loc('.choices label').first().locator('.current').waitFor();
    const learning = page.getByRole('switch', { name: 'Учитывать мои решения' });
    await learning.click();
    await page.getByText(/Новые примеры не собираются/).waitFor();
    assert.equal(state.learning, false);
    await learning.click();
    await page.getByText(/Пока действует обычный отбор/).waitFor();
    assert.equal(state.learning, true);
  await loc('.choices label').last().click();
  await click('Использовать модель');
  await loc('.choices label').last().locator('.current').waitFor();
  assert.equal(await button('Скачать заново').count(), 0);
  assert.equal(await button('Удалить').count(), 0);
  state.models.choices[0].setup = true;
  state.models.choices[0].installed = false;
  state.models.choices[0].summary = 'Загрузка ≈ 10 ГБ';
  state.models.choices[0].download = 100;
  state.download = true;
  await click('Обновить список');
  const firstModel = loc('.choice').first();
  await firstModel.getByRole('button',{name:'Скачать',exact:true}).click();
  await firstModel.locator('progress[value="35"]').waitFor();
  await firstModel.getByText('35%').waitFor();
  await check('model-download');
  state.poll = {started:Promise.withResolvers(),release:Promise.withResolvers()};
  await Promise.race([state.poll.started.promise,page.waitForTimeout(1800)]);
  assert.ok(state.poll.waiting, 'A delayed model poll is still in flight');
  await firstModel.getByRole('button',{name:'Отменить'}).click();
  assert.equal(state.models.active,'qwen3-vl:8b-instruct');
  await loc('.choices input:enabled').first().waitFor();
  assert.deepEqual(state.writes.at(-1).body, {action:'cancel',id:'embedded',revision:state.models.revision});
  state.poll.release.resolve();
  await page.waitForTimeout(100);
  assert.equal(await loc('.choice.working').count(),0);
  state.fail = true;
  await click('Обновить список');
  await page.getByText('Обновите список моделей.').waitFor();
  state.fail = false;
  await click('Обновить список');
  await loc('.choices label').first().waitFor();
  const rule = loc('#personal-prompt');
  await rule.fill('Тест');
  const counter = loc('.settings-section .counter');
  assert.equal(await counter.locator('span').innerText(), '4 / 1 500');
  const field = await rule.boundingBox();
  const row = await counter.boundingBox();
  const mode = await loc('.rule-mode').boundingBox();
  assert.ok(field.y + field.height <= row.y && row.y + row.height <= mode.y,
    'Clear and the character count belong between the rule text and the visual check');
  await nav('Все снимки');
  await search.fill('семья');
  await card.waitFor();
  await nav('Настройки ИИ');
  assert.equal(await rule.inputValue(), 'Тест');
  await click('Начать предпросмотр');
  await page.getByText('Проба готова', { exact: true }).waitFor();
  assert.equal(state.preview.limit, 150);
  assert.equal(await button('Применить ко всей библиотеке').count(), 0);
  assert.equal(state.prompt, '');
  assert.equal(await loc('.rule-examples li').count(), 2);
  assert.deepEqual(await loc('.rule-matches b').allTextContents(), ['4', '3']);
  assert.deepEqual(await loc('.rule-changes b').allTextContents(), ['+2', '−1']);
  await check('rule-preview');
  const beforeView = state.writes.length;
  await loc('.rule-examples button').first().click();
  await page.waitForFunction(() => document.querySelector('.example-image img')?.naturalWidth > 0);
  assert.ok(await dialog.getByRole('button', { name: 'Предыдущий снимок' }).isDisabled());
  await page.keyboard.press('ArrowRight');
  await dialog.getByText('Video.mp4', { exact: true }).waitFor();
  await check('rule-example');
  await dialog.getByRole('button', { name: 'Предыдущий снимок' }).click();
  await dialog.getByText('На разбор', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(state.writes.length, beforeView);
  await click('Отменить предпросмотр');
  await dialog.getByRole('button', { name: 'Назад' }).click();
  assert.ok(state.preview);
  await click('Отменить предпросмотр');
  await dialog.getByRole('button', { name: 'Отменить предпросмотр' }).click();
  await rule.waitFor();
  assert.equal(state.prompt, '');
  assert.equal(await rule.inputValue(), 'Тест');
  await click('Сохранить правило');
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  assert.equal(state.prompt, '');
  await click('Сохранить правило');
  await click('Вся библиотека');
  await page.getByText('Правило сохранено').waitFor();
  assert.equal(state.prompt, 'Тест');
  assert.equal(state.visual, true);
  await click('Остановить повторную проверку');
  await button('Проверить оставшиеся файлы').waitFor();
  assert.equal(state.stopped, true);
  assert.match(await loc('.rule-coverage').innerText(), /Проверено 7 из 12/);
  assert.match(await loc('.rule-coverage').innerText(), /Вне очереди · 5/);
  await loc('.status-button').click();
  await loc('.selection-time time').waitFor();
  const link = loc('.rule-coverage-link');
  await link.getByText('Повторная проверка остановлена').waitFor();
  assert.match(await link.innerText(), /Личное правило · 7 из 12/);
  await check('rule-status');
  await link.click();
  await loc('.rule-coverage-link').waitFor({ state: 'hidden' });
  await click('Проверить оставшиеся файлы');
  await button('Остановить повторную проверку').waitFor();
  assert.equal(state.stopped, false);
  assert.match(await loc('.rule-coverage').innerText(), /Ожидают проверки · 5/);
  await loc('.rule-coverage').getByText('Из них ждут повторной попытки · 2').waitFor();
  await page.goBack();
  await card.waitFor();
  assert.equal(await search.inputValue(), 'семья');
  await menu();
  await loc('.source-button').click();
  await loc('.source-list button').click();
  await check('disconnect');
  await click('Отмена');
  assert.ok(!state.writes.some((w) => w.method === 'DELETE'));
  await loc('.source-list button').click();
  await click('Отключить папку');
  await button('Выбрать папку').waitFor();
  assert.deepEqual(state.errors, []);
  assert.equal(state.writes.filter((w) => w.method === 'DELETE').length, 1);
}

const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
let browser;
try {
  browser = await chromium.launch({ channel: process.env.UI_BROWSER || 'msedge' });
  for (const [width, height] of [
    [1440, 900],
    [1024, 640],
    [390, 844],
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width <= 760 });
    page.setDefaultTimeout(5500);
    const state = await fixture(page);
    try {
      await audit(page, server.resolvedUrls.local[0], width, state);
      console.log('Journeys OK', width, height);
    } catch (e) {
      console.error(
        width,
        page.url(),
        state.errors,
        (await page.locator('body').innerText()).slice(-350),
      );
      await page.screenshot({ path: '.build/ui-failure.png' });
      throw e;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
