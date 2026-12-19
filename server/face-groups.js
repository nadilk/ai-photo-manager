import { getSetting, transaction, visibility } from './db.js';
import { mergeGroups, overlap } from './people.js';

function similarity(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

// Keep a bounded set of different views as well as the mean. Near copies
// should not outvote independent examples or fill the whole sample set.
export function addSample(groups, person, vector, quality) {
  const g = groups.get(person) ?? {
    id: person,
    sum: new Float32Array(vector.length),
    samples: [],
    count: 0,
  };
  for (let i = 0; i < vector.length; i++) g.sum[i] += vector[i];
  const norm = Math.sqrt(similarity(g.sum, g.sum)) || 1;
  g.center = Float32Array.from(g.sum, (x) => x / norm);
  g.count++;
  const near = g.samples.findIndex((x) => similarity(x.vector, vector) > 0.85);
  if (near < 0 || quality > g.samples[near].quality) {
    if (near >= 0) g.samples.splice(near, 1);
    g.samples.push({ vector, quality });
    g.samples.sort((a, b) => b.quality - a.quality);
    if (g.samples.length > 12) g.samples.pop();
  }
  groups.set(person, g);
}

export function match(groups, vector, excluded) {
  let best = null,
    first = 0,
    second = 0;
  for (const [id, g] of groups) {
    if (excluded.has(id)) continue;
    let score = similarity(g.center, vector);
    if (score > 0.32 && g.samples.length > 1) {
      let nearest = 0,
        other = 0;
      for (const sample of g.samples) {
        const s = similarity(sample.vector, vector);
        if (s > nearest) {
          other = nearest;
          nearest = s;
        } else other = Math.max(other, s);
      }
      if (nearest >= 0.54 && other >= 0.45) score = Math.max(score, (nearest + other) / 2);
    }
    if (score > first) {
      second = first;
      first = score;
      best = id;
    } else second = Math.max(second, score);
  }
  return first > 0.48 && first - second > 0.035 ? best : null;
}

export function readGroups(db) {
  const groups = new Map();
  for (const f of db
    .prepare(
      `SELECT person,vector,quality FROM faces f JOIN photos p ON p.id=f.photo
    WHERE person IS NOT NULL AND p.present AND p.available AND ${visibility}=0
    AND p.media_state='ready' AND coalesce(p.decision,'')!='discard' AND p.duplicate_of IS NULL`,
    )
    .iterate()) {
    addSample(groups, f.person, new Float32Array(Uint8Array.from(f.vector).buffer), f.quality);
  }
  return groups;
}

function supported(a, b) {
  let first;
  for (const x of a.samples)
    for (const y of b.samples) {
      if (similarity(x.vector, y.vector) < 0.54) continue;
      if (first && first.x !== x && first.y !== y) return true;
      if (!first) first = { x, y };
    }
  return false;
}

// Only merge direct, strongly supported pairs. Never follow a chain of weak
// matches. Compare outside the write transaction, then recheck user edits.
export function consolidate(db, groups, changed) {
  const version = getSetting(db, 'peopleVersion', '0');
  const locked = new Set(
    db
      .prepare(
        `SELECT id FROM people WHERE name IS NOT NULL
    UNION SELECT person FROM people_locked UNION SELECT person FROM people_hidden`,
      )
      .all()
      .map((x) => x.id),
  );
  const candidates = [...groups.values()].filter((g) => g.samples.length >= 2 && !locked.has(g.id));
  const pairs = [];
  for (const a of candidates) {
    if (changed && !changed.has(a.id)) continue;
    for (const b of candidates) {
      if (a.id === b.id || (a.id > b.id && (!changed || changed.has(b.id)))) continue;
      const score = similarity(a.center, b.center);
      if (score >= 0.7 && supported(a, b)) pairs.push({ a, b, score });
    }
  }
  if (!pairs.length) return 0;
  pairs.sort((a, b) => b.score - a.score);
  return transaction(db, () => {
    if (version !== getSetting(db, 'peopleVersion', '0')) return 0;
    const moved = new Set(),
      targets = new Set();
    for (const { a, b } of pairs) {
      const [target, source] = a.count >= b.count ? [a.id, b.id] : [b.id, a.id];
      if (
        moved.has(source) ||
        moved.has(target) ||
        targets.has(source) ||
        overlap(db, [target, source])
      )
        continue;
      mergeGroups(db, [target, source], null, true);
      moved.add(source);
      targets.add(target);
    }
    return moved.size;
  });
}
