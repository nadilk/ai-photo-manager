import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { visibility } from '../server/db.js';

// Keep non-candidates in the snapshot: an edited copy or a reference
// awaiting reanalysis can still identify an entire burst. Never export
// their names, labels, predictions or paths.
export function sampleRows(db) {
  return db.prepare(`SELECT p.id,p.digest,p.kind,p.series_id,
    (p.present AND p.available AND p.media_state='ready' AND p.analysis_state='ready'
      AND p.duplicate_of IS NULL AND p.decision IS NOT 'discard' AND ${visibility}=0) AS ready,
    (p.private=1 OR p.decision IS NOT NULL OR p.favourite OR p.manual_category IS NOT NULL
      OR p.manual_private IS NOT NULL OR p.series_excluded OR p.review_example IS NOT NULL
      OR json_extract(p.facts,'$.portrait.source') IS 'feedback'
      OR EXISTS (SELECT 1 FROM recycled_examples r WHERE r.digest=p.digest)) AS excluded
    FROM photos p WHERE p.digest IS NOT NULL ORDER BY p.digest,p.id`).all();
}

export function newExamples(rows, seen, count = 20) {
  // Digests are strings and series IDs are numbers. A copy can connect
  // two bursts while the catalog is regrouping. Reserve the whole group.
  const links = new Map();
  function link(from, to) {
    if (!links.has(from)) links.set(from, []);
    links.get(from).push(to);
  }
  for (const { digest, series_id } of rows) {
    if (series_id == null) continue;
    link(digest, series_id);
    link(series_id, digest);
  }
  const used = new Set();
  function reserve(digest) {
    const pending = [digest];
    while (pending.length) {
      const key = pending.pop();
      if (used.has(key)) continue;
      used.add(key);
      for (const next of links.get(key) ?? []) pending.push(next);
    }
  }
  for (const { digest, excluded } of rows) {
    if (excluded || seen.has(digest)) reserve(digest);
  }
  const photos = [],
    videos = [];
  for (const { id, kind, digest, ready = true } of rows) {
    if (!ready || used.has(digest)) continue;
    reserve(digest);
    (kind === 'video' ? videos : photos).push({ id, kind });
  }
  const quota = Math.ceil(count / 5);
  return [...videos.slice(0, quota), ...photos, ...videos.slice(quota)].slice(0, count);
}

if (import.meta.main) {
  const home = process.env.LOCALAPPDATA ?? process.cwd();
  const dir = process.env.PHOTO_QUALITY_DIR ?? join(home, 'AI Photo Manager', 'Quality');
  const data = process.env.PHOTO_DATA_DIR ?? join(home, 'Programs', 'AI Photo Manager', 'data');
  const checkpoint = join(dir, 'sample-checkpoint.json');
  const reference = JSON.parse(readFileSync(join(dir, 'reference.json')));
  const seen = new Set(existsSync(checkpoint) ? JSON.parse(readFileSync(checkpoint)) : []);
  for (const c of reference.cases) seen.add(c.digest);
  const db = new DatabaseSync(join(data, 'fototeka.sqlite'), { readOnly: true });
  try {
    const rows = sampleRows(db);
    if (process.argv.includes('--checkpoint')) {
      const ready = rows.filter(r => r.ready);
      for (const r of ready) seen.add(r.digest);
      writeFileSync(checkpoint, JSON.stringify([...seen]));
      console.log('Files marked', ready.length);
    } else {
      console.log(JSON.stringify(newExamples(rows, seen)));
    }
  } finally {
    db.close();
  }
}
