import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { validateReference, predictions, evaluate, compare } from '../quality/reference.js';
import { openDatabase } from '../server/db.js';
import { topicsFor } from '../server/topics.js';
import { checkSeriesFocus, eyeDetail, visiblyBlurred } from '../server/portrait-quality.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { applySelection, needsFramingCheck } from '../server/selection.js';
import { modelResult } from '../server/model.js';
import {
  reviewGlare,
  reviewMotion,
  possibleWindowPortrait,
  veilingGlare,
  reviewBacklight,
  possibleBacklight,
} from '../server/photo-quality.js';
import { commitTopicReview, refineTopics } from '../server/topic-review.js';
import { rebuildGroups } from '../server/groups.js';

function candid(changes = {}) {
  const row = { kind: 'photo', ...modelResult({
    category: 'portraits', extraTopics: [], portrait: 'not_posed',
    caption: 'Мужчина делает селфи с младенцем', privacy: 'public',
    scores: { sharpness: 6, lighting: 6, composition: 5, moment: 8 },
    issues: ['blur'], event: '', ...changes,
  }, 'photo') };
  return { ...row, ...applySelection(row,
    { purpose: 'memory', setting: 'other', attire: 'ordinary' }, 'local') };
}

test('a legible face needs a second opinion, never erasing other defects or privacy', async () => {
  const photo = candid();
  const restored = await reviewMotion(photo, photo, (topic) => {
    assert.equal(topic, 'faceMotion');
    return 'partial';
  });
  assert.equal(restored.suggested, 0);
  assert.deepEqual(JSON.parse(restored.facts).issues, ['blur']);
  assert.equal(await reviewMotion(photo, restored, assert.fail), restored);
  for (const row of [candid({ portrait: 'clear', issues: ['blur', 'eyes'] }), candid({ issues: ['blur', 'exposure'] }),
    { ...photo, manual_private: 1 }, { ...photo, truncated: 1 }])
    assert.equal(await reviewMotion(row, row, assert.fail), row);
  const animal = candid({ caption: 'Котёнок на диване', category: 'animals',
    scores: { sharpness: 4, lighting: 6, composition: 5, moment: 7 } });
  for (const answer of ['partial', 'soft']) {
    const result = await reviewMotion(animal, animal, (topic) => {
      assert.equal(topic, 'petMotion');
      return answer;
    });
    assert.equal(result.suggested, Number(answer === 'soft'));
  }
});

test('near-black evidence adjusts an existing low-detail rejection only', async () => {
  const photo = { ...candid({ category: 'outdoors', caption: 'Ночное небо',
    scores: { sharpness: 4, lighting: 6, composition: 7, moment: 8 } }), focus: 6 };
  for (const dark of [true, false]) {
    const image = await sharp({ create: {
      width: 160, height: 100, channels: 3, background: dark ? '#040404' : '#505050',
    } }).png().toBuffer();
    const result = await reviewGlare(photo, photo, image);
    assert.equal(result.suggested, photo.suggested);
    assert.equal(result.score, dark ? 3.5 : photo.score);
    assert.equal(JSON.parse(result.facts).issues.includes('exposure'), dark);
  }
});

test('a captioned graphic cannot retain a pet focus exemption on replay', async () => {
  const photo = { ...candid({ category: 'animals', caption: 'Рыжий кот',
    scores: { sharpness: 4, lighting: 6, composition: 6, moment: 7 } }), width: 550, height: 540 };
  const rescued = await reviewMotion(photo, photo, () => 'partial');
  assert.equal(rescued.suggested, 0);
  const replay = await refineTopics(rescued, (topic) => {
    assert.equal(topic, 'animalCaption');
    return 'card';
  });
  assert.equal(replay.category, 'screens');
  assert.equal(replay.suggested, 1);
  assert.equal(replay.score, photo.score);
  assert.equal(await refineTopics(replay, assert.fail), replay);
  const normal = await refineTopics(photo, () => 'photo');
  assert.equal(normal.category, 'animals');
  assert.equal(await refineTopics(normal, assert.fail), normal);
});

test('a distinct stage silhouette can keep the original score without erasing blur evidence', async () => {
  const raw = {
    category: 'celebrations',
    extraTopics: [],
    portrait: 'not_posed',
    caption: 'Певица на сцене',
    event: '',
    issues: ['blur'],
    privacy: 'public',
    scores: { sharpness: 4, lighting: 7, composition: 8, moment: 8 },
  };
  function selected(changes = {}) {
    const row = { kind: 'photo', ...modelResult({ ...raw, ...changes }, 'photo') };
    return {
      ...row,
      ...applySelection(row, { purpose: 'memory', setting: 'other', attire: 'ordinary' }, 'local'),
    };
  }
  const shot = selected();
  assert.equal(shot.suggested, 1);
  const restored = await reviewMotion(shot, shot, (topic) => {
    assert.equal(topic, 'stage');
    return 'outline';
  });
  const facts = JSON.parse(restored.facts);
  assert.equal(restored.score, facts.stageCheck.previous.originalScore);
  assert.equal(restored.suggested, 0);
  assert.deepEqual(facts.issues, ['blur']);
  assert.equal(facts.scores.sharpness, 4);
  assert.equal(await reviewMotion(shot, restored, assert.fail), restored);
  for (const verdict of ['lit', 'haze', 'other']) {
    const blurred = await reviewMotion(shot, shot, () => verdict);
    assert.equal(blurred.score, 4.5);
    assert.equal(blurred.suggested, 1);
  }
  for (const input of [
    { ...shot, private: 1 },
    selected({ issues: ['blur', 'exposure'] }),
    selected({ scores: { ...raw.scores, sharpness: 2 } }),
    selected({ portrait: 'smear' }),
  ])
    assert.equal(await reviewMotion(input, input, assert.fail), input);
});

test('partial animal movement needs a second distinct subject in focus', async () => {
  const shot = (sharpness, issues = ['blur']) => {
    const row = {
      kind: 'photo',
      ...modelResult(
        {
          category: 'animals',
          extraTopics: [],
          portrait: 'not_posed',
          caption: 'Собаки в саду',
          event: '',
          privacy: 'public',
          issues,
          scores: { sharpness, lighting: 7, composition: 7, moment: 8 },
        },
        'photo',
      ),
    };
    return {
      ...row,
      ...applySelection(row, { purpose: 'memory', setting: 'other', attire: 'ordinary' }, 'local'),
    };
  };
  const input = shot(6);
  assert.equal(input.suggested, 1);
  for (const pose of ['clear', 'not_posed']) {
    const shared = {
      ...input,
      label: 'Девушка с собакой',
      facts: JSON.stringify({ ...JSON.parse(input.facts), pose }),
    };
    for (const answer of ['partial', 'soft', 'other']) {
      const out = await reviewMotion(shared, shared, (topic) => {
        assert.equal(topic, 'sharedMotion');
        return answer;
      });
      assert.equal(out.suggested, answer === 'partial' ? 0 : 1);
      assert.deepEqual(JSON.parse(out.facts).issues, ['blur']);
      assert.equal(await reviewMotion(shared, out, assert.fail), out);
    }
  }
  for (const verdict of ['partial', 'soft', 'other']) {
    const result = await reviewMotion(input, input, (topic) => {
      assert.equal(topic, 'animalMotion');
      return verdict;
    });
    const facts = JSON.parse(result.facts);
    assert.deepEqual(facts.issues, ['blur']);
    assert.equal(result.suggested, verdict === 'partial' ? 0 : 1);
    assert.equal(result.score, facts.selection.original.score);
    assert.equal(facts.scores.sharpness, verdict === 'partial' ? 6 : 3);
    assert.equal(await reviewMotion(input, result, assert.fail), result);
  }
  for (const row of [shot(4), shot(6, ['blur', 'exposure']), { ...input, manual_private: 1 }])
    assert.equal(await reviewMotion(row, row, assert.fail), row);
});

test('a sharp scene can retain a blur warning without receiving a portrait penalty', () => {
  const raw = {
    caption: 'Крупный план обитателя террариума',
    category: 'animals',
    extraTopics: [],
    scores: { sharpness: 7, lighting: 7, composition: 7, moment: 7 },
    privacy: 'public',
    issues: ['blur'],
    portrait: 'not_posed',
    event: '',
  };
  for (const category of ['animals', 'travel', 'outdoors']) {
    const result = modelResult({ ...raw, category }, 'photo');
    assert.equal(result.score, 7);
    assert.equal(result.suggested, 0);
    assert.deepEqual(JSON.parse(result.facts).issues, ['blur']);
  }
  for (const changes of [
    { category: 'portraits' },
    { portrait: 'smear' },
    { extraTopics: ['together'] },
    { scores: { ...raw.scores, sharpness: 4 } },
    { scores: { ...raw.scores, lighting: 2 }, issues: ['exposure', 'blur'] },
  ])
    assert.equal(modelResult({ ...raw, ...changes }, 'photo').suggested, 1);
});

test('upgrading high-sharpness memories respects manual decisions, truncation and focus checks', (t) => {
  const db = makeDatabase(t);
  db.exec("INSERT OR REPLACE INTO settings(key,value) VALUES('catalogRules','15')");
  const insert =
    db.prepare(`INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,
    analysis_state,category,label,score,suggested,facts,truncated,decision,personal)
    VALUES(1,?,'img','photo',1,1,0,'ready','ready','travel','Ночной город',4.5,1,?,?,'keep','default')`);
  for (const [index, source, broken] of [
    [1, 'model', 0],
    [2, 'focus', 0],
    [3, 'model', 1],
  ]) {
    const facts = {
      pose: 'not_posed',
      issues: ['blur'],
      scores: { sharpness: 3 },
      observedTopics: ['travel'],
      extraTopics: [],
      topicChecks: { scenery: 'incidental' },
      portrait: {
        source,
        originalScores: { sharpness: 8 },
        originalScore: 7,
        originalSuggested: 0,
      },
      selection: { purpose: 'memory', original: { score: 4.5, suggested: 1, privacy: 'public' } },
    };
    insert.run(String(index), JSON.stringify(facts), broken);
  }
  upgradeObservations(db);
  const rows = db.prepare('SELECT * FROM photos ORDER BY id').all();
  assert.deepEqual(
    rows.map((p) => p.suggested),
    [0, 1, 1],
  );
  const [p] = rows;
  assert.equal(p.score, 7);
  assert.equal(p.decision, 'keep');
  assert.equal(p.personal, 'default');
  const restored = JSON.parse(p.facts);
  assert.equal(restored.scores.sharpness, 8);
  assert.equal(restored.portrait, undefined);
  assert.equal(restored.topicChecks.scenery, 'incidental');
  assert.deepEqual(restored.selection.original, { score: 7, suggested: 0, privacy: 'public' });
});

test('a downward gaze without a pose does not cancel a good frame or hide confirmed blur', (t) => {
  const raw = {
    caption: 'Селфи в зеркале',
    event: '',
    category: 'portraits',
    extraTopics: [],
    privacy: 'public',
    portrait: 'not_posed',
    scores: { sharpness: 7, lighting: 6, composition: 6, moment: 5 },
    issues: ['eyes'],
  };
  const result = modelResult(raw, 'photo');
  assert.equal(result.suggested, 0);
  assert.deepEqual(JSON.parse(result.facts).issues, []);
  assert.deepEqual(
    JSON.parse(modelResult({ ...raw, issues: ['eyes', 'blur'] }, 'photo').facts).issues,
    ['blur'],
  );
  assert.equal(modelResult({ ...raw, portrait: 'blink' }, 'photo').suggested, 1);
  const db = makeDatabase(t);
  const facts = {
    ...JSON.parse(result.facts),
    issues: ['eyes'],
    portrait: { source: 'model', originalScores: raw.scores, originalIssues: ['eyes'] },
    selection: {
      original: { privacy: 'public' },
      purpose: 'memory',
      attire: 'ordinary',
      setting: 'other',
      model: 'local',
    },
  };
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,analysis_state,category,label,score,suggested,facts)
    VALUES(1,'a','a','photo',1,1,0,'ready','ready','portraits',?,4.5,1,?)`,
  ).run(raw.caption, JSON.stringify(facts));
  upgradeObservations(db);
  const restored = db.prepare('SELECT score,suggested FROM photos').get();
  assert.equal(restored.score, result.score);
  assert.equal(restored.suggested, 0);
});

test('scenery retains a central close portrait but ignores edge faces and records', (t) => {
  const db = makeDatabase(t);
  db.exec(`INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,analysis_state,category,label,facts)
    SELECT 1,key,key,'photo',1,1,0,'ready','ready',value,'У воды',
      '{"extraTopics":[],"selection":{"purpose":"memory"}}' FROM json_each('["outdoors","travel","travel","outdoors"]');
    INSERT INTO faces(photo,x,y,w,h,vector) SELECT id,CASE WHEN id=3 THEN 0.1 ELSE 0.5 END,0.4,0.3,0.3,X'00' FROM photos;
    UPDATE photos SET facts=json_set(facts,'$.selection.purpose','record') WHERE id=4`);
  rebuildGroups(db);
  const rows = db.prepare('SELECT category,topics FROM photos ORDER BY id').all();
  assert.deepEqual(
    rows.map((r) => JSON.parse(r.topics).includes('portraits')),
    [true, true, false, false],
  );
  assert.deepEqual(
    rows.map((r) => r.category),
    ['outdoors', 'travel', 'travel', 'outdoors'],
  );
});

test('a large detected face adds portrait to a group shot, a distant one does not', (t) => {
  const db = makeDatabase(t);
  db.exec(`INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,analysis_state,category,label)
    VALUES(1,'a','a','photo',1,1,0,'ready','ready','together','Два человека на закате');
    INSERT INTO faces(photo,w,h,vector) VALUES(1,0.3,0.4,X'00')`);
  const topics = () => JSON.parse(db.prepare('SELECT topics FROM photos').get().topics);
  rebuildGroups(db);
  assert.ok(topics().includes('portraits'));
  db.exec('UPDATE faces SET w=0.05,h=0.05');
  rebuildGroups(db);
  assert.ok(!topics().includes('portraits'));
});

function makeDatabase(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES ('test')");
  return db;
}

test('the medium constrains topics, scenery needs support, and subjects can overlap', () => {
  assert.deepEqual(topicsFor('outdoors', 'Человек за рабочим столом'), ['everyday']);
  assert.deepEqual(topicsFor('outdoors', 'Вид из окна в комнате на горы'), ['outdoors']);
  assert.deepEqual(topicsFor('portraits', 'Селфи среди деревьев', ['outdoors']), [
    'portraits',
    'outdoors',
  ]);
  assert.deepEqual(
    topicsFor(
      'screens',
      'Человек даёт интервью в помещении',
      ['outdoors', 'portraits', 'travel', 'together'],
      'clear',
    ),
    ['screens'],
  );
  assert.deepEqual(topicsFor('screens', 'На мониторе фото человека с дельфином', ['outdoors']), [
    'screens',
    'animals',
  ]);
  assert.deepEqual(topicsFor('documents', 'Текст на листе', ['outdoors', 'portraits']), [
    'documents',
  ]);
  assert.deepEqual(topicsFor('portraits', 'Портрет у озера', ['outdoors']), [
    'portraits',
    'outdoors',
  ]);
  assert.deepEqual(topicsFor('outdoors', 'Человек на склоне', [], 'clear'), [
    'outdoors',
    'portraits',
  ]);
  assert.deepEqual(topicsFor('celebrations', 'Группа взрослых за столом', ['outdoors']), [
    'celebrations',
    'together',
  ]);
});

test('a strong blur signal is independent of pose and series; a sharp kiss stays eligible', async (t) => {
  const db = makeDatabase(t);
  const pixels = Buffer.alloc(320 * 320);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i % 320) % 44 < 22 ? 180 : 60;
  const pattern = () => sharp(pixels, { raw: { width: 320, height: 320, channels: 1 } });
  const face = { w: 1, h: 1, x: 0.5, y: 0.5 };
  const blurred = await eyeDetail(await pattern().blur(6).png().toBuffer(), face);
  const crisp = await eyeDetail(await pattern().png().toBuffer(), face);
  const input = (m) => ({ ...face, eye_detail: m.detail, acutance: m.acutance });
  assert.ok(visiblyBlurred(input(blurred)));
  assert.ok(!visiblyBlurred(input(crisp)));
  assert.ok(!visiblyBlurred({ ...input(blurred), w: 0.1, h: 0.1 }));
  assert.ok(!visiblyBlurred({ ...input(blurred), acutance: 0 }));
  db.exec(`INSERT INTO people DEFAULT VALUES;
    INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state)
    SELECT 1,key,key,'photo',1,1,0,'ready' FROM json_each('[1,2]')`);
  for (const [i, m] of [blurred, crisp].entries())
    db.prepare(
      "INSERT INTO faces(photo,person,w,h,eye_detail,acutance,vector) VALUES(?,1,1,1,?,?,X'00')",
    ).run(i + 1, m.detail, m.acutance);
  const cards = [1, 2].map((id) => ({
    id,
    kind: 'photo',
    label: 'Поцелуй',
    score: 8,
    suggested: 0,
    facts: JSON.stringify({ pose: 'not_posed', scores: { sharpness: 8, moment: 9 }, issues: [] }),
  }));
  checkSeriesFocus(db, [], cards);
  assert.deepEqual(
    cards.map((c) => c.suggested),
    [1, 0],
  );
  assert.deepEqual(JSON.parse(cards[0].facts).issues, ['blur']);
  assert.equal(JSON.parse(cards[0].facts).scores.moment, 9);
});

async function lightingSample(shadows, highlightWidth) {
  const pixels = Buffer.alloc(120 * 120);
  for (let y = 0; y < 120; y++)
    for (let x = 0; x < 120; x++) {
      pixels[y * 120 + x] =
        x < highlightWidth && y < highlightWidth ? 255 : shadows + ((x + y) % 48);
    }
  return sharp(pixels, { raw: { width: 120, height: 120, channels: 1 } })
    .png()
    .toBuffer();
}

test('veiling glare requires lifted shadows with localized clipping, not a bright sky or high key', async () => {
  assert.equal(await veilingGlare(await lightingSample(85, 17)), true);
  for (const sample of [
    [12, 17],
    [85, 0],
    [85, 6],
    [85, 50],
    [186, 17],
  ]) {
    assert.equal(await veilingGlare(await lightingSample(...sample)), false);
  }
});

test('scattered outdoor flare requires lifted blacks and compressed contrast as well as clipping', async () => {
  const facts = {
    pose: 'not_posed',
    scores: { lighting: 6, sharpness: 7, composition: 6, moment: 6 },
    issues: ['framing'],
    selection: { purpose: 'memory' },
  };
  const row = {
    kind: 'photo',
    category: 'outdoors',
    private: 0,
    score: 6.3,
    suggested: 0,
    facts: JSON.stringify(facts),
  };
  const sample = async (floor, step, range) => {
    const p = Buffer.alloc(120 * 120);
    for (let i = 0; i < p.length; i++) p[i] = i % step === 0 ? 255 : floor + (i % range);
    return sharp(p, { raw: { width: 120, height: 120, channels: 1 } })
      .png()
      .toBuffer();
  };
  const result = await reviewGlare(row, row, await sample(80, 121, 98));
  const revised = JSON.parse(result.facts);
  assert.deepEqual(revised.issues, ['framing', 'exposure']);
  assert.equal(revised.scores.lighting, 5);
  assert.equal(result.suggested, 0);
  assert.equal(await reviewGlare(row, result, null), result);
  for (const args of [
    [80, 500, 98],
    [10, 121, 98],
    [80, 121, 155],
    [80, 9, 98],
  ]) {
    const clear = await reviewGlare(row, row, await sample(...args));
    assert.equal(clear.score, row.score);
    assert.deepEqual(JSON.parse(clear.facts).issues, ['framing']);
  }
  for (const patch of [
    { manual_private: 1 },
    { kind: 'video' },
    { suggested: 1 },
    { category: 'documents' },
  ]) {
    const skipped = { ...row, ...patch };
    assert.equal(await reviewGlare(skipped, skipped, null), skipped);
  }
});

test('harsh sunlight on an outdoor group lowers lighting without suggesting deletion', async () => {
  const facts = {
    scores: { lighting: 7, sharpness: 8, composition: 8, moment: 8 },
    extraTopics: ['outdoors'],
    selection: { purpose: 'memory' },
    issues: [],
  };
  const row = {
    kind: 'photo',
    category: 'together',
    private: 0,
    score: 7.8,
    suggested: 0,
    facts: JSON.stringify(facts),
  };
  const sky = await lightingSample(15, 28);
  const sun = await sharp(sky).flip().png().toBuffer();
  const result = await reviewGlare(row, row, sun);
  const updated = JSON.parse(result.facts);
  assert.equal(updated.glareCheck.clipped, true);
  assert.deepEqual(updated.issues, ['exposure']);
  assert.equal(updated.scores.lighting, 5);
  assert.equal(result.suggested, 0);
  assert.ok(result.score < row.score);
  assert.equal(await reviewGlare(row, result, null), result);
  for (const background of [
    sky,
    await sharp(await lightingSample(110, 28))
      .flip()
      .png()
      .toBuffer(),
  ]) {
    const clear = await reviewGlare(row, row, background);
    assert.equal(clear.score, row.score);
    assert.deepEqual(JSON.parse(clear.facts).issues, []);
  }
  assert.equal(await reviewGlare({ ...row, manual_private: 1 }, row, null), row);
});

test('severe haze reduces lighting only with confirmed exposure, lifted blacks and broad clipping', async () => {
  const facts = {
    scores: { lighting: 5, sharpness: 6, composition: 7, moment: 6 },
    selection: { purpose: 'memory' },
    issues: ['exposure'],
    observedIssues: ['exposure'],
  };
  const row = {
    kind: 'photo',
    category: 'portraits',
    private: 0,
    score: 6,
    suggested: 0,
    facts: JSON.stringify(facts),
  };
  const haze = await lightingSample(90, 45);
  const result = await reviewGlare(row, row, haze);
  const revised = JSON.parse(result.facts);
  assert.equal(revised.scores.lighting, 3);
  assert.deepEqual(revised.issues, ['exposure']);
  assert.equal(revised.glareCheck.originalLighting, 5);
  assert.ok(result.score <= 5.5);
  assert.equal(result.suggested, 0);
  assert.equal(await reviewGlare(row, result, null), result);
  for (const [floor, width] of [
    [15, 45],
    [90, 15],
    [185, 45],
  ])
    assert.equal((await reviewGlare(row, row, await lightingSample(floor, width))).score, 6);
  const clear = { ...row, facts: JSON.stringify({ ...facts, issues: [], observedIssues: [] }) };
  assert.equal(await reviewGlare(clear, clear, haze), clear);
});

test('a small outdoor subject requires both deep shadow and visual confirmation, including on replay', async () => {
  const pixels = Buffer.alloc(400, 160);
  pixels[20 * 5 + 7] = 45;
  for (let y = 6; y < 10; y++) pixels[20 * y + 7] = 20;
  const image = () =>
    sharp(pixels, { raw: { width: 20, height: 20, channels: 1 } })
      .png()
      .toBuffer();
  const facts = {
    scores: { lighting: 7, composition: 7, sharpness: 8, moment: 6 },
    selection: { purpose: 'memory' },
    pose: 'clear',
    issues: [],
    extraTopics: ['portraits'],
    backlightCheck: { answer: 'not_candidate' },
  };
  const row = {
    kind: 'photo',
    category: 'outdoors',
    private: 0,
    label: 'Человек стоит у водопада',
    score: 7.1,
    suggested: 0,
    facts: JSON.stringify(facts),
  };
  for (const answer of ['backlit', 'balanced']) {
    const result = await reviewBacklight(row, row, await image(), (key) => {
      assert.equal(key, 'backlight');
      return answer;
    });
    assert.equal(result.suggested, 0);
    assert.deepEqual(JSON.parse(result.facts).issues, answer === 'backlit' ? ['exposure'] : []);
    assert.equal(await reviewBacklight(row, result, null, assert.fail), result);
  }
  const clearFace = await reviewBacklight(row, row, await image(), assert.fail, () => ({
    x: 0.4,
    y: 0.16,
    w: 0.1,
    h: 0.1,
  }));
  assert.equal(clearFace.score, row.score);
  for (let y = 6; y < 10; y++) pixels[20 * y + 7] = 34;
  const normal = await reviewBacklight(row, row, await image(), assert.fail);
  assert.equal(normal.score, row.score);
  assert.equal(await reviewBacklight(row, normal, null, assert.fail), normal);
});

test('a small standing subject needs local contrast and a verified bright window', async () => {
  async function sample(head, torso, right) {
    const pixels = Buffer.alloc(400, 190);
    for (let y = 0; y < 20; y++) pixels.fill(right, y * 20 + 11, y * 20 + 20);
    for (let y = 7; y < 9; y++) pixels.fill(head, y * 20 + 9, y * 20 + 11);
    for (let y = 9; y < 14; y++) pixels.fill(torso, y * 20 + 6, y * 20 + 14);
    return sharp(pixels, { raw: { width: 20, height: 20, channels: 1 } })
      .png()
      .toBuffer();
  }
  const dim = await sample(80, 60, 185);
  assert.ok(await possibleWindowPortrait(dim));
  for (const image of [
    await sample(145, 60, 185),
    await sample(80, 155, 185),
    await sample(80, 60, 125),
  ])
    assert.equal(await possibleWindowPortrait(image), false);
  const facts = {
    scores: { lighting: 7, sharpness: 8, composition: 7, moment: 7 },
    pose: 'clear',
    extraTopics: ['portraits'],
    selection: { purpose: 'memory' },
    issues: [],
  };
  const input = {
    kind: 'photo',
    private: 0,
    category: 'travel',
    label: 'Мужчина стоит у перил',
    score: 7.5,
    suggested: 0,
    facts: JSON.stringify(facts),
  };
  for (const answer of ['glass', 'outdoor', 'other', 'wall']) {
    const result = await reviewBacklight(input, input, dim, (topic) => {
      assert.equal(topic, 'windowBackground');
      return answer;
    });
    assert.deepEqual(JSON.parse(result.facts).issues, answer === 'glass' ? ['exposure'] : []);
    assert.equal(result.suggested, 0);
    assert.equal(await reviewBacklight(input, result, dim, assert.fail), result);
  }
  for (const variant of [
    { manual_private: 1 },
    { label: 'Мужчина сидит у окна' },
    { kind: 'video' },
  ]) {
    const row = { ...input, ...variant };
    assert.equal(await reviewBacklight(row, row, null, assert.fail), row);
  }
});

test('bright windows only shortlist dim people for visual verification', async () => {
  const window = await lightingSample(42, 32);
  assert.equal(await possibleBacklight(window), true);
  for (const [shadows, highlight] of [
    [42, 0],
    [42, 12],
    [133, 32],
    [42, 80],
  ])
    assert.equal(await possibleBacklight(await lightingSample(shadows, highlight)), false);
  const row = {
    kind: 'photo',
    private: 0,
    label: 'Ребёнок на ковре',
    category: 'everyday',
    suggested: 0,
    score: 7,
    facts: JSON.stringify({
      scores: { lighting: 6, sharpness: 7, composition: 7, moment: 8 },
      selection: { purpose: 'memory' },
      issues: [],
      observedIssues: [],
    }),
  };
  for (const extra of [
    { manual_private: 1 },
    { category: 'screens' },
    { kind: 'video' },
    { label: 'Тёмная комната' },
  ]) {
    const skip = { ...row, ...extra };
    assert.equal(await reviewBacklight(skip, skip, null, assert.fail), skip);
  }
  const balanced = await reviewBacklight(row, row, window, async () => 'balanced');
  assert.deepEqual(JSON.parse(balanced.facts).issues, []);
  assert.equal(await reviewBacklight(balanced, balanced, null, assert.fail), balanced);
  const normal = await reviewBacklight(row, row, await lightingSample(105, 32), assert.fail);
  assert.equal(normal.score, 7);
  const result = await reviewBacklight(row, row, window, async () => 'backlit');
  const facts = JSON.parse(result.facts);
  assert.deepEqual(facts.issues, ['exposure']);
  assert.deepEqual(facts.observedIssues, []);
  assert.equal(facts.backlightCheck.originalLighting, 6);
  assert.equal(facts.scores.lighting, 5);
  assert.equal(result.suggested, 0);
  assert.ok(result.score < 7);
  assert.equal(await reviewBacklight(result, result, null, assert.fail), result);
});

test('backlighting can coexist with blur without undoing the existing review', async () => {
  const row = {
    kind: 'photo',
    private: 0,
    label: 'Малыш у окна',
    category: 'everyday',
    suggested: 1,
    score: 4.5,
    facts: JSON.stringify({
      scores: { lighting: 5, sharpness: 3, composition: 7, moment: 8 },
      selection: { purpose: 'memory' },
      portrait: { source: 'model' },
      issues: ['blur'],
    }),
  };
  const result = await reviewBacklight(
    row,
    row,
    await lightingSample(42, 32),
    async () => 'backlit',
  );
  assert.deepEqual(JSON.parse(result.facts).issues, ['blur', 'exposure']);
  assert.equal(result.suggested, 1);
  assert.equal(result.score, 4.5);
});

test('lighting replay flags a washed-out portrait once and preserves the original observation and decisions', async (t) => {
  const db = makeDatabase(t);
  db.exec(`INSERT INTO settings(key,value) VALUES('catalogRules','8') ON CONFLICT(key) DO UPDATE SET value='8';
    INSERT INTO photos(source_id,path,name,kind,size,modified,category,private,media_state,analysis_state,score,suggested,decision,personal,label,topics,facts)
    SELECT 1,key,key,'photo',1,1,'outdoors',key,'ready','ready',7,0,'keep','keep','Портрет в лесу','["outdoors","portraits","animals"]',
      '{"scores":{"sharpness":7,"lighting":6,"composition":7,"moment":8},"issues":[],"observedIssues":[],"extraTopics":["portraits"],"selection":{"purpose":"memory","original":{"score":7}}}' FROM json_each('[1,2]')`);
  upgradeObservations(db);
  const queued = db.prepare("SELECT * FROM photos WHERE analysis_state='retry'").all();
  assert.deepEqual(
    queued.map((p) => p.id),
    [1],
  );
  const [row] = queued;
  const reviewed = await refineTopics(row, assert.fail);
  const result = await reviewGlare(row, reviewed, await lightingSample(85, 17));
  assert.equal(commitTopicReview(db, row, result), 1);
  const current = db.prepare('SELECT * FROM photos WHERE id=1').get();
  const facts = JSON.parse(current.facts);
  assert.equal(current.score, 6.8);
  assert.deepEqual(JSON.parse(current.topics), ['outdoors', 'portraits', 'animals']);
  assert.deepEqual(facts.extraTopics, ['portraits']);
  assert.equal(current.suggested, 0);
  assert.equal(current.decision, 'keep');
  assert.equal(current.personal, 'keep');
  assert.equal(facts.scores.lighting, 5);
  assert.equal(facts.glareCheck.originalLighting, 6);
  assert.deepEqual(facts.observedIssues, []);
  assert.deepEqual(facts.issues, ['exposure']);
  assert.equal(await reviewGlare(current, current, null), current);
});

test('moderate motion on a standalone memory stays visible and a new series restores the cap', (t) => {
  const db = makeDatabase(t);
  const raw = {
    caption: 'Девочка едет на велосипеде по ночной дороге',
    category: 'outdoors',
    extraTopics: [],
    portrait: 'not_posed',
    scores: { sharpness: 6, lighting: 7, composition: 6, moment: 8 },
    issues: ['blur'],
    privacy: 'public',
    event: '',
  };
  const shot = (changes = {}) => {
    const row = { kind: 'photo', visible: 0, ...modelResult({ ...raw, ...changes }, 'photo') };
    const selection = { purpose: 'memory', setting: 'other', attire: 'ordinary' };
    return { ...row, ...applySelection(row, selection, 'local') };
  };
  const p = { id: 1, ...shot() };
  const capped = structuredClone(p);
  const update = (series = []) => checkSeriesFocus(db, series, [p]);
  update();
  assert.equal(p.suggested, 0);
  assert.equal(p.score, 6.8);
  assert.deepEqual(JSON.parse(p.facts).issues, ['blur']);
  const saved = structuredClone(p);
  update();
  assert.deepEqual(p, saved);
  update([[p, { id: 2 }]]);
  assert.deepEqual(p, capped);
  update();
  assert.deepEqual(p, saved);
  for (const row of [
    { ...shot(), truncated: 1 },
    { ...shot(), visible: 1 },
    shot({ portrait: 'smear' }),
    shot({ scores: { ...raw.scores, sharpness: 4 } }),
    shot({ caption: 'Тёмная улица' }),
    shot({ issues: ['blur', 'exposure'] }),
  ]) {
    checkSeriesFocus(db, [], [row]);
    assert.equal(row.suggested, 1);
  }
});

test('a soft face measurement alone needs another frame before penalizing a memory', (t) => {
  const db = makeDatabase(t);
  db.exec(`INSERT INTO people(id) VALUES (1);
    INSERT INTO photos(id,source_id,path,name,kind,size,modified,category,private,media_state,
      score,suggested,decision,facts) VALUES(1,1,'a','a','photo',1,1,'portraits',0,'ready',
      7.5,0,'keep','{"scores":{"sharpness":7},"issues":[],"selection":{"purpose":"memory"}}');
    INSERT INTO faces(photo,person,w,h,y,eye_detail,acutance,vector)
      VALUES(1,1,0.3,0.4,0.5,40,0.3,X'00')`);
  const read = () => db.prepare('SELECT *,0 AS visible FROM photos').get();
  const original = read();
  checkSeriesFocus(db, [[original, { id: 2 }]], [read()])();
  assert.equal(read().suggested, 1);
  assert.equal(JSON.parse(read().facts).portrait.source, 'focus');
  checkSeriesFocus(db, [], [read()])();
  assert.deepEqual(read(), original);
});

test('poor composition needs a single displaced face and independent framing evidence', (t) => {
  const db = makeDatabase(t);
  db.exec(`INSERT INTO people(id) VALUES (1),(2);
    INSERT INTO photos(source_id,path,name,kind,size,modified,category,private,media_state,score,suggested,decision)
    SELECT 1,value,value,'photo',1,1,'portraits',0,'ready',6.5,0,'keep'
    FROM json_each('[1,2,3,4,5,6,7]');
    INSERT INTO faces(photo,person,w,h,y,eye_detail,vector)
    SELECT id,1,0.4,0.42,0.78,120,X'00' FROM photos;
    UPDATE faces SET y=0.5,h=0.98 WHERE photo=2;
    UPDATE faces SET y=0.6 WHERE photo=3;
    INSERT INTO faces(photo,person,w,h,y,eye_detail,vector)
    VALUES(4,2,0.3,0.3,0.6,120,X'00');
    UPDATE photos SET category='documents' WHERE id=7;
    UPDATE photos SET facts=json_object('scores',json_object('composition',CASE WHEN id=5 THEN 8 ELSE 5 END,'sharpness',8),
       'issues',json(CASE WHEN id=6 THEN '[]' ELSE '["framing"]' END))`);
  const read = () => db.prepare('SELECT * FROM photos ORDER BY id').all();
  const original = read();
  const run = () => checkSeriesFocus(db, [], read())();
  run();
  const adjusted = read();
  assert.deepEqual(adjusted.slice(1), original.slice(1));
  assert.equal(adjusted[0].suggested, 1);
  assert.equal(adjusted[0].decision, 'keep');
  assert.equal(adjusted[0].score, 4.5);
  assert.equal(JSON.parse(adjusted[0].facts).scores.composition, 3);
  run();
  assert.deepEqual(read(), adjusted);
  db.exec('UPDATE faces SET eye_detail=25,acutance=0.2 WHERE photo=1');
  run();
  assert.equal(JSON.parse(read()[0].facts).portrait.source, 'focus');
  db.exec('DELETE FROM faces WHERE photo=1');
  run();
  assert.deepEqual(read(), original);
});

test('rule replay restores useful records, preserves human decisions and retries ambiguous framing once', (t) => {
  const db = makeDatabase(t);
  const facts = {
    privacy: 'public',
    pose: 'not_posed',
    issues: ['framing'],
    selection: {
      purpose: 'inspection',
      attire: 'ordinary',
      setting: 'other',
      model: 'local',
      original: { score: 7, privacy: 'public', suggested: 0 },
    },
  };
  const insert =
    db.prepare(`INSERT INTO photos(source_id,path,name,kind,size,modified,private,media_state,analysis_state,category,label,
    manual_private,manual_category,decision,score,suggested,facts) VALUES (1,?,'image','photo',1,1,0,'ready','ready',?,?,1,'tech','keep',3.5,1,?)`);
  insert.run('a', 'tech', 'Квитанция с суммой платежа', JSON.stringify(facts));
  facts.selection.purpose = 'memory';
  insert.run('b', 'everyday', 'Кадр с обрезанным краем', JSON.stringify(facts));
  assert.ok(!needsFramingCheck('video', 'everyday', facts, 'memory'));
  upgradeObservations(db);
  const read = () => db.prepare('SELECT * FROM photos ORDER BY id').all();
  const [record, crop] = read();
  assert.equal(record.category, 'documents');
  assert.equal(record.score, 7);
  assert.equal(record.suggested, 0);
  assert.equal(record.manual_private, 1);
  assert.equal(record.manual_category, 'tech');
  assert.equal(record.decision, 'keep');
  assert.equal(crop.analysis_state, 'retry');
  db.exec("UPDATE photos SET analysis_state='ready'");
  upgradeObservations(db);
  assert.equal(read()[1].analysis_state, 'ready');
});

const example = {
  id: 'Q01',
  kind: 'photo',
  split: 'regression',
  digest: '1'.repeat(64),
  expect: { min: 6, topics: ['animals'], private: false, review: false },
};
test('quality checks compare independent assertions by digest and never reward corrections or missing cases', (t) => {
  const db = makeDatabase(t);
  const cases = validateReference({ version: 1, cases: [example] });
  assert.throws(() => validateReference({ version: 1, cases: [example, example] }));
  assert.throws(() =>
    validateReference({ version: 1, cases: [{ ...example, expect: { unexpected: true } }] }),
  );
  db.prepare(
    `INSERT INTO photos(source_id,path,name,kind,size,modified,private,manual_private,media_state,analysis_state,
      category,manual_category,score,facts,digest) VALUES (1,'a','b','photo',1,1,0,1,'ready','ready','animals','tech',4,'{"issues":[]}',?)`,
  ).run(example.digest);
  const run = () => evaluate(cases, predictions(db, cases));
  const before = run();
  assert.deepEqual(before.failed, ['Q01/min']);
  db.exec('UPDATE photos SET score=8,private=1');
  assert.deepEqual(compare(run(), before), { fixed: ['Q01/min'], regressions: ['Q01/private'] });
  db.exec("UPDATE photos SET analysis_state='pending'");
  assert.deepEqual(run().missing, ['Q01']);
  assert.deepEqual(compare(run(), before).fixed, []);
});
