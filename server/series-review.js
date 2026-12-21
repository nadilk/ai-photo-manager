import path from 'node:path';
import sharp from 'sharp';
import { pendingSeriesCheck, previewKey, visibility } from './db.js';
import { modelImage } from './media.js';

// Stored in series_checks.scene. A change of comparison type invalidates
// the previous votes even when the two files themselves have not changed.
const modes = ['people', 'scene', 'page', 'vehicle', 'workspace'];
const cabin = /автомобил|салон[ае]? машин|приборн\S* панел|рулев\S* колес|панель управлени\S* климат/iu;
const workspace = /офис|коворкинг|переговорн\S* комнат/iu;
function sceneMode(a, b) {
  if ([a, b].every((p) => p.topics.includes('documents'))) return 'page';
  if ([a, b].every((p) => p.topics.includes('tech') && cabin.test(p.label))) return 'vehicle';
  if ([a, b].every((p) => workspace.test(p.label))) return 'workspace';
  return 'scene';
}

// A shared backdrop can dominate the scene embedding. Face clusters may
// fragment on a turn of the head, so they only nominate pairs for review.
const people = (p) => p.topics?.some((t) => t === 'portraits' || t === 'together');
function needsComparison(a, b, faces) {
  const first = faces.get(a.id);
  const second = faces.get(b.id);
  const gap = b.taken_ms - a.taken_ms;
  if (first?.length && second?.length) {
    const shared = first.filter((x) => second.some((y) => x.person === y.person));
    if (shared.length === first.length && shared.length === second.length) return false;
    if (shared.length < Math.min(first.length, second.length) && gap >= 5000) return true;
  }
  return gap > 25000;
}

// Split only at confirmed boundaries. Always derive the candidates from the
// unsplit bursts so an accepted split cannot disappear on the next rebuild.
export function reviewSeries(db, bursts, sceneCandidate = () => false) {
  const faces = Map.groupBy(
    db.prepare(`SELECT f.photo,f.person FROM faces f JOIN photos p ON p.id=f.photo
      WHERE p.present AND p.available AND ${visibility}=0 AND f.person IS NOT NULL
        AND f.w*f.h>=0.008 AND f.quality>=5`).all(),
    (f) => f.photo,
  );
  const key = (a, b) => a + ':' + b;
  const old = new Map(db.prepare('SELECT * FROM series_checks').all()
    .map((row) => [key(row.first, row.second), row]));
  const pending = [];
  const series = [];
  for (const burst of bursts) {
    let start = 0;
    for (let i = 1; i < burst.length; i++) {
      const a = burst[i - 1], b = burst[i];
      if (!a.topics || !b.topics) continue;
      if (people(a) !== people(b)) continue;
      const scene = !people(a);
      if (scene ? !sceneCandidate(a, b) : !needsComparison(a, b, faces)) continue;
      const mode = modes.indexOf(scene ? sceneMode(a, b) : 'people');
      const id = key(a.id, b.id);
      const check = old.get(id);
      if (check?.scene !== mode) {
        pending.push([a.id, b.id, mode]);
        continue;
      }
      old.delete(id);
      if (check?.changed === 2) {
        if (i - start >= 2) series.push(burst.slice(start, i));
        start = i;
      }
    }
    if (burst.length - start >= 2) series.push(burst.slice(start));
  }
  function save() {
    const add = db.prepare('INSERT OR IGNORE INTO series_checks(first,second,scene) VALUES (?,?,?)');
    const remove = db.prepare('DELETE FROM series_checks WHERE first=? AND second=?');
    for (const row of old.values()) remove.run(row.first, row.second);
    for (const pair of pending) add.run(...pair);
  }
  return { series, save };
}

export function seriesQueue(db, previews) {
  const next = db.prepare(`SELECT first,second,changed,scene FROM series_checks
    WHERE ${pendingSeriesCheck} ORDER BY changed DESC,second DESC LIMIT 1`);
  const read = db.prepare(`SELECT id,size,modified FROM photos p
    WHERE id=? AND present AND available AND ${visibility}=0 AND media_state='ready'
      AND decision IS NOT 'discard' AND NOT series_excluded`);
  const finish = db.prepare('UPDATE series_checks SET changed=? WHERE first=? AND second=? AND changed IS ? AND scene=?');
  const remove = db.prepare('DELETE FROM series_checks WHERE first=? AND second=? AND scene=?');
  const paths = ({ first, second }) => [first, second].map((id) => {
    const row = read.get(id);
    return row && path.join(previews, previewKey(row) + '.jpg');
  });
  return {
    next: () => next.get(),
    async compare(pair, verify, signal) {
      const files = paths(pair);
      const valid = () => paths(pair).every((file, i) => file && file === files[i]);
      if (!valid()) {
        remove.run(pair.first, pair.second, pair.scene);
        return false;
      }
      // The model can misread a change in pose as a different outfit. Reverse
      // only positive pairs. A disagreement preserves the original series.
      const mode = modes[pair.scene];
      const reverse = pair.changed === 1;
      const ordered = reverse ? files.toReversed() : files;
      const individual = mode === 'vehicle' || mode === 'page';
      const image = individual
        ? await Promise.all(ordered.map((file) => modelImage(file)))
        : await comparisonImage(ordered);
      signal.throwIfAborted();
      if (!valid()) return;
      const changed = await verify(image, mode, reverse);
      signal.throwIfAborted();
      if (!valid()) return false;
      const votes = changed ? (pair.changed ?? 0) + 1 : 0;
      const saved = finish.run(votes, pair.first, pair.second, pair.changed, pair.scene);
      return votes === 2 && saved.changes === 1;
    },
    skip: (pair) => finish.run(-1, pair.first, pair.second, pair.changed, pair.scene),
  };
}

// One panel enforces a fixed left/right order. No extra files on disk.
export async function comparisonImage(files) {
  const frames = await Promise.all(files.map(async (file, i) => {
    const image = sharp(file);
    const { width, height } = await image.metadata();
    const fit = width > height ? 'contain' : 'cover';
    const input = await image.resize(448, 576, { fit }).jpeg({ quality: 90 }).toBuffer();
    return { input, left: 456 * i, top: 0 };
  }));
  return (await sharp({ create: { width: 904, height: 576, channels: 3, background: '#fff' } })
    .composite(frames).jpeg({ quality: 90 }).toBuffer()).toString('base64');
}
