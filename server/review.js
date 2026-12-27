import { privateAssessment } from './selection.js';
import { archiveDecision } from './review-learning.js';
import { removePreviews } from './playback.js';
import { recycleFiles } from './recycle.js';
import { stat } from 'node:fs/promises';
import { assertSource, confirmedMissing } from './files.js';
import { sha256 } from './media.js';
import { bumpPeople } from './people.js';
import { transaction, visibility } from './db.js';
import { recycleBatchSize } from '../shared/library.js';
import { listPhotos } from './catalog.js';
import { applyDecisions, conflict, undoDecision } from './review-history.js';
import { stageCopies } from './review-copies.js';

const inFlight = new Set();
export const recycling = () => inFlight.size > 0;

export function assertEditable(photo, revision) {
  if (inFlight.has(photo.id)) conflict('Эти файлы уже обрабатываются.');
  if (photo.edit_revision !== revision) conflict('Решения изменились. Обновите список.');
}

export function privateRevision(photo, hide = true) {
  const facts = typeof photo.facts === 'string' ? JSON.parse(photo.facts) : photo.facts;
  if (!facts || facts.issues?.includes('truncated')) return null;
  if (!hide) {
    const { publicAssessment, ...original } = facts;
    if (!publicAssessment) return null;
    original.selection.purpose = publicAssessment.purpose;
    return { ...publicAssessment, facts: JSON.stringify(original) };
  }
  if (facts.publicAssessment) return null;
  const revised = privateAssessment(facts, photo);
  if (!revised) return null;
  const publicAssessment = { score: photo.score, suggested: photo.suggested,
    purpose: facts.selection.purpose };
  return { ...revised, facts: JSON.stringify({ ...JSON.parse(revised.facts), publicAssessment }) };
}

// The cleanup queue holds only the numeric preview key, never a source path.
export function forgetPhoto(db, photo) {
  db.prepare('INSERT OR IGNORE INTO preview_cleanup VALUES(?,?,?)')
    .run(photo.id, photo.size, photo.modified);
  db.prepare('DELETE FROM photos WHERE id=? AND size=? AND modified=?')
    .run(photo.id, photo.size, photo.modified);
  bumpPeople(db);
}

export async function cleanRecycled(db, previews) {
  for (const photo of db.prepare('SELECT * FROM preview_cleanup').all()) {
    try {
      await removePreviews(photo, previews);
      db.prepare('DELETE FROM preview_cleanup WHERE id=?').run(photo.id);
    } catch {
      // Windows may still have an open player handle. Retry on the next pass.
    }
  }
}

export function clearHistory(db, ids) {
  db.prepare(
    `DELETE FROM review_history WHERE EXISTS (
       SELECT 1 FROM json_each(changes) WHERE json_extract(value,'$.id') IN (SELECT value FROM json_each(?))
    )`,
  ).run(JSON.stringify(ids));
}

// Explorer changes are not training decisions. Never touch originals here.
// Run in the HTTP process so recycling and active playback jobs are visible.
export async function cleanMissing(db, previews, candidates) {
  const gone = await confirmedMissing(candidates);
  if (!gone.length) return 0;
  const current = db.prepare(
    'SELECT 1 FROM photos WHERE id=? AND path=? AND size=? AND modified=? AND present=0',
  );
  const removed = transaction(db, () => {
    const ids = [];
    for (const row of gone) {
      if (inFlight.has(row.id) || !current.get(row.id, row.path, row.size, row.modified)) continue;
      forgetPhoto(db, row);
      ids.push(row.id);
    }
    if (ids.length) clearHistory(db, ids);
    return ids.length;
  });
  if (removed) await cleanRecycled(db, previews);
  return removed;
}

export function migrateRecycled(db) {
  transaction(db, () => {
    for (const row of db.prepare("SELECT * FROM photos WHERE NOT present AND review_example IN ('recycled','recycled:series')").all()) {
      archiveDecision(db, row);
      forgetPhoto(db, row);
    }
  });
}

export async function reviewBatch(db, body, access, remove = recycleFiles, previews, progress = () => {}) {
  const { items, action } = body ?? {};
  if (action === 'undo' && [0, 1].includes(access))
    return undoDecision(db, access, body.undoId, inFlight);
  if (action === 'copies' && access === 0) return stageCopies(db, body, inFlight);
  const moving = (action === 'hide' && access === 0 && body.filter?.scope === 'all') ||
    (action === 'unhide' && access === 1 && body.filter?.scope === 'private' &&
      body.confirm === 'show-in-library');
  const recycle = action === 'recycle';
  if (
    !Array.isArray(items) ||
    !items.length ||
    (recycle && items.length > recycleBatchSize) ||
    (!moving && !['keep', 'discard', 'restore', 'recycle'].includes(action)) ||
    ![0, 1].includes(access) ||
    new Set(items.map((x) => x?.id)).size !== items.length
  )
    conflict('Проверьте выбор файлов.');
  const read = db.prepare(`SELECT p.*,s.path root FROM photos p JOIN sources s ON s.id=p.source_id
    WHERE p.id=? AND p.present AND p.available AND p.media_state='ready' AND ${visibility}=?`);
  function check(item) {
    const row = Number.isSafeInteger(item?.id) && read.get(item.id, access);
    if (
      !row ||
      row.edit_revision !== item.edit_revision ||
      row.size !== item.size ||
      row.modified !== item.modified ||
      row.decision !== item.decision ||
      (!moving && action !== 'restore' && action !== 'keep' && row.favourite) ||
      (recycle && (row.decision !== 'discard' || !row.digest || body.confirm !== 'windows-recycle'))
    )
      conflict('Выбор изменился или содержит избранное. Обновите список.');
    return row;
  }
  function checkedRows() {
    if (body.filter) {
      const current = listPhotos(db, body.filter, { selection: true }).items;
      const ids = new Set(current.map((p) => p.id));
      if (items.some((item) => !ids.has(item?.id)))
        conflict('Состав списка изменился. Снимите выбор и проверьте файлы ещё раз.');
    }
    const rows = items.map(check);
    if (rows.some((p) => inFlight.has(p.id))) conflict('Эти файлы уже обрабатываются.');
    return rows;
  }
  if (moving) {
    return transaction(db, () => {
      const rows = checkedRows();
      const move = db.prepare('UPDATE photos SET manual_private=? WHERE id=?');
      const revise = db.prepare('UPDATE photos SET manual_private=?,score=?,suggested=?,facts=? WHERE id=?');
      for (const row of rows) {
        const revised = privateRevision(row, !access);
        if (revised) revise.run(1 - access, revised.score, revised.suggested, revised.facts, row.id);
        else move.run(1 - access, row.id);
      }
      return { changed: rows.length };
    });
  }
  if (!recycle) {
    return transaction(db, () =>
      applyDecisions(
        db,
        access,
        action,
        checkedRows().map((photo) => ({
          photo,
          decision: action === 'restore' ? null : action,
        })),
      ),
    );
  }
  const rows = checkedRows();
  const locked = new Set(rows.flatMap(p => [p.id, p.copy_keeper]).filter(id => id != null));
  if ([...locked].some(id => inFlight.has(id))) conflict('Эти файлы уже обрабатываются.');
  for (const id of locked) inFlight.add(id);
  const moved = new Set();
  const uncertain = [];
  let processed = 0, checked = 0;
  try {
    for (const group of recycleGroups(rows)) {
      const keepers = new Map();
      const verified = [];
      async function verify(p) {
        await assertSource(p);
        if ((await sha256(p.path)) !== p.digest) throw new Error('Файл изменён');
        return p;
      }
      // Bound disk reads. Shared survivors need just one full read per group.
      for (let i = 0; i < group.length; i += 3) {
        const results = await Promise.allSettled(group.slice(i, i + 3).map(async p => {
          await verify(p);
          if (p.copy_keeper == null) return { p };
          const keeper = read.get(p.copy_keeper, access);
          if (!keeper || keeper.decision === 'discard' || keeper.path === p.path ||
              keeper.digest !== p.digest) throw new Error('Сохранённая копия недоступна');
          if (!keepers.has(keeper.id)) keepers.set(keeper.id, verify(keeper));
          return { p, keeper: await keepers.get(keeper.id) };
        }));
        checked += results.length;
        progress({ processed, checked });
        for (const result of results) if (result.status === 'fulfilled') verified.push(result.value);
      }
      // Check sources and decisions again after the slow reads, immediately
      // before handing the batch to Windows. Never re-submit a partial batch.
      const ready = await Promise.allSettled(verified.map(async ({ p, keeper }) => {
        if (keeper) await assertSource(keeper);
        await assertSource(p);
        return { p, keeper };
      }));
      const batch = [];
      for (const result of ready) {
        if (result.status !== 'fulfilled') continue;
        const { p, keeper } = result.value;
        if (keeper) {
          const current = read.get(keeper.id, access);
          if (!current || current.path !== keeper.path || current.decision === 'discard' ||
              current.digest !== p.digest || current.modified !== keeper.modified ||
              current.size !== keeper.size) continue;
        }
        try {
          const current = check(p);
          if (current.path === p.path && current.digest === p.digest &&
              current.copy_keeper === p.copy_keeper) batch.push(p);
        } catch { /* Selection changed during verification. */ }
      }
      if (!batch.length) {
        processed += group.length;
        progress({processed, checked});
        continue;
      }
      let receipts;
      let reported = 0;
      try {
        receipts = await remove(batch.map(p => p.path), { glob: false, rows: batch,
          receipt: () => progress({ processed: processed + ++reported, checked }) });
      } catch {
        receipts = new Set();
      }
      const missing = new Set(await confirmedMissing(batch));
      const gone = batch.map(p => missing.has(p) && receipts?.has(p.id));
      for (const [i, p] of batch.entries()) {
        if (!gone[i] && (missing.has(p) || !await stat(p.path).catch(() => null)))
          uncertain.push(p.id);
      }
      processed += group.length;
      progress({ processed, checked });
      transaction(db, () => {
        const original = db.prepare('SELECT * FROM photos WHERE id=? AND digest=? AND path=? AND size=? AND modified=?');
        batch.forEach((p, i) => {
          if (!gone[i]) return;
          const row = original.get(p.id, p.digest, p.path, p.size, p.modified);
          if (row) {
            archiveDecision(db, row);
            forgetPhoto(db, row);
          }
          moved.add(p.id);
        });
        if (gone.some(Boolean)) clearHistory(db, batch.filter((_, i) => gone[i]).map(p => p.id));
      });
      if (uncertain.length) break;
    }
  } finally {
    for (const id of locked) inFlight.delete(id);
  }
  if (previews && moved.size) await cleanRecycled(db, previews);
  const failed = rows.filter(p => !moved.has(p.id));
  return { changed: moved.size, uncertain, failed: failed.map(p => p.name), failedIds: failed.map(p => p.id) };
}

// Keep command lines within Windows limits and avoid holding small files
// behind gigabytes of hash checks. The HTTP request is already capped at 32.
function* recycleGroups(rows) {
  let group = [], bytes = 0, chars = 0;
  for (const p of rows) {
    if (group.length && (bytes + p.size > 128 * 1024 * 1024 || chars + p.path.length + 3 > 30000)) {
      yield group;
      group = [];
      bytes = chars = 0;
    }
    group.push(p);
    bytes += p.size;
    chars += p.path.length + 3;
  }
  if (group.length) yield group;
}
