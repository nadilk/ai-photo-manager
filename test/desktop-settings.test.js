import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopSettings } from '../server/desktop-settings.js';
import { filterAlbums } from '../frontend/albums.js';

const revision = 'a'.repeat(32);
const apply = { action: 'apply', id: 'embedded', revision };
const line = (state) => Buffer.from(JSON.stringify(state)).toString('base64');
const plan = {
  busy: false,
  revision,
  active: 'embedded',
  choices: [
    { id: 'embedded' },
    { id: 'qwen3.5:9b' },
    { id: 'qwen3-vl:4b-instruct', blocked: true },
  ],
};

test('only current, available choices can start desktop setup', () => {
  const sent = [];
  const settings = desktopSettings((msg) => sent.push(msg));
  assert.throws(() => settings.command(apply));
  settings.command({ action: 'inspect' });
  for (const option of [null, { id: 'other' }, { id: 'embedded\napply' }]) {
    settings.update(line({ ...plan, choices: [option] }));
    assert.equal(settings.get().busy, true);
  }
  settings.update(line(plan));
  for (const overrides of [
    { id: 'other' },
    { id: 'qwen3-vl:4b-instruct' },
    { revision: 'b'.repeat(32) },
  ])
    assert.throws(() => settings.command({ ...apply, ...overrides }));
  assert.equal(settings.command(apply).target, 'embedded');
  assert.throws(() => settings.command(apply));
  settings.update(line({ busy: true, stage: 'Копирование', percent: 26 }));
  assert.equal(settings.get().percent, 26);
  assert.ok(settings.command({ action: 'cancel' }).cancelling);
  settings.update(line({ ...plan, revision: 'c'.repeat(32), message: 'Отменено' }));
  assert.equal(settings.get().busy, false);
  assert.throws(() => settings.command(apply));
  assert.deepEqual(sent, ['inspect', 'apply ' + revision + ' embedded', 'cancel']);
});

test('collection search matches words across fields and never treats internal ids as names', () => {
  const rows = [{ key: 71, title: 'Орёл', latest: '2024-01-01' }];
  const format = () => '1 января 2024';
  assert.equal(filterAlbums(rows, '  ', 'events', format), rows);
  assert.deepEqual(filterAlbums(rows, 'января ОРЕЛ', 'events', format), rows);
  assert.deepEqual(filterAlbums(rows, '71', 'people', format), []);
  assert.equal(
    filterAlbums([{ key: 'Россия', city: 'Орёл' }], 'россия орел', 'places', format).length,
    1,
  );
});
