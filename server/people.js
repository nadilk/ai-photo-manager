import { getSetting, setSetting, transaction, visibility } from './db.js';
import { collections } from './catalog.js';

function invalid(message) {
  return Object.assign(new Error(message), { status: 409 });
}

export function bumpPeople(db) {
  setSetting(db, 'peopleVersion', String(Number(getSetting(db, 'peopleVersion', '0')) + 1));
}

function protect(db, ids) {
  db.prepare('INSERT OR IGNORE INTO people_locked(person) SELECT value FROM json_each(?)').run(
    JSON.stringify(ids),
  );
}

export function overlap(db, ids) {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM faces WHERE person IN (SELECT value FROM json_each(?))
    GROUP BY photo HAVING count(*)>1 LIMIT 1`,
      )
      .get(JSON.stringify(ids)),
  );
}

function validateSelection(ids, list) {
  if (
    !Array.isArray(ids) ||
    ids.length < 2 ||
    ids.length > 100 ||
    new Set(ids).size !== ids.length ||
    ids.some((key) => !list.some((p) => p.key === key))
  )
    throw invalid('Выберите разные портреты.');
}

// Face embeddings are unit vectors. Use independent public portraits as references,
// so a mistaken match on the shared photo cannot vote for itself.
function sharedPhotos(db, ids, list) {
  validateSelection(ids, list);
  const selected = JSON.stringify(ids);
  const shared = db
    .prepare(
      `WITH shared AS (
    SELECT photo FROM faces WHERE person IN (SELECT value FROM json_each(?))
    GROUP BY photo HAVING count(*)>1)
    SELECT f.id,f.photo,f.person,f.quality,f.vector,
      (${visibility}=0 AND p.available AND p.present AND p.media_state='ready'
      AND coalesce(p.decision,'')!='discard' AND p.duplicate_of IS NULL) AS visible
    FROM shared JOIN faces f USING(photo) JOIN photos p ON p.id=f.photo
    WHERE f.person IN (SELECT value FROM json_each(?)) ORDER BY f.photo,f.quality DESC,f.id`,
    )
    .all(selected, selected);
  if (!shared.length) return [];
  const groups = Map.groupBy(shared, (face) => face.photo);
  const covers = list.filter((p) => ids.includes(p.key) && !groups.has(p.cover)).map((p) => p.face);
  const embedding = (f) => new Float32Array(Uint8Array.from(f.vector).buffer);
  const references = db
    .prepare('SELECT vector FROM faces WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(covers))
    .map(embedding);
  function score(face) {
    const vector = embedding(face);
    let total = 0;
    for (const ref of references) {
      for (let i = 0; i < vector.length; i++) total += vector[i] * ref[i];
    }
    return total;
  }
  return Array.from(groups, ([photo, candidates]) => {
    const ranked = candidates.map((face) => ({ ...face, score: score(face) }));
    ranked.sort((a, b) => b.score - a.score);
    return { photo, candidates, keep: ranked[0].id, visible: !!candidates[0].visible };
  });
}

export function previewMerge(db, ids) {
  return sharedPhotos(db, ids, collections(db, 'person'))
    .filter((group) => group.visible)
    .map(({ photo, candidates, keep }) => ({ photo, faces: candidates.map((f) => f.id), keep }));
}

// Caller holds an IMMEDIATE transaction. Save exact face IDs so undo never rewrites later additions.
export function mergeGroups(db, ids, name, automatic, detached = []) {
  const [target, ...sources] = ids;
  const old = db.prepare('SELECT name FROM people WHERE id=?').get(target).name;
  const select = db.prepare('SELECT id FROM faces WHERE person=?');
  const parts = sources.map((person) => ({ person, faces: select.all(person).map((f) => f.id) }));
  if (parts.some((p) => !p.faces.length))
    throw invalid('Список людей изменился. Обновите страницу.');
  if (detached.length) {
    // Retain every detection for undo, but train the merged group on one face per photo.
    for (const [person, faces] of Map.groupBy(detached, (f) => f.person)) {
      parts.push({ person, faces: [], detached: faces.map((f) => f.id) });
    }
    db.prepare('UPDATE faces SET person=NULL WHERE id IN (SELECT value FROM json_each(?))').run(
      JSON.stringify(detached.map((f) => f.id)),
    );
  }
  const applied = name || old;
  db.prepare(
    'INSERT INTO people_merges(target,parts,previous_name,applied_name,automatic) VALUES(?,?,?,?,?)',
  ).run(target, JSON.stringify(parts), old, applied, Number(automatic));
  db.prepare('UPDATE faces SET person=? WHERE person IN (SELECT value FROM json_each(?))').run(
    target,
    JSON.stringify(sources),
  );
  db.prepare('UPDATE people SET name=? WHERE id=?').run(applied, target);
  if (!automatic) protect(db, ids);
  bumpPeople(db);
}

function undoMerge(db, person, id) {
  const last = db
    .prepare('SELECT * FROM people_merges WHERE target=? AND undone=0 ORDER BY id DESC LIMIT 1')
    .get(person);
  if (!last || last.id !== id)
    throw invalid('Список объединений изменился. Откройте карточку заново.');
  const parts = JSON.parse(last.parts);
  const restore = db.prepare(
    'UPDATE faces SET person=? WHERE person=? AND id IN (SELECT value FROM json_each(?))',
  );
  for (const part of parts) restore.run(part.person, person, JSON.stringify(part.faces));
  const reattach = db.prepare(
    'UPDATE faces SET person=? WHERE person IS NULL AND id IN (SELECT value FROM json_each(?))',
  );
  for (const part of parts) {
    if (part.detached) reattach.run(part.person, JSON.stringify(part.detached));
  }
  db.prepare('UPDATE people SET name=? WHERE id=? AND name IS ?').run(
    last.previous_name,
    person,
    last.applied_name,
  );
  db.prepare('UPDATE people_merges SET undone=1 WHERE id=?').run(id);
  protect(db, [person, ...parts.map((x) => x.person)]);
}

export function editPerson(db, id, body = {}) {
  if (!body || typeof body !== 'object') throw invalid('Нужно выбрать действие.');
  transaction(db, () => {
    const list = collections(db, 'person', body.hidden === false);
    if (!list.some((p) => p.key === id)) throw invalid('Портрет больше не доступен.');
    if (typeof body.hidden === 'boolean') {
      db.prepare(
        body.hidden
          ? 'INSERT OR IGNORE INTO people_hidden(person) VALUES(?)'
          : 'DELETE FROM people_hidden WHERE person=?',
      ).run(id);
      protect(db, [id]);
    } else if (body.undo) {
      undoMerge(db, id, body.undo);
    } else if (body.exclude) {
      const changed = db
        .prepare(
          `UPDATE faces SET person=NULL WHERE person=? AND photo IN
        (SELECT p.id FROM photos p WHERE p.id=? AND ${visibility}=0 AND p.present AND p.available)`,
        )
        .run(id, Number(body.exclude));
      if (!changed.changes) throw invalid('Фото не найдено.');
      protect(db, [id]);
    } else {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length > 60) throw invalid('Имя слишком длинное.');
      if (body.merge) {
        const ids = Array.isArray(body.merge) ? [id, ...body.merge] : [Number(body.merge), id];
        const shared = sharedPhotos(db, ids, list);
        const detached = shared.flatMap(({ photo, candidates, visible, keep }) => {
          const choice = visible && body.keep?.[photo];
          const winner = candidates.some((f) => f.id === choice) ? choice : keep;
          return candidates.filter((f) => f.id !== winner);
        });
        const original = list.find((p) => ids.includes(p.key) && p.title);
        return mergeGroups(db, ids, name || original?.title, false, detached);
      }
      if (!name) throw invalid('Введите имя.');
      db.prepare('UPDATE people SET name=? WHERE id=?').run(name, id);
      protect(db, [id]);
    }
    bumpPeople(db);
  });
}
