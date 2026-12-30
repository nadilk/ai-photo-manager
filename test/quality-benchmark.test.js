import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDatabase, setSetting } from '../server/db.js';
import { freezeRun, compareRuns } from '../quality/benchmark.js';
import { evaluate, predictions, qualityContext, validateReference } from '../quality/reference.js';
import { metrics, mixedSeries } from '../quality/metrics.js';
import { renderReport } from '../quality/report.js';

const item = (n, expect, extra = {}) => ({ id: 'Q' + n, digest: n.toString(16).padStart(64, '0'),
  kind: 'photo', split: 'holdout', expect, ...extra });

test('annotations exclude leakage, contradictions, malformed keys and repeated votes', () => {
  const valid = (...cases) => validateReference({ version: 1, cases });
  const a = item(1, { review: false, below: 'Q2' }, { group: 'same' });
  const b = item(2, { review: true });
  assert.equal(valid(a, b).length, 2);
  assert.throws(() => valid(a, { ...b, split: 'regression' }));
  assert.throws(() => valid(a, item(2, { below: 'Q1' })));
  assert.throws(() => valid({ ...a, expect: { private: false } },
    { ...b, split: 'regression', group: 'same' }));
  for (const bad of [item(1, { issues: ['blur', 'blur'] }), item(1, { topics: ['tech', 'tech'] }),
    item(1, { issues: ['blur'], noIssues: ['blur'] }), { ...b, id: ['Q2'] },
    { ...b, digest: [b.digest] }, { ...b, group: '../secret' }]) assert.throws(() => valid(bad));
});

test('metrics count each labelled target once and distinguish unknown, missed and dependent', () => {
  const cases = [true, true, false, false, true].map((review, i) => item(i, { review }, { group: 'scene' }));
  cases.push(item(5, { review: true, personal: 'review' }), item(6, { private: false }),
    item(7, { review: false }, { kind: 'video' }), item(8, { review: false }, { split: 'regression' }));
  const rows = new Map([true, false, true, false].map((review, i) => ['Q' + i, { review }]));
  rows.set('Q5', { review: true, personal: 'review' });
  rows.set('Q6', { private: false, review: true });
  rows.set('Q7', { review: false });
  const stats = metrics(cases, evaluate(cases, rows));
  const common = stats.find(r => !r.group && r.kind === 'photo' && r.split === 'holdout' && r.target === 'review');
  assert.deepEqual(common, { split: 'holdout', kind: 'photo', target: 'review', group: null,
    tp: 1, tn: 1, fp: 1, fn: 1, n: 4, skipped: 1, falsePositives: ['Q2'], falseNegatives: ['Q1'],
    coverage: 0.8, precision: 0.5, recall: 0.5, falsePositiveRate: 0.5, f1: 0.5 });
  assert.equal(stats.find(s => s.group === 'scene').fn, 1);
  assert.equal(stats.find(s => s.target === 'dependent').tp, 1);
  const clip = stats.find(s => s.kind === 'video');
  assert.deepEqual([clip.precision, clip.recall, clip.f1], [null, null, null]);
  assert.equal(stats.find(s => s.split === 'regression').coverage, 0);
});

test('an override, an incomplete burst and a missing video confirmation remain observable', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('test')");
  const cases = [
    item(1, { primary: false, system: true, review: false, queue: false, exclude: ['screens'] }),
    item(2, { queue: false }, { split: 'regression' }),
    item(3, { origin: 'other', video: true, system: false }, { kind: 'video' }),
  ];
  for (const c of cases) db.prepare(`INSERT INTO photos
    (source_id,path,name,size,modified,kind,digest,media_state,analysis_state,private,category,facts)
    VALUES(1,?,'x',1,1,?,?,'ready','ready',0,'tech',?)`).run(c.id, c.kind, c.digest,
    JSON.stringify({ selection: { purpose: 'memory' }, extraTopics: ['screens'] }));
  db.exec(`UPDATE photos SET series_id=9 WHERE id<3;
    UPDATE photos SET personal='keep',utility_reason='condition' WHERE id=1;
    UPDATE photos SET analysis_state='retry' WHERE id=2;
    UPDATE photos SET duration=10,facts='{"selection":{},"sampleTimes":[0,1]}' WHERE id=3;
    INSERT INTO video_origin(photo,result) VALUES (3,'{"version":1,"scene":"playback","times":[0,9]}')`);
  const rows = predictions(db, cases);
  assert.equal(rows.get('Q1').adjusted, true);
  assert.equal(mixedSeries(cases, rows), 1);
  const result = evaluate(cases, rows);
  assert.deepEqual(result.failed, ['Q1/exclude/screens', 'Q3/video']);
  assert.deepEqual(result.skipped.originMissing, ['Q3/origin']);
  assert.deepEqual(result.skipped.noObservation, ['Q3/system']);
});

const suite = ['photo', 'video'].flatMap((kind, i) => [false, true, false].map((review, j) =>
  item(3 * i + j, { review, private: j === 2, ...(kind === 'video' ? { video: true } : {}) },
    { kind, note: 'private note' })));

function makeRun(t, n, changes = {}, cases = suite, digest = '1'.repeat(64)) {
  const dir = mkdtempSync(join(tmpdir(), 'apm-score-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  const quality = join(dir, 'quality');
  mkdirSync(quality);
  mkdirSync(join(dir, 'data'));
  const ref = JSON.stringify({ version: 1, synthetic: true, cases });
  writeFileSync(join(quality, 'reference.json'), ref);
  const db = openDatabase(join(dir, 'data', 'fototeka.sqlite'));
  try {
    setSetting(db, 'reviewLearning', '0');
    db.exec("INSERT INTO sources(path) VALUES('test')");
    const insert = db.prepare(`INSERT INTO photos
      (source_id,path,name,size,modified,kind,media_state,analysis_state,label,analysis_model,
       private,digest,suggested,duration,facts)
      VALUES(1,?,'secret-name',1,1,?,'ready','ready','secret-label','fixture',?,?,?,10,
      ?)`);
    for (const c of cases) {
      const vote = { ...c.expect, ...changes[c.id] };
      insert.run(c.id, c.kind, Number(vote.private ?? false), c.digest, Number(vote.review),
        JSON.stringify({ selection: { purpose: changes[c.id]?.purpose ?? 'memory' }, sampleTimes: [0, 9] }));
    }
    const run = { version: 1, model: 'fixture', digest, inputs: '4'.repeat(64), language: 'ru', cases: cases.length,
      startedAt: new Date(n).toISOString(), finishedAt: new Date(n+1).toISOString(),
      fingerprint: createHash('sha256').update(ref).digest('hex'), context: qualityContext(db) };
    writeFileSync(join(quality, 'run.json'), JSON.stringify(run));
  } finally { db.close(); }
  freezeRun(dir);
  return dir;
}

test('a new error blocks even if two were fixed, repeated privacy leaks always block', t => {
  const base = makeRun(t, 1, { Q0: { review: true }, Q1: { review: false } });
  const shift = makeRun(t, 2, { Q3: { review: true } });
  assert.deepEqual(compareRuns(base, shift), { exitCode: 1, fixed: ['Q0/review', 'Q1/review'],
    regressions: ['Q3/review'], leaks: [], remaining: 0 });
  const clean = makeRun(t, 3);
  assert.equal(compareRuns(shift, clean).exitCode, 0);
  const issue = { Q5: { private: false } };
  const leak = compareRuns(makeRun(t, 4, issue), makeRun(t, 5, issue));
  assert.deepEqual(leak.leaks, ['Q5']);
  assert.equal(leak.exitCode, 1);
  assert.throws(() => freezeRun(clean), /EEXIST/);
  for (const file of ['report.json', 'report.html'])
    assert.doesNotMatch(readFileSync(join(clean, 'quality', file), 'utf8'), /secret-name|secret-label|private note/);
});

test('reject self-comparison, incompatible models, changed labels, partial results and one-class holdouts', t => {
  const first = makeRun(t, 1);
  assert.throws(() => compareRuns(first, first), /distinct/);
  assert.throws(() => compareRuns(first, makeRun(t, 2, {}, suite, '2'.repeat(64))), /digest/);
  const reduced = suite.slice(1);
  const other = makeRun(t, 3, {}, reduced);
  assert.throws(() => compareRuns(first, other), /fingerprint/);
  const photos = suite.slice(0, 3);
  assert.throws(() => compareRuns(makeRun(t, 4, {}, photos), makeRun(t, 5, {}, photos)), /video/);
  const file = join(first, 'quality', 'report.json');
  const report = JSON.parse(readFileSync(file));
  const html = renderReport({ ...report, run: { ...report.run, model: '<script>unsafe' } });
  assert.doesNotMatch(html, /<script>/);
  report.checked.pop();
  writeFileSync(file, JSON.stringify(report));
  assert.throws(() => compareRuns(first, other), /inconsistent/);
});

test('reject missing safety labels, inconsistent votes and changed worker inputs', t => {
  for (const key of ['video', 'private']) {
    const partial = structuredClone(suite);
    delete partial[3].expect[key];
    const dir = makeRun(t, 1, {}, partial);
    assert.throws(() => compareRuns(dir, dir), /Label privacy/);
  }
  const base = makeRun(t, 1), other = makeRun(t, 2);
  const path = join(other, 'quality', 'report.json');
  const report = JSON.parse(readFileSync(path));
  report.run.inputs = '3'.repeat(64);
  writeFileSync(join(other, 'quality', 'run.json'), JSON.stringify(report.run));
  writeFileSync(path, JSON.stringify(report));
  assert.throws(() => compareRuns(base, other), /Different inputs/);
  report.stages[0].private = !report.stages[0].private;
  writeFileSync(path, JSON.stringify(report));
  assert.throws(() => compareRuns(base, other), /inconsistent/);
});

test('private material appearing in the public queue always blocks the candidate', t => {
  const base = makeRun(t, 1), other = makeRun(t, 2);
  const path = join(other, 'quality', 'report.json');
  const report = JSON.parse(readFileSync(path));
  report.stages[2].queue = true;
  writeFileSync(path, JSON.stringify(report));
  assert.deepEqual(compareRuns(base, other), {
    leaks: ['Q2'], exitCode: 1, regressions: [], fixed: [], remaining: 0,
  });
});

test('cannot pass when the queue drops a public vote or both measurements miss video coverage', t => {
  const base = makeRun(t, 1), other = makeRun(t, 2);
  const path = join(other, 'quality', 'report.json');
  const report = JSON.parse(readFileSync(path));
  report.stages[1].queue = false;
  writeFileSync(path, JSON.stringify(report));
  assert.throws(() => compareRuns(base, other), /queue membership: Q1/);
  for (const dir of [base, other]) {
    const file = join(dir, 'quality', 'report.json');
    const snapshot = JSON.parse(readFileSync(file));
    snapshot.stages[1].queue = true;
    snapshot.failed.push('Q3/video');
    writeFileSync(file, JSON.stringify(snapshot));
  }
  assert.throws(() => compareRuns(base, other), /video coverage: Q3/);
});

test('purpose changes are checked even when the queue and privacy stay identical', t => {
  const cases = suite.map(c => ({ ...c, expect: { ...c.expect, purpose: 'memory' } }));
  assert.throws(() => validateReference({ version: 1, cases: [item(1, { purpose: 'unknown' })] }));
  const base = makeRun(t, 1, {}, cases);
  const changed = makeRun(t, 2, { Q0: { purpose: 'record' } }, cases);
  const diff = compareRuns(base, changed);
  assert.deepEqual(diff.regressions, ['Q0/purpose']);
  assert.equal(diff.exitCode, 1);
  const path = join(changed, 'quality', 'report.json');
  const report = JSON.parse(readFileSync(path));
  assert.equal(report.stages[0].purpose, 'record');
  assert.match(readFileSync(join(changed, 'quality', 'report.html'), 'utf8'), /Назначение кадра/);
  report.stages[0].purpose = 'memory';
  writeFileSync(path, JSON.stringify(report));
  assert.throws(() => compareRuns(base, changed), /inconsistent/);
});
