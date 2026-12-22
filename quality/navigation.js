import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { collections, listPhotos } from '../server/catalog.js';
import { browseTopics } from '../server/topics.js';
import { visibility } from '../server/db.js';

// Validate what the user can actually browse, separately from raw model tags.
const home = process.env.LOCALAPPDATA ?? process.cwd();
const directory = process.env.PHOTO_QUALITY_DIR ?? join(home, 'AI Photo Manager', 'Quality');
const data = process.env.PHOTO_DATA_DIR ?? join(home, 'Programs', 'AI Photo Manager', 'data');
const reference = JSON.parse(readFileSync(join(directory, 'navigation.json'), 'utf8'));
const db = new DatabaseSync(join(data, 'fototeka.sqlite'), { readOnly: true });
db.function('browse_topics', { deterministic: true }, browseTopics);
let checks = 0;
const failed = [];
function check(name, passed) {
  checks++;
  if (!passed) failed.push(name);
}

try {
  db.exec('BEGIN');
  const albums = collections(db, 'category');
  const members = new Map();
  for (const { key, count, cover } of albums) {
    const ids = new Set();
    for (let offset = 0; offset < count; offset += 720) {
      const page = listPhotos(db, { scope: 'category', key, offset, limit: 720 });
      for (const photo of page.items) ids.add(photo.id);
    }
    check(key + '/count', ids.size === count);
    check(key + '/cover', ids.has(cover));
    members.set(key, ids);
  }
  for (const [a, b] of [['portraits', 'together'], ['travel', 'outdoors']]) {
    if (!members.has(a) || !members.has(b)) continue;
    check(a + '/' + b, members.get(a).isDisjointFrom(members.get(b)));
  }
  const find = db.prepare(`SELECT id, series_id FROM photos p WHERE digest=? AND present
    AND available AND ${visibility}=0 AND media_state='ready' AND decision IS NOT 'discard'
    AND manual_category IS NULL AND NOT series_excluded AND duplicate_of IS NULL LIMIT 1`);
  for (const [i, { digest, theme }] of reference.themes.entries()) {
    const photo = find.get(digest);
    check('theme/' + i, photo && members.get(theme)?.has(photo.id));
  }
  for (const [i, { left, right, same }] of reference.pairs.entries()) {
    const a = find.get(left), b = find.get(right);
    check('series/' + i, a && b && (a.series_id !== null && a.series_id === b.series_id) === same);
  }
} finally {
  db.close();
}
console.log('Navigation · passed', checks - failed.length, 'of', checks);
if (failed.length) {
  console.log('Check availability and collection membership', failed.join(', '));
  process.exitCode ||= 1;
}
