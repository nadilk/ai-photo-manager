// Keep this independent of previous tags and captions. A TV actor may have
// already been classified as a portrait, and a display may fill the frame.
export async function inspectVideoOrigin({ images, times }, duration, check) {
  const scene = await check('videoOrigin', images);
  const covered = times.length >= 2 && times[0] <= duration * 0.2 && times.at(-1) >= duration * 0.85;
  let evidence = null;
  if (covered && scene === 'playback') evidence = await check('confirmPlayback', images);
  if (covered && scene === 'accident') evidence = await check('confirmAccident', images);
  return { version: 1, scene, evidence, times };
}

const valuable = /видеозвон|видеосвяз|семейн|онлайн.урок|инструкци|переписк|презентаци|\b(?:video call|facetime|family video|lesson|instructions|presentation|tutorial)\b/iu;

export function videoReason(p) {
  if (p.kind !== 'video' || p.visible !== 0 || !p.origin || p.truncated ||
      p.manual_category || p.analysis_state !== 'ready' || valuable.test(p.label)) return null;
  const facts = JSON.parse(p.facts);
  if (!facts?.selection || facts.selection.purpose === 'record' ||
      p.topics.some(topic => ['documents', 'concerts', 'celebrations'].includes(topic))) return null;
  const { scene, evidence } = JSON.parse(p.origin);
  if (scene === 'playback' && evidence === 'display') return 'playback';
  if (scene === 'accident' && evidence === 'empty' && !facts.event &&
      !p.topics.some(topic => ['portraits', 'together', 'animals'].includes(topic))) return 'accidental';
  return null;
}

// Current and previously analyzed clips use the same resumable queue. Never
// replace existing analysis, user corrections or a newer revision of the file.
export function videoQueue(db) {
  const pending = db.prepare(`SELECT p.*,s.path AS root FROM photos p
    JOIN sources s ON s.id=p.source_id LEFT JOIN video_origin o ON o.photo=p.id
    WHERE p.kind='video' AND p.present AND p.available AND p.analysis_state='ready'
      AND p.media_state='ready' AND p.facts IS NOT NULL
      AND o.result IS NULL AND coalesce(o.retry_at,0)<=?
    ORDER BY p.taken DESC,p.id DESC LIMIT 1`);
  const save = db.prepare(`INSERT INTO video_origin(photo,result,retry_at)
    SELECT id,?,? FROM photos WHERE id=? AND path=? AND digest IS ? AND modified=? AND size=?
      AND present AND available AND kind='video' AND analysis_state='ready'
    ON CONFLICT(photo) DO UPDATE SET result=excluded.result,retry_at=excluded.retry_at
    WHERE video_origin.result IS NULL`);
  return {
    next: () => pending.get(Date.now()),
    commit(row, result) {
      return save.run(result ? JSON.stringify(result) : null, result ? null : Date.now()+3600000,
        row.id, row.path, row.digest, row.modified, row.size).changes;
    },
  };
}
