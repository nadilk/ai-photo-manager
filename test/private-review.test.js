import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase, setSetting } from '../server/db.js';
import { libraryStatus, listPhotos } from '../server/catalog.js';
import { applySelection } from '../server/selection.js';
import { upgradeObservations } from '../server/upgrade-observations.js';

const crop = { attire: 'underwear', setting: 'other', purpose: 'fragment' };
const facts = { privacy: 'private', issues: ['framing'], scores: { sharpness: 7, lighting: 6 } };
const base = { kind: 'photo', score: 6.1, suggested: 0, facts: JSON.stringify(facts) };

test('intentional private details retain their score and the original observation', () => {
  for (const kind of ['photo', 'video']) {
    for (const purpose of ['fragment', 'inspection']) {
      const result = applySelection({ ...base, kind }, { ...crop, purpose }, 'test', 'dressed');
      const saved = JSON.parse(result.facts).selection;
      assert.equal(saved.observedPurpose, purpose);
      assert.equal(saved.purpose, 'memory');
      assert.deepEqual([result.private, result.suggested, result.score], [1, 0, 6.1]);
    }
  }
  const publicShot = { ...base, facts: '{"privacy":"public"}' };
  const surface = { ...crop, attire: 'ordinary' };
  assert.equal(applySelection(publicShot, surface, 'test').suggested, 1);
  assert.equal(applySelection(publicShot, crop, 'test', 'underwear').suggested, 0);
  assert.equal(applySelection({ ...publicShot, manual_private: 1 }, surface, 'test').suggested, 0);
  assert.equal(applySelection(base, { ...crop, purpose: 'accidental' }, 'test').suggested, 1);
});

test('only corroborated accidental crops survive the private close-up exemption', () => {
  const row = { ...base, label: 'Плечо человека в куртке', facts: JSON.stringify({ ...facts, pose: 'not_posed' }) };
  const isolated = applySelection(row, crop, 'test', 'dressed');
  assert.deepEqual([isolated.private, isolated.suggested, isolated.score], [1, 1, 2.5]);
  assert.equal(applySelection(row, crop, 'test', 'underwear').suggested, 0);
  assert.equal(applySelection({ ...row, kind: 'video' }, crop, 'test', 'dressed').suggested, 0);
  assert.equal(applySelection({ ...row, label: 'Человек стоит в комнате' }, crop, 'test', 'dressed').suggested, 0);
  const event = { ...row, facts: JSON.stringify({ ...facts, pose: 'not_posed', event: 'Прогулка' }) };
  assert.equal(applySelection(event, crop, 'test', 'dressed').suggested, 0);
});

test('private review requires a matching severe defect before score caps', () => {
  for (const [issue, sharpness, lighting, expected] of [
    ['blur', 3, 5, 0], ['blur', 2, 5, 1], ['exposure', 1, 6, 0],
    ['exposure', 5, 2, 1], ['framing', 2, 2, 0],
  ]) {
    const raw = { ...facts, issues: [issue], portrait: { originalScores: { sharpness, lighting } } };
    const row = { ...base, suggested: 1, facts: JSON.stringify(raw) };
    assert.equal(applySelection(row, crop, 'test').suggested, expected);
  }
});

test('upgrade preserves private copies, damaged files, manual choices and public scores', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '35');
  db.exec("INSERT INTO sources(path) VALUES ('D:/')");
  const saved = JSON.stringify({
    ...facts, selection: { ...crop, observedPurpose: 'fragment', original: { score: 6.1, suggested: 0 } },
  });
  const add = db.prepare(`INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,
    analysis_state,private,score,suggested,facts)
    VALUES (1,?,'x.jpg','photo',1,1,'ready','ready',1,2.5,1,?)`);
  for (let i = 1; i <= 7; i++) add.run('D:/' + i, saved);
  db.exec(`UPDATE photos SET duplicate_of=1 WHERE id=2;
    UPDATE photos SET truncated=1 WHERE id=3;
    UPDATE photos SET decision='discard' WHERE id=4;
    UPDATE photos SET decision='keep' WHERE id=5;
    UPDATE photos SET manual_private=0 WHERE id=6;
    UPDATE photos SET private=0,manual_private=1 WHERE id=7;`);
  upgradeObservations(db);
  upgradeObservations(db);
  const ids = (scope) => listPhotos(db, { scope }, { selection: true }).items.map((p) => p.id);
  assert.deepEqual(ids('private-review'), [2, 3]);
  assert.deepEqual(ids('private-discarded'), [4]);
  assert.deepEqual(ids('review'), [6]);
  assert.equal(libraryStatus(db).privateReview, 2);
  assert.deepEqual(db.prepare('SELECT score FROM photos ORDER BY id').all().map((p) => p.score),
    [6.1, 6.1, 2.5, 6.1, 6.1, 2.5, 6.1]);
  assert.equal(db.prepare('SELECT decision FROM photos WHERE id=5').get().decision, 'keep');
});
