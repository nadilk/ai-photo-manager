import { libraryStatus } from './catalog.js';
import { getSetting, readSnapshot } from './db.js';
import { ruleStatus } from './personal.js';

// Cache only database aggregates, never worker activity, clients or notifications.
// data_version tracks commits on other connections, total_changes tracks our own.
export function statusReader(db) {
  const version = db.prepare('SELECT data_version, total_changes() AS writes FROM pragma_data_version');
  let last;
  function snapshot(now) {
    return {
      ...libraryStatus(db, now),
      ...ruleStatus(db),
      paused: getSetting(db, 'paused', '0') === '1',
      language: getSetting(db, 'language', 'ru'),
      recommendationsAt: Number(getSetting(db, 'recommendationsAt', '0')) || null,
    };
  }
  return function read(now = Date.now()) {
    if (db.isTransaction) return snapshot(now);
    return readSnapshot(db, () => {
      const { data_version, writes } = version.get();
      if (!last || data_version !== last.version || writes !== last.writes ||
          now < last.at || now >= (last.stats.originRetryAt ?? Infinity)) {
        last = { version: data_version, writes, at: now, stats: snapshot(now) };
      }
      return last.stats;
    });
  };
}
