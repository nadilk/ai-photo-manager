import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, setSetting } from '../server/db.js';
import { completeAnimalSequence, topicsFor } from '../server/topics.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import {
  refineTopics,
  commitTopicReview,
  standingFace,
  videoGroup,
} from '../server/topic-review.js';
import { rebuildGroups } from '../server/groups.js';
import { modelResult } from '../server/model.js';
import { applySelection } from '../server/selection.js';
import { possibleTaskbar } from '../server/photo-quality.js';
import sharp from 'sharp';

test('physical toys, printed animals, a real companion and device displays stay distinct', () => {
  for (const label of ['Плед с изображением кота', 'Подушка в виде животного'])
    assert.deepEqual(topicsFor('animals', label), ['everyday']);
  assert.deepEqual(topicsFor('together', 'Игрушечная семья хомяков'), ['everyday']);
  assert.deepEqual(topicsFor('together', 'Группа людей во дворе с игрушками'), ['together']);
  assert.deepEqual(topicsFor('together', 'Компания друзей с игрушками'), ['together']);
  assert.ok(topicsFor('portraits', 'Девушка делает селфи с малышом').includes('together'));
  assert.ok(topicsFor('animals', 'Кот с игрушкой', [], 'not_posed', { animals: 'cat' }).includes('animals'));
  assert.deepEqual(topicsFor('documents', 'Счётчик воды с показаниями'), ['tech']);
  assert.deepEqual(topicsFor('screens', 'Экран приборной панели', ['tech']), ['screens','tech']);
  assert.deepEqual(topicsFor('screens', 'Скриншот приборной панели в игре', ['tech']), ['screens']);
  assert.deepEqual(topicsFor('tech', 'Ноутбук с открытым браузером'), ['screens', 'tech']);
});

test('a prior negative card check still permits a status bar and multilingual greetings', async () => {
  const image = { ...card('Игрушка в упаковке', 'tech'), kind:'photo', private:0, width:720, height:1280 };
  image.facts = JSON.stringify({ ...JSON.parse(image.facts), topicChecks: { textCard:'photo' } });
  const result = await refineTopics(image, (topic) => {
    assert.equal(topic, 'mobile');
    return 'mobile';
  });
  assert.equal(result.category, 'screens');
  const greeting = { ...image, ...card('Мереке құтты болсын!', 'everyday') };
  assert.equal((await refineTopics(greeting, () => 'card')).category, 'screens');
});

function card(label, category, ...extraTopics) {
  return {
    label,
    category,
    facts: JSON.stringify({
      observedTopics: [category, ...extraTopics],
      extraTopics,
      pose: 'not_posed',
      issues: [],
    }),
  };
}

const topics = (row) => [row.category, ...JSON.parse(row.facts).extraTopics];

test('a prop near a real animal needs a positive check on photos and videos', async () => {
  for (const kind of ['photo', 'video']) {
    const row = { ...card('Щенок играет с игрушкой', 'animals'), kind, private: 0 };
    for (const answer of ['dog', 'none']) {
      const out = await refineTopics(row, (key) => {
        assert.equal(key, 'animals');
        return answer;
      });
      assert.equal(topics(out).includes('animals'), answer === 'dog');
      assert.equal(await refineTopics(out, assert.fail), out);
    }
    const hidden = { ...row, manual_private: 1 };
    assert.equal(await refineTopics(hidden, assert.fail), hidden);
  }
  for (const label of ['Плюшевая игрушка в форме собаки', 'Скелет животного в музее'])
    assert.ok(!topicsFor('animals', label).includes('animals'));
});

test('an event name alone does not determine how many subjects posed', async () => {
  const row = { ...card('Выпускной вечер', 'celebrations', 'portraits'), kind: 'photo', private: 0 };
  row.facts = JSON.stringify({ ...JSON.parse(row.facts), pose: 'clear' });
  for (const answer of ['group', 'solo', 'uncertain']) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'eventGroup');
      return answer;
    });
    assert.equal(topics(result).includes('together'), answer === 'group');
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  const screen = { ...row, label: 'Свадебная открытка', width: 650, height: 1200 };
  const result = await refineTopics(screen, (key) => {
    assert.equal(key, 'mobile');
    return 'mobile';
  });
  assert.deepEqual(topics(result), ['screens']);
});

test('a watch needs exercise context and visible results, not just a watch face', async () => {
  const row = { ...card('Спортивные часы показывают пульс', 'tech'), kind: 'photo', private: 0 };
  for (const answer of ['readout', 'other']) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'workout');
      return answer;
    });
    assert.equal(topics(result).includes('screens'), answer === 'readout');
  }
  for (const label of ['Часы на стене', 'Часы с зелёным ремешком', 'Настройки пульса на часах']) {
    const item = { ...row, label };
    assert.equal(await refineTopics(item, assert.fail), item);
  }
});

test('rejecting an animal tag preserves clear human poses but not incidental hands', () => {
  const classify = (label, pose = 'clear', animals = 'none') =>
    topicsFor('animals', label, ['everyday'], pose, { animals });
  assert.deepEqual(classify('Маленький ребёнок держит блистер'), ['portraits']);
  assert.deepEqual(classify('Младенец смотрит в камеру'), ['portraits']);
  assert.deepEqual(classify('Младенец спит', 'not_posed'), ['everyday']);
  assert.deepEqual(classify('Маленький хомяк в руках человека'), ['everyday']);
  assert.deepEqual(classify('Мальчик кормит собаку', 'clear', 'dog'), ['animals']);
});

test('a hand in the caption allows visual verification of a small animal, never automatic acceptance', async () => {
  const row = { ...card('Хомяк в руке человека', 'animals'), kind: 'photo', private: 0 };
  const facts = JSON.parse(row.facts);
  row.facts = JSON.stringify({ ...facts, topicChecks: { animals: 'none' } });
  for (const answer of ['wildlife', 'absent']) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'heldAnimal');
      return answer;
    });
    assert.equal(result.category, answer === 'wildlife' ? 'animals' : 'everyday');
    await refineTopics(result, assert.fail);
  }
  await refineTopics({ ...row, private: 1 }, assert.fail);
});

test('overlaid greetings need visual confirmation even on solo portraits', async () => {
  for (const label of ['Дети-ангелы на фоне текста', 'С рождением девочки!']) {
    const base = card(label, 'portraits');
    const row = { ...base, kind: 'photo', private: 0, width: 700, height: 700 };
    const graphic = await refineTopics(row, (key) => {
      assert.equal(key, 'textCard');
      return 'card';
    });
    assert.deepEqual(topics(graphic), ['screens']);
    assert.equal(await refineTopics(graphic, assert.fail), graphic);
    assert.deepEqual(topics(await refineTopics(row, () => 'photo')), ['portraits']);
    await refineTopics({ ...row, manual_private: 1 }, assert.fail);
  }
});

test('a captioned illustration does not establish a personal relationship', async () => {
  const base = card('Мужчина с женщиной в спальне', 'everyday');
  const row = {
    ...base,
    kind: 'photo',
    private: 0,
    width: 640,
    height: 1280,
    facts: JSON.stringify({ ...JSON.parse(base.facts), scores: { moment: 4 } }),
  };
  const result = await refineTopics(row, (key) => {
    assert.equal(key, 'textCard');
    return 'card';
  });
  assert.deepEqual(topics(result), ['screens']);
  assert.equal(JSON.parse(result.facts).observedLabel, row.label);
  assert.equal(result.label, 'Иллюстрация с текстом');
  assert.equal(await refineTopics(result, assert.fail), result);
  const photo = await refineTopics(row, () => 'photo');
  assert.deepEqual(topics(photo), ['together']);
  assert.equal(photo.label, row.label);
  for (const patch of [{ manual_private: 1 }, { width: 1920 }])
    await refineTopics({ ...row, ...patch }, assert.fail);
  await refineTopics({ ...row, kind: 'video' }, (key) => {
    assert.equal(key, 'portraits');
    return 'unconfirmed';
  });
});

test('greetings, compact group graphics and phone posts need evidence of the medium', async () => {
  const group = card('Два человека в парке', 'together', 'outdoors');
  const photo = { kind: 'photo', private: 0, width: 720, height: 480 };
  const posed = {
    ...photo,
    ...group,
    facts: JSON.stringify({ ...JSON.parse(group.facts), pose: 'clear', scores: { moment: 9 } }),
  };
  const phone = { ...photo, ...group, height: 1560 };
  const greeting = { ...photo, ...card('Поздравительная открытка с цветами', 'celebrations') };
  for (const [row, key, answer] of [
    [posed, 'textCard', 'card'],
    [phone, 'mobile', 'mobile'],
    [greeting, 'textCard', 'card'],
  ]) {
    const result = await refineTopics(row, (topic) => {
      assert.equal(topic, key);
      return answer;
    });
    assert.deepEqual(topics(result), ['screens']);
    assert.equal(JSON.parse(result.facts).observedLabel, row.label);
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  assert.deepEqual(topics(await refineTopics(posed, () => 'photo')), [
    'together',
    'outdoors',
    'portraits',
  ]);
  assert.deepEqual(topics(await refineTopics(phone, () => 'other')), ['together', 'outdoors']);
  await refineTopics({ ...posed, private: 1 }, assert.fail);
  await refineTopics({ ...posed, width: 2560 }, assert.fail);
  await refineTopics({ ...photo, ...card('Ребёнок держит открытку', 'portraits') }, assert.fail);
  const physical = await refineTopics(
    { ...photo, ...card('Ключ на открытке с поздравлением', 'everyday') },
    (key) => {
      assert.equal(key, 'desktop');
      return 'no_strip';
    },
  );
  assert.deepEqual(topics(physical), ['everyday']);
});

test('a posed visitor survives rejection of a statue as wildlife', () => {
  const label = 'Мужчина стоит у скульптуры льва';
  assert.deepEqual(topicsFor('animals', label, ['travel'], 'clear'), ['travel', 'portraits']);
  assert.deepEqual(topicsFor('animals', label, ['travel'], 'not_posed'), ['travel']);
  assert.deepEqual(topicsFor('animals', 'Статуя льва', ['travel'], 'clear'), ['travel']);
});

test('a furniture detail needs visual evidence before suggesting review on fresh and cached results', async () => {
  const base = card('Фрагмент кресла с маркировкой', 'tech');
  const row = {
    ...base,
    kind: 'photo',
    private: 0,
    score: 6,
    suggested: 0,
    facts: JSON.stringify({
      ...JSON.parse(base.facts),
      privacy: 'public',
      issues: ['framing'],
      scores: { composition: 5 },
    }),
  };
  const observation = { attire: 'ordinary', setting: 'other', purpose: 'memory' };
  const cached = { ...row, ...applySelection(row, observation, 'local') };
  const verify = (key) => {
    assert.equal(key, 'productDetail');
    return 'detail';
  };
  const selected = applySelection(await refineTopics(row, verify), observation, 'local');
  const replay = await refineTopics(cached, verify);
  assert.equal(replay.score, 3.5);
  assert.equal(replay.suggested, 1);
  assert.equal(replay.score, selected.score);
  assert.equal(JSON.parse(replay.facts).selection.observedPurpose, 'memory');
  assert.equal(JSON.parse(replay.facts).selection.purpose, 'inspection');
  assert.equal((await refineTopics(cached, () => 'memory')).suggested, 0);
  await refineTopics({ ...row, private: 1 }, assert.fail);
});

test('a flowering shrub supports a nature tag but an open air venue needs visible scenery', async () => {
  assert.deepEqual(topicsFor('portraits', 'Портрет на фоне цветущего куста', ['outdoors']), [
    'portraits',
    'outdoors',
  ]);
  assert.deepEqual(
    topicsFor('portraits', 'Портрет с искусственным цветущим деревом', ['outdoors']),
    ['portraits'],
  );
  const input = { ...card('Люди на открытом воздухе', 'outdoors'), kind: 'video', private: 0 };
  const result = await refineTopics(input, (key) => {
    assert.equal(key, 'scenery');
    return 'incidental';
  });
  assert.deepEqual(topics(result), ['everyday']);
  assert.deepEqual(topics(await refineTopics(input, () => 'landscape')), ['outdoors']);
  await refineTopics({ ...input, label: 'Люди на открытом воздухе в лесу' }, assert.fail);
  assert.deepEqual(topicsFor('celebrations', 'Концертная площадка с живой музыкой и публикой'), [
    'concerts',
  ]);
  assert.deepEqual(topicsFor('tech', 'Ноутбук с надписью на экране', ['screens']), ['screens']);
  assert.deepEqual(topicsFor('tech', 'Ноутбук с надписью на крышке', ['screens']), ['tech']);
});

test('a parked car requires visual confirmation before replacing city and scenery tags', async () => {
  const row = {
    ...card('Автомобиль припаркован у дороги под деревьями', 'travel', 'outdoors'),
    kind: 'photo',
    private: 0,
  };
  for (const answer of ['vehicle', 'street', 'other']) {
    const checked = await refineTopics(row, (key) => {
      assert.equal(key, 'parkedVehicle');
      return answer;
    });
    assert.deepEqual(topics(checked), answer === 'vehicle' ? ['tech'] : ['travel', 'outdoors']);
    assert.deepEqual(JSON.parse(checked.facts).observedTopics, ['travel', 'outdoors']);
    assert.equal(await refineTopics(checked, assert.fail), checked);
  }
  for (const patch of [
    { manual_private: 1 },
    { kind: 'video' },
    { label: 'Улица с припаркованными автомобилями' },
    { label: 'Автомобиль едет по дороге в горах' },
    { label: 'Игрушечная машина на парковке' },
    { label: 'Седан на парковке у музея' },
    { label: 'Пара на парковке, рядом автомобиль' },
  ]) {
    const input = { ...row, ...patch };
    assert.equal(await refineTopics(input, assert.fail), input);
  }
});

test('a parked vehicle may be described by a model name without a generic noun', async () => {
  for (const label of ['Красный хэтчбек припаркован у гаража', 'Белый минивэн стоит на парковке']) {
    const row = { ...card(label, 'travel', 'outdoors'), kind: 'photo', private: 0 };
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'parkedVehicle');
      return 'vehicle';
    });
    assert.deepEqual(topics(result), ['tech']);
    assert.deepEqual(topics(await refineTopics(row, () => 'street')), ['travel']);
  }
  const traffic = {
    ...card('На парковке стоят три минивэна', 'travel'),
    kind: 'photo',
    private: 0,
  };
  await refineTopics(traffic, assert.fail);
});

test('a swimming facility or artificial waterfall needs independent scenery evidence', async () => {
  for (const [kind, primary, extra] of [
    ['photo', 'outdoors', []],
    ['photo', 'everyday', ['outdoors', 'portraits']],
    ['video', 'outdoors', []],
    ['photo', 'portraits', ['outdoors']],
  ]) {
    const input = {
      ...card('Человек под водопадом в бассейне', primary, ...extra),
      kind,
      private: 0,
    };
    const pool = await refineTopics(input, (key) => {
      assert.equal(key, 'scenery');
      return 'incidental';
    });
    assert.deepEqual(topics(pool), primary === 'outdoors' ? ['everyday'] : ['portraits']);
    assert.equal(await refineTopics(pool, assert.fail), pool);
    const lake = await refineTopics(input, () => 'landscape');
    assert.ok(topics(lake).includes('outdoors'));
    await refineTopics({ ...input, manual_private: 1 }, assert.fail);
  }
  for (const label of [
    'Бассейн на фоне гор',
    'У бассейна с видом на море',
    'Тропический сад с бассейном',
    'Горный водопад в лесу',
  ]) {
    const input = { ...card(label, 'outdoors'), kind: 'photo', private: 0 };
    assert.equal(await refineTopics(input, assert.fail), input);
  }
});

test('a real foreground portrait is distinct from faces shown on a display', async () => {
  const photo = {
    kind: 'photo',
    ...modelResult(
      {
        category: 'screens',
        extraTopics: ['portraits'],
        caption: 'Человек смотрит на экран',
        portrait: 'not_posed',
        event: '',
        privacy: 'public',
        issues: ['blur'],
        scores: { sharpness: 6, lighting: 7, composition: 8, moment: 7 },
      },
      'photo',
    ),
  };
  assert.equal(photo.suggested, 1);
  for (const answer of ['clearFace', 'softFace', 'screen', 'other']) {
    const result = await refineTopics(photo, (key) => {
      assert.equal(key, 'screenPortrait');
      return answer;
    });
    assert.deepEqual(topics(result), [answer.endsWith('Face') ? 'portraits' : 'screens']);
    assert.equal(result.suggested, answer === 'clearFace' ? 0 : 1);
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  await refineTopics({ ...photo, private: 1 }, assert.fail);
  const selected = applySelection(
    photo,
    { attire: 'ordinary', setting: 'other', purpose: 'memory' },
    'local',
  );
  const cached = { ...photo, ...selected };
  const fixed = await refineTopics(cached, () => 'clearFace');
  const facts = JSON.parse(fixed.facts);
  assert.equal(fixed.score, facts.screenPortraitCap.originalScore);
  assert.equal(fixed.score, facts.selection.original.score);
  assert.equal(facts.selection.original.suggested, 0);
  assert.deepEqual(facts.issues, ['blur']);
  assert.deepEqual(facts.observedTopics, ['screens', 'portraits']);
  for (const patch of [
    { issues: ['blur', 'exposure'] },
    { portrait: { ...facts.screenPortraitCap, source: 'focus' } },
    { portrait: { ...facts.screenPortraitCap, originalSuggested: 1 } },
    { selection: { ...facts.selection, purpose: 'inspection' } },
  ]) {
    const input = { ...cached, facts: JSON.stringify({ ...JSON.parse(cached.facts), ...patch }) };
    const result = await refineTopics(input, () => 'clearFace');
    assert.equal(result.suggested, 1);
    assert.equal(result.score, input.score);
  }
});

test('a phone screenshot can also be a useful document, with independent edge evidence', async () => {
  const row = {
    ...card('Страница с реквизитами', 'documents'),
    kind: 'photo',
    private: 0,
    width: 1080,
    height: 2240,
  };
  for (const answer of ['mobile', 'other']) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'mobile');
      return answer;
    });
    assert.deepEqual(
      topics(result),
      answer === 'mobile' ? ['documents', 'screens'] : ['documents'],
    );
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  for (const changes of [{ manual_private: 1 }, { kind: 'video' }, { height: 1350 }]) {
    const input = { ...row, ...changes };
    assert.equal(await refineTopics(input, assert.fail), input);
  }
});

test('a tablet at dinner and a cooking video on a tablet have different subjects', async () => {
  const row = {
    ...card('Ребёнок перед планшетом', 'screens', 'food'),
    kind: 'video',
    private: 0,
  };
  for (const answer of ['meal', 'other']) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'meal');
      return answer;
    });
    assert.deepEqual(topics(result), [answer === 'meal' ? 'food' : 'screens']);
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  await refineTopics({ ...row, private: 1 }, assert.fail);
});

test('live music is discoverable across scenes, without tagging devices or tickets', () => {
  for (const [category, label] of [
    ['celebrations', 'Выступление артиста на сцене'],
    ['everyday', 'Зрители на концерте'],
    ['screens', 'Концерт с большим экраном и прожекторами'],
    ['tech', 'Музыкант играет на гитаре на сцене'],
  ])
    assert.deepEqual(topicsFor(category, label), ['concerts']);
  assert.deepEqual(topicsFor('travel', 'На концерте в музее'), ['travel', 'concerts']);
  assert.deepEqual(topicsFor('screens', 'Концерт на экране телевизора'), ['screens']);
  assert.deepEqual(topicsFor('documents', 'Билет на концерт'), ['documents']);
  for (const label of ['Пара на сцене', 'Пустая сцена перед концертом', 'Афиша концерта'])
    assert.ok(!topicsFor('everyday', label).includes('concerts'));
});

test('a stage performance with an audience overrides a generic party guess', () => {
  const label = 'Ночное выступление перед сценой с толпой зрителей';
  assert.deepEqual(
    topicsFor('celebrations', label, ['outdoors'], 'not_posed', {
      celebrations: 'celebration',
    }),
    ['concerts'],
  );
  assert.deepEqual(topicsFor('celebrations', 'Концертная площадка со сценой и толпой зрителей'), [
    'concerts',
  ]);
  assert.deepEqual(topicsFor('celebrations', label + ' на новогоднем празднике'), [
    'celebrations',
    'concerts',
  ]);
  for (const scene of [
    'Человек перед сценой',
    'Портрет перед сценой с толпой',
    'Афиша ночного выступления перед сценой с толпой',
  ])
    assert.ok(!topicsFor('everyday', scene).includes('concerts'));
});

test('a generic screenshot caption needs support when no observed tag indicates a screen', async () => {
  const input = { ...card('Скриншот с телефона', 'everyday'), kind: 'photo', private: 0 };
  const physical = await refineTopics(input, (key) => {
    assert.equal(key, 'medium');
    return { scene: 'physical', caption: 'Рука на подлокотнике' };
  });
  assert.equal(physical.label, 'Рука на подлокотнике');
  assert.deepEqual(topics(physical), ['everyday']);
  assert.equal(JSON.parse(physical.facts).observedLabel, input.label);
  assert.equal(await refineTopics(physical, assert.fail), physical);
  for (const scene of ['unclear', 'screen']) {
    const kept = await refineTopics(input, async () => ({ scene }));
    assert.deepEqual(topics(kept), ['screens']);
    assert.equal(kept.label, input.label);
    assert.equal(await refineTopics(kept, assert.fail), kept);
  }
  await refineTopics({ ...input, private: 1 }, assert.fail);
  await refineTopics({ ...input, ...card(input.label, 'screens') }, assert.fail);
});

test('a surface needs visual confirmation before a poorly framed view becomes a fragment', async () => {
  const initial = card('Каменная стена вблизи', 'outdoors');
  const row = { ...initial, kind: 'photo', private: 0, score: 5, suggested: 0 };
  const base = {
    ...JSON.parse(row.facts),
    issues: ['framing'],
    scores: { composition: 3 },
    privacy: 'public',
  };
  const observation = { purpose: 'memory', attire: 'ordinary', setting: 'other' };
  const prepared = { ...row, facts: JSON.stringify(base) };
  const check = (key) => {
    assert.equal(key, 'surface');
    return 'fragment';
  };
  const fresh = await refineTopics(prepared, check);
  const selected = applySelection(fresh, observation, 'local');
  assert.equal(selected.suggested, 1);
  assert.equal(selected.score, 2.5);
  const cached = { ...prepared, ...applySelection(prepared, observation, 'local') };
  const replay = await refineTopics(cached, check);
  assert.equal(replay.score, selected.score);
  assert.equal(replay.suggested, selected.suggested);
  assert.deepEqual(topics(replay), ['everyday']);
  assert.equal(JSON.parse(replay.facts).selection.observedPurpose, 'memory');
  assert.equal(JSON.parse(replay.facts).selection.purpose, 'fragment');
  assert.equal(await refineTopics(replay, assert.fail), replay);
  const scene = await refineTopics(cached, async () => 'scene');
  assert.deepEqual(topics(scene), ['outdoors']);
  assert.equal(scene.suggested, 0);
  assert.equal(await refineTopics(scene, assert.fail), scene);
  await refineTopics({ ...prepared, private: 1 }, assert.fail);
  for (const changes of [{ pose: 'clear' }, { scores: { composition: 7 } }, { issues: [] }]) {
    await refineTopics({ ...row, facts: JSON.stringify({ ...base, ...changes }) }, assert.fail);
  }
});

test('a borderline composition needs paving evidence and confirmation of a fragment', async () => {
  const base = card('Старая мощёная дорога', 'travel');
  const facts = { ...JSON.parse(base.facts), issues: ['framing'], scores: { composition: 5 } };
  const row = { ...base, kind: 'photo', private: 0, facts: JSON.stringify(facts) };
  const fragment = await refineTopics(row, (key) => {
    assert.equal(key, 'surface');
    return 'fragment';
  });
  assert.deepEqual(topics(fragment), ['everyday']);
  assert.deepEqual(topics(await refineTopics(row, () => 'scene')), ['travel']);
  for (const label of ['Дорога через лес', 'След на земле', 'Руины старой стены'])
    await refineTopics({ ...row, label }, assert.fail);
  await refineTopics(
    { ...row, facts: JSON.stringify({ ...facts, scores: { composition: 6 } }) },
    assert.fail,
  );
});

test('standing beside gear can be a portrait while working on a device is not a pose', async () => {
  const pose = 'Мужчина стоит с велосипедом во дворе';
  assert.deepEqual(topicsFor('tech', pose, [], 'clear'), ['tech', 'portraits']);
  assert.deepEqual(topicsFor('tech', pose, [], 'not_posed'), ['tech']);
  for (const label of [
    'Мужчина работает за ноутбуком',
    'Велосипед стоит у двери',
    'Манекен мужчины стоит у велосипеда',
  ])
    assert.deepEqual(topicsFor('tech', label, [], 'clear'), ['tech']);
  const base = card('Хоккеист в форме на льду', 'tech');
  const athlete = {
    ...base,
    kind: 'photo',
    private: 0,
    facts: JSON.stringify({ ...JSON.parse(base.facts), pose: 'clear' }),
  };
  const revised = await refineTopics(athlete, (key) => {
    assert.equal(key, 'equipmentPortrait');
    return 'portrait';
  });
  assert.deepEqual(topics(revised), ['portraits']);
  assert.equal(await refineTopics(revised, assert.fail), revised);
  assert.deepEqual(topics(await refineTopics(athlete, () => 'gear')), ['tech']);
  await refineTopics({ ...athlete, manual_private: 1 }, assert.fail);
});

test('a visible face can contradict a back-view caption but a second check must confirm a portrait', async () => {
  const face = { w: 0.16, h: 0.15, x: 0.53 };
  assert.ok(standingFace([face]));
  for (const boxes of [[], [face, face], [{ ...face, x: 0.05 }], [{ ...face, w: 0.01 }]])
    assert.equal(standingFace(boxes), false);
  const input = card('Человек стоит спиной к камере', 'everyday');
  const row = {
    ...input,
    kind: 'photo',
    private: 0,
    facts: JSON.stringify({ ...JSON.parse(input.facts), scores: { composition: 7 } }),
  };
  for (const answer of ['portrait', 'scene', 'unavailable']) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'standingPortrait');
      return answer;
    });
    assert.deepEqual(topics(result), [answer === 'portrait' ? 'portraits' : 'everyday']);
    assert.deepEqual(JSON.parse(result.facts).observedTopics, ['everyday']);
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  await refineTopics({ ...row, private: 1 }, assert.fail);
  await refineTopics({ ...row, label: 'Стул стоит у стены' }, assert.fail);
});

test('a close portrait behind protective gear is distinct from a photo of equipment', async () => {
  const row = { ...card('Спортсмен в защитном шлеме', 'tech'), kind: 'photo', private: 0 };
  for (const answer of ['portrait', 'other', 'gear']) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'equipmentPortrait');
      return answer;
    });
    assert.deepEqual(topics(result), answer === 'portrait' ? ['portraits'] : ['tech']);
    assert.deepEqual(JSON.parse(result.facts).observedTopics, ['tech']);
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  for (const patch of [
    { kind: 'video' },
    { private: 1 },
    { label: 'Белый шлем на кресле' },
    { label: 'Игрушка в маске' },
  ])
    await refineTopics({ ...row, ...patch }, assert.fail);
});

test('a drawing of a dish is not a meal, and an exhibit hall is not a landscape', () => {
  for (const text of ['Рисунок с чашкой чая', 'Ручная иллюстрация торта', 'Нарисованная пицца'])
    assert.deepEqual(topicsFor('food', text, ['everyday']), ['everyday']);
  assert.deepEqual(topicsFor('food', 'Пирожное с рисунком на тарелке'), ['food']);
  assert.deepEqual(topicsFor('outdoors', 'Тёмный зал с экспонатами'), ['travel']);
  assert.deepEqual(topicsFor('outdoors', 'Вид на залив у музея'), ['outdoors']);
});

test('a confirmed solo subject needs no additional group pose check', async () => {
  const row = { ...card('A man sitting on a bench', 'together'), kind: 'photo', private: 0 };
  const calls = [];
  const result = await refineTopics(row, key => {
    calls.push(key);
    return 'solo';
  });
  assert.deepEqual(calls, ['together']);
  assert.ok(!topics(result).includes('together'));
});

test('a seated group needs a visual pose check before gaining a portrait tag', async () => {
  const row = { ...card('Две женщины сидят на скамейке', 'together'), kind: 'photo', private: 0 };
  for (const answer of ['posed', 'candid']) {
    const result = await refineTopics(row, (key) => {
      assert.equal(key, 'groupPose');
      return answer;
    });
    assert.deepEqual(topics(result), answer === 'posed' ? ['together', 'portraits'] : ['together']);
    assert.equal(await refineTopics(result, assert.fail), result);
  }
  await refineTopics({ ...row, private: 1 }, assert.fail);
  await refineTopics({ ...row, label: 'Две женщины идут по парку' }, assert.fail);
});

test('an unfamiliar species gets an existence check, including after a cached rejection', async () => {
  const row = { ...card('Саламандра в террариуме', 'animals'), kind: 'photo', private: 0 };
  const identified = await refineTopics(row, (key) => {
    assert.equal(key, 'animals');
    return 'other_animal';
  });
  assert.deepEqual(topics(identified), ['animals']);
  assert.equal(await refineTopics(identified, assert.fail), identified);
  for (const cached of [false, true]) {
    const facts = JSON.parse(row.facts);
    if (cached) facts.topicChecks = { animals: 'none' };
    const input = {
      ...row,
      category: cached ? 'everyday' : 'animals',
      facts: JSON.stringify(facts),
    };
    for (const answer of ['wildlife', 'absent']) {
      const calls = [];
      const result = await refineTopics(input, (key) => {
        calls.push(key);
        return key === 'animals' ? 'none' : answer;
      });
      assert.deepEqual(calls, cached ? ['wildlife'] : ['animals', 'wildlife']);
      assert.deepEqual(topics(result), answer === 'wildlife' ? ['animals'] : ['everyday']);
      const checks = JSON.parse(result.facts).topicChecks;
      assert.equal(checks.previousAnimalCheck, 'none');
      assert.equal(checks.animals, answer === 'wildlife' ? 'other_animal' : 'none');
      assert.equal(await refineTopics(result, assert.fail), result);
    }
  }
});

test('rejected props, people, secondary suggestions and private subjects stay excluded', async () => {
  for (const [label, category, manual_private] of [
    ['Витрина со скелетом', 'animals', 0],
    ['Человек в костюме', 'animals', 0],
    ['Пакет для кошек', 'animals', 0],
    ['Ребёнок на кровати', 'animals', 0],
    ['Аквариум', 'outdoors', 0],
    ['Ящерица на камне', 'animals', 1],
  ]) {
    const row = card(label, category, ...(category === 'animals' ? [] : ['animals']));
    const facts = { ...JSON.parse(row.facts), topicChecks: { animals: 'none' } };
    const input = {
      ...row,
      private: 0,
      manual_private,
      kind: 'photo',
      facts: JSON.stringify(facts),
    };
    assert.equal(await refineTopics(input, assert.fail), input);
  }
});

test('solo video portraits require repeated large central faces, independently of pose', async () => {
  const clip = { ...card('Женщина говорит в камеру', 'everyday'), private: 0, kind: 'video' };
  const face = { x: 0.52, y: 0.47, w: 0.4, h: 0.5 };
  const verify = (frames) =>
    refineTopics(clip, (target) => {
      assert.equal(target, 'soloPortrait');
      return videoGroup(
        frames.map(() => ''),
        () => frames.shift(),
        new AbortController().signal,
        target,
      );
    });
  const close = await verify([[face], [], [face]]);
  assert.deepEqual(topics(close), ['portraits']);
  assert.equal(await refineTopics(close, assert.fail), close);
  for (const frames of [
    [[face]],
    [[face], [], [], [face]],
    Array(3).fill([{ ...face, x: 0.92 }]),
    Array(3).fill([{ ...face, h: 0.08 }]),
    Array(3).fill([face, face]),
  ])
    assert.deepEqual(topics(await verify(frames)), ['everyday']);
  await refineTopics({ ...clip, manual_private: 1 }, assert.fail);
  await refineTopics({ ...clip, kind: 'photo' }, assert.fail);
});

test('secondary nature tags require scenery, not a similar word or just a trip', () => {
  for (const label of ['Мост над рекой', 'Замок на холме', 'Дорога среди холмов']) {
    assert.deepEqual(topicsFor('travel', label, ['outdoors']), ['travel', 'outdoors']);
    assert.deepEqual(topicsFor('travel', label), ['travel']);
  }
  assert.deepEqual(topicsFor('travel', 'Реклама у здания', ['outdoors']), ['travel']);
});

test('an excursion can have a prominent uncaptioned landscape, with a cached public check', async () => {
  for (const kind of ['photo', 'video']) {
    const row = { ...card('Туристы у крепости', 'travel', 'outdoors'), kind, private: 0 };
    for (const answer of ['landscape', 'incidental']) {
      const result = await refineTopics(row, (key) => {
        assert.equal(key, 'scenery');
        return answer;
      });
      assert.deepEqual(
        topics(result),
        answer === 'landscape' ? ['travel', 'outdoors'] : ['travel'],
      );
      assert.equal(JSON.parse(result.facts).topicChecks.scenery, answer);
      assert.equal(await refineTopics(result, assert.fail), result);
    }
    await refineTopics({ ...row, manual_private: 1 }, assert.fail);
    await refineTopics({ ...row, label: 'Площадь перед магазином' }, assert.fail);
    await refineTopics({ ...row, ...card('Туристы у крепости', 'travel') }, assert.fail);
    await refineTopics({ ...row, label: 'Вид на замок с холма' }, assert.fail);
  }
});

test('roadside views and playgrounds only gain nature with visual confirmation', async () => {
  const road = { ...card('Знак на обочине', 'travel', 'outdoors'), kind: 'photo', private: 0 };
  const clip = { ...card('Качели на детской площадке', 'everyday'), kind: 'video', private: 0 };
  for (const [row, key, answer] of [
    [road, 'scenery', 'landscape'],
    [clip, 'park', 'park'],
  ]) {
    const result = await refineTopics(row, (topic) => {
      assert.equal(topic, key);
      return answer;
    });
    assert.ok(topics(result).includes('outdoors'));
    assert.equal(await refineTopics(result, assert.fail), result);
    const negative = await refineTopics(row, () => 'incidental');
    assert.deepEqual(topics(negative), [row.category]);
    assert.equal(await refineTopics(negative, assert.fail), negative);
    await refineTopics({ ...row, manual_private: 1 }, assert.fail);
  }
});

test('historical displays are visits, without shielding sales, repairs or failed photos', () => {
  const label = 'Выставка старинных инструментов';
  const category = topicsFor('tech', label)[0];
  assert.equal(category, 'travel');
  assert.deepEqual(topicsFor('everyday', 'Экспонаты в музее'), ['travel']);
  for (const text of [
    'Выставка электроники',
    'Ремонт старинного оборудования в музее',
    'Выставка-продажа старинных часов',
  ])
    assert.deepEqual(topicsFor('tech', text), ['tech']);
  assert.deepEqual(topicsFor('documents', label), ['documents']);
  const photo = { label, category, score: 7, suggested: 0, facts: '{"privacy":"public"}' };
  const observation = { attire: 'ordinary', setting: 'other', purpose: 'inspection' };
  assert.equal(applySelection(photo, observation, 'local').suggested, 0);
  assert.equal(applySelection({ ...photo, suggested: 1 }, observation, 'local').suggested, 1);
  assert.equal(
    applySelection(photo, { ...observation, purpose: 'accidental' }, 'local').suggested,
    1,
  );
});

test('upgrade lifts the inspection cap once without changing manual choices or evidence', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '14');
  db.exec("INSERT INTO sources(path) VALUES('library')");
  const exhibit = card('Старинные приборы в музее', 'tech', 'documents');
  const selected = applySelection(
    {
      ...exhibit,
      score: 7,
      suggested: 0,
      facts: JSON.stringify({ ...JSON.parse(exhibit.facts), privacy: 'public' }),
    },
    { attire: 'ordinary', setting: 'other', purpose: 'inspection' },
    'local',
  );
  assert.equal(selected.score, 3.5);
  const insert =
    db.prepare(`INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,topics,facts,private,manual_category,decision,personal,score,suggested,truncated)
    VALUES(1,?,'img','photo',1,2,'ready','ready',?,'tech','["tech"]',?,0,'everyday','keep','default',3.5,1,?)`);
  for (const broken of [0, 1]) insert.run(String(broken), exhibit.label, selected.facts, broken);
  upgradeObservations(db);
  const read = () => db.prepare('SELECT * FROM photos ORDER BY id').all();
  const [updated, broken] = read();
  assert.equal(updated.category, 'travel');
  assert.equal(updated.score, 7);
  assert.equal(updated.suggested, 0);
  assert.equal(updated.manual_category, 'everyday');
  assert.equal(updated.personal, 'default');
  assert.equal(updated.decision, 'keep');
  assert.equal(JSON.parse(updated.facts).selection.observedPurpose, 'inspection');
  assert.equal(JSON.parse(updated.facts).selection.purpose, 'memory');
  assert.deepEqual(JSON.parse(updated.facts).observedTopics, ['tech', 'documents']);
  assert.equal(broken.suggested, 1);
  upgradeObservations(db);
  assert.deepEqual(read(), [updated, broken]);
});

test('a slanted dark strip under a bright page only shortlists a desktop check', async () => {
  const strip = async (background, length) => {
    const pixels = Buffer.alloc(120 * 90, background);
    for (let x = 0; x < length; x++) {
      for (let y = 78 + Math.floor(x / 16); y < 90; y++) pixels[y * 120 + x] = 22;
    }
    return sharp(pixels, { raw: { width: 120, height: 90, channels: 1 } })
      .png()
      .toBuffer();
  };
  assert.equal(await possibleTaskbar(await strip(215, 110)), true);
  assert.equal(await possibleTaskbar(await strip(215, 36)), false);
  assert.equal(await possibleTaskbar(await strip(85, 120)), false);
  assert.equal(await possibleTaskbar(await strip(215, 0)), false);
});

test('a browser surrounding a photo is different from a real scene with a dark edge', async () => {
  const item = {
    ...card('Человек на работе', 'everyday'),
    kind: 'photo',
    private: 0,
    width: 1440,
    height: 810,
  };
  const page = await refineTopics(item, (key) => {
    assert.equal(key, 'desktop');
    return 'desktop';
  });
  assert.deepEqual(topics(page), ['screens']);
  assert.deepEqual(JSON.parse(page.facts).observedTopics, ['everyday']);
  assert.equal(await refineTopics(page, assert.fail), page);
  for (const answer of ['physical', 'no_strip']) {
    const real = await refineTopics(item, () => answer);
    assert.deepEqual(topics(real), ['everyday']);
    assert.equal(await refineTopics(real, assert.fail), real);
  }
  const video = await refineTopics({ ...item, kind: 'video' }, (key) => {
    assert.equal(key, 'soloPortrait');
    return 'unconfirmed';
  });
  assert.deepEqual(topics(video), ['everyday']);
  assert.equal(await refineTopics(video, assert.fail), video);
  for (const variant of [
    { manual_private: 1 },
    { private: 1 },
    { width: 500 },
    card('Текст на бумаге', 'documents'),
  ]) {
    const skip = { ...item, ...variant };
    assert.equal(await refineTopics(skip, assert.fail), skip);
  }
});

test('animal supplies require visual evidence even when the inferred primary tag is animals', async () => {
  const photo = { ...card('Упаковка корма для кошки', 'everyday'), kind: 'photo', private: 0 };
  const visible = await refineTopics(photo, () => 'cat');
  assert.deepEqual(topics(visible), ['animals']);
  assert.equal(await refineTopics(visible, assert.fail), visible);
  const empty = await refineTopics(photo, (key) => (key === 'animals' ? 'bird' : 'cat'));
  assert.deepEqual(topics(empty), ['everyday']);
  assert.equal(await refineTopics(empty, assert.fail), empty);
  const shelf = { ...photo, label: 'Спрей от насекомых на полке' };
  assert.deepEqual(
    topics(
      await refineTopics(shelf, (key) => {
        assert.equal(key, 'animals');
        return 'none';
      }),
    ),
    ['everyday'],
  );
  const pet = { ...photo, ...card('Кошка возле миски для кошек', 'animals') };
  assert.equal(await refineTopics(pet, assert.fail), pet);
});

test('video quality cannot create a portrait tag without evidence of a pose', () => {
  const clip = {
    caption: 'Люди смотрят на фейерверк',
    event: '',
    privacy: 'public',
    category: 'celebrations',
    extraTopics: [],
    portrait: 'clear',
    issues: [],
    scores: { moment: 7, sharpness: 6, lighting: 6, composition: 7 },
  };
  assert.deepEqual(topics(modelResult(clip, 'video')), ['celebrations']);
  assert.ok(
    topics(modelResult({ ...clip, caption: 'Селфи на празднике' }, 'video')).includes('portraits'),
  );
  assert.ok(
    topics(modelResult({ ...clip, caption: 'Пара позирует перед камерой' }, 'video')).includes(
      'portraits',
    ),
  );
  assert.ok(
    topics(modelResult({ ...clip, extraTopics: ['portraits'] }, 'video')).includes('portraits'),
  );
  assert.ok(topics(modelResult(clip, 'photo')).includes('portraits'));
});

test('ambiguous celebrations need independent visual support, clear occasions avoid an extra pass', async () => {
  const holiday = card('Селфи на пляже', 'celebrations', 'outdoors');
  const calls = [];
  const verified = await refineTopics(holiday, async (key) => {
    calls.push(key);
    return key === 'celebrations' ? 'ordinary' : 'outdoors';
  });
  assert.deepEqual(calls, ['celebrations', 'outdoors']);
  assert.deepEqual(topics(verified), ['outdoors', 'portraits']);
  assert.deepEqual(JSON.parse(verified.facts).observedTopics, ['celebrations', 'outdoors']);
  assert.equal(await refineTopics(verified, assert.fail), verified);
  const crowd = card('Группа взрослых за столом', 'celebrations');
  assert.deepEqual(topics(await refineTopics(crowd, async () => 'celebration')), [
    'celebrations',
    'together',
  ]);
  for (const label of ['Наземный фейерверк', 'Дети на дне рождения', 'Свадьба']) {
    const event = card(label, 'celebrations');
    assert.equal(await refineTopics(event, assert.fail), event);
  }
});

test('posed event photos need visible occasion decor before restoring a discarded tag', async () => {
  const photo = {
    kind: 'photo',
    private: 0,
    category: 'together',
    label: 'Пара на вечернем мероприятии',
    facts: JSON.stringify({
      observedTopics: ['together', 'celebrations'],
      extraTopics: ['portraits'],
      pose: 'clear',
    }),
  };
  for (const answer of ['celebration', 'ordinary']) {
    const checked = await refineTopics(photo, (key) => {
      assert.equal(key, 'occasion');
      return answer;
    });
    assert.equal(topics(checked).includes('celebrations'), answer === 'celebration');
    assert.equal(await refineTopics(checked, assert.fail), checked);
  }
  for (const variant of [
    { manual_private: 1 },
    { private: 1 },
    { label: 'Пара на пляже' },
    { facts: JSON.stringify({ observedTopics: ['together'], pose: 'clear' }) },
    { facts: JSON.stringify({ observedTopics: ['together', 'celebrations'], pose: 'not_posed' }) },
  ]) {
    const input = { ...photo, ...variant };
    assert.equal(await refineTopics(input, assert.fail), input);
  }
});

test('an event portrait on stage may be a ceremony, but a show alone is insufficient', async () => {
  const row = {
    kind: 'photo',
    private: 0,
    label: 'Девушка на сцене во время мероприятия',
    category: 'portraits',
    facts: JSON.stringify({ observedTopics: ['celebrations'], pose: 'clear' }),
  };
  const approved = await refineTopics(row, () => 'celebration');
  assert.deepEqual(topics(approved), ['celebrations', 'portraits']);
  const rejected = await refineTopics(row, () => 'ordinary');
  assert.deepEqual(topics(rejected), ['portraits']);
  assert.equal(await refineTopics(rejected, assert.fail), rejected);
});

test('occasion checks revisit generic rejections once and preserve other decisions', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '18');
  db.exec(`INSERT INTO sources(path) VALUES('library');
    INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
      label,category,topics,facts,private,decision,personal,score)
    VALUES(1,'x','x','photo',1,2,'ready','ready','Группа девушек на мероприятии','portraits',
      '["portraits"]','{"observedTopics":["celebrations","travel"],"extraTopics":[],"pose":"clear","topicChecks":{"celebrations":"ordinary"}}',0,'keep','keep',8)`);
  upgradeObservations(db);
  const read = () => db.prepare('SELECT * FROM photos').get();
  const before = read();
  assert.equal(before.analysis_state, 'retry');
  const checked = await refineTopics(before, (key) => {
    assert.equal(key, 'occasion');
    return 'celebration';
  });
  assert.equal(commitTopicReview(db, before, checked), 1);
  const after = read();
  assert.deepEqual(JSON.parse(after.topics), ['celebrations', 'portraits', 'together']);
  assert.equal(JSON.parse(after.facts).topicChecks.celebrations, 'ordinary');
  assert.equal(await refineTopics(after, assert.fail), after);
  assert.equal(after.decision, 'keep');
  assert.equal(after.personal, 'keep');
  assert.equal(after.score, 8);
});

test('an event venue cannot establish travel without evidence of a destination', () => {
  const tags = (label) =>
    topicsFor('celebrations', label, ['travel'], 'clear', {
      occasion: 'celebration',
    });
  assert.ok(!tags('Группа мужчин на фоне баннера').includes('travel'));
  assert.ok(tags('Группа женщин на мероприятии у собора').includes('travel'));
  assert.ok(tags('Группа мужчин на мероприятии на городской площади').includes('together'));
  assert.ok(!tags('Группа зданий на баннере').includes('together'));
});

test('stored video tags follow the same pose rules after upgrade and secondary review', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '4');
  db.exec(`INSERT INTO sources(path) VALUES('library');
    INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,topics,facts,private,decision,personal,score)
    VALUES(1,'x','x','video',1,2,'ready','ready','Люди на улице','celebrations',
    '["celebrations","portraits"]','{"observedTopics":["celebrations"],"extraTopics":["portraits"],"pose":"clear","sampleTimes":[1,3,5]}',0,'keep','keep',7)`);
  upgradeObservations(db);
  const read = () => db.prepare('SELECT * FROM photos').get();
  const before = read();
  assert.equal(before.analysis_state, 'retry');
  assert.deepEqual(JSON.parse(before.topics), ['celebrations']);
  const verified = await refineTopics(before, async () => 'ordinary');
  assert.equal(commitTopicReview(db, before, verified), 1);
  rebuildGroups(db);
  const after = read();
  assert.deepEqual(JSON.parse(after.topics), ['everyday']);
  assert.deepEqual(JSON.parse(after.facts).sampleTimes, [1, 3, 5]);
  assert.equal(after.personal, 'keep');
  assert.equal(after.decision, 'keep');
  assert.equal(after.score, 7);
});

test('video groups require repeated co-presence and ignore background faces', async () => {
  const main = { w: 0.3, h: 0.3 },
    second = { w: 0.16, h: 0.15 },
    distant = { w: 0.07, h: 0.08 };
  const both = [main, second];
  const signal = new AbortController().signal;
  const check = (...frames) =>
    videoGroup(
      frames.map(() => ''),
      () => frames.shift(),
      signal,
    );
  assert.equal(await check(both, [], [second, main]), 'group');
  assert.equal(await check([main], [second], both), 'unconfirmed');
  assert.equal(await check([main, distant], [distant, main]), 'unconfirmed');
  assert.equal(await check([second, second], [second, second]), 'unconfirmed');
  await assert.rejects(videoGroup([''], assert.fail, AbortSignal.abort()), { name: 'AbortError' });
});

test('one joint close-up in a group clip is a portrait even when the camera pans away', async () => {
  const left = { x: 0.28, y: 0.45, w: 0.28, h: 0.25 };
  const right = { ...left, x: 0.67, y: 0.4 };
  const clip = {
    ...card('Два человека у моря', 'outdoors', 'together'),
    kind: 'video',
    private: 0,
  };
  const verify = async (frames) =>
    refineTopics(clip, (target) => {
      assert.equal(target, 'portraits');
      return videoGroup(
        frames.map(() => ''),
        () => frames.shift(),
        new AbortController().signal,
        target,
      );
    });
  const joint = await verify([[left, right], [], []]);
  assert.deepEqual(topics(joint), ['outdoors', 'together', 'portraits']);
  assert.equal(await refineTopics(joint, assert.fail), joint);
  for (const frames of [
    [[left], [right]],
    [[left, { ...right, w: 0.09 }]],
    [[left, { ...right, y: 0.9 }]],
    [[left, left]],
  ]) {
    const result = await verify(frames);
    assert.deepEqual(topics(result), ['outdoors', 'together']);
    assert.equal(await refineTopics(result, assert.fail), result);
  }
});

test('only public portrait videos need a group check and the result survives replay', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '5');
  db.exec(`INSERT INTO sources(path) VALUES('library');
    INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,topics,facts,private,decision,personal,score)
    SELECT 1,key,key,value,1,2,'ready','ready','Селфи на улице','portraits',
    '["portraits"]','{"observedTopics":["portraits"],"extraTopics":[],"sampleTimes":[1,3,5]}',key=2,'keep','keep',8
    FROM json_each('["video","photo","video"]')`);
  upgradeObservations(db);
  const pending = db.prepare("SELECT * FROM photos WHERE analysis_state='retry'").all();
  assert.deepEqual(
    pending.map((row) => row.id),
    [1],
  );
  const [clip] = pending;
  const solo = await refineTopics(clip, () => 'unconfirmed');
  assert.deepEqual(topics(solo), ['portraits']);
  assert.equal(await refineTopics(solo, assert.fail), solo);
  const result = await refineTopics(clip, (key) => {
    assert.equal(key, 'together');
    return 'group';
  });
  assert.equal(commitTopicReview(db, clip, result), 1);
  setSetting(db, 'catalogRules', '5');
  upgradeObservations(db);
  rebuildGroups(db);
  const row = db.prepare('SELECT * FROM photos WHERE id=1').get();
  assert.deepEqual(JSON.parse(row.topics), ['portraits', 'together']);
  assert.deepEqual(JSON.parse(row.facts).observedTopics, ['portraits']);
  assert.equal(row.analysis_state, 'ready');
  assert.equal(row.personal, 'keep');
  assert.equal(row.decision, 'keep');
});

test('self-portraits described by actions are independent of the pose flag', () => {
  for (const label of ['Женщина фотографирует себя', 'Мужчина снимает себя в зеркале']) {
    assert.deepEqual(topicsFor('everyday', label, [], 'not_posed'), ['portraits']);
  }
  assert.deepEqual(topicsFor('everyday', 'Три девушки фотографируют себя в зеркале'), [
    'portraits',
    'together',
  ]);
  assert.deepEqual(topicsFor('everyday', 'Пассажир фотографирует улицу через окно'), ['everyday']);
  assert.deepEqual(topicsFor('screens', 'Снимок экрана, человек фотографирует себя'), ['screens']);
});

test('inflected landscape words preserve supported scenery without matching city names or props', () => {
  for (const label of [
    'Дорога между горами',
    'Вид с гор',
    'Озеро в горах',
    'Портрет на фоне тропической растительности',
  ]) {
    assert.ok(topicsFor('travel', label, ['outdoors']).includes('outdoors'), label);
  }
  for (const label of ['Улица города', 'Курорт с горками', 'Тропический коктейль', 'Горит лампа']) {
    assert.deepEqual(topicsFor('travel', label, ['outdoors']), ['travel']);
  }
  assert.deepEqual(
    topicsFor('portraits', 'Портрет с горами на заднике', ['outdoors'], null, {
      outdoors: 'backdrop',
    }),
    ['portraits'],
  );
});

test('artificial scenery with landscape words still requires a visual outdoors check', async () => {
  const row = {
    ...card('Два человека на фоне декорации с горой', 'together', 'outdoors'),
    private: 0,
  };
  const result = await refineTopics(row, (topic) => {
    assert.equal(topic, 'outdoors');
    return 'backdrop';
  });
  assert.deepEqual(topics(result), ['together']);
  assert.equal(await refineTopics(result, assert.fail), result);
});

test('ordinary office interiors are not landmarks, unlike city views and architecture', () => {
  for (const label of [
    'Стеклянная перегородка в офисе',
    'Офисное пространство с креслами',
    'Современный офис с зоной отдыха',
  ]) {
    assert.deepEqual(topicsFor('travel', label), ['everyday']);
    assert.deepEqual(topicsFor('portraits', label, ['travel']), ['portraits']);
  }
  for (const label of [
    'Здание офиса в центре города',
    'Фасад офиса',
    'Вид из окна офиса на город',
    'Офисный центр на закате',
  ]) {
    assert.deepEqual(topicsFor('travel', label), ['travel']);
  }
  assert.deepEqual(topicsFor('tech', 'Экран тренажёра с результатами забега'), ['screens']);
  assert.deepEqual(topicsFor('tech', 'Новый тренажёр на складе'), ['tech']);
});

test('play venues do not imply scenery or promote an incidental city tag', () => {
  for (const label of [
    'Ребёнок на канате в центре развлечений',
    'Прыжки в батутном парке',
    'Качели в парке аттракционов',
    'Дети в игровом центре',
  ]) {
    assert.deepEqual(topicsFor('outdoors', label), ['everyday']);
    assert.deepEqual(topicsFor('together', label, ['outdoors']), ['together']);
  }
  assert.deepEqual(topicsFor('outdoors', 'Горка на детской площадке', ['travel']), ['everyday']);
  assert.deepEqual(topicsFor('outdoors', 'В верёвочном парке среди деревьев'), ['outdoors']);
  assert.deepEqual(topicsFor('travel', 'Вид на город с колеса в парке развлечений'), ['travel']);
  assert.deepEqual(topicsFor('outdoors', 'Пруд в городском парке'), ['outdoors']);
});

test('home scenes lose incidental travel tags while architecture and sights survive', () => {
  assert.deepEqual(topicsFor('outdoors', 'Ливень у дома', ['travel']), ['outdoors']);
  assert.deepEqual(topicsFor('travel', 'Крыльцо частного дома'), ['everyday']);
  assert.deepEqual(topicsFor('travel', 'Селфи на даче'), ['portraits']);
  for (const label of [
    'Скульптура у дома-музея',
    'Старинный фасад частного дома',
    'Панорама города с террасы на даче',
    'Памятник возле дома',
  ])
    assert.deepEqual(topicsFor('travel', label), ['travel']);
});

test('physical readings can be found as both display content and equipment', () => {
  for (const label of ['Экран тренажёра показывает 6 км', 'Табло тренажера: 200 ккал']) {
    assert.deepEqual(topicsFor('tech', label), ['screens', 'tech']);
    assert.deepEqual(topicsFor('screens', label, ['tech', 'outdoors']), ['screens', 'tech']);
  }
  for (const label of [
    'Экран тренажёра с названием модели X300',
    'Приложение со статистикой за 8 км',
    'Скриншот: спидометр в игре показывает 120 км/ч',
  ])
    assert.deepEqual(topicsFor('screens', label, ['tech']), ['screens']);
});

test('exercise verification skips people, setup screens, existing measurements, videos and private images', async () => {
  const row = { ...card('Экран тренажёра с результатами', 'screens'), kind: 'photo', private: 0 };
  for (const variant of [
    { kind: 'video' },
    { manual_private: 1 },
    { label: 'Экран тренажёра показывает 7 км' },
    { label: 'Ошибка на экране фитнес-трекера' },
    { label: 'Экран тренажёра с настройками' },
    { label: 'Селфи в зеркале тренажёра' },
    { label: 'Скриншот приложения с результатами тренировки' },
  ]) {
    const skip = { ...row, ...variant };
    assert.equal(await refineTopics(skip, assert.fail), skip);
  }
});

test('a shared meal or pose establishes a group but an incidental crowd does not', () => {
  for (const label of [
    'Дети едят суп за столом',
    'Друзья сидят за общим столом',
    'Девушки позируют на набережной',
    'Два ребёнка на качелях',
  ])
    assert.ok(topicsFor('everyday', label).includes('together'), label);
  assert.deepEqual(topicsFor('food', 'Дети едят фрукты за столом'), ['food', 'together']);
  for (const label of [
    'Люди ждут автобус',
    'Портрет девушки за столом',
    'Девочки идут по улице',
    'Парень один за столом',
  ])
    assert.ok(!topicsFor('everyday', label).includes('together'), label);
});

test('furniture or a sports activity alone does not establish a landscape', () => {
  for (const label of [
    'Гостиная с окнами на город',
    'Салон с диваном и люстрой',
    'Спортсменка в спортивном зале',
    'Прыжок на батуте',
  ])
    assert.deepEqual(topicsFor('outdoors', label), ['everyday']);
  assert.deepEqual(topicsFor('travel', 'Комната с двумя кроватями'), ['everyday']);
  assert.deepEqual(topicsFor('everyday', 'Чемодан на диване', ['travel']), ['everyday']);
  assert.deepEqual(topicsFor('travel', 'Спальня во дворце'), ['travel']);
  assert.deepEqual(topicsFor('travel', 'Вид из окна спальни на город'), ['travel']);
  assert.deepEqual(topicsFor('outdoors', 'Спальня с видом на озеро'), ['outdoors']);
  assert.deepEqual(topicsFor('outdoors', 'Прыжки на батуте в парке'), ['outdoors']);
});

test('only visible belongings can displace an ambiguous hardware classification', async () => {
  for (const kind of ['photo', 'video']) {
    const row = { ...card('Спортивный рюкзак с полотенцем', 'tech'), kind, private: 0 };
    const checked = await refineTopics(row, (key) => {
      assert.equal(key, 'tech');
      return 'belongings';
    });
    assert.deepEqual(topics(checked), ['everyday']);
    assert.deepEqual(JSON.parse(checked.facts).observedTopics, ['tech']);
    assert.equal(await refineTopics(checked, assert.fail), checked);
    for (const answer of ['unclear', 'hardware']) {
      const equipment = await refineTopics(
        { ...row, label: 'Одежда в стиральной машине' },
        () => answer,
      );
      assert.deepEqual(topics(equipment), ['tech']);
      assert.equal(await refineTopics(equipment, assert.fail), equipment);
    }
    for (const variant of [
      { manual_private: 1 },
      { private: 1 },
      { label: 'Кроссовер рядом с гаражом' },
      { label: 'Флагманский смартфон' },
      { ...card('Кроссовки на полу', 'everyday') },
    ]) {
      const skip = { ...row, ...variant };
      assert.equal(await refineTopics(skip, assert.fail), skip);
    }
  }
});

test('an interactive attraction needs visual confirmation before dropping a screen tag', async () => {
  const clip = {
    ...card('Дети играют в интерактивном зале', 'screens', 'tech'),
    kind: 'video',
    private: 0,
  };
  const hidden = { ...clip, manual_private: 1 };
  assert.equal(await refineTopics(hidden, assert.fail), hidden);
  const physical = await refineTopics(clip, (key) => {
    assert.equal(key, 'screens');
    return 'physical';
  });
  assert.deepEqual(topics(physical), ['everyday']);
  assert.deepEqual(JSON.parse(physical.facts).observedTopics, ['screens', 'tech']);
  assert.equal(await refineTopics(physical, assert.fail), physical);
  for (const answer of ['uncertain', 'screen'])
    assert.deepEqual(topics(await refineTopics(clip, () => answer)), ['screens']);
  const software = { ...card('Снимок экрана, дети играют в футбол', 'screens'), private: 0 };
  assert.equal(await refineTopics(software, assert.fail), software);
});

test('an outdoor event is not scenery, but an actual landscape can share the frame', () => {
  for (const label of [
    'Ночная гонка на трассе',
    'Гонщики на автодроме',
    'Шоу на ледовой арене',
    'Мероприятие на открытой площадке',
    'Аттракцион в парке развлечений',
  ]) {
    assert.deepEqual(topicsFor('outdoors', label), ['everyday']);
  }
  assert.deepEqual(topicsFor('outdoors', 'Две девушки на открытом катке'), ['together']);
  assert.deepEqual(topicsFor('outdoors', 'Автодром на фоне гор'), ['outdoors']);
  assert.deepEqual(topicsFor('outdoors', 'Катание по заснеженному склону'), ['outdoors']);
  assert.deepEqual(topicsFor('travel', 'Парк развлечений у моря', ['outdoors']), [
    'travel',
    'outdoors',
  ]);
  assert.deepEqual(topicsFor('travel', 'Парк развлечений', ['outdoors']), ['travel']);
});

test('only independent visual evidence removes a group label from a single-subject photo', async () => {
  const row = {
    ...card('Малыш играет на полу с куклой', 'everyday', 'together'),
    kind: 'photo',
    private: 0,
  };
  const solo = await refineTopics(row, (key) => {
    assert.equal(key, 'together');
    return 'solo';
  });
  assert.deepEqual(topics(solo), ['everyday']);
  assert.deepEqual(JSON.parse(solo.facts).observedTopics, ['everyday', 'together']);
  assert.equal(await refineTopics(solo, assert.fail), solo);
  for (const answer of ['group', 'uncertain'])
    assert.deepEqual(topics(await refineTopics(row, () => answer)), ['together']);
  for (const variant of [
    { manual_private: 1 },
    { label: 'Мужчина держит ребёнка на руках' },
    { label: 'Два человека на лодке' },
    { label: 'Девушка с подругой на улице' },
  ]) {
    const clear = { ...row, ...variant };
    assert.equal(await refineTopics(clear, assert.fail), clear);
  }
});

test('joint portraits use both subjects regardless of word order or case', () => {
  for (const label of [
    'Девушка и парень на прогулке',
    'Парень и девушка на прогулке',
    'Парень лежит, а за ним женщина держит собаку',
    'Девушка читает, рядом с ней стоит мальчик',
    'Девочка смеётся, позади неё мама',
    'Женщина с ребёнком на руках',
    'Селфи у моря с подругой',
    'Молодой человек позирует с девушкой',
    'Две женщины стоят на мосту',
  ])
    assert.ok(topicsFor('portraits', label).includes('together'), label);
  for (const label of [
    'Портрет с девушкой',
    'Селфи с чашкой чая',
    'Женщина сидит на кресле, рядом с ней кот',
    'Автомобиль на улице, перед ним стоит девушка',
    'Мужчина с собакой',
    'Женщина с букетом и в шляпе',
    'Парень держит плакат с девушкой',
    'Девушка делает селфи с памятником',
  ])
    assert.ok(!topicsFor('portraits', label).includes('together'), label);
});

test('replaying caption rules keeps group tags, visual checks and personal decisions', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '3');
  const row = card('Женщина с сыном в парке', 'outdoors', 'animals');
  const facts = { ...JSON.parse(row.facts), extraTopics: [], topicChecks: { animals: 'none' } };
  db.exec("INSERT INTO sources(path) VALUES('library')");
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
    label,category,facts,topics,manual_category,personal,decision,private,score) VALUES
    (1,'test','test','photo',1,1,'ready','ready',?,'outdoors',?,'["outdoors","portraits"]','travel','keep','keep',0,7)`,
  ).run(row.label, JSON.stringify(facts));
  upgradeObservations(db);
  const read = () => db.prepare('SELECT * FROM photos').get();
  const after = read();
  assert.deepEqual(JSON.parse(after.topics), ['outdoors', 'together', 'portraits']);
  assert.deepEqual(JSON.parse(after.facts).extraTopics, ['together']);
  assert.equal(after.analysis_state, 'ready');
  assert.equal(after.personal, 'keep');
  assert.equal(after.decision, 'keep');
  assert.equal(after.manual_category, 'travel');
  assert.equal(after.score, 7);
  upgradeObservations(db);
  assert.deepEqual(read(), after);
});

test('check an unsupported animal tag across a clip, retaining real background wildlife', async () => {
  const clip = card('Санки на снежном склоне', 'outdoors', 'animals');
  const noAnimals = await refineTopics(clip, async (key) => {
    assert.equal(key, 'animals');
    return 'none';
  });
  assert.deepEqual(topics(noAnimals), ['outdoors']);
  assert.deepEqual(JSON.parse(noAnimals.facts).observedTopics, ['outdoors', 'animals']);
  assert.equal(await refineTopics(noAnimals, assert.fail), noAnimals);
  const pond = card('Пруд в парке', 'outdoors', 'animals');
  assert.deepEqual(topics(await refineTopics(pond, async () => 'fish')), ['outdoors', 'animals']);
  const dolphin = card('Дельфин прыгает', 'animals');
  assert.equal(await refineTopics(dolphin, assert.fail), dolphin);
  const quiet = card('Лес осенью', 'outdoors');
  assert.equal(await refineTopics(quiet, assert.fail), quiet);
});

test('neighbours cannot reverse a negative check or spread a theme by time alone', () => {
  const rows = [
    { topics: ['animals'], taken_ms: 1 },
    { topics: ['animals'], taken_ms: 2 },
    { topics: ['portraits'], taken_ms: 3, label: 'Селфи' },
    { topics: ['outdoors'], taken_ms: 4, label: 'Пруд', animalCheck: 'none' },
    { topics: ['outdoors'], taken_ms: 5, label: 'Пруд' },
  ];
  completeAnimalSequence(rows);
  assert.deepEqual(
    rows.map((r) => r.topics.includes('animals')),
    [true, true, false, false, true],
  );
});

test('separate scenery on a backdrop from an outdoor party, and packaging from real food', async () => {
  const party = card('Праздник на фоне пальм', 'celebrations', 'outdoors');
  assert.deepEqual(topics(await refineTopics(party, async () => 'backdrop')), ['celebrations']);
  assert.deepEqual(topics(await refineTopics(party, async () => 'outdoors')), [
    'celebrations',
    'outdoors',
  ]);
  const packet = card('Разноцветные конфеты', 'food');
  const detergent = await refineTopics(packet, async () => 'cleaning');
  assert.deepEqual(topics(detergent), ['everyday']);
  assert.doesNotMatch(detergent.label, /конфет/);
  assert.equal(JSON.parse(detergent.facts).observedLabel, packet.label);
  assert.deepEqual(topics(await refineTopics(packet, async () => 'food')), ['food']);
  assert.deepEqual(
    topics(await refineTopics(card('Букет цветов', 'food'), async () => 'flowers')),
    ['everyday'],
  );
  assert.deepEqual(topicsFor('tech', 'Настройка BIOS компьютера', ['screens']), ['screens']);
  assert.deepEqual(topicsFor('tech', 'Меню UEFI', ['screens']), ['screens']);
  assert.deepEqual(topicsFor('tech', 'Ноутбук на столе', ['screens']), ['tech']);
});

test('upgrade revisits only ambiguous tags, and rejects stale or repeated writes', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '2');
  db.exec("INSERT INTO sources(path) VALUES('test')");
  const insert =
    db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,media_state,analysis_state,private,
    label,category,topics,facts,score,personal,decision)
    VALUES(1,?, 'test',1,1,'video','ready','ready',0,?,?,?,?,8,'keep','keep')`);
  for (const [i, row] of [
    card('Горка', 'outdoors', 'animals'),
    card('Снег', 'outdoors'),
    card('Экран UEFI', 'tech', 'screens'),
    card('Упаковка', 'food'),
  ].entries()) {
    insert.run(String(i), row.label, row.category, JSON.stringify(topics(row)), row.facts);
  }
  upgradeObservations(db);
  const read = (id) => db.prepare('SELECT * FROM photos WHERE id=?').get(id);
  assert.equal(read(1).analysis_state, 'retry');
  assert.equal(read(2).analysis_state, 'ready');
  assert.equal(read(3).category, 'screens');
  const before = read(1);
  const result = await refineTopics(before, async () => 'none');
  db.exec(
    "UPDATE photos SET manual_private=1,manual_category='travel',decision='discard' WHERE id=1",
  );
  assert.equal(commitTopicReview(db, before, result), 1);
  assert.equal(commitTopicReview(db, before, result), 0);
  const packet = read(4);
  assert.equal(
    commitTopicReview(db, packet, await refineTopics(packet, async () => 'cleaning')),
    1,
  );
  assert.equal(read(4).personal, null);
  upgradeObservations(db);
  rebuildGroups(db);
  const after = read(1);
  assert.equal(after.analysis_state, 'ready');
  assert.deepEqual(JSON.parse(after.topics), ['outdoors']);
  assert.equal(after.manual_private, 1);
  assert.equal(after.manual_category, 'travel');
  assert.equal(after.score, 8);
  assert.equal(after.personal, 'keep');
  assert.equal(after.decision, 'discard');
});
