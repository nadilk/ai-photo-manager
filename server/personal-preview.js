import { ruleMedia } from '../shared/rule-media.js';
import { randomUUID } from 'node:crypto';
import { forReview, getSetting, projectedReview, readSnapshot, review, setSetting, transaction, visibility } from './db.js';

export const readyForRule = "analysis_state='ready' AND present AND available";
const key = 'rulePreview';

export function currentPreview(db) {
  return JSON.parse(getSetting(db, key, 'null'));
}

export function conflict() {
  throw Object.assign(new Error('Правило изменилось. Откройте настройки заново.'), { status: 409 });
}

export function validatePrompt(value) {
  if (typeof value !== 'string' || value.length > 1500)
    throw Object.assign(new Error('Введите до 1 500 символов.'), { status: 400 });
  return value.trim();
}

// A trial keeps a fixed set of IDs across restarts. A full run tracks newly
// eligible files until the user applies it. Neither writes to photos.
export function ruleFilter({ prompt, visual }) {
  const kind = ruleMedia(prompt);
  return readyForRule + (visual ? '' : ' AND label IS NOT NULL') +
    (kind ? " AND kind='" + kind + "'" : '');
}
export function previewFilter(plan) {
  return ruleFilter(plan) + (plan.ids ? ' AND id IN (SELECT value FROM json_each($sample))' : '');
}

export function sampleParams(plan) {
  return plan.ids ? { $sample: JSON.stringify(plan.ids) } : {};
}

export function previewCounts(db, plan) {
  const eligible = db.prepare('SELECT count(*) n FROM photos INDEXED BY rule_order WHERE ' + ruleFilter(plan)).get().n;
  const total = plan.ids
    ? db.prepare('SELECT count(*) n FROM photos NOT INDEXED WHERE ' + previewFilter(plan)).get(sampleParams(plan)).n
    : eligible;
  const done = db.prepare('SELECT count(*) n FROM rule_preview').get().n;
  return { eligible, total, done, ready: done === total };
}

function clear(db) {
  db.exec('DELETE FROM rule_preview');
  setSetting(db, key, 'null');
}

function check(plan, input) {
  if (!plan || plan.id !== input.id || plan.revision !== input.revision) conflict();
}

export function changePreview(db, input, active) {
  return transaction(db, () => {
    if (input.revision !== getSetting(db, 'ruleRevision', '0')) conflict();
    const current = currentPreview(db);
    if (input.action === 'cancel') {
      check(current, input);
      return clear(db);
    }
    let plan;
    if (input.action === 'expand') {
      check(current, input);
      if (!current.ids || !previewCounts(db, current).ready) conflict();
      plan = { ...current, id: randomUUID(), ids: null, limit: null };
    } else {
      if (current) conflict();
      const prompt = validatePrompt(input.prompt);
      const { visual, revision, limit = null } = input;
      if (!prompt || typeof visual !== 'boolean' || input.action || (limit !== null && limit !== 150))
        throw Object.assign(new Error('Проверьте параметры предпросмотра.'), { status: 400 });
      plan = { id: randomUUID(), prompt, visual, revision, limit };
      if (limit) {
        plan.ids = db.prepare('SELECT id FROM photos WHERE ' + ruleFilter(plan) +
          ' ORDER BY random() LIMIT ?').all(limit).map(r => r.id);
      }
    }
    plan.reuse = active.prompt === plan.prompt && active.visual === plan.visual;
    setSetting(db, key, JSON.stringify(plan));
    if (plan.reuse)
      db.prepare(`INSERT OR IGNORE INTO rule_preview SELECT id,personal,personal_reason
        FROM photos WHERE personal IS NOT NULL AND ${previewFilter(plan)}`).run(sampleParams(plan));
  });
}

// Reuse the catalog predicate on both sides, including a primary whose copy
// just acquired a keep vote. Retain other verdicts for samples and unchanged rules.
function differences(sample) {
  // Only a sampled row or its primary can change. Leave all siblings visible
  // inside the predicate so an unsampled keeper can still protect its group.
  const affected = sample ? 'AND p.id IN affected' : '';
  return `WITH affected AS (
    SELECT photo FROM rule_preview
    UNION SELECT duplicate_of FROM photos WHERE id IN (SELECT photo FROM rule_preview)
      AND duplicate_of IS NOT NULL
  ), proposed AS NOT MATERIALIZED (
    SELECT p.id,p.present,p.available,p.private,p.manual_private,p.favourite,
      p.decision,p.duplicate_of,p.digest,p.learned_review,p.suggested,p.utility_reason,
      CASE WHEN $preserve THEN coalesce(r.action,p.personal) ELSE r.action END AS personal
    FROM photos p LEFT JOIN rule_preview r ON r.photo=p.id
    WHERE p.present AND p.available AND ${visibility}=0
  ), projected AS ${sample ? 'NOT' : ''} MATERIALIZED (
    SELECT *, ${forReview} AS for_review FROM proposed
  ), changes AS (
    SELECT p.id, (${projectedReview}) AS after FROM projected p WHERE 1 ${affected}
    EXCEPT
    SELECT p.id, (${review}) FROM photos p
      WHERE p.present AND p.available AND ${visibility}=0 ${affected}
  ), ranked AS (
    SELECT id, after, count(*) FILTER (WHERE after) OVER () AS added,
      count(*) FILTER (WHERE NOT after) OVER () AS removed,
      row_number() OVER (PARTITION BY after ORDER BY id) AS pos FROM changes
  ), examples AS (
    SELECT * FROM ranked ORDER BY pos, id LIMIT 6
  ) SELECT e.*, p.name, p.kind, p.modified FROM examples e JOIN photos p ON p.id=e.id ORDER BY e.id`;
}

export function describePreview(db, issue = false) {
  // The worker may finish a batch between two HTTP reads. Return the
  // counts, rule identity and queue projection from the same snapshot.
  return readSnapshot(db, () => readPreview(db, issue));
}

function readPreview(db, issue) {
  const plan = currentPreview(db);
  if (!plan) return null;
  const { id, prompt, visual, revision, limit } = plan;
  const counts = previewCounts(db, plan);
  const changes = counts.ready ? db.prepare(differences(limit)).all({
    $preserve: Number(Boolean(limit || plan.reuse)),
  }) : [];
  const { added = 0, removed = 0 } = changes[0] ?? {};
  const examples = changes.map(({ id, kind, name, modified, after }) =>
    ({ id, kind, name, modified, change: after ? 'add' : 'remove' }));
  // Rule matches and actual queue changes differ for favourites, decisions,
  // copies and files already in review. Never expose private verdicts.
  const matches = counts.ready ? db.prepare(`SELECT
    count(*) FILTER (WHERE r.action='review') AS review,
    count(*) FILTER (WHERE r.action='keep') AS keep
    FROM rule_preview r JOIN photos p ON p.id=r.photo
    WHERE p.present AND p.available AND ${visibility}=0 AND p.decision IS NOT 'discard'`).get() : null;
  return { id, prompt, visual, revision, limit, ...counts, added, removed,
    examples, matches, issue: !!issue && !counts.ready };
}

// Called in the same write transaction as the prompt and revision change.
export function applyPreview(db, plan, input) {
  check(plan, input);
  if (plan.ids || plan.prompt !== input.prompt || plan.visual !== input.visual ||
      !previewCounts(db, plan).ready) conflict();
  const changed = db.prepare(`UPDATE photos AS p SET personal=r.action,personal_reason=r.reason
    FROM rule_preview r WHERE p.id=r.photo AND
      (p.personal IS NOT r.action OR p.personal_reason IS NOT r.reason)`).run();
  clear(db);
  return changed.changes;
}
