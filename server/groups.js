import { videoReason } from './video-origin.js';
import { reviewSeries } from './series-review.js';
import { distance } from './geography.js';
import { getSetting, setSetting, transaction, visibility } from './db.js';
import { topicsFor, completeAnimalSequence } from './topics.js';
import { learnReview } from './review-learning.js';
import { recordValueVersion } from './record-value.js';
import { objectReview } from './object-review.js';
import { checkSeriesFocus } from './portrait-quality.js';

const minute = 60000;

function hashDistance(left, right, limit = 13) {
  let bits = left ^ right;
  let count = 0;
  while (bits && count <= limit) {
    bits &= bits - 1n;
    count++;
  }
  return count;
}

function nearby(left, right) {
  if (left.lat !== null && right.lat !== null) {
    return distance(left.lat, left.lon, right.lat, right.lon) <= 12;
  }
  return !left.city || !right.city || (left.country === right.country && left.city === right.city);
}

function similarity(a, b) {
  if (!a.embedding || !b.embedding) return null;
  let dot = 0;
  for (let i = 0; i < a.embedding.length; i++) dot += a.embedding[i] * b.embedding[i];
  return dot;
}

// A missed view between stronger matches, or two bursts of the same
// subject taken from different angles. Never lower the automatic threshold.
function possibleLink(a, b, limit = 40000) {
  const gap = b.taken_ms - a.taken_ms;
  if (gap <= 0 || gap > limit || !nearby(a, b)) return 0;
  if (a.lat != null && b.lat != null && distance(a.lat, a.lon, b.lat, b.lon) > 0.35)
    return 0;
  const match = similarity(a, b);
  return match >= 0.64 && hashDistance(a.hash, b.hash, 36) <= 36 ? match : 0;
}

// A different object in a similar setting can pass the burst threshold.
// Nominate only weak visual matches after a pause, never split on distance alone.
function sceneCandidate(a, b) {
  const minDistance = 28;
  if (b.taken_ms - a.taken_ms < 25000 || hashDistance(a.hash, b.hash, minDistance - 1) < minDistance)
    return false;
  const match = similarity(a, b);
  return match !== null && match < 0.87;
}

function affinity(burst, photo) {
  const first = burst[0],
    last = burst.at(-1);
  const gap = (photo.taken_ms - last.taken_ms) / 1000;
  if (gap > 120 || photo.taken_ms - first.taken_ms > 6 * minute || !nearby(first, photo)) return 0;
  if (
    first.lat != null &&
    photo.lat != null &&
    distance(first.lat, first.lon, photo.lat, photo.lon) > 0.35
  )
    return 0;
  const initial = similarity(first, photo);
  const recent = similarity(last, photo);
  if (initial !== null && recent !== null) {
    // Retain a link to the original scene so a slow pan cannot join unrelated subjects.
    const threshold = gap <= 12 ? 0.78 : gap <= 45 ? 0.83 : 0.89;
    const best = Math.max(initial, recent);
    return initial >= 0.7 && best >= threshold ? best * 0.8 + initial * 0.2 - gap / 2000 : 0;
  }
  if (
    gap > 45 ||
    Math.abs(Math.log(photo.width / photo.height / (last.width / last.height))) > 0.25
  )
    return 0;
  const diff = hashDistance(photo.hash, last.hash);
  return diff <= 13 && hashDistance(photo.hash, first.hash) <= 13 ? 1 - diff / 64 : 0;
}

export function choosePicks(rows) {
  const ranked = rows
    .filter((p) => !p.duplicate_of && p.decision !== 'discard')
    .sort(
      (a, b) =>
        b.favourite - a.favourite ||
        a.suggested - b.suggested ||
        b.score - a.score ||
        b.focus - a.focus ||
        a.id - b.id,
    );
  if (!ranked.length) return [];
  const picks = [ranked[0]];
  const n = Math.min(4, Math.ceil(ranked.length / 5));
  while (picks.length < n) {
    let best,
      top = -Infinity;
    for (const p of ranked) {
      if (picks.includes(p) || p.suggested || p.score < Math.max(5.5, ranked[0].score - 1.6))
        continue;
      const closest = Math.max(
        ...picks.map((q) => similarity(p, q) ?? 1 - hashDistance(p.hash, q.hash) / 64),
      );
      if (closest >= 0.973) continue;
      const utility = p.score + Math.min(1.6, (1 - closest) * 9);
      if (utility > top) {
        best = p;
        top = utility;
      }
    }
    if (!best) break;
    picks.push(best);
  }
  return picks;
}

export function partition(photos) {
  const duplicates = new Map();
  for (const photo of photos.toSorted(
    (a, b) =>
      Number(a.decision === 'discard') - Number(b.decision === 'discard') ||
      b.favourite - a.favourite ||
      a.id - b.id,
  )) {
    if (!photo.digest) continue;
    const key = photo.visible + ':' + photo.digest;
    const original = duplicates.get(key);
    if (original) photo.duplicate_of = original.id;
    else duplicates.set(key, photo);
  }

  const bursts = [];
  const events = [];
  const timed = photos
    .filter((photo) => photo.taken_ms != null)
    .toSorted((a, b) => a.taken_ms - b.taken_ms || a.id - b.id);
  let candidates = [];
  let event = [];
  let located;
  for (const photo of timed) {
    if (
      photo.kind === 'photo' &&
      photo.signature &&
      !photo.series_excluded &&
      photo.decision !== 'discard' &&
      !photo.duplicate_of &&
      (photo.visible ?? 0) === 0
    ) {
      photo.hash = BigInt('0x' + photo.signature);
      candidates = candidates.filter((b) => photo.taken_ms - b.at(-1).taken_ms <= 2 * minute);
      let match,
        high = 0;
      for (const burst of candidates) {
        const value = affinity(burst, photo);
        if (value > high) {
          match = burst;
          high = value;
        }
      }
      if (match) {
        match.push(photo);
      } else {
        const burst = [photo];
        candidates.push(burst);
        bursts.push(burst);
      }
    }

    const previous = event.at(-1);
    if (
      previous &&
      (photo.taken_ms - previous.taken_ms > 90 * minute ||
        photo.taken_ms - event[0].taken_ms > 8 * 60 * minute ||
        (located && !nearby(located, photo)))
    ) {
      if (event.length >= 3) events.push(event);
      event = [];
      located = null;
    }
    event.push(photo);
    if (!located && (photo.lat !== null || photo.city)) located = photo;
  }
  if (event.length >= 3) events.push(event);
  return { series: bursts.filter((burst) => burst.length >= 2), event: events };
}

function eventTitle(rows, language) {
  const votes = new Map();
  for (const row of rows) {
    if (row.visible !== 0 || !row.facts) continue;
    const title = JSON.parse(row.facts).event;
    if (!title) continue;
    const key = title.toLocaleLowerCase('ru').replace(/[.!?]+$/, '');
    const vote = votes.get(key) ?? { title, weight: 0 };
    vote.weight += 1 + (row.score ?? 0) / 10;
    votes.set(key, vote);
  }
  const common = [...votes.values()].sort((a, b) => b.weight - a.weight)[0]?.title;
  const city = rows.find((row) => row.visible === 0 && row.city)?.city;
  const date = rows.find((row) => row.visible === 0)?.taken?.slice(0, 10);
  return (
    common ||
    [
      city,
      date &&
        new Intl.DateTimeFormat(language, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
          new Date(date + 'T00:00:00Z'),
        ),
    ]
      .filter(Boolean)
      .join(' · ') ||
    (language === 'en' ? 'Event' : 'Событие')
  );
}

export function rebuildGroups(db, records) {
  const language = getSetting(db, 'language', 'ru');
  const photos = db
    .prepare(
      `
    SELECT p.id, p.kind, p.source_id, p.duration, p.digest, p.signature, p.width, p.height, p.taken, p.taken_ms, p.truncated,
      o.result AS origin, rv.verdict AS recordValue, p.utility_reason, CASE WHEN coalesce(p.manual_category,p.category) IN ('tech','everyday','screens','documents') THEN
        EXISTS (SELECT 1 FROM faces f WHERE f.photo=p.id) END AS hasFace,
      p.lat, p.lon, p.city, p.country, p.series_id, p.event_id, p.series_excluded,
      p.facts,p.label,p.category,p.manual_category,p.topics AS oldTopics,
      CASE WHEN p.category='together' THEN EXISTS (
        SELECT 1 FROM faces f WHERE f.photo=p.id AND f.w*f.h>=0.06
      ) WHEN p.kind='photo' AND p.category IN ('travel','outdoors') AND ${visibility}=0
        AND json_extract(p.facts,'$.topicChecks.painting') IS NOT 'painting'
        AND json_extract(p.facts,'$.selection.purpose')='memory' THEN EXISTS (
        SELECT 1 FROM faces f WHERE f.photo=p.id AND f.w*f.h>=0.06
          AND f.x BETWEEN 0.2 AND 0.8 AND f.y BETWEEN 0.2 AND 0.8
      ) END AS closeFace,
      json_extract(p.facts,'$.extraTopics') AS extraTopics,
      json_extract(p.facts,'$.topicChecks.animals') AS animalCheck,
      p.analysis_state,p.learned_review,p.score,p.focus,p.favourite,p.suggested,p.personal,p.album_score,p.for_review,p.decision,p.series_pick,p.duplicate_of as old_duplicate,
      v.embedding, ${visibility} AS visible
    FROM photos p LEFT JOIN record_value rv ON rv.photo=p.id AND rv.version=${recordValueVersion}
    LEFT JOIN video_origin o ON o.photo=p.id LEFT JOIN vision v ON v.photo=p.id AND ${visibility}=0
    WHERE p.present = 1 AND p.available = 1 AND p.media_state = 'ready'
  `,
    )
    .all();
  for (const p of photos)
    if (p.embedding)
      p.embedding = new Float32Array(
        p.embedding.buffer,
        p.embedding.byteOffset,
        p.embedding.byteLength / 4,
      );
  for (const p of photos) {
    if (p.category) {
      // Face detection and sequence grouping can finish after the semantic pass.
      p.topics = p.extraTopics
        ? [p.category, ...JSON.parse(p.extraTopics)]
        : topicsFor(p.category, p.label ?? '');
      p.videoReason = videoReason(p);
      if (p.videoReason === 'playback') p.topics = ['screens'];
      if (p.closeFace && !p.topics.includes('portraits')) p.topics.push('portraits');
    }
  }
  const grouped = partition(photos);
  const eligible = photos.filter((p) => p.hash != null && p.topics && p.embedding)
    .sort((a, b) => a.taken_ms - b.taken_ms || a.id - b.id);
  const checked = reviewSeries(db, grouped.series, sceneCandidate, eligible, possibleLink);
  grouped.series = checked.series;
  const saveFocus = checkSeriesFocus(db, grouped.series, photos);
  const utility = objectReview(photos);
  // Let learned keep votes override practical shots just like other suggestions.
  // Only change the grouping snapshot, never the model's stored measurements.
  for (const p of photos) {
    if (p.videoReason) utility.set(p.id, p.videoReason);
    if (utility.has(p.id) && !p.favourite && !p.decision) p.suggested = 1;
  }
  const saveReview = learnReview(db, photos, grouped.series);
  const picks = new Map();
  for (const series of grouped.series) {
    completeAnimalSequence(series);
    const candidates = series.map((p) =>
      p.personal === 'review' || p.personal === 'keep'
        ? { ...p, score: p.album_score, suggested: Number(p.personal === 'review') }
        : p.learned_review == null ? p : { ...p, suggested: p.learned_review },
    );
    choosePicks(candidates).forEach((p, i) => picks.set(p.id, i + 1));
  }
  const changed = [];
  transaction(db, () => {
    checked.save();
    saveFocus();
    const save = db.prepare(`
      INSERT INTO groups(kind, id, title) VALUES (?, ?, ?)
      ON CONFLICT(kind,id) DO UPDATE SET title=excluded.title WHERE groups.title != excluded.title
    `);
    for (const [kind, lists] of Object.entries(grouped)) {
      const field = kind + '_id';
      const used = new Set();
      const assigned = new Map();
      let nextId =
        db.prepare('SELECT coalesce(max(id), 0) AS id FROM groups WHERE kind = ?').get(kind).id + 1;
      for (const rows of lists) {
        const votes = new Map();
        for (const row of rows) {
          if (row[field]) votes.set(row[field], (votes.get(row[field]) ?? 0) + 1);
        }
        const existing = [...votes].sort((a, b) => b[1] - a[1]).find(([id]) => !used.has(id))?.[0];
        const id = existing ?? nextId++;
        used.add(id);
        save.run(kind, id, kind === 'event' ? eventTitle(rows, language) :
          language === 'en' ? 'Similar shots' : 'Похожие кадры');
        for (const row of rows) assigned.set(row.id, id);
      }
      const update = db.prepare(`UPDATE photos SET ${field} = ? WHERE id = ?`);
      for (const row of photos) {
        const id = assigned.get(row.id) ?? null;
        if (id !== row[field]) {
          update.run(id, row.id);
          changed.push(row.id);
        }
      }
    }
    const updateDuplicate = db.prepare(
      'UPDATE photos SET duplicate_of = ? WHERE id = ? AND duplicate_of IS NOT ?',
    );
    const updatePick = db.prepare('UPDATE photos SET series_pick=? WHERE id=?');
    const updateUtility = db.prepare(`UPDATE photos AS p SET utility_reason=? WHERE id=? AND facts IS ?
      AND manual_category IS ? AND ${visibility}=? AND taken_ms IS ? AND present AND available`);
    const updateTopics = db.prepare(
      'UPDATE photos SET topics=?,category=? WHERE id=? AND facts IS ?',
    );
    for (const row of photos) {
      if (row.topics && JSON.stringify(row.topics) !== row.oldTopics)
        updateTopics.run(JSON.stringify(row.topics), row.videoReason === 'playback' ? row.category : row.topics[0], row.id, row.facts);
      const rank = picks.get(row.id) ?? 0;
      if (row.series_pick !== rank) updatePick.run(rank, row.id);
      const id = row.duplicate_of ?? null;
      if (row.old_duplicate !== id) updateDuplicate.run(id, row.id, id);
      const reason = utility.get(row.id) ?? null;
      if (row.utility_reason !== reason)
        updateUtility.run(reason, row.id, row.facts, row.manual_category, row.visible, row.taken_ms);
    }
    saveReview();
    // Publish the timestamp with the decisions, never on a failed pass.
    setSetting(db, 'recommendationsAt', String(Date.now()));
  });
  records?.plan(photos);
  return changed.length;
}
