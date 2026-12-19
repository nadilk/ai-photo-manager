import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { visibility } from '../server/db.js';

// The sampler must not expose predictions before the independent review.
// Keep whole bursts on the same side of the checkpoint, even after regrouping.
export function newExamples(rows, seen, count = 20) {
  const series = new Set(
    rows.filter((r) => seen.has(r.digest) && r.series_id).map((r) => r.series_id),
  );
  const used = new Set(seen);
  const photos = [],
    videos = [];
  for (const { id, kind, digest, series_id } of rows) {
    if (used.has(digest) || series.has(series_id)) continue;
    used.add(digest);
    if (series_id) series.add(series_id);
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
    const rows = db
      .prepare(
        `SELECT p.id,p.digest,p.kind,p.series_id FROM photos p
      WHERE p.present AND p.available AND p.media_state='ready' AND p.analysis_state='ready'
      AND p.digest IS NOT NULL AND p.duplicate_of IS NULL AND coalesce(p.decision,'')!='discard'
      AND ${visibility}=0 ORDER BY p.digest`,
      )
      .all();
    if (process.argv.includes('--checkpoint')) {
      for (const r of rows) seen.add(r.digest);
      writeFileSync(checkpoint, JSON.stringify([...seen]));
      console.log('Отмечено файлов', rows.length);
    } else {
      console.log(JSON.stringify(newExamples(rows, seen)));
    }
  } finally {
    db.close();
  }
}
