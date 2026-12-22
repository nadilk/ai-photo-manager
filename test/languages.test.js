import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { applySelection } from '../server/selection.js';
import { ollama } from '../server/model.js';
import { topicsFor, browseTopics, mentionsOnePerson } from '../server/topics.js';
import { matchPreferences } from '../server/personal.js';
import { message } from '../server/messages.js';
import english from '../frontend/english.js';

test('all translated UI literals have a matching English string', () => {
  for (const file of readdirSync('frontend').filter(name => /\.(vue|js)$/.test(name))) {
    const source = readFileSync('frontend/' + file, 'utf8');
    for (const [, text] of source.matchAll(/\bt\('([^'\n]+)'\)/gu)) {
      assert.ok(english[text], file + ' ' + text);
      assert.doesNotMatch(english[text], /[а-яё]/iu);
    }
  }
  assert.equal(message('Модель не найдена', 'ru'), 'Модель не найдена');
  assert.equal(message('Модель не найдена', 'en'), 'Model missing');
  assert.equal(message('Файлов вне устройства — 3. Для анализа сохраните их на компьютер.', 'en'),
    'Offline files · 3. Download them to this computer to enable analysis.');
});

test('English topics distinguish live shows, group portraits, real animals and scenery', () => {
  for (const [category, label, extras, expected] of [
    ['celebrations', 'A band performs on a brightly lit stage.', [], 'concerts'],
    ['celebrations', 'Концертная площадка с яркими прожекторами и толпой зрителей', [], 'concerts'],
    ['portraits', 'Two smiling women posing for a selfie.', [], 'together'],
    ['animals', 'A dog running on the beach', ['outdoors'], 'outdoors'],
    ['food', 'A birthday cake with lit candles', ['celebrations'], 'celebrations'],
    ['everyday', 'Fish swimming in a pond', [], 'animals'],
  ]) assert.ok(topicsFor(category, label, extras).includes(expected), label);
  assert.deepEqual(JSON.parse(browseTopics('["portraits"]', 'Две подруги делают селфи')), ['together']);
  assert.ok(!topicsFor('animals', 'A stuffed toy dog').includes('animals'));
  for (const label of ['A concert poster', 'A ticket for a concert', 'Empty stage before a concert',
    'Афиша концерта на площадке с толпой зрителей', 'Пустая концертная площадка'])
    assert.ok(!topicsFor('everyday', label).includes('concerts'));
  assert.equal(mentionsOnePerson('Woman smiling on a trail'), true);
  assert.deepEqual(JSON.parse(browseTopics('["travel","outdoors"]', 'Mountain lake')), ['outdoors']);
});

test('English lexical candidates still need literal evidence and explicit decisions', async () => {
  const rows = ['A dog on a sofa', 'Sandy beach', 'A cat'].map(label => ({ label, kind: 'photo' }));
  const answers = [{ matches: [] }, { evidence: 'dog', action: 'review' },
    { evidence: 'ocean', action: 'keep' }];
  const result = await matchPreferences('local', { prompt: 'Review dogs. Keep beach photos.', rows },
    async body => {
      assert.doesNotMatch(body.messages[0].content, /[а-яё]/iu);
      return answers.shift();
    }, undefined, true);
  assert.deepEqual(result, { item0: 'review', item1: 'default', item2: 'default' });
  assert.equal(answers.length, 0);
});

test('model requests use the selected language directly, including retries and story names', async t => {
  const messages = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    messages.push(JSON.parse(body).messages);
    const data = {
      title: 'Walk', caption: 'Lake', event: '', category: 'outdoors', extraTopics: [],
      privacy: 'public', portrait: 'not_posed', issues: [],
      scores: { sharpness: 8, lighting: 7, composition: 7, moment: 8 },
    };
    res.end(JSON.stringify({ done: true, message: { content: JSON.stringify(data) } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  let lang = 'ru';
  const service = ollama('http://127.0.0.1:' + server.address().port, () => lang);
  for (lang of ['ru', 'en', 'ru']) {
    await service.analyze('local', ['synthetic'], 'photo', undefined, true);
    const result = await service.analyze('local', ['synthetic'], 'video', undefined, true);
    assert.equal(JSON.parse(result.facts).language ?? 'ru', lang);
    await service.nameStory('local', []);
    const [photo, analysis, story] = messages.splice(0);
    // Static 2.4.47 request snapshots, using a dummy string instead of image data.
    if (lang === 'ru') {
      const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
      assert.deepEqual([photo, analysis, story].map(digest), [
        'd7d50675a9f492f08e4e5ea4f5f560ee16acdfc0f5d1374e70f4c54b9d8db782',
        '79aec551bd5796a0af69655d55b4f6a30f39727de9bb9bcc5bdb9345ca74c104',
        'cc85d18e39c18a57494bd7d71537d8ed5aa7e9495be3c631acc12c8d8285896b',
      ]);
    }
    assert.match(analysis[0].content, lang === 'ru' ? /Russian sentence/ : /English sentence/);
    assert.match(analysis[1].content, lang === 'ru' ? /Russian caption/ : /English caption/);
    assert.match(story[0].content, lang === 'ru' ? /русское название/ : /English album title/);
    if (lang === 'en') assert.doesNotMatch(JSON.stringify([photo, analysis, story]), /Russian|[а-яё]/iu);
  }
});

test('caption language does not override privacy or protect a severe defect', () => {
  for (const kind of ['photo', 'video']) {
    for (const label of ['A person in a room', 'Человек в комнате']) {
      for (const [attire, setting, expected] of [
        ['ordinary', 'other', 0], ['underwear', 'other', 1],
        ['ambiguous', 'other', 1], ['swimwear', 'waterfront', 0],
      ]) {
        const photo = {
          label, kind, category: 'everyday', score: 2, suggested: 1,
          facts: JSON.stringify({
            privacy: 'public', issues: ['blur'], pose: 'not_posed',
            scores: { sharpness: 1, composition: 3, lighting: 4, moment: 2 },
          }),
        };
        const row = applySelection(photo, { attire, setting, purpose: 'memory' }, 'local');
        assert.equal(row.private, expected);
        assert.equal(row.suggested, 1);
      }
    }
  }
});
