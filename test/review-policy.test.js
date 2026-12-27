import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, setSetting } from '../server/db.js';
import { rebuildGroups } from '../server/groups.js';
import { listPhotos, libraryStatus } from '../server/catalog.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { reviewAssessment } from '../server/review-policy.js';
import { privateRevision } from '../server/review.js';
import { modelResult } from '../server/model.js';
import { applySelection } from '../server/selection.js';

function photo(label, purpose = 'inspection', issues = [], sharpness = 8) {
  const base = modelResult({
    caption: label, category: 'everyday', extraTopics: [], event: '', portrait: 'not_posed',
    privacy: 'public', issues, scores: { sharpness, lighting: 7, composition: 6, moment: 6 },
  }, 'photo');
  const p = { ...base, kind: 'photo' };
  return { ...p, ...applySelection(p, { purpose, attire: 'ordinary', setting: 'other' }, 'fixture') };
}

test('intent conflicts restore quality without losing raw observations or confirmations', () => {
  for (const label of ['Картина с изображением гор', 'A handcrafted sculpture']) {
    const p = photo(label);
    const r = reviewAssessment(p, p);
    assert.equal(r.suggested, 0);
    assert.ok(r.score > 6);
    const f = JSON.parse(r.facts);
    assert.equal(f.selection.observedPurpose, 'inspection');
    assert.equal(reviewAssessment(p, r), r);
    for (const change of [{ truncated: 1 }, { manual_private: 1 }])
      assert.equal(reviewAssessment({ ...p, ...change }, p), p);
  }
  for (const p of [photo('Broken sculpture'), photo('Control panel'), photo('Gift', 'inspection', ['blur'], 2)]) {
    assert.equal(reviewAssessment(p, p).suggested, 1);
  }
});

test('a contradictory blur warning survives as information, not a verdict', () => {
  const p = photo('Birthday cake', 'memory', ['blur'], 9);
  const revised = reviewAssessment(p, p);
  assert.equal(revised.suggested, 0);
  assert.deepEqual(JSON.parse(revised.facts).issues, ['blur']);
  assert.equal(JSON.parse(revised.facts).scores.sharpness, 9);
  const facts = JSON.parse(p.facts);
  const haze = { ...p, facts: JSON.stringify({ ...facts, stageCheck: { answer: 'haze' } }) };
  assert.equal(reviewAssessment(p, haze), haze);
  facts.portrait.source = 'focus';
  const measured = { ...p, facts: JSON.stringify(facts) };
  assert.equal(reviewAssessment(p, measured), measured);
});

test('insufficient video coverage cannot prove the whole clip is blurred', () => {
  const partial = { kind: 'video', private: 0, suggested: 1, duration: 12,
    facts: JSON.stringify({ selection: { purpose: 'memory', original: { score: 4, suggested: 0 } },
      issues: ['blur'], sampleTimes: [0, 1] }) };
  assert.equal(reviewAssessment(partial, partial).suggested, 0);
  assert.equal(reviewAssessment(partial, { ...partial, duration: 1 }).suggested, 1);
});

test('2.8.1 replay survives restart and preserves decisions, privacy, rules and one copy', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('local')");
  setSetting(db, 'catalogRules', '38');
  const insert = db.prepare(`INSERT INTO photos(source_id,path,name,size,modified,kind,private,
    category,media_state,analysis_state,taken_ms,label,facts,score,suggested,digest,utility_reason)
    VALUES(1,?,'file',10,1,'photo',0,'everyday','ready','ready',?,?,?,?,?,?,?)`);
  for (let i = 1; i <= 8; i++) {
    const p = i >= 7 ? photo('A wall', 'memory', ['blur'], 2) :
      i === 1 ? photo('Painting of a flower', 'memory') : photo('Painting of the sea');
    insert.run(String(i), i * 1000, p.label, p.facts, p.score, p.suggested,
      i >= 7 ? 'identical' : String(i), i === 1 ? 'objectSet' : null);
  }
  db.exec(`UPDATE photos SET decision='keep' WHERE id=2;
    UPDATE photos SET decision='discard' WHERE id=3;
    UPDATE photos SET favourite=1 WHERE id=4;
    UPDATE photos SET manual_private=1 WHERE id=5;
    UPDATE photos SET personal='review' WHERE id=6`);
  const hidden = privateRevision(photo('Painting of the sea'));
  db.prepare('UPDATE photos SET facts=?,score=?,suggested=? WHERE id=5').run(hidden.facts, hidden.score, hidden.suggested);
  const snapshot = () => db.prepare('SELECT id,edit_revision,decision,favourite,manual_private,personal FROM photos ORDER BY id').all();
  const before = snapshot();
  for (let pass=0; pass<2; pass++) {
    upgradeObservations(db);
    rebuildGroups(db);
    assert.deepEqual(snapshot(), before);
    const shown = privateRevision(db.prepare('SELECT * FROM photos WHERE id=5').get(), false);
    assert.equal(shown.suggested, 0);
    assert.ok(shown.score > 6);
    if (pass === 1) db.exec("UPDATE photos SET personal='review' WHERE id IN (7,8)");
    const queue = listPhotos(db, { scope: 'review' });
    assert.deepEqual(queue.items.map(x => x.id).sort(), [6,8]);
    assert.equal(libraryStatus(db).review, queue.count);
    assert.ok(db.prepare('SELECT album_score FROM photos WHERE id=1').get().album_score > 6);
  }
});
