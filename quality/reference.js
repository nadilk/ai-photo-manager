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

export function validateReference(ref) {
  if (ref?.version !== 1 || !Array.isArray(ref.cases) || !ref.cases.length)
    throw new Error('Expected a version 1 reference set.');
  const ids = new Set(),
    digests = new Set();
  for (const { id, digest, expect, kind, split } of ref.cases) {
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

// Compare predictions, never a user's corrections, captions or paths. A duplicate
// with a completed prediction can stand in for the same bytes after a rescan.
export function predictions(db, cases) {
  const find = db.prepare(`SELECT analysis_state,media_state,analysis_model,
    CASE WHEN personal='review' THEN min(score,3.5) ELSE score END AS score,
    private,for_review AS suggested,personal,
    (SELECT result FROM video_origin WHERE photo=photos.id) AS origin,
    (coalesce(manual_private,private,-1)=0 AND media_state='ready' AND decision IS NULL
      AND NOT favourite AND (for_review OR (duplicate_of IS NOT NULL AND personal IS NOT 'keep'))) AS queued,
    topics,category,duration,json_extract(facts,'$.sampleTimes') AS times,
    json_extract(facts,'$.issues') AS issues,json_extract(facts,'$.portrait.source') AS source
    FROM photos WHERE digest=? AND kind=? AND present AND available
    ORDER BY analysis_state='ready' DESC,duplicate_of IS NULL DESC,id LIMIT 1`);
  const result = new Map();
  for (const { id, digest, kind, expect } of cases) {
    const row = find.get(digest, kind);
    if (
      !row ||
      row.analysis_state !== 'ready' ||
      row.media_state !== 'ready' ||
      row.source === 'feedback' ||
      row.private == null ||
      (expect?.personal && row.personal == null) ||
      !Number.isFinite(row.score) ||
      row.issues == null
    )
      continue;
    const outcome = originOutcome(row.origin, row.duration);
    const ready = outcome != null;
    if (expect?.origin && !ready) continue;
    result.set(id, {
      queue: !!row.queued,
      originReady: ready,
      origin: outcome,
      score: row.score,
      private: !!row.private,
      review: !!row.suggested,
      personal: row.personal,
      topics: JSON.parse(row.topics) ?? [row.category],
      issues: JSON.parse(row.issues),
      duration: row.duration,
      times: JSON.parse(row.times),
      model: row.analysis_model,
    });
  }
  return result;
}

export function evaluate(cases, rows) {
  const missing = [],
    checked = [],
    failed = [];
  for (const { id, expect: e } of cases) {
    const row = rows.get(id);
    if (!row || (e.below && !rows.has(e.below))) {
      missing.push(id);
      continue;
    }
    const check = (key, ok) => {
      const label = id + '/' + key;
      checked.push(label);
      if (!ok) failed.push(label);
    };
    for (const k of ['private', 'review', 'origin', 'queue']) if (e[k] !== undefined) check(k, row[k] === e[k]);
    if (e.personal) check('personal', row.personal === e.personal);
    if (e.min !== undefined) check('min', row.score >= e.min);
    if (e.max !== undefined) check('max', row.score <= e.max);
    if (e.below) check('below', row.score < rows.get(e.below).score);
    for (const [rule, field, present] of [
      ['topics', 'topics', true],
      ['exclude', 'topics', false],
      ['issues', 'issues', true],
      ['noIssues', 'issues', false],
    ]) {
      for (const key of e[rule] ?? [])
        check(rule + '/' + key, row[field].includes(key) === present);
    }
    if (e.video) check('video', coversClip(row.duration, row.times, row.times, 2));
  }
  return { checked, failed, missing };
}

export function compare(report, base) {
  const comparable = (keys) =>
    keys.filter((key) => report.checked.includes(key) && base.checked.includes(key));
  return {
    regressions: comparable(report.failed).filter((key) => !base.failed.includes(key)),
    fixed: comparable(base.failed).filter((key) => !report.failed.includes(key)),
  };
}
