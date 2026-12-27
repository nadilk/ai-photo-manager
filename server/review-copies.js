import { createHash } from 'node:crypto';
import { transaction, visibility } from './db.js';
import { applyDecisions, conflict } from './review-history.js';

// Only public, available, byte-identical files. Neither visual neighbours
// nor hidden, discarded or personally protected files can be staged here.
export function copyPlan(db) {
  const rows = db
    .prepare(
      `SELECT p.id,p.edit_revision,p.path,p.digest,p.size,p.modified,p.decision,p.copy_keeper,
    p.duplicate_of,p.favourite,p.personal FROM photos p
    WHERE p.present AND p.available AND p.media_state='ready' AND ${visibility}=0
      AND p.decision IS NOT 'discard' AND length(p.digest)=64
      AND (p.duplicate_of IS NOT NULL OR p.id IN (SELECT duplicate_of FROM photos WHERE duplicate_of IS NOT NULL))
    ORDER BY p.id`,
    )
    .all();
  const groups = [];
  for (const members of Map.groupBy(rows, (r) => r.digest).values()) {
    const primary = members.find((r) => !r.duplicate_of);
    if (!primary) continue;
    const locked = (p) => p.favourite || p.personal === 'keep' || p.decision === 'keep';
    const copies = members.filter(
      (p) => p.duplicate_of === primary.id && p.size === primary.size && !locked(p),
    );
    if (!copies.length) continue;
    groups.push({ fixed: !!locked(primary), files: [primary, ...copies] });
    // Bound both payload and work inside the transaction. Subsequent groups
    // are available on reopening the preview, with a new revision.
    if (groups.length === 500) break;
  }
  const revision = createHash('sha256').update(JSON.stringify(groups)).digest('hex');
  return { revision, groups };
}

export function previewCopies(db) {
  const { revision, groups } = copyPlan(db);
  return {
    revision,
    groups: groups.map(({ fixed, files }) => ({
      fixed,
      files: files.map(({ id, path, size, modified }) => ({ id, path, size, modified })),
    })),
  };
}

export function stageCopies(db, body, busy = new Set()) {
  const { revision, keep } = body;
  if (
    !Array.isArray(keep) ||
    !keep.length ||
    keep.length > 500 ||
    new Set(keep).size !== keep.length
  )
    conflict('Проверьте выбранные группы.');
  return transaction(db, () => {
    const plan = copyPlan(db);
    if (revision !== plan.revision) conflict('Список копий изменился. Откройте сравнение заново.');
    const selected = new Set(keep);
    const changes = [];
    let count = 0,
      discarded = 0;
    for (const { fixed, files } of plan.groups) {
      const survivor = files.find((p) => selected.has(p.id));
      if (!survivor) continue;
      if (files.some(p => busy.has(p.id))) conflict('Эти файлы уже обрабатываются.');
      if (fixed && survivor !== files[0]) conflict('Защищённую фотографию нельзя отметить на удаление.');
      count++;
      for (const photo of files) {
        if (photo === survivor) {
          if (!fixed) changes.push({ photo, decision: 'keep' });
        } else {
          discarded++;
          changes.push({ photo, decision: 'discard', keeper: survivor.id });
        }
      }
    }
    if (count !== keep.length) conflict('В каждой группе нужно оставить один файл.');
    return { ...applyDecisions(db, 0, 'copies', changes), discarded };
  });
}
