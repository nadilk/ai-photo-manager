import { privateAssessment } from './selection.js';
import { archiveDecision } from './review-learning.js';
import { removePreviews } from './playback.js';
import trash from 'trash';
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

export function privateRevision(photo) {
  const facts = typeof photo.facts === 'string' ? JSON.parse(photo.facts) : photo.facts;
  return facts && !facts.issues?.includes('truncated') ? privateAssessment(facts, photo) : null;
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

function clearHistory(db, ids) {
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

export async function reviewBatch(db, body, access, remove = trash, previews) {
  const { items, action } = body ?? {};
  if (action === 'undo' && [0, 1].includes(access))
    return undoDecision(db, access, body.undoId, inFlight);
  if (action === 'copies' && access === 0) return stageCopies(db, body);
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
      const revise = db.prepare('UPDATE photos SET manual_private=1,score=?,suggested=?,facts=? WHERE id=?');
      for (const row of rows) {
        const revised = !access && privateRevision(row);
        if (revised) revise.run(revised.score, revised.suggested, revised.facts, row.id);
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
        transaction(db, () => {
          const original = db.prepare('SELECT * FROM photos WHERE id=? AND digest=? AND path=? AND size=? AND modified=?')
            .get(p.id, p.digest, p.path, p.size, p.modified);
          if (original) {
            archiveDecision(db, original);
            forgetPhoto(db, original);
          }
        });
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
    clearHistory(db, gone);
  }
  if (previews && changed) await cleanRecycled(db, previews);
  return { changed, failed, failedIds };
}
