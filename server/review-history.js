import { reviewExample } from './review-learning.js';
import { transaction, visibility } from './db.js';

export function conflict(message) {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

export function lastReview(db, access) {
  return (
    db
      .prepare(
        `SELECT id,action,json_array_length(changes) AS count FROM review_history
    WHERE access=? ORDER BY id DESC LIMIT 1`,
      )
      .get(access) ?? null
  );
}

// Call in a write transaction. A batch of decisions always forms one undo step.
// No paths, names or thumbnails are retained here.
export function applyDecisions(db, access, action, changes) {
  const update = db.prepare('UPDATE photos SET decision=?,copy_keeper=?,review_example=? WHERE id=?');
  const individual = !access && changes.length === 1 && ['keep', 'discard'].includes(action);
  const snapshot = [];
  for (const { photo, decision, keeper = null } of changes) {
    if (photo.decision === decision) continue;
    const { id, size, modified, decision: before, copy_keeper: previousKeeper } = photo;
    const example = individual ? reviewExample(db, photo, decision) : null;
    update.run(decision, keeper, example, id);
    snapshot.push({ id, size, modified, before, previousKeeper, after: decision, example: photo.review_example });
  }
  if (snapshot.length) {
    db.prepare('INSERT INTO review_history(access,action,changes) VALUES(?,?,?)').run(
      access,
      action,
      JSON.stringify(snapshot),
    );
    db.prepare(
      `DELETE FROM review_history WHERE access=? AND id NOT IN
      (SELECT id FROM review_history WHERE access=? ORDER BY id DESC LIMIT 30)`,
    ).run(access, access);
  }
  return { changed: snapshot.length, undo: lastReview(db, access) };
}

export function undoDecision(db, access, id, busy) {
  const outcome = transaction(db, () => {
    const record = db
      .prepare('SELECT * FROM review_history WHERE access=? ORDER BY id DESC LIMIT 1')
      .get(access);
    if (!record || record.id !== id) conflict('Решения изменились. Обновите список.');
    const changes = JSON.parse(record.changes);
    if (changes.some((item) => busy.has(item.id)))
      conflict('Дождитесь окончания обработки файлов.');
    const valid =
      db.prepare(`SELECT 1 FROM photos p WHERE id=? AND size=? AND modified=? AND decision IS ?
      AND present AND available AND media_state='ready' AND favourite=0 AND ${visibility}=?`);
    db.prepare('DELETE FROM review_history WHERE id=?').run(id);
    // Drop a stale step rather than partially reversing it or trapping the user behind it.
    if (!changes.every((c) => valid.get(c.id, c.size, c.modified, c.after, access))) return null;
    const restore = db.prepare('UPDATE photos SET decision=?,copy_keeper=?,review_example=? WHERE id=?');
    for (const c of changes) restore.run(c.before, c.previousKeeper, c.example ?? null, c.id);
    return { changed: changes.length, focus: changes[0].id, undo: lastReview(db, access) };
  });
  if (!outcome) conflict('Файлы изменились. Отменить это решение целиком уже нельзя.');
  return outcome;
}
