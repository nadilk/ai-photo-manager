import { ruleMedia } from '../shared/rule-media.js';
import { getSetting, review, visibility } from '../server/db.js';
import { coversClip } from '../server/video-quality.js';
import { originOutcome } from '../server/video-origin.js';
import { categories, defects } from '../shared/library.js';

const bool = (x) => typeof x === 'boolean';
const bound = (n) => Number.isFinite(n) && n >= 1 && n <= 10;
const keys = (table) => (xs) =>
  Array.isArray(xs) && xs.length > 0 && xs.every((x) => Object.hasOwn(table, x));
const rules = {
  private: bool,
  review: bool,
  queue: bool,
  origin: x => ['playback','accidental','other','insufficient'].includes(x),
  personal: (action) => ['default', 'keep', 'review'].includes(action),
  min: bound,
  max: bound,
  video: (x) => x === true,
  topics: keys(categories),
  exclude: keys(categories),
  issues: keys(defects),
  noIssues: keys(defects),
  below: (id) => typeof id === 'string',
};

// These are the only guaranteed consequences of a requested action in a
// version 1 reference. An annotation can explicitly override this inference.
function dependencies({ expect, dependsOnPersonal }) {
  if (dependsOnPersonal !== undefined) return dependsOnPersonal;
  const keys = [];
  if ((expect.personal === 'review' && expect.review === true) ||
      (expect.personal === 'keep' && expect.review === false)) keys.push('review');
  if (expect.personal === 'review' && expect.max >= 3.5) keys.push('max');
  return keys;
}

export function validateReference(ref) {
  if (ref?.version !== 1 || !Array.isArray(ref.cases) || !ref.cases.length)
    throw new Error('Expected a version 1 reference set.');
  const ids = new Set(),
    digests = new Set();
  for (const { id, digest, expect, kind, split, dependsOnPersonal } of ref.cases) {
    if (
      !/^Q\d+$/.test(id) ||
      ids.has(id) ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      digests.has(digest) ||
      !['photo', 'video'].includes(kind) ||
      !['holdout', 'regression'].includes(split) ||
      !expect ||
      !Object.keys(expect).length ||
      Object.entries(expect).some(([k, v]) => !Object.hasOwn(rules, k) || !rules[k](v)) ||
      (dependsOnPersonal !== undefined && (
        !expect.personal || !Array.isArray(dependsOnPersonal) ||
        new Set(dependsOnPersonal).size !== dependsOnPersonal.length ||
        dependsOnPersonal.some((k) => !['review', 'min', 'max', 'below'].includes(k) ||
          !Object.hasOwn(expect, k)))) ||
      expect.min > expect.max ||
      ((expect.video || expect.origin) && kind !== 'video') ||
      expect.topics?.some((t) => expect.exclude?.includes(t)) ||
      expect.issues?.some((t) => expect.noIssues?.includes(t))
    ) {
      throw new Error('Invalid or duplicate reference ' + id);
    }
    ids.add(id);
    digests.add(digest);
  }
  for (const {
    id,
    expect: { below },
  } of ref.cases) {
    if (below !== undefined && (!ids.has(below) || below === id))
      throw new Error('Invalid comparison for ' + id);
  }
  return ref.cases;
}

// Keep the rule text and all identifying metadata out of the report.
export function qualityContext(db) {
  const prompt = getSetting(db, 'personalPrompt', '');
  return {
    catalogRules: getSetting(db, 'catalogRules', null),
    utilityScore: !!db.prepare(
      "SELECT 1 FROM pragma_table_info('photos') WHERE name='utility_reason'",
    ).get(),
    reviewLearning: getSetting(db, 'reviewLearning', '1') === '1',
    ruleRevision: getSetting(db, 'ruleRevision', '0'),
    ruleSkipThrough: Number(getSetting(db, 'ruleSkipThrough', '0')),
    ruleMedia: ruleMedia(prompt),
    ruleMode: !prompt ? 'off' : getSetting(db, 'visualRule', '0') === '1' ? 'visual' : 'text',
  };
}

function personalGap(row, context) {
  if (row.personal != null) return;
  if (context.ruleMode === 'off') return 'ruleOff';
  if (row.id <= context.ruleSkipThrough || (context.ruleMedia && row.kind !== context.ruleMedia)) return 'outsideRuleScope';
  if (context.ruleMode === 'text' && !row.described) return 'noCaption';
  return 'rulePending';
}

// The representative stays stable for version 1 annotations. A digest may
// also have a separate copy in the public queue while its primary is kept.
export function predictions(db, cases, context = qualityContext(db)) {
  // One recommendation score for all bounds and comparisons. Album scores
  // also limit ordinary documents and screens, which is unrelated to review.
  const utility = context.utilityScore ? 'OR (utility_reason IS NOT NULL AND for_review=1)' : '';
  const find = db.prepare(`SELECT id,kind,analysis_state,media_state,analysis_model,label IS NOT NULL AS described,
    CASE WHEN personal='review' ${utility} THEN min(score,3.5) ELSE score END AS score,
    private,for_review AS suggested,personal,
    (SELECT result FROM video_origin WHERE photo=p.id) AS origin,
    (${visibility}=0 AND ${review}) AS queued,
    topics,category,duration,json_extract(facts,'$.sampleTimes') AS times,
    json_extract(facts,'$.issues') AS issues,json_extract(facts,'$.portrait.source') AS source
    FROM photos p WHERE digest=? AND kind=? AND present AND available
    ORDER BY analysis_state='ready' DESC,duplicate_of IS NULL DESC,id LIMIT 1`);
  const inQueue = db.prepare(`SELECT 1 FROM photos p WHERE digest=? AND kind=? AND present
    AND available AND ${visibility}=0 AND ${review} LIMIT 1`);
  const result = new Map();
  for (const { id, digest, kind } of cases) {
    const row = find.get(digest, kind);
    if (!row) continue;
    const membership = { queue: !!row.queued, anyQueued: !!row.queued || !!inQueue.get(digest, kind) };
    if (row.analysis_state !== 'ready' || row.media_state !== 'ready' || row.source === 'feedback') {
      result.set(id, {
        ...membership,
        unavailable: row.source === 'feedback' ? 'feedback' :
          [row.analysis_state, row.media_state].includes('error') ? 'analysisError' : 'analysisPending',
      });
      continue;
    }
    const outcome = originOutcome(row.origin, row.duration);
    result.set(id, {
      ...membership,
      originReady: outcome != null,
      origin: outcome,
      score: row.score,
      private: row.private == null ? null : !!row.private,
      review: !!row.suggested,
      personal: row.personal,
      personalGap: personalGap(row, context),
      topics: JSON.parse(row.topics) ?? (row.category ? [row.category] : null),
      issues: JSON.parse(row.issues),
      duration: row.duration,
      times: JSON.parse(row.times),
      model: row.analysis_model,
    });
  }
  return result;
}

function unavailableReason(row, scope) {
  if (!row) return 'fileUnavailable';
  if (scope === 'queue') return;
  if (row.unavailable) return row.unavailable;
  if ((scope === 'personal' || scope === 'dependent') && row.personal == null)
    return row.personalGap ?? 'ruleMissing';
}

export function evaluate(cases, rows) {
  const missing = [],
    checked = [],
    failed = [];
  const skipped = {};
  const scopes = Object.fromEntries(['technical', 'selection', 'personal', 'dependent', 'queue']
    .map((key) => [key, { checked: 0, failed: 0, skipped: 0 }]));
  for (const item of cases) {
    const { id, expect: e } = item;
    const row = rows.get(id);
    const dependent = dependencies(item);
    const check = (key, scope, available, test, reason = 'noObservation') => {
      const label = id + '/' + key;
      if (dependent.includes(key)) scope = 'dependent';
      const gap = unavailableReason(row, scope) ?? (available ? null : reason);
      if (gap) {
        (skipped[gap] ??= []).push(label);
        scopes[scope].skipped++;
        if (missing.at(-1) !== id) missing.push(id);
        return;
      }
      checked.push(label);
      scopes[scope].checked++;
      if (!test()) {
        failed.push(label);
        scopes[scope].failed++;
      }
    };
    for (const [k, scope] of [
      ['private', 'technical'], ['review', 'selection'], ['origin', 'technical'],
      ['queue', 'queue'], ['personal', 'personal'],
    ]) {
      if (e[k] !== undefined)
        check(k, scope, row?.[k] != null, () => row[k] === e[k],
          k === 'origin' ? 'originMissing' : 'noObservation');
    }
    const scored = Number.isFinite(row?.score);
    if (e.min !== undefined) check('min', 'selection', scored, () => row.score >= e.min);
    if (e.max !== undefined) check('max', 'selection', scored, () => row.score <= e.max);
    if (e.below) {
      const other = rows.get(e.below);
      check('below', 'selection', scored && Number.isFinite(other?.score),
        () => row.score < other.score, scored ? 'comparisonMissing' : 'noObservation');
    }
    for (const [rule, field, present] of [
      ['topics', 'topics', true],
      ['exclude', 'topics', false],
      ['issues', 'issues', true],
      ['noIssues', 'issues', false],
    ]) {
      for (const key of e[rule] ?? [])
        check(rule + '/' + key, 'technical', Array.isArray(row?.[field]),
          () => row[field].includes(key) === present);
    }
    if (e.video) check('video', 'technical', true,
      () => coversClip(row.duration, row.times, row.times, 2));
  }
  return { checked, failed, missing, skipped, scopes };
}

export function compare(report, base) {
  const common = new Set(report.checked).intersection(new Set(base.checked));
  const changed = (now, before) => {
    const previous = new Set(before);
    return now.filter((key) => common.has(key) && !previous.has(key));
  };
  return {
    regressions: changed(report.failed, base.failed),
    fixed: changed(base.failed, report.failed),
  };
}
