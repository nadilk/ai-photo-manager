import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { validateReference, predictions, evaluate, compare } from './reference.js';

const home = process.env.LOCALAPPDATA ?? process.cwd();
const directory = process.env.PHOTO_QUALITY_DIR ?? path.join(home, 'AI Photo Manager', 'Quality');
const data = process.env.PHOTO_DATA_DIR ?? path.join(home, 'Programs', 'AI Photo Manager', 'data');
const reference = path.join(directory, 'reference.json');
if (!existsSync(reference)) {
  console.error('Нет локального файла эталонов. См. quality/README.md');
  process.exit(2);
}
const manifest = readFileSync(reference);
const fingerprint = createHash('sha256').update(manifest).digest('hex');
const baseline = path.join(directory, 'baseline-' + fingerprint.slice(0, 16) + '.json');
const cases = validateReference(JSON.parse(manifest));
const db = new DatabaseSync(path.join(data, 'fototeka.sqlite'), { readOnly: true });
let rows;
try {
  db.exec('PRAGMA busy_timeout=5000; BEGIN');
  rows = predictions(db, cases);
} finally {
  db.close();
}
const report = evaluate(cases, rows);
for (const split of ['regression', 'holdout']) {
  const subset = cases.filter((c) => c.split === split);
  if (!subset.length) continue;
  const { checked, failed, missing } = evaluate(subset, rows);
  const errors = new Set(failed.map((x) => x.split('/')[0]));
  console.log(
    split,
    '· выполнено проверок',
    checked.length - failed.length,
    'из',
    checked.length,
    '· полностью прошли',
    subset.length - errors.size - missing.length,
    'из',
    subset.length,
  );
}
if (report.missing.length) console.log('Нет готового ответа модели', report.missing.join(', '));
if (report.failed.length) console.log('Расхождения', report.failed.join(', '));
if (existsSync(baseline)) {
  const base = JSON.parse(readFileSync(baseline));
  if (base.fingerprint !== fingerprint)
    throw new Error('Набор эталонов изменился. Создайте отдельный исходный замер.');
  const changes = compare(report, base);
  console.log('Новые ошибки', changes.regressions.join(', ') || 'нет');
  console.log('Исправлено', changes.fixed.join(', ') || 'нет');
}
if (process.argv.includes('--baseline') && !report.missing.length) {
  // Never write predictions into reference.json or overwrite an earlier measurement.
  writeFileSync(
    baseline,
    JSON.stringify(
      {
        fingerprint,
        at: new Date().toISOString(),
        models: [...new Set([...rows.values()].map((r) => r.model))],
        ...report,
      },
      null,
      2,
    ),
    { flag: 'wx' },
  );
  console.log('Исходный замер записан.');
}
process.exitCode = report.missing.length ? 2 : report.failed.length ? 1 : 0;
if (existsSync(path.join(directory, 'navigation.json'))) await import('./navigation.js');
