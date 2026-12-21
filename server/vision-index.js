import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { getSetting, openDatabase, previewKey, transaction, visibility } from './db.js';
import { openVision } from './vision.js';
import { measurePortraits } from './portrait-quality.js';
import { measureSeriesEyes } from './series-eyes.js';

import { addSample, match, readGroups, consolidate } from './face-groups.js';

export async function indexVision({ database, previews, tools }, publish, max = Infinity) {
  const db = openDatabase(database);
  const engine = await openVision(tools);
  let groups, revision;
  const changed = new Set();
  function reload() {
    revision = getSetting(db, 'peopleVersion', '0');
    groups = readGroups(db);
  }
  reload();
  let initial = true;
  let nextCheck = 0;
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
  let nextEyes = 0;
  while (processed < max) {
    const paused = () => getSetting(db, 'paused', '0') === '1';
    if (!paused() && (initial || (changed.size && Date.now() >= nextCheck))) {
      if (!initial) reload();
      if (consolidate(db, groups, initial ? null : changed)) {
        reload();
        // A stronger profile may now be supported by two independent views.
        if (initial && consolidate(db, groups)) reload();
        publish({ visionActive: true });
      }
      initial = false;
      changed.clear();
      nextCheck = Date.now() + 60000;
    }
    const rows = paused() ? [] : batch.all();
    // Keep quality checks moving even during a long initial CLIP index.
    let measured = !paused() && (await measurePortraits(db, previews, paused));
    if (!paused() && !measured && Date.now() >= nextEyes) {
      try {
        measured = await measureSeriesEyes(db, previews, paused, engine.eyeOpening);
      } catch (error) {
        nextEyes = Date.now() + 60000;
        console.warn('Проверка глаз в серии', error.code ?? error.name);
      }
    }
    if (!rows.length) {
      if (measured) {
        publish({ visionActive: true });
        continue;
      }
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
          if (version !== revision) reload();
          const used = new Set();
          for (const f of faces) {
            const person = match(groups, f.vector, used) ?? newPerson.run().lastInsertRowid;
            insert.run(p.id, person, f.x, f.y, f.w, f.h, f.quality, Buffer.from(f.vector.buffer));
            addSample(groups, person, f.vector, f.quality);
            changed.add(person);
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
