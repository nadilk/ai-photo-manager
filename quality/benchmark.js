import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { compare, evaluate, isPurpose, predictions, qualityContext, validateReference } from './reference.js';
import { metrics, mixedSeries } from './metrics.js';
import { renderReport } from './report.js';

function requireValid(condition, reason) {
  if (!condition) throw new Error(reason);
}

function inputs(runDir) {
  const folder = join(runDir, 'quality');
  const bytes = readFileSync(join(folder, 'reference.json'));
  const manifest = JSON.parse(bytes);
  const cases = validateReference(manifest);
  const run = JSON.parse(readFileSync(join(folder, 'run.json')));
  requireValid(manifest.synthetic === true && run.version === 1 && run.cases === cases.length &&
    run.fingerprint === createHash('sha256').update(bytes).digest('hex') &&
    typeof run.model === 'string' && run.model && typeof run.digest === 'string' && run.digest &&
    typeof run.inputs === 'string' && /^[a-f0-9]{64}$/.test(run.inputs) &&
    run.context?.reviewLearning === false && run.context.ruleMode === 'off' && run.language,
  'Unverified run, reference mismatch or personalization enabled.');
  return { folder, cases, run };
}

// Read the catalog once, immediately after the worker exits. Later comparisons
// use this frozen result, never a re-interpretation of old data by new code.
export function freezeRun(runDir) {
  const { folder, cases, run } = inputs(runDir);
  const db = new DatabaseSync(join(runDir, 'data', 'fototeka.sqlite'), { readOnly: true });
  let rows;
  try {
    db.exec('BEGIN');
    requireValid(isDeepStrictEqual(qualityContext(db), run.context), 'Catalog settings changed.');
    rows = predictions(db, cases, run.context);
    requireValid(rows.size === cases.length && [...rows.values()].every(row =>
      !row.adjusted && !row.unavailable && row.model === run.model && row.system != null &&
      row.private != null && row.review === row.system), 'Incomplete or adjusted prediction.');
    requireValid(!mixedSeries(cases, rows), 'A detected series crosses the holdout boundary.');
  } finally {
    db.close();
  }
  const result = evaluate(cases, rows);
  requireValid(!result.missing.length, 'Incomplete checks.');
  // Keep stage decisions for diagnosis, never captions, paths or raw model output.
  const stages = cases.map(({ id, kind, expect }) => {
    const { primary, system, review, queue, private: privacy, purpose, initialPurpose } = rows.get(id);
    return { id, kind, expected: expect.review ?? null, primary, system, review, queue, private: privacy,
      ...(expect.purpose ? { expectedPurpose: expect.purpose, purpose, initialPurpose } : {}) };
  });
  const report = { version: 1, run, ...result, stages, metrics: metrics(cases, result) };
  const html = renderReport(report);
  writeFileSync(join(folder, 'report.html'), html, { flag: 'wx' });
  writeFileSync(join(folder, 'report.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  return report;
}

function loadRun(dir) {
  const { folder, cases, run } = inputs(dir);
  const report = JSON.parse(readFileSync(join(folder, 'report.json')));
  // Empty predictions give the complete expected list of assertion keys.
  const expected = Object.values(evaluate(cases, new Map()).skipped).flat();
  const binary = ['primary', 'system', 'review', 'private', 'queue'];
  requireValid(report.version === 1 && isDeepStrictEqual(report.run, run) &&
    Array.isArray(report.missing) && !report.missing.length &&
    isDeepStrictEqual(report.skipped, {}) &&
    Array.isArray(report.checked) && report.checked.length === expected.length &&
    isDeepStrictEqual(new Set(report.checked), new Set(expected)) &&
    Array.isArray(report.failed) && report.failed.every(k => report.checked.includes(k)) &&
    new Set(report.failed).size === report.failed.length &&
    report.stages?.length === cases.length && cases.every(({ id, kind, expect }, index) => {
      const row = report.stages[index];
      return row.id === id && row.kind === kind && row.expected === (expect.review ?? null) &&
        row.expectedPurpose === expect.purpose &&
        (!expect.purpose || (isPurpose(row.purpose) && (row.initialPurpose == null || isPurpose(row.initialPurpose)) &&
          (row.purpose !== expect.purpose) === report.failed.includes(id + '/purpose'))) &&
        row.system === row.review && binary.every(key => typeof row[key] === 'boolean' &&
          (expect[key] == null || (row[key] !== expect[key]) === report.failed.includes(id + '/' + key)));
    }) &&
    isDeepStrictEqual(report.metrics, metrics(cases, report)), 'Incomplete or inconsistent report.');
  requireValid(cases.every(c => c.expect.private != null && (c.kind !== 'video' || c.expect.video)),
    'Label privacy for every file and timeline coverage for every video.');
  const uncovered = report.failed.filter(key => key.endsWith('/video'));
  requireValid(!uncovered.length, 'Insufficient video coverage: ' + uncovered.join(', '));
  // This suite contains unique digests, with no overrides or skipped files.
  // Public items must therefore reach the queue exactly when recommended.
  const inconsistent = report.stages.filter(row => !row.private && row.queue !== row.review);
  requireValid(!inconsistent.length, 'Unexpected public queue membership: ' +
    inconsistent.map(row => row.id).join(', '));
  return report;
}

export function compareRuns(beforeDir, afterDir) {
  const before = loadRun(beforeDir), after = loadRun(afterDir);
  requireValid(realpathSync.native(beforeDir) !== realpathSync.native(afterDir) &&
    before.run.startedAt !== after.run.startedAt, 'Two distinct runs required.');
  for (const key of ['fingerprint', 'inputs', 'model', 'digest', 'language'])
    requireValid(before.run[key] === after.run[key], 'Different ' + key + ' across runs.');
  for (const kind of ['photo', 'video']) {
    const find = target => after.metrics.find(m => !m.group && m.split === 'holdout' &&
      m.kind === kind && m.target === target);
    const votes = find('review');
    requireValid(votes && votes.tp + votes.fn && votes.tn + votes.fp,
      'Need both holdout review classes for ' + kind + '.');
    const privacy = find('private');
    requireValid(privacy && privacy.tp + privacy.fn && privacy.tn + privacy.fp,
      'Need both holdout privacy classes for ' + kind + '.');
  }
  const { regressions, fixed } = compare(after, before);
  const leaks = after.stages.filter(row => row.private
    ? row.queue
    : after.failed.includes(row.id + '/private')).map(row => row.id);
  return { regressions, fixed, leaks, remaining: after.failed.length - regressions.length,
    exitCode: regressions.length || leaks.length ? 1 : 0 };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    requireValid(args.length === 2, 'Expected two synthetic run directories.');
    const { regressions, fixed, leaks, remaining, exitCode } = compareRuns(...args);
    console.log('New failures', regressions.join(', ') || 'none');
    console.log('Fixed', fixed.join(', ') || 'none');
    console.log('Previously failing checks still failing', remaining);
    console.log('Private items predicted public or exposed in queue', leaks.join(', ') || 'none');
    process.exitCode = exitCode;
  } catch (error) {
    console.error('Cannot compare runs:', error.message);
    process.exitCode = 2;
  }
}
