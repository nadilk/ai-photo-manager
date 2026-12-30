import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { validateReference, predictions, evaluate, compare, qualityContext } from './reference.js';
import { metrics, mixedSeries, printMetrics } from './metrics.js';

const home = process.env.LOCALAPPDATA ?? process.cwd();
const directory = process.env.PHOTO_QUALITY_DIR ?? path.join(home, 'AI Photo Manager', 'Quality');
const data = process.env.PHOTO_DATA_DIR ?? path.join(home, 'Programs', 'AI Photo Manager', 'data');
const reference = path.join(directory, 'reference.json');
if (!existsSync(reference)) {
  console.error('Missing local reference file. See quality/README.md.');
  process.exit(2);
}
const manifest = readFileSync(reference);
const fingerprint = createHash('sha256').update(manifest).digest('hex');
const baseline = path.join(directory, 'baseline-' + fingerprint.slice(0, 16) + '.json');
const cases = validateReference(JSON.parse(manifest));
const db = new DatabaseSync(path.join(data, 'fototeka.sqlite'), { readOnly: true });
let rows, context;
try {
  db.exec('PRAGMA busy_timeout=5000; BEGIN');
  context = qualityContext(db);
  rows = predictions(db, cases, context);
} finally {
  db.close();
}
console.log('Snapshot · catalog rules', context.catalogRules ?? 'unknown',
  '· personal rule', context.ruleMode, '· revision', context.ruleRevision,
  '· scope', context.ruleSkipThrough ? 'limited' : 'all', '· learning', context.reviewLearning);
const videos = cases.filter(c => c.kind === 'video');
if (videos.length) console.log('Video origin results',
  videos.filter(c => rows.get(c.id)?.originReady).length, 'of', videos.length);
const report = evaluate(cases, rows);
const mixed = mixedSeries(cases, rows);
if (mixed) console.error('Series crossing splits', mixed);
const adjusted = [...rows.values()].filter(row => row.adjusted).length;
if (adjusted) console.warn('Cases with manual, personal or learned inputs', adjusted);
printMetrics(metrics(cases, report));
const models = [...new Set([...rows.values()].map((r) => r.model).filter(Boolean))].sort();
for (const split of ['regression', 'holdout']) {
  const subset = cases.filter((c) => c.split === split);
  if (!subset.length) continue;
  const { checked, failed, missing, scopes } = evaluate(subset, rows);
  const errors = new Set(failed.map((x) => x.split('/')[0]));
  const complete = subset.length - missing.length;
  const passed = subset.length - new Set([...errors, ...missing]).size;
  console.log(
    split,
    '· checks passed',
    checked.length - failed.length,
    'of',
    checked.length,
    '· complete cases passed',
    passed,
    'of',
    complete,
    '· incomplete',
    missing.length,
    'of',
    subset.length,
  );
  for (const [name, scope] of Object.entries(scopes)) {
    if (!scope.checked && !scope.skipped) continue;
    console.log(' ', name, '· passed', scope.checked - scope.failed, 'of', scope.checked,
      '· mismatches', scope.failed, '· skipped', scope.skipped);
  }
  const available = subset.map(({ id }) => rows.get(id)).filter(Boolean);
  console.log('  Public queue · representative', available.filter((r) => r.queue).length,
    '· any copy', available.filter((r) => r.anyQueued).length, 'of', available.length,
    'available reference digests');
}
for (const [reason, labels] of Object.entries(report.skipped)) {
  const ids = new Set(labels.map((label) => label.split('/')[0]));
  console.log('Skipped', reason, '· cases', ids.size, '· checks', labels.length, labels.join(', '));
}
if (report.failed.length) console.log('Mismatches', report.failed.join(', '));
if (existsSync(baseline)) {
  const base = JSON.parse(readFileSync(baseline));
  if (base.fingerprint !== fingerprint)
    throw new Error('The reference set changed. Create a separate baseline.');
  const changes = compare(report, base);
  const changed = base.context
    ? Object.keys(context).filter((key) => context[key] !== base.context[key])
    : ['unknown baseline settings'];
  if (JSON.stringify(models) !== JSON.stringify(base.models?.filter(Boolean).sort()))
    changed.push('models');
  if (changed.length)
    console.warn('Different or unknown snapshot context ·', changed.join(', '),
      '· differences cannot be attributed to the model alone.');
  const previous = new Set(base.checked);
  const common = report.checked.filter((key) => previous.has(key)).length;
  console.log('Comparable checks', common, '· baseline only', base.checked.length - common,
    '· current only', report.checked.length - common);
  console.log(changed.length ? 'Now mismatched' : 'Regressions', changes.regressions.join(', ') || 'none');
  console.log(changed.length ? 'Now matched' : 'Fixed', changes.fixed.join(', ') || 'none');
}
if (process.argv.includes('--baseline') && !mixed && !report.missing.length) {
  // Never write predictions into reference.json or overwrite an earlier measurement.
  writeFileSync(
    baseline,
    JSON.stringify(
      {
        fingerprint,
        at: new Date().toISOString(),
        models,
        context,
        ...report,
      },
      null,
      2,
    ),
    { flag: 'wx' },
  );
  console.log('Baseline saved.');
}
process.exitCode = mixed || report.missing.length ? 2 : report.failed.length ? 1 : 0;
if (existsSync(path.join(directory, 'navigation.json'))) await import('./navigation.js');
