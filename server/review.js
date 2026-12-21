import trash from 'trash';
import { stat } from 'node:fs/promises';
import { assertSource } from './files.js';
import { sha256 } from './media.js';
import { transaction, visibility } from './db.js';
import { reviewLimit } from '../shared/library.js';

function conflict(message) {
  throw Object.assign(new Error(message), { statusCode: 409 });
}
const inFlight = new Set();

export async function reviewBatch(db, body, access, remove = trash) {
  const { items, action } = body ?? {};
  const recycle = action === 'recycle';
  if (
    !Array.isArray(items) ||
    !items.length ||
    items.length > reviewLimit ||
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
  const rows = items.map(check);
  if (rows.some((p) => inFlight.has(p.id))) conflict('Эти файлы уже обрабатываются.');
  if (!recycle) {
    const update = db.prepare('UPDATE photos SET decision=? WHERE id=?');
    transaction(db, () => {
      for (const p of rows) update.run(action === 'restore' ? null : action, p.id);
    });
    return { changed: rows.length };
  }
  for (const p of rows) inFlight.add(p.id);
  let changed = 0;
  const failed = [];
  try {
    for (const p of rows) {
      try {
        await assertSource(p);
        if ((await sha256(p.path)) !== p.digest) throw new Error('Файл изменён');
        await assertSource(p);
        const current = check(p);
        if (current.path !== p.path || current.digest !== p.digest) throw new Error('Файл заменён');
        await remove([p.path], { glob: false });
        const gone = await stat(p.path).then(
          () => false,
          (e) => e.code === 'ENOENT',
        );
        if (!gone) throw new Error('Файл остался на месте');
        db.prepare(
          'UPDATE photos SET present=0,decision=NULL WHERE id=? AND digest=? AND path=?',
        ).run(p.id, p.digest, p.path);
        changed++;
      } catch {
        failed.push(p.name);
      }
    }
  } finally {
    for (const p of rows) inFlight.delete(p.id);
  }
  return { changed, failed };
}
