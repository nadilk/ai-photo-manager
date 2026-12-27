import { originOutcome } from './video-origin.js';
import { criteria } from '../shared/library.js';
import { getSetting, setSetting, transaction, visibility } from './db.js';

const key = 'reviewLearning';
const dimensions = Object.keys(criteria);
const minimum = 5;
const enabled = (db) => getSetting(db, key, '1') === '1';

// Called for one deliberate choice only. Capture series context before a
// discard removes the shot from its burst.
export function reviewExample(db, photo, decision) {
  if (!decision || photo.duplicate_of || !enabled(db)) return null;
  return photo.series_id == null ? decision : decision + ':series';
}

const examples = `FROM photos p WHERE p.review_example IS NOT NULL AND ${visibility}=0
  AND p.kind IN ('photo','video') AND NOT p.truncated AND p.duplicate_of IS NULL
  AND p.personal IS NOT 'review' AND p.personal IS NOT 'keep' AND p.taken IS NOT NULL
  AND p.facts IS NOT NULL AND p.analysis_state='ready'
  AND p.present AND p.available AND p.decision IN ('keep','discard')
  AND p.review_example IN (p.decision,p.decision||':series')
  AND NOT EXISTS (SELECT 1 FROM photos other WHERE other.digest=p.digest
    AND other.id!=p.id AND other.present)`;

export function learningStatus(db) {
  const recycled = db.prepare('SELECT count(*) n FROM recycled_examples').get().n;
  const { kept, marked } = db.prepare(`SELECT
    count(*) FILTER (WHERE p.review_example LIKE 'keep%') kept,
    count(*) FILTER (WHERE p.review_example LIKE 'discard%') marked ${examples}`).get();
  const changes = db.prepare(`SELECT count(*) FILTER (WHERE learned_review=1) added,
    count(*) FILTER (WHERE learned_review=0) spared FROM photos
    WHERE learned_review IS NOT NULL AND present AND available`).get();
  return { enabled: enabled(db), kept, marked, recycled, ...changes };
}

export function setLearning(db, value) {
  if (typeof value !== 'boolean')
    throw Object.assign(new Error('Укажите, учитывать ли ваши решения.'), { status: 400 });
  transaction(db, () => {
    setSetting(db, key, value ? '1' : '0');
    if (!value) db.exec('UPDATE photos SET learned_review=NULL WHERE learned_review IS NOT NULL');
  });
  return learningStatus(db);
}

// Only use original measurements, never our predictions or album rank.
// Match the same context before comparing quality. Clean scenes require
// positive subject evidence: "no issues" by itself says almost nothing.
function describe(p, series) {
  const facts = JSON.parse(p.facts);
  const scores = facts?.portrait?.originalScores ?? facts?.scores;
  const purpose = facts?.selection?.purpose;
  const topic = p.kind === 'video' && originOutcome(p.origin, p.duration) === 'playback'
    ? 'playback' : p.manual_category ?? p.category;
  if (!topic || !purpose || !dimensions.every((k) => Number.isFinite(scores?.[k]))) return;
  const issues = [...new Set(facts.issues ?? [])]
    .filter((k) => k !== 'blur' || !facts.portrait?.motionCap).sort().join(',');
  return {
    key: [p.kind, topic, purpose, issues, series].join('|'),
    values: dimensions.map((k) => scores[k]),
    day: p.taken.slice(0, 10),
    digest: p.digest,
    visual: p.embedding,
    label: p.label,
  };
}

// Exact words include dates and serial numbers. Compare short word stems
// instead; a shared generic noun alone is weak evidence without a CLIP match.
function words(p) {
  return p.words ??= new Set(
    (p.label?.toLowerCase().match(/[\p{L}]{5,}/gu) ?? [])
      .map((word) => word.replace(/[аяыиуео]$/u, '').slice(0, 6)),
  );
}

export function sameSubject(a, b) {
  let dot = 0;
  if (a.visual?.length && a.visual.length === b.visual?.length) {
    for (let i = 0; i < a.visual.length; i++) dot += a.visual[i] * b.visual[i];
    if (dot >= 0.82) return true;
    if (dot < 0.6) return false;
  }
  const left = words(a);
  const right = words(b);
  const shared = left.intersection(right).size;
  if (dot >= 0.7 && shared >= 1) return true;
  // Videos do not have CLIP vectors. Require substantial caption overlap.
  return shared >= 2 && shared * 2 >= Math.max(left.size, right.size);
}

function similar(a, b) {
  if (a.digest && a.digest === b.digest) return false;
  let distance = 0;
  for (let i = 0; i < dimensions.length; i++) {
    const diff = Math.abs(a.values[i] - b.values[i]);
    distance += diff;
    if (diff > 2 || distance > 4) return false;
  }
  return sameSubject(a, b);
}

// A confirmed individual decision can teach future recommendations without
// keeping the image, its pathname, location, face vectors or full analysis.
export function archiveDecision(db, p) {
  if (!enabled(db) || !p.digest || !/^(discard|recycled)(:series)?$/.test(p.review_example) ||
      (p.manual_private ?? p.private) !== 0 || p.duplicate_of || p.truncated ||
      !p.taken || !p.facts || p.analysis_state !== 'ready' || ['keep','review'].includes(p.personal) ||
      db.prepare('SELECT 1 FROM photos WHERE digest=? AND id!=? AND present').get(p.digest, p.id)) return;
  if (p.kind === 'video')
    p.origin = db.prepare('SELECT result FROM video_origin WHERE photo=?').get(p.id)?.result;
  const item = describe(p, p.series_id != null || p.review_example.endsWith(':series'));
  if (!item) return;
  const vector = db.prepare('SELECT embedding FROM vision WHERE photo=?').get(p.id)?.embedding;
  db.prepare('INSERT OR REPLACE INTO recycled_examples VALUES(?,?,?,?,?,?,?)')
    .run(p.digest, p.source_id, item.key, JSON.stringify(item.values), item.day, item.label, vector ?? null);
}

function trainingIndex(db) {
  const index = new Map();
  if (!enabled(db)) return index;
  for (const row of db.prepare(`SELECT * FROM recycled_examples r
    WHERE NOT EXISTS (SELECT 1 FROM photos p WHERE p.present AND p.digest=r.digest)`).iterate()) {
    const { context, scores, day, label, digest, embedding } = row;
    if (!index.has(context)) index.set(context, []);
    index.get(context).push({ values: JSON.parse(scores), day, label, digest, vote: 1,
      visual: embedding && new Float32Array(embedding.buffer, embedding.byteOffset, embedding.byteLength / 4) });
  }
  const rows = db.prepare(`SELECT p.kind,p.duration,p.category,p.manual_category,p.taken,p.facts,p.label,p.series_id,
    (SELECT result FROM video_origin WHERE photo=p.id) AS origin,
    p.digest,p.review_example,(SELECT embedding FROM vision WHERE photo=p.id) AS vector
    ${examples}`).iterate();
  for (const row of rows) {
    if (row.vector) row.embedding = new Float32Array(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength / 4);
    const item = describe(row, row.series_id != null || row.review_example.endsWith(':series'));
    if (!item) continue;
    item.vote = row.review_example.startsWith('keep') ? -1 : 0.5;
    if (!index.has(item.key)) index.set(item.key, []);
    index.get(item.key).push(item);
  }
  for (const [k, items] of index)
    if (new Set(items.map((x) => x.day)).size < minimum) index.delete(k);
  return index;
}

function predict(index, row, series) {
  if (!index.size || row.visible !== 0 || row.duplicate_of || row.truncated || !row.taken ||
      !row.facts || row.favourite || row.decision || row.analysis_state !== 'ready' ||
      row.personal === 'review' || row.personal === 'keep') return null;
  const target = describe(row, series);
  const matches = target && index.get(target.key);
  if (!matches) return null;

  // One vote per shooting day. Disagreements abstain. Do not learn
  // from the same day's shoot or let ten frames outvote a single one.
  const days = new Map();
  const subjects = new Map();
  for (const item of matches) {
    if (item.day === target.day || !similar(target, item)) continue;
    const prev = days.get(item.day);
    if (prev === undefined) days.set(item.day, item.vote);
    else days.set(item.day, prev * item.vote > 0 ? Math.max(prev, item.vote) : 0);
    if (!subjects.has(item.day)) subjects.set(item.day, words(item));
    else subjects.set(item.day, subjects.get(item.day).intersection(words(item)));
  }
  let keep = 0, discard = 0;
  for (const vote of days.values()) {
    if (vote < 0) keep++;
    else discard += vote;
  }
  const support = Math.max(keep, discard);
  if (support < minimum || support < 0.8 * (keep + discard)) return null;
  const result = Number(discard > keep);
  if (result === row.suggested) return null;

  // If nearly all supporting days share a more specific subject, require it
  // too. A history of computer screens should not apply to every screen.
  const missing = new Map();
  for (const [day, vote] of days) {
    if (!vote || Number(vote > 0) !== result) continue;
    for (const word of subjects.get(day)) {
      if (words(target).has(word)) continue;
      const weight = (missing.get(word) ?? 0) + Math.abs(vote);
      if (weight >= 0.8 * support) return null;
      missing.set(word, weight);
    }
  }
  return result;
}

// Compute in the worker, then persist just the changed predictions alongside
// group edits. A newer decision, analysis or settings change takes priority.
export function learnReview(db, photos, series) {
  const index = trainingIndex(db);
  const members = new Set(series.flat().map((p) => p.id));
  const edits = [];
  for (const row of photos) {
    const prediction = predict(index, row, members.has(row.id));
    if (row.learned_review !== prediction) edits.push({ row, prediction });
    row.learned_review = prediction;
  }
  return () => {
    if (!edits.length || !enabled(db)) return;
    const save = db.prepare(`UPDATE photos SET learned_review=? WHERE id=? AND facts IS ?
      AND decision IS ? AND favourite=? AND personal IS ? AND manual_category IS ?
      AND coalesce(manual_private,private,-1)=? AND present AND available`);
    for (const { row: p, prediction } of edits)
      save.run(prediction, p.id, p.facts, p.decision, p.favourite, p.personal, p.manual_category, p.visible);
  };
}
