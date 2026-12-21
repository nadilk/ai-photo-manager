import trash from 'trash';
import { stat } from 'node:fs/promises';
import { assertSource } from './files.js';
import { sha256 } from './media.js';
import { transaction, visibility } from './db.js';
import { recycleBatchSize } from '../shared/library.js';
import { listPhotos } from './catalog.js';
import { applyDecisions, conflict, undoDecision } from './review-history.js';
import { stageCopies } from './review-copies.js';

const inFlight = new Set();

export async function reviewBatch(db, body, access, remove = trash) {
  const { items, action } = body ?? {};
  if (action === 'undo' && [0, 1].includes(access))
    return undoDecision(db, access, body.undoId, inFlight);
  if (action === 'copies' && access === 0) return stageCopies(db, body);
  const recycle = action === 'recycle';
  if (
    !Array.isArray(items) ||
    !items.length ||
    (recycle && items.length > recycleBatchSize) ||
    !['keep', 'discard', 'restore', 'recycle'].includes(action) ||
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
      row.size !== item.size ||
      row.modified !== item.modified ||
      row.decision !== item.decision ||
      (action !== 'restore' && action !== 'keep' && row.favourite) ||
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
  for (const p of rows) inFlight.add(p.id);
  let changed = 0;
  const failed = [];
  const failedIds = [];
  try {
    for (const p of rows) {
      try {
        await assertSource(p);
        if ((await sha256(p.path)) !== p.digest) throw new Error('Файл изменён');
        if (p.copy_keeper != null) {
          const keeper = read.get(p.copy_keeper, access);
          if (
            !keeper ||
            keeper.decision === 'discard' ||
            keeper.path === p.path ||
            keeper.digest !== p.digest
          )
            throw new Error('Сохранённая копия недоступна');
          await assertSource(keeper);
          if ((await sha256(keeper.path)) !== p.digest)
            throw new Error('Сохранённая копия изменена');
          await assertSource(keeper);
          const again = read.get(keeper.id, access);
          if (!again || again.path !== keeper.path || again.decision === 'discard')
            throw new Error('Копия недоступна');
        }
        await assertSource(p);
        const current = check(p);
        if (
          current.path !== p.path ||
          current.digest !== p.digest ||
          current.copy_keeper !== p.copy_keeper
        )
          throw new Error('Файл заменён');
        await remove([p.path], { glob: false });
        const gone = await stat(p.path).then(
          () => false,
          (e) => e.code === 'ENOENT',
        );
        if (!gone) throw new Error('Файл остался на месте');
        db.prepare(
          `UPDATE photos SET present=0,decision=NULL,
             review_example=CASE review_example WHEN 'discard' THEN 'recycled'
               WHEN 'discard:series' THEN 'recycled:series' END
           WHERE id=? AND digest=? AND path=?`,
        ).run(p.id, p.digest, p.path);
        changed++;
      } catch {
        failed.push(p.name);
        failedIds.push(p.id);
      }
    }
  } finally {
    for (const p of rows) inFlight.delete(p.id);
  }
  if (changed) {
    const gone = rows.filter((row) => !failedIds.includes(row.id)).map((row) => row.id);
    db.prepare(
      `DELETE FROM review_history WHERE access=? AND EXISTS (
       SELECT 1 FROM json_each(changes) WHERE json_extract(value,'$.id') IN (SELECT value FROM json_each(?))
    )`,
    ).run(access, JSON.stringify(gone));
  }
  return { changed, failed, failedIds };
}
