import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { listPhotos } from '../server/catalog.js';
import { openDatabase, setSetting } from '../server/db.js';
import { compare, evaluate, predictions, qualityContext, validateReference } from '../quality/reference.js';

function sample(n, expect, extra = {}) {
  return { id: 'Q' + n, digest: n.toString(16).padStart(64, '0'), kind: 'photo',
    split: 'regression', expect, ...extra };
}

function fixture(t, file = ':memory:') {
  const db = openDatabase(file);
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('synthetic')");
  const insert = db.prepare(`INSERT INTO photos
    (source_id,path,name,size,modified,kind,analysis_state,media_state,analysis_model,private,
      category,label,digest,facts,score,duration,personal)
    VALUES(1,?,'synthetic',100,200,?,'ready','ready','fixture',0,'animals',
      'test caption',?,'{"issues":[],"sampleTimes":[0,9]}',8,10,?)`);
  return { db, add: (item, personal = null) => insert.run(item.id, item.kind, item.digest, personal) };
}

test('a missing rule result does not discard technical, independent or public queue checks', (t) => {
  const { db, add } = fixture(t);
  const item = sample(1, {
    personal: 'review', review: true, max: 3.5, min: 1, topics: ['animals'],
    private: true, noIssues: ['blur'], queue: false,
  });
  add(item);
  const run = () => evaluate([item], predictions(db, [item]));
  const before = run();
  assert.deepEqual(before.failed, ['Q1/private']);
  assert.deepEqual(before.missing, ['Q1']);
  assert.deepEqual(before.skipped.ruleOff, ['Q1/review', 'Q1/personal', 'Q1/max']);
  assert.deepEqual(before.scopes.technical, { checked: 3, failed: 1, skipped: 0 });
  assert.deepEqual(before.scopes.selection, { checked: 1, failed: 0, skipped: 0 });
  assert.equal(before.scopes.queue.checked, 1);
  setSetting(db, 'personalPrompt', 'test');
  setSetting(db, 'ruleSkipThrough', '1');
  assert.deepEqual(run().skipped.outsideRuleScope, before.skipped.ruleOff);
  setSetting(db, 'ruleSkipThrough', '0');
  assert.deepEqual(run().skipped.rulePending, before.skipped.ruleOff);
  db.exec('UPDATE photos SET label=NULL');
  assert.deepEqual(run().skipped.noCaption, before.skipped.ruleOff);
  setSetting(db, 'visualRule', '1');
  assert.deepEqual(run().skipped.rulePending, before.skipped.ruleOff);

  db.exec("UPDATE photos SET personal='default'");
  const miss = run();
  assert.deepEqual(miss.missing, []);
  assert.equal(miss.scopes.personal.failed, 1);
  assert.equal(miss.scopes.dependent.failed, 2);
  assert.deepEqual(compare(miss, before), { regressions: [], fixed: [] });
  db.exec("UPDATE photos SET personal='review',decision='keep'");
  const after = run();
  assert.deepEqual(after.failed, ['Q1/private']);
  assert.equal(after.scopes.dependent.checked, 2);
  assert.equal(after.scopes.queue.failed, 0);
  assert.deepEqual(compare(after, miss).fixed, ['Q1/review', 'Q1/personal', 'Q1/max']);
});

test('dependencies require a matching personal expectation or a valid explicit list', (t) => {
  const { db, add } = fixture(t);
  const cases = [
    sample(1, { review: true, max: 3.5 }),
    sample(2, { personal: 'review', review: false, max: 3 }),
    sample(3, { personal: 'keep', review: false, max: 7 }),
    sample(4, { personal: 'default', review: true, min: 7 }),
    sample(5, { personal: 'review', review: true, max: 3.5 }, { dependsOnPersonal: [] }),
    sample(6, { personal: 'review', below: 'Q1' }, { dependsOnPersonal: ['below'] }),
  ];
  const check = (cases) => validateReference({ version: 1, cases });
  for (const item of check(cases)) add(item);
  const result = evaluate(cases, predictions(db, cases));
  assert.deepEqual(result.skipped.ruleOff, [
    'Q2/personal', 'Q3/review', 'Q3/personal', 'Q4/personal', 'Q5/personal', 'Q6/personal', 'Q6/below',
  ]);
  assert.deepEqual(result.failed, ['Q1/review', 'Q1/max', 'Q2/max', 'Q3/max', 'Q4/review',
    'Q5/review', 'Q5/max']);
  for (const value of [['topics'], ['queue'], ['min'], ['review', 'review'], 'review', null])
    assert.throws(() => check([{ ...cases[1], dependsOnPersonal: value }]));
  assert.throws(() => check([{ ...cases[0], dependsOnPersonal: ['review'] }]));
});

test('recommendation bounds and comparisons follow active utility review, excluding album limits', (t) => {
  const { db, add } = fixture(t);
  const cases = [
    sample(1, { review: true, max: 3.5, below: 'Q2' }),
    sample(2, { review: false, min: 8 }),
    sample(3, { review: false, min: 8 }),
    sample(4, { review: false, min: 8, queue: false }),
  ];
  for (const item of cases) add(item);
  db.exec(`UPDATE photos SET category='screens' WHERE id=2;
    UPDATE photos SET utility_reason='inspection' WHERE id IN (1,3,4);
    UPDATE photos SET personal='keep' WHERE id=3;
    UPDATE photos SET decision='keep' WHERE id=4`);
  assert.equal(db.prepare('SELECT album_score FROM photos WHERE id=2').get().album_score, 6.5);
  const rows = predictions(db, cases);
  assert.deepEqual([...rows.values()].map((r) => r.score), [3.5, 8, 8, 8]);
  const result = evaluate(cases, rows);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.failed, []);
  assert.equal(result.scopes.selection.checked, 9);
  assert.equal(result.scopes.dependent.checked, 0);
  const oldContext = { ...qualityContext(db), utilityScore: false };
  assert.equal(predictions(db, cases, oldContext).get('Q1').score, 8);
});

test('an absent comparison or origin does not hide unrelated video checks', (t) => {
  const { db, add } = fixture(t);
  const clip = sample(1, { origin: 'other', video: true, below: 'Q2', issues: ['blur'] },
    { kind: 'video' });
  const cases = [clip, sample(2, { min: 6 })];
  add(clip);
  const run = () => evaluate(cases, predictions(db, cases));
  const before = run();
  assert.deepEqual(before.skipped, {
    originMissing: ['Q1/origin'], comparisonMissing: ['Q1/below'], fileUnavailable: ['Q2/min'],
  });
  assert.deepEqual(before.failed, ['Q1/issues/blur']);
  assert.ok(before.checked.includes('Q1/video'));
  add(cases[1]);
  db.exec(`UPDATE photos SET score=9 WHERE id=2;
    INSERT INTO video_origin(photo,result) VALUES(1,'{"version":1,"scene":"personal","times":[0,9]}')`);
  const after = run();
  assert.deepEqual(after.missing, []);
  assert.deepEqual(compare(after, before), { fixed: [], regressions: [] });
  db.exec("UPDATE photos SET analysis_state='error' WHERE id=2");
  assert.deepEqual(run().skipped.analysisError, ['Q2/min']);
});

test('queue distinguishes a protected primary from a queued copy of the same digest', (t) => {
  const { db, add } = fixture(t);
  const item = sample(1, { queue: false });
  add(item);
  add({ ...item, id: 'copy' });
  db.exec("UPDATE photos SET decision='keep' WHERE id=1; UPDATE photos SET duplicate_of=1 WHERE id=2");
  const find = () => predictions(db, [item]).get(item.id);
  assert.deepEqual(listPhotos(db, { scope: 'review' }).items.map((row) => row.id), [2]);
  assert.equal(find().queue, false);
  assert.equal(find().anyQueued, true);
  db.exec("UPDATE photos SET favourite=1 WHERE id=2; UPDATE photos SET analysis_state='pending' WHERE id=1");
  assert.equal(find().anyQueued, false);
  db.exec("UPDATE photos SET analysis_state='pending'");
  assert.deepEqual(evaluate([item], predictions(db, [item])).checked, ['Q1/queue']);
});

test('quality CLI reports incomplete coverage, changed context and disjoint case counts', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'apm-quality-scope-'));
  const data = join(root, 'catalog'), quality = join(root, 'quality');
  mkdirSync(data);
  mkdirSync(quality);
  const { db, add } = fixture(t, join(data, 'fototeka.sqlite'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const item = sample(1, { personal: 'review', review: true, max: 3.5, private: true });
  add(item);
  setSetting(db, 'personalPrompt', 'do not include this phrase');
  setSetting(db, 'ruleSkipThrough', '1');
  writeFileSync(join(quality, 'reference.json'), JSON.stringify({ version: 1, cases: [item] }));
  function run(status, args = [], directory = quality) {
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('../quality/run.js', import.meta.url)), ...args,
    ], { windowsHide: true, encoding: 'utf8',
      env: { ...process.env, PHOTO_DATA_DIR: data, PHOTO_QUALITY_DIR: directory } });
    assert.equal(result.status, status, result.stderr);
    return result.stdout + result.stderr;
  }
  const partial = run(2, ['--baseline']);
  assert.match(partial, /complete cases passed 0 of 0 · incomplete 1 of 1/);
  assert.match(partial, /Skipped outsideRuleScope · cases 1 · checks 3/);
  assert.match(partial, /Mismatches Q1\/private/);
  assert.deepEqual(readdirSync(quality), ['reference.json']);
  db.exec("UPDATE photos SET personal='review'");
  const output = run(1, ['--baseline']);
  const name = readdirSync(quality).find((file) => file.startsWith('baseline-'));
  const base = readFileSync(join(quality, name), 'utf8');
  assert.doesNotMatch(output + base, /do not include this phrase|test caption/);
  db.exec('UPDATE photos SET private=1');
  setSetting(db, 'ruleRevision', '2');
  const changed = run(0);
  assert.match(changed, /Different or unknown snapshot context · ruleRevision/);
  assert.match(changed, /Now matched Q1\/private/);
  assert.equal(readFileSync(join(quality, name), 'utf8'), base);
  const legacy = JSON.parse(base);
  delete legacy.context;
  delete legacy.skipped;
  delete legacy.scopes;
  const oldDirectory = join(root, 'legacy');
  mkdirSync(oldDirectory);
  writeFileSync(join(oldDirectory, 'reference.json'), readFileSync(join(quality, 'reference.json')));
  writeFileSync(join(oldDirectory, name), JSON.stringify(legacy));
  const old = run(0, [], oldDirectory);
  assert.match(old, /unknown baseline settings/);
  assert.match(old, /Now matched Q1\/private/);
});
