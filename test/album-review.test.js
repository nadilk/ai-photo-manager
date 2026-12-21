import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db.js';
import { applySelection, reviewDetail } from '../server/selection.js';
import { modelResult } from '../server/model.js';
import { checkSeriesFocus, motionPreferences } from '../server/portrait-quality.js';
import { reviewBatch } from '../server/review.js';

function database(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('library')");
  return db;
}

function photo(changes = {}, purpose = 'memory') {
  const raw = {
    caption: 'Набережная в вечерних огнях', category: 'travel', extraTopics: [],
    portrait: 'not_posed', privacy: 'public', event: '', issues: ['blur'],
    scores: { sharpness: 6, lighting: 7, composition: 8, moment: 8 }, ...changes,
  };
  const base = { ...modelResult(raw, 'photo'), kind: 'photo', visible: 0, focus: 1200 };
  return { ...base, ...applySelection(base, { attire: 'ordinary', setting: 'other', purpose }, 'test') };
}

test('moderate motion in a clear scene stays a warning but strong defects survive', (t) => {
  const db = database(t);
  const p = photo();
  checkSeriesFocus(db, [], [p]);
  assert.equal(p.suggested, 0);
  assert.ok(p.score <= 7);
  assert.equal(JSON.parse(p.facts).scores.sharpness, 6);
  p.focus = 100;
  checkSeriesFocus(db, [], [p]);
  assert.equal(p.suggested, 1);
  for (const bad of [
    photo({ issues: ['blur', 'exposure'] }), photo({ portrait: 'smear' }),
    { ...photo(), truncated: 1 }, { ...photo(), visible: 1 },
    photo({ caption: 'Улица с машинами на светофоре' }),
  ]) {
    checkSeriesFocus(db, [], [bad]);
    assert.equal(bad.suggested, 1);
  }
});

test('a detail needs visual confirmation, without overriding blocked crops or technical shots', async () => {
  const p = photo({ caption: 'Ребёнок рисует цветок', category: 'everyday', issues: ['framing'] }, 'fragment');
  const good = await reviewDetail(p, p, (key) => {
    assert.equal(key, 'intentionalDetail');
    return 'activity';
  });
  assert.equal(good.suggested, 0);
  assert.equal(JSON.parse(good.facts).selection.observedPurpose, 'fragment');
  assert.equal(await reviewDetail(p, good, assert.fail), good);
  assert.equal((await reviewDetail(p, p, () => 'incidental')).suggested, 1);
  for (const changes of [{ private: 1 }, { truncated: 1 }, { label: 'Бирка с ценником' }]) {
    const row = { ...p, ...changes };
    assert.equal(await reviewDetail(row, row, assert.fail), row);
  }
  const face = photo({ caption: 'Близкий план лица', category: 'portraits', issues: [] });
  assert.equal((await reviewDetail(face, face, () => 'inspection')).score, 3.5);
  assert.equal((await reviewDetail(face, face, () => 'portrait')).suggested, 0);
});

test('leftovers need framing evidence, and album rank alone never suggests deletion', (t) => {
  const db = database(t);
  const food = { caption: 'Остатки еды в контейнере', category: 'food', issues: ['framing'],
    scores: { sharpness: 6, lighting: 6, composition: 4, moment: 5 } };
  assert.equal(photo(food).suggested, 1);
  assert.equal(photo({ ...food, caption: 'Семейный обед' }).suggested, 0);
  db.exec(`INSERT INTO photos(source_id,path,name,size,modified,kind,category,score,private)
    VALUES(1,'a','a',1,1,'photo','documents',8,0)`);
  const read = () => db.prepare('SELECT score,album_score,for_review FROM photos').get();
  assert.deepEqual(Object.values(read()), [8, 6.5, 0]);
  db.exec('UPDATE photos SET favourite=1');
  assert.equal(read().album_score, 8);
});

test('motion preference needs independent days and ignores bulk, pending, undone and private votes', async (t) => {
  const db = database(t);
  const p = photo();
  const insert = db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,category,
    private,media_state,taken,facts) VALUES(1,?,'a',1,1,'photo','travel',?,'ready',?,?)`);
  const choose = (ids, action = 'keep', access = 0) => reviewBatch(db, {
    action, items: ids.map((id) => ({ id, size: 1, modified: 1, decision: null })),
  }, access);
  for (let i = 1; i <= 13; i++)
    insert.run('p' + i, Number(i === 13), '2026-01-' + String(i === 9 ? 7 : i).padStart(2, '0'), p.facts);
  for (let i = 1; i <= 7; i++) await choose([i]);
  await choose([9]);
  await choose([10, 11]);
  await choose([12], 'discard');
  await choose([13], 'keep', 1);
  assert.equal(motionPreferences(db).size, 0);
  const result = await choose([8]);
  assert.equal(motionPreferences(db).get('travel'), 'lenient');
  const dusk = photo({ scores: { sharpness: 6, lighting: 5, composition: 7, moment: 7 } });
  checkSeriesFocus(db, [], [dusk]);
  assert.equal(dusk.suggested, 0);
  await reviewBatch(db, { action: 'undo', undoId: result.undo.id }, 0);
  assert.equal(motionPreferences(db).size, 0);
  checkSeriesFocus(db, [], [dusk]);
  assert.equal(dusk.suggested, 1);
  assert.equal(dusk.score, 4.5);
  db.exec("UPDATE photos SET present=0,decision=NULL,review_example='recycled' WHERE id<=8");
  assert.equal(motionPreferences(db).size, 0); // Conflicting decisions on the seventh day.
  db.exec("UPDATE photos SET manual_private=1 WHERE id=9");
  assert.equal(motionPreferences(db).get('travel'), 'strict');
  checkSeriesFocus(db, [], [p]);
  assert.equal(p.suggested, 1);
  db.exec('UPDATE photos SET present=1 WHERE id=1');
  assert.equal(motionPreferences(db).size, 0);
});
