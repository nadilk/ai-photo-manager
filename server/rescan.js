import path from 'node:path';
import { copyFile } from 'node:fs/promises';
import { inventory, mediaKind, assertSource } from './files.js';
import { sha256 } from './media.js';
import { previewKey } from './db.js';

// Take the catalog snapshot before walking the disk. A path seen early in a
// long walk may have been recycled and purged before the walk completes.
// Its old id keeps it out of INSERT. Updates by that id then affect zero rows.
// No SQLite transaction is held while waiting for filesystem operations.
export async function scanSnapshot(db, source, excluded, walk = inventory) {
  const rows = db
    .prepare(
      'SELECT id,path,size,modified,available,present,digest,media_state,kind FROM photos WHERE source_id=?',
    )
    .all(source.id);
  const old = new Map(rows.map((photo) => [photo.path, photo]));
  const listing = await walk(source.path, excluded);
  return { ...listing, old };
}

// Never hash an unchanged library on the periodic scan. Resolve identity before
// the write transaction so reading large videos doesn't lock out user edits.
export async function identifyChanges(root, files, old, complete, previews, listed) {
  const paths = new Set(files.map((f) => f.path));
  const key = (f) => (f.kind ?? mediaKind(f.path)) + ':' + f.size;
  const missing = Map.groupBy(
    [...old.values()].filter(
      (p) => (complete || listed?.has(path.dirname(p.path))) && p.digest && !paths.has(p.path),
    ),
    key,
  );
  const added = [];
  const uncertain = new Set();
  for (const file of files) {
    const previous = old.get(file.path);
    if (previous) {
      if (
        !previous.digest ||
        (file.available && previous.size !== file.size) ||
        (previous.size === file.size && previous.modified === file.modified)
      )
        continue;
    } else if (!missing.has(key(file))) continue;
    try {
      const candidate = { ...file, root };
      await assertSource(candidate);
      const digest = await sha256(file.path);
      await assertSource(candidate);
      if (!previous) added.push({ file, digest });
      else if (digest === previous.digest) file.verified = previous;
    } catch {
      if (previous) file.unverified = previous;
      else uncertain.add(key(file));
    }
  }
  // Do not register a second identity or purge the original while a possible
  // rename is still being hydrated by the sync client.
  for (const file of files) {
    if (!old.has(file.path) && uncertain.has(key(file))) file.deferred = true;
  }
  for (const k of uncertain) for (const row of missing.get(k)) row.deferred = true;
  // Resolve equal sizes by content. Never assign a particular copy's
  // decision to another when either side has multiple possible matches.
  for (const group of Map.groupBy(added, (item) => key(item.file) + ':' + item.digest).values()) {
    const { file, digest } = group[0];
    const candidates = missing.get(key(file)).filter((p) => p.digest === digest);
    if (group.length === 1 && candidates.length === 1 && !uncertain.has(key(file)))
      file.verified = candidates[0];
  }
  for (const file of files) {
    const previous = file.verified;
    if (!previous || previous.modified === file.modified || previous.media_state !== 'ready')
      continue;
    const from = path.join(previews, previewKey(previous));
    const to = path.join(previews, previewKey({ ...file, id: previous.id }));
    for (const ext of ['.jpg', '.webp']) {
      try {
        await copyFile(from + ext, to + ext);
      } catch {
        file.prepare = true;
      }
    }
  }
}

export function acceptMove(db, file) {
  const previous = file.verified;
  db.prepare('INSERT INTO verified_moves VALUES(?)').run(previous.id);
  db.prepare(
    `UPDATE photos SET path=?,name=?,modified=?,available=1,present=1,
    media_state=CASE WHEN ? THEN 'pending' ELSE media_state END
    WHERE id=? AND path=? AND digest=? AND modified=? AND size=?`,
  ).run(
    file.path,
    path.basename(file.path),
    file.modified,
    Number(!!file.prepare),
    previous.id,
    previous.path,
    previous.digest,
    previous.modified,
    previous.size,
  );
  db.prepare('DELETE FROM verified_moves WHERE photo=?').run(previous.id);
}
