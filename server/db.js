import { eligibleVideo, originOutcome } from './video-origin.js';
import { DatabaseSync } from 'node:sqlite';
import { browseTopics } from './topics.js';

export const visibility = 'coalesce(p.manual_private, p.private, -1)';
export const reviewReason = `CASE WHEN p.duplicate_of IS NOT NULL THEN 'copies'
  WHEN p.learned_review=1 THEN 'learned'
  WHEN p.personal='review' OR p.utility_reason IS NOT NULL OR json_extract(p.facts,'$.selection.purpose') IN ('inspection','diagnostic','fragment','accidental') THEN 'utility' ELSE 'quality' END`;
// Index only local evidence. A sibling's latest keep decision must still
// participate in the live query, including when projecting a rule preview.
const candidates = `p.decision IS NULL AND p.favourite=0 AND p.personal IS NOT 'keep'
    AND (p.duplicate_of IS NOT NULL OR p.for_review=1)`;
// Shared by counts, list filters and offline evaluation. Do not recommend
// every member of a copy group at once, even if the primary has a defect.
function reviewFrom(source) {
  const sibling = `FROM ${source} copy WHERE copy.duplicate_of=p.id AND copy.present AND copy.available
    AND copy.digest=p.digest AND coalesce(copy.manual_private,copy.private,-1)=${visibility}`;
  return `${candidates}
    AND (p.duplicate_of IS NOT NULL OR
      NOT EXISTS (SELECT 1 ${sibling}) OR EXISTS (SELECT 1 ${sibling}
        AND copy.decision IS NOT 'discard'
        AND (copy.decision='keep' OR copy.favourite OR copy.personal='keep'))
    )`;
}
export const review = reviewFrom('photos');
export const projectedReview = reviewFrom('projected');
export const forReview = `(CASE personal WHEN 'review' THEN 1 WHEN 'keep' THEN 0
        ELSE coalesce(learned_review, max(suggested,
          utility_reason IS NOT NULL AND decision IS NULL AND favourite=0)) END)`;
// changed counts affirmative comparisons. NULL = unseen, 0 = no change,
// 1 = needs the reverse comparison, 2 = confirmed, -1 = unavailable.
export const pendingSeriesCheck = '(changed IS NULL OR changed=1)';

export function openDatabase(file) {
  const db = new DatabaseSync(file);
  db.function('origin_outcome', { deterministic: true }, originOutcome);
  db.function('eligible_video', { deterministic: true }, eligibleVideo);
  db.function('browse_topics', { deterministic: true }, browseTopics);
  db.exec('PRAGMA busy_timeout=5000');
  // Only the rescan transaction may exempt a verified timestamp change.
  // Upgrade old trigger definitions together, including on an existing catalog.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='verified_moves'").get()) {
    transaction(db, () => {
      db.exec('CREATE TABLE IF NOT EXISTS verified_moves(photo INTEGER PRIMARY KEY)');
      for (const name of ['clear_video_origin', 'clear_membership', 'clear_vision',
        'clear_series_check', 'invalidate_utility', 'clear_review_example', 'invalidate_prediction'])
        db.exec('DROP TRIGGER IF EXISTS ' + name);
    });
  }
  const changed = '(OLD.size!=NEW.size OR (OLD.modified!=NEW.modified AND NOT EXISTS ' +
    '(SELECT 1 FROM verified_moves WHERE photo=OLD.id)))';
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL UNIQUE,
      scanned_at INTEGER,
      warning TEXT
    );
    CREATE TABLE IF NOT EXISTS photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      modified INTEGER NOT NULL,
      kind TEXT NOT NULL,
      available INTEGER NOT NULL DEFAULT 1,
      present INTEGER NOT NULL DEFAULT 1,
      media_state TEXT NOT NULL DEFAULT 'pending',
      analysis_state TEXT NOT NULL DEFAULT 'pending',
      media_error TEXT,
      analysis_error TEXT,
      width INTEGER, height INTEGER,
      taken TEXT, taken_ms INTEGER, lat REAL, lon REAL,
      country TEXT, city TEXT,
      geo_state INTEGER NOT NULL DEFAULT 0,
      digest TEXT, signature TEXT, focus REAL,
      facts TEXT, label TEXT, category TEXT, analysis_model TEXT,
      private INTEGER, score REAL, suggested INTEGER NOT NULL DEFAULT 0,
      duplicate_of INTEGER, series_id INTEGER, event_id INTEGER,
      favourite INTEGER NOT NULL DEFAULT 0,
      manual_private INTEGER, manual_category TEXT, decision TEXT,
      UNIQUE(source_id, path)
    );
    CREATE INDEX IF NOT EXISTS photos_media_queue ON photos(media_state, present, available, id);
    CREATE INDEX IF NOT EXISTS photos_model_queue ON photos(analysis_state, media_state, present, id);
    CREATE INDEX IF NOT EXISTS photos_date ON photos(taken_ms DESC, id DESC);
    CREATE INDEX IF NOT EXISTS photos_groups ON photos(series_id, event_id);
    CREATE INDEX IF NOT EXISTS photos_events ON photos(event_id);
    CREATE INDEX IF NOT EXISTS photos_digest ON photos(digest);
    CREATE INDEX IF NOT EXISTS photos_copies ON photos(duplicate_of) WHERE duplicate_of IS NOT NULL;
    CREATE INDEX IF NOT EXISTS photos_prepare ON photos(kind,modified DESC,id DESC) WHERE media_state='pending' AND present=1 AND available=1;
    CREATE INDEX IF NOT EXISTS photos_infer ON photos(kind,taken DESC,id DESC) WHERE analysis_state='pending' AND media_state='ready' AND present=1 AND available=1;
    CREATE INDEX IF NOT EXISTS photos_retry ON photos(id) WHERE analysis_state='retry';
    CREATE TABLE IF NOT EXISTS video_origin (
      photo INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      result TEXT, retry_at INTEGER
    );
    CREATE TRIGGER IF NOT EXISTS clear_video_origin AFTER UPDATE OF size,modified,digest ON photos
      WHEN ${changed} OR OLD.digest IS NOT NEW.digest
      BEGIN DELETE FROM video_origin WHERE photo=NEW.id; END;
    CREATE TABLE IF NOT EXISTS record_value (
      photo INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      version INTEGER NOT NULL, verdict TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS groups (
      kind TEXT NOT NULL, id INTEGER NOT NULL, title TEXT NOT NULL, custom_title TEXT,
      PRIMARY KEY(kind, id)
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS albums (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS album_items (
      album INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
      photo INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      PRIMARY KEY(album,photo)
    );
    CREATE INDEX IF NOT EXISTS by_album_photo ON album_items(photo);
    CREATE TABLE IF NOT EXISTS collection_options (
      kind TEXT NOT NULL, key TEXT NOT NULL, title TEXT,
      cover INTEGER REFERENCES photos(id) ON DELETE SET NULL,
      PRIMARY KEY(kind,key)
    );
    CREATE TRIGGER IF NOT EXISTS clear_membership AFTER UPDATE OF modified,size ON photos
    WHEN ${changed} BEGIN
      DELETE FROM album_items WHERE photo=OLD.id;
      UPDATE collection_options SET cover=NULL WHERE cover=OLD.id;
    END;
    CREATE TABLE IF NOT EXISTS recycled_examples (
      digest TEXT PRIMARY KEY, source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      context TEXT NOT NULL, scores TEXT NOT NULL, day TEXT NOT NULL, label TEXT, embedding BLOB
    );
    CREATE TRIGGER IF NOT EXISTS forget_restored_example AFTER UPDATE OF digest ON photos
      WHEN NEW.digest IS NOT NULL AND NEW.present
      BEGIN DELETE FROM recycled_examples WHERE digest=NEW.digest; END;
    CREATE TABLE IF NOT EXISTS preview_cleanup (
      id INTEGER PRIMARY KEY, size INTEGER NOT NULL, modified INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS review_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, access INTEGER NOT NULL,
      action TEXT NOT NULL, changes TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vision (
      photo INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      embedding BLOB, faces_done INTEGER NOT NULL DEFAULT 0, error TEXT
    );
    CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
    CREATE TABLE IF NOT EXISTS people_merges (
      id INTEGER PRIMARY KEY, target INTEGER NOT NULL REFERENCES people(id),
      parts TEXT NOT NULL, previous_name TEXT, applied_name TEXT, automatic INTEGER NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS people_history ON people_merges(target,undone,id);
    CREATE TABLE IF NOT EXISTS people_hidden (person INTEGER PRIMARY KEY REFERENCES people(id));
    CREATE TABLE IF NOT EXISTS people_locked (person INTEGER PRIMARY KEY REFERENCES people(id));
    CREATE TABLE IF NOT EXISTS faces (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      photo INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      person INTEGER REFERENCES people(id), x REAL,y REAL,w REAL,h REAL,quality REAL,vector BLOB NOT NULL,
      UNIQUE(photo,person)
    );
    CREATE INDEX IF NOT EXISTS by_person ON faces(person,photo);
    CREATE TRIGGER IF NOT EXISTS clear_vision AFTER UPDATE OF size,modified ON photos
    WHEN ${changed} BEGIN
      DELETE FROM vision WHERE photo=NEW.id;
      DELETE FROM faces WHERE photo=NEW.id;
    END;
    CREATE TABLE IF NOT EXISTS story_titles (
      key TEXT PRIMARY KEY, signature TEXT, title TEXT, manual TEXT
    );
    CREATE TABLE IF NOT EXISTS series_checks (
      first INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      second INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      changed INTEGER, PRIMARY KEY(first,second)
    );
    CREATE TRIGGER IF NOT EXISTS clear_series_check AFTER UPDATE OF size,modified ON photos
    WHEN ${changed} BEGIN
      DELETE FROM series_checks WHERE first=NEW.id OR second=NEW.id;
    END;
  `);
  const columns = new Set(
    db
      .prepare('PRAGMA table_xinfo(photos)')
      .all()
      .map(({ name }) => name),
  );
  const faceColumns = new Set(
    db
      .prepare('PRAGMA table_info(faces)')
      .all()
      .map((f) => f.name),
  );
  if (!faceColumns.has('eye_detail')) db.exec('ALTER TABLE faces ADD COLUMN eye_detail REAL');
  if (!faceColumns.has('acutance')) db.exec('ALTER TABLE faces ADD COLUMN acutance REAL');
  if (!faceColumns.has('eye_opening')) db.exec('ALTER TABLE faces ADD COLUMN eye_opening REAL');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('series_checks') WHERE name='scene'").get())
    db.exec('ALTER TABLE series_checks ADD COLUMN scene INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('geo_state'))
    db.exec('ALTER TABLE photos ADD COLUMN geo_state INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('analysis_model')) db.exec('ALTER TABLE photos ADD COLUMN analysis_model TEXT');
  if (!columns.has('series_pick'))
    db.exec('ALTER TABLE photos ADD COLUMN series_pick INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('series_excluded'))
    db.exec('ALTER TABLE photos ADD COLUMN series_excluded INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('duration')) db.exec('ALTER TABLE photos ADD COLUMN duration REAL');
  if (!columns.has('codec')) db.exec('ALTER TABLE photos ADD COLUMN codec TEXT');
  if (!columns.has('personal_reason')) db.exec('ALTER TABLE photos ADD COLUMN personal_reason TEXT');
  if (!columns.has('personal'))
    db.exec(
      "ALTER TABLE photos ADD COLUMN personal TEXT CHECK(personal IN ('default','keep','review'))",
    );
  // Album ranking is separate from quality and never sets a review flag.
  // Replacing a virtual column leaves the measured scores intact.
  if (!columns.has('utility_reason')) transaction(db, () => {
    const current = new Set(db.prepare('PRAGMA table_xinfo(photos)').all().map(c => c.name));
    if (current.has('utility_reason')) return;
    if (!current.has('learned_review')) {
      db.exec('ALTER TABLE photos ADD COLUMN learned_review INTEGER CHECK(learned_review IN (0,1))');
      db.exec('DROP TRIGGER IF EXISTS clear_review_example');
    }
    if (current.has('for_review')) db.exec('ALTER TABLE photos DROP COLUMN for_review');
    if (current.has('album_score')) db.exec('ALTER TABLE photos DROP COLUMN album_score');
    db.exec(`ALTER TABLE photos ADD COLUMN utility_reason TEXT;
      ALTER TABLE photos ADD COLUMN for_review INTEGER GENERATED ALWAYS AS
      ${forReview} VIRTUAL;`);
    db.exec(`ALTER TABLE photos ADD COLUMN album_score REAL GENERATED ALWAYS AS
      (CASE WHEN personal='review' AND decision IS NULL AND favourite=0 THEN min(score,3.5)
        WHEN utility_reason IS NOT NULL AND for_review AND decision IS NULL AND favourite=0
          THEN min(score,3.5)
        WHEN kind='photo' AND coalesce(manual_private,private)=0
          AND coalesce(manual_category,category) IN ('documents','screens')
          AND favourite=0 AND decision IS NOT 'keep' AND personal IS NOT 'keep'
          THEN min(score,6.5)
        ELSE score END) VIRTUAL`);
    setSetting(db, 'albumRanking', '3');
  });
  if (!columns.has('video_color')) db.exec('ALTER TABLE photos ADD COLUMN video_color TEXT');
  if (!columns.has('topics')) {
    db.exec(`ALTER TABLE photos ADD COLUMN topics TEXT;
      UPDATE photos SET manual_category=CASE manual_category
        WHEN 'pets' THEN 'animals' WHEN 'friends' THEN 'together' WHEN 'family' THEN 'together'
        WHEN 'work' THEN 'tech' ELSE manual_category END WHERE manual_category IS NOT NULL`);
  }
  if (!columns.has('truncated'))
    db.exec('ALTER TABLE photos ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('copy_keeper')) db.exec('ALTER TABLE photos ADD COLUMN copy_keeper INTEGER');
  // Only explicit individual choices are examples. A missing file does not
  // imply rejection: confirmation is recorded by the successful recycle path.
  if (!columns.has('review_example'))
    db.exec('ALTER TABLE photos ADD COLUMN review_example TEXT');
  db.exec(`CREATE TRIGGER IF NOT EXISTS invalidate_utility
    AFTER UPDATE OF size,modified,manual_private,private,manual_category,category,
      facts,label,present,available,suggested ON photos
    WHEN NEW.utility_reason IS NOT NULL AND (
      ${changed} OR
      coalesce(NEW.manual_private,NEW.private,-1) != 0 OR
      OLD.manual_category IS NOT NEW.manual_category OR OLD.category IS NOT NEW.category OR
      OLD.facts IS NOT NEW.facts OR OLD.label IS NOT NEW.label OR
      NOT NEW.present OR NOT NEW.available OR NEW.suggested)
    BEGIN UPDATE photos SET utility_reason=NULL WHERE id=NEW.id; END;
    CREATE INDEX IF NOT EXISTS by_review_example ON photos(review_example)
      WHERE review_example IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS clear_review_example
    AFTER UPDATE OF size,modified,manual_private,private,present ON photos
    WHEN NEW.review_example IS NOT NULL AND (
      ${changed} OR
      coalesce(NEW.manual_private,NEW.private,-1) != 0 OR
      (NEW.present=1 AND NEW.review_example LIKE 'recycled%'))
    BEGIN UPDATE photos SET review_example=NULL WHERE id=NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS invalidate_prediction
    AFTER UPDATE OF size,modified,manual_private,private,manual_category,category,
      decision,favourite,personal,duplicate_of,present,facts,suggested,truncated ON photos
    WHEN NEW.learned_review IS NOT NULL AND (
      ${changed} OR
      coalesce(NEW.manual_private,NEW.private,-1) != 0 OR
      OLD.manual_category IS NOT NEW.manual_category OR OLD.category IS NOT NEW.category OR
      NEW.decision IS NOT NULL OR NEW.favourite OR NEW.personal IN ('keep','review') OR
      NEW.duplicate_of IS NOT NULL OR NOT NEW.present OR NEW.truncated OR
      OLD.facts IS NOT NEW.facts OR OLD.suggested != NEW.suggested)
    BEGIN UPDATE photos SET learned_review=NULL WHERE id=NEW.id; END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS clear_copy_keeper AFTER UPDATE OF decision ON photos
    WHEN NEW.copy_keeper IS NOT NULL AND NEW.decision IS NOT 'discard'
    BEGIN UPDATE photos SET copy_keeper=NULL WHERE id=NEW.id; END`);
  if (!columns.has('edit_revision'))
    db.exec('ALTER TABLE photos ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TRIGGER IF NOT EXISTS bump_edit_revision AFTER UPDATE OF
    favourite,decision,manual_private,manual_category,series_excluded,size,modified,path ON photos
    BEGIN UPDATE photos SET edit_revision=OLD.edit_revision+1 WHERE id=OLD.id; END`);
  db.exec(`CREATE INDEX IF NOT EXISTS photo_folders ON photos(source_id) WHERE present=1;
    CREATE INDEX IF NOT EXISTS photo_years ON photos(substr(taken,1,4))
      WHERE present=1 AND available=1 AND coalesce(manual_private,private,-1)=0 AND taken IS NOT NULL;
    CREATE INDEX IF NOT EXISTS review_candidates ON photos(
      ${visibility.replaceAll('p.', '')}, ${reviewReason.replaceAll('p.', '')}, size, kind)
      WHERE present=1 AND available=1 AND ${candidates.replaceAll('p.', '')};
    CREATE INDEX IF NOT EXISTS rule_order ON photos(kind,id,personal, label IS NOT NULL)
      WHERE analysis_state='ready' AND present AND available;
    CREATE INDEX IF NOT EXISTS missing_selection ON photos(id)
      WHERE media_state='ready' AND analysis_state='ready' AND available=1 AND present=1
      AND facts IS NOT NULL AND json_type(facts,'$.selection') IS NULL;
    CREATE TABLE IF NOT EXISTS rule_preview (
      photo INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK(action IN ('default','keep','review')),
      reason TEXT
    );
    CREATE TRIGGER IF NOT EXISTS clear_rule_preview
    AFTER UPDATE OF size,modified,digest,analysis_state,kind,duration,video_color,label,manual_private,private,
      present,available,facts ON photos
    WHEN ${changed} OR OLD.digest IS NOT NEW.digest OR NEW.analysis_state!='ready'
      OR OLD.duration IS NOT NEW.duration OR OLD.video_color IS NOT NEW.video_color
      OR OLD.kind!=NEW.kind OR OLD.label IS NOT NEW.label OR OLD.facts IS NOT NEW.facts
      OR coalesce(OLD.manual_private,OLD.private) IS NOT coalesce(NEW.manual_private,NEW.private)
      OR NOT NEW.present OR NOT NEW.available
    BEGIN DELETE FROM rule_preview WHERE photo=NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS clear_record_value AFTER UPDATE OF size,modified,digest,kind ON photos
      WHEN ${changed} OR OLD.digest IS NOT NEW.digest OR OLD.kind IS NOT NEW.kind
      BEGIN
        DELETE FROM record_value WHERE photo=NEW.id;
        UPDATE photos SET utility_reason=NULL WHERE id=NEW.id AND utility_reason='transient';
      END;
    CREATE TRIGGER IF NOT EXISTS invalidate_record_date AFTER UPDATE OF taken_ms ON photos
    WHEN NEW.utility_reason IN ('transient','marking') AND OLD.taken_ms IS NOT NEW.taken_ms
    BEGIN UPDATE photos SET utility_reason=NULL WHERE id=NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS invalidate_readout_date AFTER UPDATE OF taken_ms ON photos
    WHEN NEW.utility_reason='readout' AND OLD.taken_ms IS NOT NEW.taken_ms
    BEGIN UPDATE photos SET utility_reason=NULL WHERE id=NEW.id; END;`);
  return db;
}

// A deferred read transaction keeps related SELECTs consistent with each
// other without taking the writer lock used for catalog edits.
export function readSnapshot(db, operation) {
  if (db.isTransaction) return operation();
  db.exec('BEGIN');
  try {
    return operation();
  } finally {
    db.exec('ROLLBACK');
  }
}

export function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getSetting(db, key, fallback) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback;
}

export function setSetting(db, key, value) {
  db.prepare(
    'INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

export function previewKey({ id, size, modified }) {
  return `${id}-${size}-${modified}`;
}
