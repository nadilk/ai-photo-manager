import { coversClip } from './video-quality.js';
import { topicsFor } from './topics.js';

// Compatible 2.7 observations stay valid. Bump for incompatible sampling,
// prompt or response changes, independently of the active model profile.
export const originVersion = 1;
export const obsolete =
  "(o.result IS NULL OR coalesce(json_extract(o.result,'$.version'),0)<" + originVersion + ')';

// Keep this independent of previous tags and captions. A TV actor may have
// already been classified as a portrait, and a display may fill the frame.
export async function inspectVideoOrigin({ images, times }, duration, check) {
  if (!coversClip(duration, images, times, 2))
    return { version: originVersion, scene: 'insufficient', evidence: null, times };
  const scene = await check('videoOrigin', images);
  let evidence = null;
  if (scene === 'playback') evidence = await check('confirmPlayback', images);
  if (scene === 'accident') evidence = await check('confirmAccident', images);
  return { version: originVersion, scene, evidence, times };
}

const valuable =
  /видеозвон|видеосвяз|семейн|онлайн.урок|инструкци|переписк|презентаци|\b(?:video call|facetime|family video|lesson|instructions|presentation|tutorial)\b/iu;

export function eligibleVideo(label, category, facts) {
  if (!facts || valuable.test(label)) return 0;
  const data = JSON.parse(facts);
  if (!data?.selection || data.selection.purpose === 'record') return 0;
  const topics = data.extraTopics
    ? [category, ...data.extraTopics]
    : topicsFor(category, label ?? '');
  return Number(!topics.some((t) => ['documents', 'concerts', 'celebrations'].includes(t)));
}

const eligibleSource = `coalesce(p.manual_private,p.private,-1)=0 AND NOT p.truncated
  AND p.manual_category IS NULL`;
const eligibleContent = 'eligible_video(p.label,p.category,p.facts)';
export const eligible = `(${eligibleSource} AND ${eligibleContent})`;

export function confirmsRecord(result, duration) {
  if (!result) return false;
  const { version, scene, times } = JSON.parse(result);
  return version === originVersion && scene === 'record' && coversClip(duration, times, times, 2);
}

export function originOutcome(result, duration) {
  if (!result) return null;
  const { version, times, scene, evidence } = JSON.parse(result);
  if (version !== originVersion) return null;
  if (scene === 'insufficient' || !coversClip(duration, times, times, 2)) return 'insufficient';
  if (scene === 'playback' && evidence === 'display') return 'playback';
  if (scene === 'accident' && evidence === 'empty') return 'accidental';
  return 'other';
}

export function videoReason(p) {
  if (
    p.kind !== 'video' ||
    p.visible !== 0 ||
    !p.origin ||
    p.truncated ||
    p.manual_category ||
    p.analysis_state !== 'ready' ||
    valuable.test(p.label)
  )
    return null;
  const facts = JSON.parse(p.facts);
  if (
    !facts?.selection ||
    facts.selection.purpose === 'record' ||
    p.topics.some((topic) => ['documents', 'concerts', 'celebrations'].includes(topic))
  )
    return null;
  const outcome = originOutcome(p.origin, p.duration);
  if (outcome === 'playback') return 'playback';
  if (
    outcome === 'accidental' &&
    !facts.event &&
    !p.topics.some((topic) => ['portraits', 'together', 'animals'].includes(topic))
  )
    return 'accidental';
  return null;
}

// Current and previously analyzed clips use the same resumable queue. Never
// replace existing analysis, user corrections or a newer revision of the file.
export function videoQueue(db) {
  // A plain AND lets SQLite parse every caption before joining video_origin.
  // CASE defers the JS callback until we know this clip needs a check.
  const rows = `SELECT p.*,o.result AS previousOrigin,s.path AS root FROM photos p
    JOIN sources s ON s.id=p.source_id LEFT JOIN video_origin o ON o.photo=p.id
    WHERE p.kind='video' AND p.present AND p.available AND p.analysis_state='ready'
      AND p.media_state='ready' AND CASE
        WHEN ${eligibleSource} AND ${obsolete} AND coalesce(o.retry_at,0)<=?
        THEN ${eligibleContent} ELSE 0 END`;
  const pending = db.prepare(rows + ' AND p.id<>? ORDER BY p.taken DESC,p.id DESC LIMIT 1');
  const current = db.prepare(rows + ' AND p.id=?');
  const exact = db.prepare(`SELECT o.result FROM photos p JOIN video_origin o ON o.photo=p.id
    WHERE p.digest=? AND p.duration IS ? AND p.kind='video' AND p.present AND p.available
    AND coalesce(p.manual_private,p.private,-1)=0
    AND json_extract(o.result,'$.version')=? AND json_extract(o.result,'$.model')=? LIMIT 1`);
  const save = db.prepare(`INSERT INTO video_origin(photo,result,retry_at)
    SELECT id,?,? FROM photos p WHERE id=? AND path=? AND digest IS ? AND modified=? AND size=?
      AND present AND available AND kind='video' AND analysis_state='ready' AND ${eligible}
    ON CONFLICT(photo) DO UPDATE SET result=coalesce(excluded.result,video_origin.result),retry_at=excluded.retry_at
    WHERE video_origin.result IS NULL OR coalesce(json_extract(video_origin.result,'$.version'),0)<?`);
  return {
    next: (except = -1) => pending.get(Date.now(), except),
    current: (id) => current.get(Date.now(), id),
    cached(row, model) {
      if (!row.digest) return null;
      const found = exact.get(row.digest, row.duration, originVersion, model);
      return found && JSON.parse(found.result);
    },
    commit(row, result) {
      if (result?.version != null && result.version !== originVersion) return 0;
      return save.run(
        result ? JSON.stringify({ version: originVersion, ...result }) : null,
        result ? null : Date.now() + 3600000,
        row.id,
        row.path,
        row.digest,
        row.modified,
        row.size,
        originVersion,
      ).changes;
    },
  };
}
