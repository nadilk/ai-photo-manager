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
  assert.throws(() => settings.command({action:'cancel',id:'other',revision}));
  assert.ok(settings.command({ ...apply, action: 'cancel' }).cancelling);
  settings.update(line({ ...plan, revision: 'c'.repeat(32), message: 'Отменено' }));
  assert.equal(settings.get().busy, false);
  assert.throws(() => settings.command(apply));
  assert.deepEqual(sent, ['inspect', 'apply ' + revision + ' embedded', 'cancel ' + revision + ' embedded']);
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

test('only an installed embedded copy in the current plan can be removed or downloaded again', () => {
  const sent = [];
  const settings = desktopSettings(msg => sent.push(msg));
  settings.command({ action: 'inspect' });
  const id = 'embedded:qwen3-vl:8b-instruct';
  const current = { id, embedded: true, installed: true, canDownload: true };
  const ready = () => settings.update(line({ ...plan, choices: [
    current, { ...current, id: 'qwen3.5:9b', embedded: false }, { ...current, id: 'embedded', installed: false },
  ] }));
  ready();
  for (const action of ['redownload', 'remove']) {
    for (const other of ['embedded', 'qwen3.5:9b', 'other'])
      assert.throws(() => settings.command({ action, id: other, revision }));
    assert.throws(() => settings.command({ action, id, revision: 'old' }));
    settings.command({ action, id, revision });
    settings.update(line({ busy: true, heartbeat: true }));
    if (action === 'remove') assert.throws(() => settings.command({ action: 'cancel' }));
    else settings.command({ action: 'cancel', id, revision });
    ready();
  }
  assert.deepEqual(sent, ['inspect', 'redownload ' + revision + ' ' + id, 'cancel ' + revision + ' ' + id, 'remove ' + revision + ' ' + id]);
});

test('download is distinct from activation and stale tabs cannot cancel a different job', () => {
  const commands = [];
  const bridge = desktopSettings(cmd => commands.push(cmd));
  const id = 'embedded:qwen3-vl:4b-instruct';
  const request = {action:'download',id,revision};
  const choice = {id, embedded:true, setup:true, installed:false};
  const menu = {...plan, choices:[...plan.choices, choice]};
  bridge.command({action:'inspect'});
  bridge.update(line(menu));
  assert.throws(()=>bridge.command({...request,action:'apply'}));
  assert.throws(()=>bridge.command({...request,id:'qwen3.5:9b'}));
  assert.throws(()=>bridge.command({...request,id:'embedded'}));
  assert.equal(bridge.command(request).active, 'embedded');
  bridge.update(line({busy:true,stage:'Загрузка',percent:35}));
  assert.equal(bridge.get().target,id);
  assert.throws(()=>bridge.command({...request,action:'cancel',revision:'old'}));
  bridge.command({...request,action:'cancel'});
  bridge.update(line({busy:true,stage:'Загрузка',percent:36}));
  assert.equal(bridge.get().percent,35);
  bridge.update(line({...menu, revision:'c'.repeat(32)}));
  assert.equal(bridge.get().active,'embedded');
  assert.deepEqual(commands,['inspect','download '+revision+' '+id,'cancel '+revision+' '+id]);
});
