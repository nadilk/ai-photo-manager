import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase, setSetting } from '../server/db.js';
import { rebuildGroups } from '../server/groups.js';
import { eyeOpening, narrowerEyes } from '../server/series-eyes.js';
import { upgradeObservations } from '../server/upgrade-observations.js';

test('eye spacing is scale independent and rejects profiles and unreliable detections', () => {
  const points = new Float32Array(478 * 3);
  for (const i of [133, 263]) points[3 * i] = 40;
  for (const i of [144, 145, 153, 380, 374, 373]) points[3 * i + 1] = 12;
  assert.equal(eyeOpening(points, 12), 0.3);
  assert.equal(eyeOpening(points.map((v) => v / 2), 12), 0.3);
  assert.equal(eyeOpening(points, 0), 0);
  points[3 * 263] = 16;
  assert.equal(eyeOpening(points, 12), 0);
});

test('a possible blink requires consistent sharp peers and a simultaneous loss of detail', () => {
  const clear = new Set([1, 2, 3]);
  const faces = [...clear].map((id) => ({
    id, person: 1, taken_ms: id * 1000, w: 0.2, eye_opening: 0.31, eye_detail: 180,
  }));
  const candidate = { ...faces[0], id: 4, eye_opening: 0.22, eye_detail: 80 };
  const check = (patch) => narrowerEyes([...faces, { ...candidate, ...patch }], clear).has(4);
  assert.ok(check({}));
  for (const patch of [
    { eye_opening: 0.31 }, { eye_detail: 155 }, { eye_opening: 0 }, { person: 2 },
    { taken_ms: 60000 }, { w: 0.1 },
  ]) assert.equal(check(patch), false);
  faces[0].eye_opening = 0.15;
  faces[1].eye_opening = 0.47;
  assert.equal(check({}), false);
});

test('series blink is reversible, preserves manual choices and never adds a second penalty', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO sources(path) VALUES('lib');
    INSERT INTO people(id) VALUES(1);
    INSERT INTO photos(id,source_id,path,name,kind,size,modified,private,media_state,analysis_state,
      category,topics,score,signature,width,height,taken_ms)
    SELECT value,1,value,value,'photo',1,1,0,'ready','ready','portraits','["portraits"]',
      8,'123456789abcdef0',1280,720,value*2000 FROM json_each('[1,2,3,4]');
    INSERT INTO faces(photo,person,w,h,eye_detail,eye_opening,vector)
      SELECT id,1,0.2,0.3,180,0.32,X'00' FROM photos;
    UPDATE faces SET eye_detail=86,eye_opening=0.22 WHERE photo=4;
    UPDATE photos SET label='Селфи',score=4.5,suggested=1,decision='keep',
      facts='{"selection":{"purpose":"memory"},"portrait":{"source":"model","originalScores":{"moment":6}},"issues":["blur"]}'
      WHERE id=4`);
  const check = (issues) => {
    rebuildGroups(db);
    const row = db.prepare('SELECT facts,score,suggested,decision FROM photos WHERE id=4').get();
    assert.deepEqual(JSON.parse(row.facts).issues, issues);
    assert.equal(row.score, 4.5);
    assert.equal(row.suggested, 1);
    assert.equal(row.decision, 'keep');
  };
  check(['blur', 'eyes']);
  check(['blur', 'eyes']);
  db.exec('UPDATE photos SET manual_private=1 WHERE id=2');
  check(['blur']);
  db.exec("UPDATE photos SET manual_private=NULL WHERE id=2;UPDATE photos SET label='Смеются' WHERE id=4");
  check(['blur']);
});

test('the probe migration retries only generic stream errors and only once', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '31');
  db.exec(`INSERT INTO sources(path) VALUES('lib');
    INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,media_error)
    VALUES(1,'a','a','video',10,1,'error','В файле не найден видеопоток.'),
          (1,'b','b','video',10,1,'error','Файл недоступен.')`);
  upgradeObservations(db);
  const states = () => db.prepare('SELECT media_state FROM photos ORDER BY id').all().map((r) => r.media_state);
  assert.deepEqual(states(), ['pending', 'error']);
  db.exec("UPDATE photos SET media_state='error',media_error='В файле не найден видеопоток.'");
  upgradeObservations(db);
  assert.deepEqual(states(), ['error', 'error']);
});
