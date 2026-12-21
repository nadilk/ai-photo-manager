import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db.js';
import { applySelection, reviewDetail } from '../server/selection.js';
import { modelResult } from '../server/model.js';
import { checkSeriesFocus } from '../server/portrait-quality.js';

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

test('a detailed portrait can have an ordinary moment, fog and an inconclusive eye measurement', (t) => {
  const db = database(t);
  db.exec(`INSERT INTO photos(source_id,path,name,size,modified,kind,private)
      VALUES(1,'a','a',1,1,'photo',0);
    INSERT INTO people(name) VALUES(NULL);
    INSERT INTO faces(photo,person,x,y,w,h,quality,vector,eye_detail,acutance,eye_opening)
      VALUES(1,1,0.5,0.5,0.45,0.28,1,X'00',440,0.93,0)`);
  const p = { ...photo({ caption: 'Селфи на фоне тумана', category: 'portraits',
    scores: { sharpness: 7, lighting: 6, composition: 6, moment: 5 } }), id: 1 };
  checkSeriesFocus(db, [[p, { id: 2 }]], [p]);
  assert.equal(p.suggested, 0);
  assert.equal(JSON.parse(p.facts).scores.sharpness, 7);
  assert.equal(p.score, 6.1);
  db.exec('UPDATE faces SET eye_detail=40,acutance=0.3');
  checkSeriesFocus(db, [], [p]);
  assert.equal(p.suggested, 1);
  assert.equal(p.score, 4.5);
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
