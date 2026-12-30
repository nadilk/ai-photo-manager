import { dependencies } from './reference.js';

const ratio = (n, d) => d ? n / d : null;
export const percent = value => value == null ? '—' : (100 * value).toFixed(1) + '%';

// Reconstruct binary outcomes from the same checks used by evaluate().
// Each digest contributes at most once to each target. A missing check
// cannot be a true negative, and an unlabelled target is not a vote.
export function metrics(cases, report) {
  const checked = new Set(report.checked), failed = new Set(report.failed);
  const cells = new Map();
  for (const item of cases) {
    const { id, kind, split, expect } = item;
    for (const field of ['primary', 'system', 'review', 'private', 'queue']) {
      if (expect[field] === undefined) continue;
      const target = dependencies(item).includes(field) ? 'dependent' : field;
      for (const group of [null, ...(item.group ? [item.group] : [])]) {
        const key = [split, kind, target, group].join('/');
        if (!cells.has(key)) cells.set(key, { split, kind, target, group,
          tp: 0, tn: 0, fp: 0, fn: 0, skipped: 0, falsePositives: [], falseNegatives: [] });
        const cell = cells.get(key);
        const label = id + '/' + field;
        if (!checked.has(label)) cell.skipped++;
        else if (!failed.has(label)) cell[expect[field] ? 'tp' : 'tn']++;
        else if (expect[field]) { cell.fn++; cell.falseNegatives.push(id); }
        else { cell.fp++; cell.falsePositives.push(id); }
      }
    }
  }
  return [...cells.values()].map(cell => {
    const { tp, tn, fp, fn, skipped } = cell;
    const n = tp + tn + fp + fn;
    return { ...cell, n, coverage: ratio(n, n + skipped),
      precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
      falsePositiveRate: ratio(fp, fp + tn), f1: ratio(2 * tp, 2 * tp + fp + fn) };
  });
}

export function printMetrics(cells) {
  for (const c of cells.filter(c => !c.group)) {
    console.log(c.split, c.kind, c.target, '· scored', c.n, '/', c.n + c.skipped,
      '· TP', c.tp, 'TN', c.tn, 'FP', c.fp, 'FN', c.fn,
      '· precision', percent(c.precision), 'recall', percent(c.recall),
      'FPR', percent(c.falsePositiveRate), 'F1', percent(c.f1));
  }
}

// A burst may be detected only after the analysis. Check the actual
// membership in addition to the family assigned by the annotator.
export function mixedSeries(cases, rows) {
  const splits = new Map(), conflicts = new Set();
  for (const { id, split } of cases) {
    const series = rows.get(id)?.series;
    if (series == null) continue;
    if (splits.has(series) && splits.get(series) !== split) conflicts.add(series);
    splits.set(series, split);
  }
  return conflicts.size;
}
