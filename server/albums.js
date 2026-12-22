import { categories } from '../shared/library.js';
import { transaction } from './db.js';
import { listPhotos } from './catalog.js';
import { conflict } from './review-history.js';

const stale = () => conflict('Альбом или выбор изменился. Обновите страницу.');

function checkItems(db, items, filter) {
  if (!Array.isArray(items) || !items.length ||
      !['all', 'album', 'category', 'favourites', 'videos'].includes(filter?.scope)) stale();
  const valid = new Map(listPhotos(db, filter, { selection: true }).items.map(p => [p.id, p]));
  const ids = new Set();
  for (const item of items) {
    const p = valid.get(item?.id);
    if (!p || ids.has(p.id) || item.modified !== p.modified || item.size !== p.size ||
        item.decision !== p.decision || p.visibility !== 0 || p.decision === 'discard') stale();
    ids.add(p.id);
  }
  return ids;
}

export function editCollection(db, body) {
  const { kind, action, items, filter } = body ?? {};
  const topic = kind === 'category';
  if (kind !== 'album' && !topic) stale();
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  let key = String(body.key ?? '');
  return transaction(db, () => {
    if (['create','rename'].includes(action) && (!title || title.length > 100))
      conflict('Введите название до 100 символов.');
    if (topic) {
      if (!Object.hasOwn(categories, key) || !['rename','cover','auto','reset'].includes(action)) stale();
    } else if (action === 'create') {
      key = String(db.prepare('INSERT INTO albums(title) VALUES(?)').run(title).lastInsertRowid);
    } else if (!/^[1-9]\d*$/.test(key) || !db.prepare('SELECT 1 FROM albums WHERE id=?').get(key)) stale();

    const result = { key, changed: 0 };
    if (action === 'create' && !items?.length) return result;
    if (action === 'rename' || action === 'reset') {
      if (topic) db.prepare(`INSERT INTO collection_options(kind,key,title) VALUES(?,?,?)
        ON CONFLICT(kind,key) DO UPDATE SET title=excluded.title`).run(kind, key, title || null);
      else db.prepare('UPDATE albums SET title=? WHERE id=?').run(title, key);
    } else if (action === 'delete') {
      db.prepare('DELETE FROM collection_options WHERE kind=? AND key=?').run(kind, key);
      db.prepare('DELETE FROM albums WHERE id=?').run(key);
    } else if (action === 'auto' || action === 'cover') {
      let cover = null;
      if (action === 'cover') {
        if (filter?.scope !== kind || String(filter.key) !== key || items?.length !== 1) stale();
        cover = [...checkItems(db, items, filter)][0];
      }
      db.prepare(`INSERT INTO collection_options(kind,key,cover) VALUES(?,?,?)
        ON CONFLICT(kind,key) DO UPDATE SET cover=excluded.cover`).run(kind, key, cover);
    } else if (['create','add','remove'].includes(action)) {
      const remove = action === 'remove';
      if (remove && (filter?.scope !== 'album' || String(filter.key) !== key)) stale();
      const ids = checkItems(db, items, filter);
      const edit = db.prepare(remove ? 'DELETE FROM album_items WHERE album=? AND photo=?'
        : 'INSERT OR IGNORE INTO album_items(album,photo) VALUES(?,?)');
      for (const id of ids) result.changed += edit.run(key, id).changes;
      if (remove) db.prepare(`UPDATE collection_options SET cover=NULL WHERE kind='album' AND key=?
        AND NOT EXISTS(SELECT 1 FROM album_items WHERE album=? AND photo=cover)`).run(key, key);
    } else stale();
    return result;
  });
}
