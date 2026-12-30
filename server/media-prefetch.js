import { assertSource } from './files.js';

// A forecast uses the same indexed queries and counters as the actual queue.
// It excludes the in-flight item without marking any work as claimed.
export function pendingMedia(db) {
  const byDate = order => db.prepare(`
    SELECT p.*,s.path AS root FROM photos p JOIN sources s ON s.id=p.source_id
    WHERE media_state='ready' AND analysis_state='pending' AND available=1 AND present=1
      AND kind=? AND p.id<>?
    ORDER BY taken ${order},p.id ${order} LIMIT 1
  `);
  const newest = byDate('DESC'), oldest = byDate('ASC');
  return (completed, sinceVideo, except = -1) => {
    const pending = completed % 5 === 0 ? oldest : newest;
    const videoFirst = sinceVideo >= 7;
    return pending.get(videoFirst ? 'video' : 'photo', except) ||
      pending.get(videoFirst ? 'photo' : 'video', except);
  };
}

export const sameMedia = (a, b) => a && b && a.id === b.id && a.kind === b.kind &&
  a.root === b.root && a.path === b.path && a.digest === b.digest &&
  a.modified === b.modified && a.size === b.size && a.duration === b.duration &&
  a.video_color === b.video_color;

// Only the foreground job can publish a result or report a failed read.
// A speculative error simply falls back to an ordinary read.
export function mediaPrefetch(decode) {
  let ahead;
  function cancel() {
    ahead?.controller.abort();
    ahead = undefined;
  }
  function select(row) {
    if (ahead && !sameMedia(ahead.row, row)) cancel();
  }
  function start(row) {
    select(row);
    if (ahead) return;
    const controller = new AbortController();
    ahead = { row, controller, result: decode(row, controller.signal).catch(() => null) };
  }
  async function read(row, signal) {
    select(row);
    signal.throwIfAborted();
    const candidate = ahead;
    let result;
    if (candidate) {
      const abort = () => candidate.controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      try {
        const prepared = await candidate.result;
        if (ahead === candidate) {
          ahead = undefined;
          result = prepared;
        }
      } finally {
        signal.removeEventListener('abort', abort);
      }
    }
    signal.throwIfAborted();
    result ??= await decode(row, signal);
    // Video frames come from the original. Photos use a versioned local
    // preview which remains usable even while the source is offline.
    if (row.kind === 'video') await assertSource(row, signal);
    signal.throwIfAborted();
    return result;
  }
  return { start, select, read, cancel };
}
