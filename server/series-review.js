import path from 'node:path';
import sharp from './sharp.js';
import { pendingSeriesCheck, previewKey, visibility } from './db.js';
import { modelImage } from './media.js';

// Stored in series_checks.scene. A change of comparison type invalidates
// the previous votes even when the two files themselves have not changed.
const modes = ['people', 'scene', 'page', 'vehicle', 'workspace', 'link'];
const cabin = /автомобил|салон[ае]? машин|приборн\S* панел|рулев\S* колес|панель управлени\S* климат|\b(?:car interior|dashboard|steering wheel|climate control)\b/iu;
const workspace = /офис|коворкинг|переговорн\S* комнат|\b(?:office|coworking|meeting room)\b/iu;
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
export function reviewSeries(db, bursts, sceneCandidate = () => false, eligible = [], canLink) {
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
  function confirmed(a, b, type) {
    const mode = modes.indexOf(type);
    const id = key(a.id, b.id);
    const check = old.get(id);
    if (check?.scene !== mode) {
      pending.push([a.id, b.id, mode]);
      return false;
    }
    old.delete(id);
    return check.changed === 2;
  }
  for (const burst of bursts) {
    let start = 0;
    for (let i = 1; i < burst.length; i++) {
      const a = burst[i - 1], b = burst[i];
      if (!a.topics || !b.topics) continue;
      if (people(a) !== people(b)) continue;
      const scene = !people(a);
      if (scene ? !sceneCandidate(a, b) : !needsComparison(a, b, faces)) continue;
      if (confirmed(a, b, scene ? sceneMode(a, b) : 'people')) {
        if (i - start >= 2) series.push(burst.slice(start, i));
        start = i;
      }
    }
    if (burst.length - start >= 2) series.push(start ? burst.slice(start) : burst);
  }
  function save() {
    const add = db.prepare('INSERT OR IGNORE INTO series_checks(first,second,scene) VALUES (?,?,?)');
    const remove = db.prepare('DELETE FROM series_checks WHERE first=? AND second=?');
    for (const row of old.values()) remove.run(row.first, row.second);
    for (const pair of pending) add.run(...pair);
  }
  if (!eligible.length) return { series, save };
  const linked = linkViews(bursts, series, eligible, faces, canLink, confirmed);
  return { series: linked, save };
}

function compatibleViews(a, b, faces) {
  const excluded = (p) => p.manual_category ||
    p.topics.some((t) => ['screens', 'documents', 'together'].includes(t));
  if (excluded(a) || excluded(b)) return false;
  // Adjacent products in a display often have nearly identical colours.
  const inventory = /на складе|на витрине|на стеллаже|на полке магазина|\b(?:in a warehouse|on a store shelf)\b/iu;
  if (inventory.test(a.label) && inventory.test(b.label)) return false;
  const first = faces.get(a.id), second = faces.get(b.id);
  if (!first?.length || !second?.length) return true;
  return first.length === second.length &&
    first.every((face) => second.some((other) => other.person === face.person));
}

// Evaluate only original, unsplit bursts. A missing view may fill one gap,
// but cannot become a stepping stone to another scene on the next rebuild.
function linkViews(bursts, series, photos, faces, canLink, confirmed) {
  const membership = new Map();
  const intact = new Set(series);
  for (const burst of bursts)
    for (const p of burst) membership.set(p, intact.has(burst) ? burst : null);
  const used = new Set();
  const additions = [];
  for (let i = 1; i < photos.length; i++) {
    const a = photos[i - 1], b = photos[i];
    const left = membership.get(a), right = membership.get(b);
    if (left === null || right === null || (left && left === right)) continue;
    const match = canLink(a, b);
    if (!match || !compatibleViews(a, b, faces)) continue;
    const next = photos[i + 1];
    let first = a, second = b;
    if (left && !right) {
      // A single outlier must be surrounded by the same series.
      if (membership.get(next) !== left || !compatibleViews(b, next, faces)) continue;
      const following = canLink(b, next);
      if (!following) continue;
      if (following > match) {
        first = b;
        second = next;
      }
    } else if (left && right) {
      if (left.at(-1) !== a || right[0] !== b || left.length + right.length > 6 ||
          right.at(-1).taken_ms - left[0].taken_ms > 90000 ||
          !canLink(left[0], a) || !canLink(b, right.at(-1))) continue;
    } else if (!left && !right) {
      // Two objects can share a room. Require support from a third
      // nearby view before asking about two otherwise isolated shots.
      const prior = photos[i - 2];
      if (!prior || membership.has(prior) || people(a) || people(b) || match < 0.7 ||
          canLink(prior, a, 90000) < 0.78 || canLink(prior, b, 90000) < 0.78) continue;
    } else {
      continue;
    }
    if (!confirmed(first, second, 'link') || used.has(left ?? a) || used.has(right ?? b)) continue;
    used.add(left ?? a);
    used.add(right ?? b);
    additions.push([...(left ?? [a]), ...(right ?? [b])].sort((x, y) => x.taken_ms - y.taken_ms));
  }
  return series.filter((s) => !used.has(s)).concat(additions);
}

// CLIP can put different products on the same shelf very close together.
// Compare the colour distributions independently before spending GPU time.
async function similarPalette(files) {
  const side = 48;
  const [a, b] = await Promise.all(files.map(async (file) => {
    const pixels = await sharp(file).resize(side, side, { fit: 'fill' })
      .removeAlpha().toColourspace('srgb').raw().toBuffer();
    const bins = new Uint16Array(512);
    for (let i = 0; i < pixels.length; i += 3) {
      const bin = (pixels[i] >> 5) * 64 + (pixels[i + 1] >> 5) * 8 + (pixels[i + 2] >> 5);
      bins[bin]++;
    }
    return bins;
  }));
  const overlap = a.reduce((sum, n, i) => sum + Math.sqrt(n * b[i]), 0);
  return overlap / (side * side) >= 0.78;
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
      // A positive vote proposes a change (split or link). A disagreement
      // between the two viewing orders preserves the original partition.
      const mode = modes[pair.scene];
      const reverse = pair.changed === 1;
      if (mode === 'link' && !reverse && !(await similarPalette(files))) {
        signal.throwIfAborted();
        if (valid()) finish.run(0, pair.first, pair.second, pair.changed, pair.scene);
        return false;
      }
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
