import { categories } from '../shared/library.js';
import { pendingSeriesCheck, visibility } from './db.js';
import { lastReview } from './review-history.js';

const visible = 'p.present=1 AND p.available=1';
const publicPhotos = `${visible} AND ${visibility}=0`;
const category = 'coalesce(p.manual_category, p.category)';
const pair = `CASE WHEN instr(p.topics,'"portraits"') AND NOT instr(p.topics,'"together"') THEN
  EXISTS (SELECT 1 FROM faces a JOIN faces b ON a.photo=b.photo AND a.id<b.id
    WHERE a.photo=p.id AND min(a.w*a.h,b.w*b.h)>=0.014
      AND min(a.w*a.h,b.w*b.h)>=0.35*max(a.w*a.h,b.w*b.h)
      AND abs(a.x-b.x)>=0.12 AND abs(a.y-b.y)<=0.25)
  END`;
const topics = `CASE WHEN p.manual_category IS NOT NULL THEN json_array(p.manual_category)
  ELSE coalesce(browse_topics(p.topics,p.label,${pair}),json_array(p.category)) END`;
const review =
  "(p.for_review=1 OR (p.duplicate_of IS NOT NULL AND p.personal IS NOT 'keep')) AND p.decision IS NULL AND p.favourite=0";
const reason = `CASE WHEN p.duplicate_of IS NOT NULL THEN 'copies'
  WHEN p.learned_review=1 THEN 'learned'
  WHEN p.personal='review' OR p.utility_reason IS NOT NULL OR json_extract(p.facts,'$.selection.purpose') IN ('inspection','diagnostic','fragment','accidental') THEN 'utility' ELSE 'quality' END`;
const selected = `
  p.id,p.edit_revision,p.name,p.kind,p.taken,p.modified,p.width,p.height,p.country,p.city,p.album_score AS score,p.favourite,p.decision,
  p.label,p.series_id,p.series_pick,p.event_id,p.media_state,p.analysis_state,p.duplicate_of,p.for_review AS suggested,p.learned_review,p.personal,CASE WHEN p.personal IN ('keep','review') THEN p.personal_reason END AS personalReason,p.size,p.duration,p.codec,p.video_color,
  p.utility_reason AS utilityReason,json_extract(p.facts,'$.selection.purpose') AS purpose,json_extract(p.facts,'$.issues[0]') AS issue,
  json_extract(${topics},'$[0]') AS category,${visibility} AS visibility
`;
const ranking = 'coalesce(p.album_score, 0) DESC, coalesce(p.focus, 0) DESC, p.id ASC';

import { eligible, obsolete } from './video-origin.js';

export function libraryStatus(db) {
  const now = Date.now();
  const video = db.prepare(`SELECT
    count(*) FILTER (WHERE NOT ${obsolete} OR ${eligible}) AS originTotal,
    count(*) FILTER (WHERE ${obsolete} AND NOT ${eligible}) AS originSkipped,
    count(*) FILTER (WHERE ${obsolete} AND coalesce(o.retry_at,0)<=? AND ${eligible}) AS originPending,
    count(*) FILTER (WHERE ${obsolete} AND o.retry_at>? AND ${eligible}) AS originDeferred,
    min(o.retry_at) FILTER (WHERE ${obsolete} AND ${eligible}) AS originRetryAt,
    count(*) FILTER (WHERE origin_outcome(o.result,p.duration)='insufficient') AS originInsufficient
    FROM photos p LEFT JOIN video_origin o ON p.id=o.photo
    WHERE p.kind='video' AND p.available AND p.present AND p.media_state='ready'
    AND p.analysis_state='ready' AND p.facts IS NOT NULL`).get(now, now);
  const photos = db
    .prepare(
      `
    SELECT count(*) AS total,
      count(*) FILTER (WHERE p.kind='video') AS videos,
      count(*) FILTER (WHERE p.kind='video' AND p.analysis_state='ready' AND p.available=1) AS videosDone,
      count(*) FILTER (WHERE p.kind='video' AND p.available=1 AND p.analysis_state!='error'
        AND p.media_state!='error' AND json_type(p.facts,'$.selection') IS NULL) AS videosPending,
      count(*) FILTER (WHERE p.available=0) AS offline,
      count(*) FILTER (WHERE p.media_state='ready' AND p.available=1) AS prepared,
      count(*) FILTER (WHERE p.media_state='pending' AND p.available=1) AS toPrepare,
      count(*) FILTER (WHERE p.analysis_state='ready' AND p.available=1 AND json_type(p.facts,'$.selection') IS NOT NULL) AS analyzed,
      count(*) FILTER (WHERE p.analysis_state!='error' AND p.media_state='ready' AND p.available=1 AND json_type(p.facts,'$.selection') IS NULL) AS queued,
      count(*) FILTER (WHERE (p.analysis_state='error' OR p.media_state='error') AND p.available=1) AS errors,
      count(*) FILTER (WHERE ${publicPhotos} AND coalesce(p.decision,'') != 'discard') AS public,
      count(*) FILTER (WHERE ${visible} AND p.media_state='ready' AND ${visibility}=-1) AS pending,
      count(*) FILTER (WHERE ${visible} AND ${visibility}=1) AS private,
      count(*) FILTER (WHERE ${visible} AND ${visibility}=1 AND ${review}) AS privateReview,
      count(*) FILTER (WHERE ${publicPhotos} AND p.favourite=1 AND coalesce(p.decision,'') != 'discard') AS favourites,
      count(*) FILTER (WHERE ${publicPhotos} AND p.decision='discard') AS discarded,
      count(*) FILTER (WHERE ${visible} AND ${visibility}=1 AND p.decision='discard') AS privateDiscarded,
      count(*) FILTER (WHERE ${publicPhotos} AND ${review}) AS review
    FROM photos p WHERE p.present=1
  `,
    )
    .get();
  const sources = db
    .prepare(
      `
    SELECT s.*, (SELECT count(*) FROM photos p WHERE p.source_id=s.id AND p.present=1) AS count
    FROM sources s ORDER BY s.id
  `,
    )
    .all();
  const vision = db
    .prepare(
      `SELECT count(v.embedding) AS indexed,sum(v.faces_done) AS facesDone,count(v.error) AS visionErrors FROM vision v JOIN photos p ON p.id=v.photo WHERE p.present AND p.available`,
    )
    .get();
  const years = db
    .prepare(
      `SELECT DISTINCT substr(p.taken,1,4) y FROM photos p WHERE ${publicPhotos} AND p.taken IS NOT NULL ORDER BY y DESC`,
    )
    .all()
    .map((r) => r.y);
  const breakdown = db
    .prepare(
      `SELECT ${reason} reason,count(*) n,sum(p.size) bytes FROM photos p WHERE ${publicPhotos} AND ${review} GROUP BY 1`,
    )
    .all();
  const series = db
    .prepare(
      `SELECT count(*) seriesTotal,
    count(*) FILTER (WHERE ${pendingSeriesCheck}) seriesPending FROM series_checks`,
    )
    .get();
  return { ...photos, ...video, ...vision, ...series, years, breakdown, sources };
}

export function listPhotos(db, query, { selection = false } = {}) {
  const conditions = [visible];
  const values = {};
  const scopes = { private: 1, 'private-review': 1, 'private-discarded': 1, pending: -1 };
  const scope = typeof query.scope === 'string' ? query.scope : 'all';
  values.visibility = Object.hasOwn(scopes, scope) ? scopes[scope] : 0;
  conditions.push(`${visibility}=$visibility`);
  if (scope === 'album') {
    conditions.push("p.media_state='ready' AND p.id IN (SELECT photo FROM album_items WHERE album=$album)");
    values.album = Number(query.key) || 0;
  }
  if (scope === 'pending') conditions.push("p.media_state='ready'");
  if (scope === 'favourites') conditions.push('p.favourite=1');
  if (scope === 'review' || scope === 'private-review') conditions.push(review);
  if (scope === 'discarded' || scope === 'private-discarded')
    conditions.push("p.decision='discard'");
  if (scope === 'person') {
    conditions.push('p.id IN (SELECT photo FROM faces WHERE person=$person)');
    values.person = Number(query.key) || 0;
  }
  if (/^\d{4}$/.test(query.year)) {
    conditions.push('substr(p.taken,1,4)=$year');
    values.year = query.year;
  }
  if (query.best === '1')
    conditions.push(eventEligible, '(p.series_id IS NULL OR p.series_pick=1 OR p.favourite=1)');
  if (scope === 'story') {
    const keys = String(query.key || '')
      .split(',')
      .map(Number)
      .filter(Number.isSafeInteger);
    conditions.push('p.event_id IN (SELECT value FROM json_each($keys))', eventEligible);
    values.keys = JSON.stringify(keys);
  }
  if (['category', 'series', 'event', 'place'].includes(scope)) {
    if (scope === 'category') {
      // Only the group tag can be newly inferred while browsing. Keep the
      // expensive projection off unrelated rows on every infinite-scroll page.
      conditions.push(`CASE
        WHEN p.manual_category IS NOT NULL THEN p.manual_category=$category
        WHEN p.topics IS NULL THEN p.category=$category
        WHEN instr(p.topics,json_quote($category)) OR
          ($category='together' AND instr(p.topics,'"portraits"'))
        THEN EXISTS (SELECT 1 FROM json_each(${topics}) WHERE value=$category)
        ELSE 0 END`);
      values.category = String(query.key ?? '');
    } else if (scope === 'place') {
      conditions.push('p.country=$country');
      values.country = String(query.key ?? '');
      if (typeof query.city === 'string' && query.city) {
        conditions.push(query.city === 'unknown' ? 'p.city IS NULL' : 'p.city=$city');
        if (query.city !== 'unknown') values.city = query.city;
      }
    } else {
      conditions.push(`p.${scope}_id=$group`);
      values.group = Number(query.key) || 0;
    }
  }
  if (scope !== 'review' && scope !== 'discarded' && scope !== 'private-discarded') {
    conditions.push("coalesce(p.decision,'') != 'discard'");
  }
  if (typeof query.q === 'string' && query.q.trim()) {
    const words = query.q.normalize('NFKC').trim().slice(0, 120).split(/\s+/).slice(0, 8);
    // SQLite lower() only handles ASCII. JS handles Cyrillic and accented names.
    words.forEach((word, index) => {
      values['q' + index] = word.toLocaleLowerCase('ru');
      conditions.push(`(instr(fold(p.name || ' ' || coalesce(p.label,'') || ' ' ||
        coalesce(p.city,'') || ' ' || coalesce(p.country,'')), $q${index}) > 0 OR p.id IN
        (SELECT f.photo FROM faces f JOIN people pe ON pe.id=f.person WHERE pe.name IS NOT NULL AND instr(fold(pe.name),$q${index})>0))`);
    });
  }
  const reviewing = ['review', 'private-review', 'discarded', 'private-discarded'].includes(scope);
  const kind = ['video', 'photo'].includes(query.kind) ? query.kind : '';
  const group =
    scope === 'review' && ['copies', 'utility', 'quality', 'learned'].includes(query.reason)
      ? query.reason
      : '';
  let summary;
  if (!selection && reviewing && !Number(query.offset)) {
    // A single scan supplies both facets. Changing one updates the other.
    const rows = db
      .prepare(
        `SELECT p.kind, ${reason} reason, count(*) n, sum(p.size) bytes
      FROM photos p WHERE ${conditions.join(' AND ')} GROUP BY 1,2`,
      )
      .all(values);
    const breakdown = [],
      media = [];
    function add(list, key, name, row) {
      const item = list.find((entry) => entry[key] === name) ?? { [key]: name, n: 0, bytes: 0 };
      if (!item.n) list.push(item);
      item.n += row.n;
      item.bytes += row.bytes;
    }
    summary = { count: 0, bytes: 0, media, breakdown, undo: lastReview(db, values.visibility) };
    for (const row of rows) {
      if (!kind || row.kind === kind) add(breakdown, 'reason', row.reason, row);
      if (!group || row.reason === group) add(media, 'kind', row.kind, row);
      if ((!kind || row.kind === kind) && (!group || row.reason === group)) {
        summary.count += row.n;
        summary.bytes += row.bytes;
      }
    }
  }
  if (group) {
    conditions.push(reason + '=$reason');
    values.reason = group;
  }
  if (kind) {
    conditions.push('p.kind=$kind');
    values.kind = kind;
  }
  const filter = conditions.join(' AND ');
  // Use the exact gallery predicates. Selecting thousands of items needs
  // neither their model output nor a page of rendered cards for each batch.
  if (selection) {
    const gallery = ['all','private','album','category','favourites','videos'].includes(scope);
    if (!gallery && !reviewing && scope !== 'series') return { items: [] };
    const series = scope === 'series' ? "AND coalesce(p.series_pick,0)=0 AND p.decision IS NOT 'keep'" : '';
    const items = db.prepare(`SELECT p.id,p.edit_revision,p.size,p.modified,p.decision,p.name,p.video_color,p.favourite,
      ${visibility} AS visibility FROM photos p WHERE ${filter}
      AND p.media_state='ready' ${gallery ? '' : 'AND p.favourite=0'} ${series} ORDER BY p.id`).all(values);
    return { items };
  }
  summary ??= db.prepare(`SELECT count(*) count FROM photos p WHERE ${filter}`).get(values);
  if (scope === 'album') {
    summary.albumTitle = db.prepare('SELECT title FROM albums WHERE id=?').get(values.album)?.title ?? null;
  }
  if (scope === 'category') {
    summary.albumTitle = db.prepare("SELECT title FROM collection_options WHERE kind='category' AND key=?")
      .get(String(query.key))?.title ?? null;
  }
  const order =
    scope === 'series'
      ? '(p.series_pick=0),p.series_pick,' + ranking
      : query.sort === 'size'
        ? 'p.size DESC,p.id DESC'
        : query.sort === 'low'
          ? 'p.album_score ASC,p.id DESC'
          : query.sort === 'score'
            ? ranking
            : query.sort === 'old'
              ? "coalesce(p.taken,'') ASC,p.id ASC"
              : "coalesce(p.taken,'') DESC,p.id DESC";
  const limit = Math.min(720, Math.max(1, Number.parseInt(query.limit, 10) || 72));
  const offset = Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(0, Number.parseInt(query.offset, 10) || 0),
  );
  const items = db
    .prepare(
      `SELECT ${selected} FROM photos p WHERE ${filter} ORDER BY ${order} LIMIT $limit OFFSET $offset`,
    )
    .all({ ...values, limit, offset });
  return { items, ...summary };
}

export function details(db, id) {
  const row = db
    .prepare(
      `
    SELECT ${selected},p.path,p.facts,p.lat,p.lon,p.media_error,p.analysis_error,p.analysis_model,p.series_excluded,
      p.score AS visualScore,${topics} AS topics,
      (SELECT coalesce(custom_title,title) FROM groups WHERE kind='event' AND groups.id=p.event_id) AS event_title
    FROM photos p WHERE ${visible} AND p.id=?
  `,
    )
    .get(id);
  if (!row) return null;
  const facts = row.facts ? JSON.parse(row.facts) : null;
  return {
    ...row,
    facts,
    topics: JSON.parse(row.topics).filter(Boolean),
    category_label: categories[row.category] ?? null,
  };
}

// Technical shots stay reachable through the original episode and the review queue.
const eventEligible = `(p.favourite=1 OR p.decision='keep' OR
  (p.for_review=0 AND p.duplicate_of IS NULL
  AND coalesce(json_extract(p.facts,'$.selection.purpose'),'memory') != 'record'
  AND coalesce(${category},'') != 'documents'))`;

// Give smaller collections first choice. A different file from the same
// burst or an exact copy is still visually the same cover.
function categoryCovers(rows) {
  const used = new Set();
  const albums = [];
  const groups = Map.groupBy(rows, (r) => r.key);
  const identity = (r) =>
    [
      'id:' + r.id,
      r.digest && 'digest:' + r.digest,
      r.series_id && 'series:' + r.series_id,
      r.signature && 'signature:' + r.signature,
    ].filter(Boolean);
  for (const [key, choices] of groups) {
    // Differentiate equally rated covers without sacrificing the best score.
    const cover = choices.find((r) => r.pinned) ?? choices.find((r) => r.score === choices[0].score &&
      !identity(r).some((id) => used.has(id))) ?? choices[0];
    for (const id of identity(cover)) used.add(id);
    albums.push({ key, count: cover.count, cover: cover.id, title: cover.custom || categories[key], custom: !!cover.custom });
  }
  return albums.sort((a, b) => b.count - a.count);
}

export function collections(db, kind, hidden = false) {
  const base = `${publicPhotos} AND p.media_state='ready' AND coalesce(p.decision,'') != 'discard'`;
  if (kind === 'person') {
    return db
      .prepare(
        `WITH ranked AS (
      SELECT f.person AS key,pe.name,p.id cover,f.id face,
      count(*) OVER(PARTITION BY f.person) count,
      row_number() OVER(PARTITION BY f.person ORDER BY f.quality DESC,p.id) pos
      FROM faces f JOIN photos p ON p.id=f.photo JOIN people pe ON pe.id=f.person
      WHERE ${base} AND p.duplicate_of IS NULL)
      SELECT key,cover,face,count,name AS title,
        (SELECT max(id) FROM people_merges WHERE target=key AND undone=0) AS lastMerge FROM ranked
      WHERE pos=1 AND (count>=2 OR name IS NOT NULL OR key IN (SELECT person FROM people_hidden))
      AND (key IN (SELECT person FROM people_hidden))=${hidden ? 1 : 0}
      ORDER BY name IS NULL,count DESC,key`,
      )
      .all();
  }
  if (kind === 'album') {
    return db.prepare(`WITH ranked AS (
      SELECT i.album,p.id,count(*) OVER (PARTITION BY i.album) AS count,
        row_number() OVER (PARTITION BY i.album ORDER BY
          (o.cover IS p.id) DESC,${ranking}) AS position
      FROM album_items i JOIN photos p ON p.id=i.photo
      LEFT JOIN collection_options o ON o.kind='album' AND o.key=CAST(i.album AS TEXT)
      WHERE ${base})
      SELECT a.id AS key,a.title,r.id AS cover,coalesce(r.count,0) AS count
      FROM albums a LEFT JOIN ranked r ON r.album=a.id AND r.position=1
      ORDER BY a.id DESC`).all();
  }
  if (kind === 'category') {
    const rows = db
      .prepare(
        `
      WITH ranked AS (
        SELECT t.value AS key,p.id,o.title AS custom,(o.cover IS p.id) AS pinned,p.digest,p.series_id,p.signature,p.album_score AS score,
          count(*) OVER (PARTITION BY t.value) AS count,
          row_number() OVER (PARTITION BY t.value ORDER BY
            (o.cover IS p.id) DESC, p.album_score DESC, p.duplicate_of IS NOT NULL, p.for_review, t.key != 0,
            p.favourite DESC, p.focus DESC, p.id) AS position
        FROM photos p JOIN json_each(${topics}) t
        LEFT JOIN collection_options o ON o.kind='category' AND o.key=t.value
        WHERE ${base} AND t.value IS NOT NULL
      )
      SELECT * FROM ranked WHERE position<=48 ORDER BY count,key,position
    `,
      )
      .all();
    return categoryCovers(rows);
  }
  if (kind === 'place') {
    return db
      .prepare(
        `
      SELECT p.country AS key, p.city, coalesce(p.city,p.country) AS title, count(*) AS count, min(p.id) AS cover
      FROM photos p WHERE ${base} AND p.country IS NOT NULL
      GROUP BY p.country,p.city ORDER BY p.country, count DESC, p.city
    `,
      )
      .all();
  }
  if (kind === 'event') {
    return db
      .prepare(
        `
      WITH eligible AS (
        SELECT p.id,p.event_id,p.series_id,p.favourite,p.taken,p.city,p.country,p.lat,p.lon,
          p.album_score,p.album_score AS score,p.focus,p.label, ${category} AS theme, json_extract(p.facts,'$.event') AS activity
        FROM photos p WHERE ${base} AND p.event_id IS NOT NULL AND ${eventEligible}
      ), ranked AS (
        SELECT p.*,
          row_number() OVER (PARTITION BY event_id ORDER BY favourite DESC, ${ranking}) AS position,
          row_number() OVER (PARTITION BY event_id,coalesce(series_id,-id) ORDER BY favourite DESC, ${ranking}) AS in_series
        FROM eligible p
      )
      SELECT r.event_id AS key, count(*) AS count, min(taken) AS first, max(taken) AS latest,
        max(CASE WHEN position=1 THEN r.id END) AS cover, max(score) AS score,
        max(CASE WHEN position=1 THEN city END) AS city, max(country) AS country,
        avg(lat) AS lat, avg(lon) AS lon,
        count(*) FILTER (WHERE theme IN ('travel','outdoors')) AS scenic,
        count(*) FILTER (WHERE theme IN ('together','portraits','celebrations','animals')) AS social,
        count(*) FILTER (WHERE activity != '') AS named,
        max(favourite) AS favourite,
        coalesce(g.custom_title,g.title) AS title,g.custom_title AS custom,
        json_group_array(substr(r.label,1,140) ORDER BY position)
          FILTER (WHERE in_series=1 AND position<=12 AND r.label IS NOT NULL) AS samples,
        group_concat(r.id ORDER BY position) FILTER (WHERE in_series=1 AND position<=24) AS picks
      FROM ranked r JOIN groups g ON g.kind='event' AND g.id=r.event_id
      GROUP BY r.event_id ORDER BY latest DESC,r.event_id DESC
    `,
      )
      .all();
  }
  const field = kind + '_id';
  return db
    .prepare(
      `
    WITH ranked AS (
      SELECT p.${field} AS key,p.id,p.taken,p.album_score AS score,p.city,p.country,
        row_number() OVER (PARTITION BY p.${field} ORDER BY (p.series_pick=0),p.series_pick,${ranking}) AS position,
        sum(p.series_pick>0) OVER (PARTITION BY p.${field}) AS picks,
        count(*) OVER (PARTITION BY p.${field}) AS count,
        max(p.taken) OVER (PARTITION BY p.${field}) AS latest
      FROM photos p WHERE ${base} AND p.${field} IS NOT NULL
    )
    SELECT r.key,r.count,r.id AS cover,r.score,r.city,r.country,r.latest,r.picks,
      coalesce(g.custom_title,g.title) AS title
    FROM ranked r JOIN groups g ON g.kind=? AND g.id=r.key
    WHERE r.position=1 AND r.count>=? ORDER BY r.latest DESC, r.key DESC
  `,
    )
    .all(kind, 2);
}
