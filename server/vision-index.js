import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { getSetting, openDatabase, previewKey, transaction, visibility } from './db.js';
import { openVision, unit } from './vision.js';

function addSample(groups, person, vector) {
  const item = groups.get(person) ?? { sum: new Float32Array(vector.length) };
  for (let i = 0; i < vector.length; i++) item.sum[i] += vector[i];
  item.center = unit(item.sum);
  groups.set(person, item);
}
function match(groups, vector, excluded) {
  let best = null,
    score = 0.48,
    second = 0;
  for (const [id, { center }] of groups) {
    if (excluded.has(id)) continue;
    let sim = 0;
    for (let i = 0; i < vector.length; i++) sim += vector[i] * center[i];
    if (sim > score) {
      second = best ? score : second;
      best = id;
      score = sim;
    } else second = Math.max(second, sim);
  }
  return score - second > 0.035 ? best : null;
}

export async function indexVision({ database, previews, tools }, publish, max = Infinity) {
  const db = openDatabase(database);
  const engine = await openVision(tools);
  const groups = new Map();
  const reload = () => {
    groups.clear();
    for (const f of db
      .prepare(
        `SELECT person,vector FROM faces f JOIN photos p ON p.id=f.photo
      WHERE person IS NOT NULL AND p.present AND p.available AND ${visibility}=0`,
      )
      .iterate()) {
      addSample(groups, f.person, new Float32Array(Uint8Array.from(f.vector).buffer));
    }
  };
  reload();
  let revision = getSetting(db, 'peopleVersion', '0');
  const batch = db.prepare(`SELECT p.id,p.size,p.modified,p.digest,${visibility} as visible,v.photo
    FROM photos p LEFT JOIN vision v ON p.id=v.photo WHERE p.present AND p.available AND p.kind='photo'
    AND p.media_state='ready' AND (v.photo IS NULL OR (v.faces_done=0 AND ${visibility}=0 AND v.error IS NULL))
    ORDER BY (${visibility}=0) DESC, p.taken DESC,p.id DESC LIMIT 48`);
  const current = db.prepare(
    `SELECT ${visibility} as visible FROM photos p WHERE id=? AND digest=? AND present AND available`,
  );
  const save = db.prepare(`INSERT INTO vision(photo,embedding,faces_done) VALUES(?,?,?)
    ON CONFLICT(photo) DO UPDATE SET faces_done=excluded.faces_done, error=NULL`);
  const failure = db.prepare(
    `INSERT INTO vision(photo,error) VALUES(?,?) ON CONFLICT(photo) DO UPDATE SET error=excluded.error`,
  );
  const newPerson = db.prepare('INSERT INTO people DEFAULT VALUES');
  const insert = db.prepare(
    'INSERT INTO faces(photo,person,x,y,w,h,quality,vector) VALUES(?,?,?,?,?,?,?,?)',
  );
  let processed = 0;
  while (processed < max) {
    const paused = () => getSetting(db, 'paused', '0') === '1';
    const rows = paused() ? [] : batch.all();
    if (!rows.length) {
      if (max !== Infinity) break;
      publish({ visionActive: false });
      await delay(5000);
      continue;
    }
    for (const p of rows) {
      if (paused() || processed >= max) break;
      const file = path.join(previews, previewKey(p) + '.webp');
      try {
        const vector = p.photo ? null : await engine.embed(file);
        const faces = p.visible === 0 ? await engine.faces(file) : null;
        transaction(db, () => {
          const now = current.get(p.id, p.digest);
          if (!now) return;
          const visible = now.visible === 0 && faces !== null;
          save.run(p.id, vector && Buffer.from(vector.buffer), Number(visible));
          if (!visible) return;
          const version = getSetting(db, 'peopleVersion', '0');
          if (version !== revision) {
            reload();
            revision = version;
          }
          const used = new Set();
          for (const f of faces) {
            const person = match(groups, f.vector, used) ?? newPerson.run().lastInsertRowid;
            insert.run(p.id, person, f.x, f.y, f.w, f.h, f.quality, Buffer.from(f.vector.buffer));
            addSample(groups, person, f.vector);
            used.add(person);
          }
        });
      } catch (e) {
        if (current.get(p.id, p.digest)) failure.run(p.id, e.message.slice(0, 180));
      }
      processed++;
    }
    publish({ visionActive: true });
  }
  db.close();
}

if (parentPort) await indexVision(workerData, (status) => parentPort.postMessage(status));
