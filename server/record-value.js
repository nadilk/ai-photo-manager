import { coversClip } from './video-quality.js';
import { ModelUnavailable, recordValues } from './model.js';
import { assertSource } from './files.js';
import { sameMedia } from './media-prefetch.js';
import { needsRecordValue } from './object-review.js';

// Version the visual question separately from the age and visibility policies.
// Persist uncertainty too. Missing evidence never counts as a transient record.
export const recordValueVersion = 2;

export function recordQueue(db) {
  const get = db.prepare(`SELECT p.*,s.path AS root,o.result AS origin,EXISTS(SELECT 1 FROM faces WHERE photo=p.id) AS hasFace
    FROM photos p JOIN sources s ON p.source_id=s.id LEFT JOIN video_origin o ON o.photo=p.id
    WHERE p.id=? AND p.present AND p.available AND p.media_state='ready' AND p.analysis_state='ready'
    AND NOT EXISTS(SELECT 1 FROM record_value v WHERE v.photo=p.id AND v.version=?)`);
  const save = db.prepare(`INSERT OR REPLACE INTO record_value(photo,version,verdict)
    SELECT id,?,? FROM photos WHERE id=? AND size=? AND modified=? AND digest=?
    AND learned_review IS NULL AND NOT suggested AND edit_revision=? AND facts=? AND label=? AND category=? AND present AND available
    AND media_state='ready' AND analysis_state='ready' AND NOT truncated
    AND manual_category IS NULL AND coalesce(manual_private,private,-1)=0 AND decision IS NULL
    AND NOT favourite AND personal IS NOT 'keep' AND personal IS NOT 'review'
    AND duplicate_of IS NULL AND NOT EXISTS(SELECT 1 FROM faces WHERE photo=photos.id)`);
  const failed = new Set();
  let pending = new Set(), total = 0;
  function current(id) {
    const p = get.get(id, recordValueVersion);
    if (!p || failed.has(p.id) || !needsRecordValue(p)) return;
    return p;
  }
  function plan(photos) {
    const previous = pending.size;
    pending = new Set(photos.filter(p => !p.recordValue && !failed.has(p.id) && needsRecordValue(p))
      .map(p => p.id));
    total = previous ? Math.max(total, pending.size) : pending.size;
  }
  function next() {
    for (const id of pending) {
      const p = current(id);
      if (p) return p;
      pending.delete(id);
    }
  }
  async function inspect(p, load, check, signal) {
    let retry = false;
    try {
      await assertSource(p, signal);
      const { images, times } = await load();
      if (p.kind === 'video' && !coversClip(p.duration, images, times, 2))
        throw new Error('Incomplete sampling');
      if (!images?.length) throw new Error('Missing input');
      const verdict = await check(images);
      if (!recordValues.includes(verdict)) throw new Error('Invalid record observation');
      await assertSource(p, signal);
      signal.throwIfAborted();
      const currentRow = current(p.id);
      if (!sameMedia(p, currentRow) || currentRow.origin !== p.origin) return false;
      const saved = save.run(recordValueVersion, verdict, p.id, p.size, p.modified, p.digest,
        p.edit_revision, p.facts, p.label, p.category);
      return !!saved.changes && verdict === 'transient';
    } catch (error) {
      // A direct check after import or video identification may never have
      // entered the pending set. Revalidate it through next() on resume.
      if (signal.aborted || error instanceof ModelUnavailable) {
        retry = true;
        pending.add(p.id);
        total = Math.max(total, pending.size);
        signal.throwIfAborted();
        throw error;
      }
      // Leave the original analysis usable. Try again on a later scan.
      failed.add(p.id);
      console.warn('Optional check', 'record value', p.id, error.code ?? error.name);
      return false;
    } finally {
      if (!signal.aborted && !retry) pending.delete(p.id);
    }
  }
  return { current, plan, next, inspect, get remaining() { return pending.size; }, get total() { return total; },
    resetFailures() { failed.clear(); } };
}
