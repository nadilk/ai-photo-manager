import path from 'node:path';
import sharp from './sharp.js';
import { previewKey, visibility } from './db.js';

// Face Mesh v2. Projected lid spacing relative to eye width compensates
// for scale and roll. Reject strong profiles and uncertain detections.
export function eyeOpening(points, presence) {
  if (!(presence >= 5) || points?.length !== 478 * 3) return 0;
  const distance = (a, b) =>
    Math.hypot(points[3 * a] - points[3 * b], points[3 * a + 1] - points[3 * b + 1]);
  const left = distance(33, 133), right = distance(362, 263);
  if (Math.min(left, right) < 12 || Math.min(left, right) < 0.8 * Math.max(left, right)) return 0;
  const a = (distance(160, 144) + distance(159, 145) + distance(158, 153)) / (3 * left);
  const b = (distance(385, 380) + distance(386, 374) + distance(387, 373)) / (3 * right);
  if (!(a > 0 && b > 0 && Math.abs(a - b) < 0.1)) return 0;
  return (a + b) / 2;
}

async function measure(file, face, infer) {
  const image = sharp(file);
  const { width, height } = await image.metadata();
  const size = Math.round(Math.max(width * face.w, height * face.h) * 1.28);
  const left = Math.round(face.x * width - size / 2);
  const top = Math.round(face.y * height - size / 2);
  if (size < 160 || left < 0 || top < 0 || left + size > width || top + size > height) return 0;
  const rgb = await image.extract({ left, top, width: size, height: size })
    .resize(256, 256).removeAlpha().toColourspace('srgb').raw().toBuffer();
  return infer(rgb);
}

// Run only on bursts with a motion warning. Cache one number per face,
// never the face crop or the mesh. Zero records an inconclusive measurement.
export async function measureSeriesEyes(db, previews, paused, infer) {
  const rows = db.prepare(`SELECT p.id,p.size,p.modified,f.id face,f.x,f.y,f.w,f.h
    FROM faces f JOIN photos p ON f.photo=p.id
    WHERE f.eye_opening IS NULL AND f.person IS NOT NULL AND f.w*f.h>=0.015
    AND p.present AND p.available AND ${visibility}=0 AND p.duplicate_of IS NULL
    AND p.decision IS NOT 'discard' AND NOT p.series_excluded
    AND p.series_id IN (SELECT p.series_id FROM photos p WHERE p.series_id IS NOT NULL
      AND p.present AND p.available AND ${visibility}=0 AND p.decision IS NOT 'discard'
      AND p.category IN ('portraits','together') AND p.suggested
      AND json_extract(p.facts,'$.portrait.source')='model'
      AND json_extract(p.facts,'$.issues[0]')='blur')
    LIMIT 32`).all();
  const save = db.prepare(`UPDATE faces SET eye_opening=? WHERE id=? AND photo=? AND EXISTS
    (SELECT 1 FROM photos p WHERE p.id=? AND p.size=? AND p.modified=? AND ${visibility}=0
     AND p.present AND p.available AND p.decision IS NOT 'discard' AND NOT p.series_excluded)`);
  let count = 0;
  for (const face of rows) {
    if (paused()) break;
    let value;
    try {
      value = await measure(path.join(previews, previewKey(face) + '.jpg'), face, infer);
    } catch (error) {
      // A missing preview must not keep the rest of the batch waiting forever.
      if (!/Input file|corrupt|unsupported image|VipsJpeg/i.test(error.message)) throw error;
      value = 0;
    }
    count += save.run(value, face.face, face.id, face.id, face.size, face.modified).changes;
  }
  return count;
}

const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

// Compare against the same person's nearby sharp frames. A naturally
// narrow gaze, general softness or a change of pose is not enough.
export function narrowerEyes(faces, clear) {
  const warnings = new Set();
  for (const group of Map.groupBy(faces.filter((f) => f.eye_opening > 0), (f) => f.person).values()) {
    for (const face of group) {
      if (clear.has(face.id)) continue;
      const peers = group.filter((other) =>
        clear.has(other.id) && Math.abs(other.taken_ms - face.taken_ms) <= 30000 &&
        other.w / face.w > 0.75 && other.w / face.w < 1.33);
      if (peers.length < 3) continue;
      const typical = median(peers.map((f) => f.eye_opening));
      const variation = median(peers.map((f) => Math.abs(f.eye_opening - typical)));
      if (
        typical - face.eye_opening > Math.max(typical * 0.1, variation * 3) &&
        face.eye_detail < 0.7 * median(peers.map((f) => f.eye_detail))
      )
        warnings.add(face.id);
    }
  }
  return warnings;
}
