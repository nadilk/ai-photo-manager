import sharp from 'sharp';
import path from 'node:path';
import { previewKey, visibility } from './db.js';
import { mentionsPeople } from './topics.js';
import { narrowerEyes } from './series-eyes.js';

// Padding lets the detector locate a face extending outside the frame.
// Work on the thumbnail only. A camera orientation alone is never a defect.
export async function invertedCloseUp(thumbnail, detect, signal) {
  const padding = 120;
  const image = await sharp(thumbnail)
    .rotate(180)
    .resize(400, 400, { fit: 'contain' })
    .extend({ top: padding, bottom: padding, left: padding, right: padding, background: '#888' })
    .jpeg()
    .toBuffer();
  signal.throwIfAborted();
  const faces = await detect(image);
  if (faces.length !== 1) return false;
  const [{ x, y, w, h }] = faces;
  const edge = padding / 640;
  return (
    w * h >= 0.25 &&
    Math.abs(x - 0.5) < 0.2 &&
    (y - h / 2 < edge - 0.04 || y + h / 2 > 1 - edge + 0.04)
  );
}

// Normalize the scale before measuring the central face, away from hair and clothing.
export async function eyeDetail(file, face) {
  const image = sharp(file);
  const { width, height } = await image.metadata();
  const side = Math.min(
    width,
    height,
    Math.round(Math.max(width * face.w, height * face.h) * 1.12),
  );
  if (side < 160) return { detail: 0, acutance: 0 };
  const left = Math.max(0, Math.min(width - side, Math.round(face.x * width - side / 2)));
  const top = Math.max(0, Math.min(height - side, Math.round(face.y * height - side / 2)));
  const pixels = await image
    .extract({ left, top, width: side, height: side })
    .resize(160)
    .greyscale()
    .raw()
    .toBuffer();
  let energy = 0,
    contrast = 0;
  for (let y = 49; y < 100; y++)
    for (let x = 32; x < 128; x++) {
      const i = y * 160 + x;
      contrast += (pixels[i + 1] - pixels[i - 1]) ** 2 + (pixels[i + 160] - pixels[i - 160]) ** 2;
      energy +=
        (4 * pixels[i] - pixels[i - 1] - pixels[i + 1] - pixels[i - 160] - pixels[i + 160]) ** 2;
    }
  // Laplacian energy alone also drops on flat/poorly lit skin. Compare it to
  // gradient energy and abstain on patches with too little visible structure.
  const area = 51 * 96;
  return { detail: energy / area, acutance: contrast / area >= 40 ? energy / contrast : 0 };
}

export function visiblyBlurred(f) {
  return (
    f.w * f.h >= 0.03 && f.eye_detail > 0 && f.eye_detail < 85 && f.acutance > 0 && f.acutance < 0.4
  );
}

export async function measurePortraits(db, previews, paused) {
  const pending = db
    .prepare(
      `SELECT p.id,p.size,p.modified,f.id AS face,f.x,f.y,f.w,f.h
    FROM faces f JOIN photos p ON p.id=f.photo WHERE f.acutance IS NULL AND f.person IS NOT NULL
    AND f.w*f.h>=0.012 AND p.present AND p.available AND ${visibility}=0
    AND p.duplicate_of IS NULL AND coalesce(p.decision,'')!='discard' LIMIT 48`,
    )
    .all();
  const save = db.prepare('UPDATE faces SET eye_detail=?,acutance=? WHERE id=?');
  let processed = 0;
  for (const face of pending) {
    if (paused()) break;
    const file = path.join(previews, previewKey(face) + '.jpg');
    try {
      const { detail, acutance } = await eyeDetail(file, face);
      save.run(detail, acutance, face.face);
      processed++;
    } catch (error) {
      console.warn('Проверка резкости лица', face.face, error.code);
    }
  }
  return processed;
}

export function softPortraits(rows) {
  const soft = new Set();
  const people = Map.groupBy(rows, (f) => f.person);
  for (const group of people.values()) {
    if (group.length < 4) continue;
    for (const face of group) {
      const others = group
        .filter(
          (other) =>
            other.id !== face.id &&
            Math.abs(other.taken_ms - face.taken_ms) <= 30000 &&
            other.w / face.w > 0.7 &&
            other.w / face.w < 1.43,
        )
        .map((f) => f.eye_detail)
        .sort((a, b) => a - b);
      if (others.length < 3) continue;
      const median = others[Math.floor(others.length / 2)];
      if (face.eye_detail < median * 0.56 && face.eye_detail < 130) soft.add(face.id);
    }
  }
  return soft;
}

// Moving details in an otherwise sharp scene can generate a blur warning.
// Preserve it without applying the severe portrait penalty. A measured
// focus defect on a face can still independently trigger review.
export function sceneBlurWarning(facts, scores) {
  return (
    facts.pose === 'not_posed' &&
    scores?.sharpness >= 7 &&
    facts.issues?.includes('blur') &&
    !facts.issues.includes('eyes') &&
    ['travel', 'outdoors', 'animals'].includes(facts.observedTopics?.[0]) &&
    !facts.observedTopics.some((tag) => ['portraits', 'together'].includes(tag)) &&
    !facts.extraTopics?.some((tag) => ['portraits', 'together'].includes(tag))
  );
}

export function adjustPortrait(photo, issues, source) {
  const facts = JSON.parse(photo.facts);
  if (!facts.scores || photo.kind !== 'photo') return photo;
  if (source === 'model' && sceneBlurWarning(facts, facts.scores)) return photo;
  const eyes = issues.includes('eyes'),
    blur = issues.includes('blur');
  const framing = source === 'framing' || source === 'inverted';
  if (!eyes && !blur && !framing) return photo;
  const scores = { ...facts.scores };
  if (framing) scores.composition = Math.min(scores.composition, 3);
  if (eyes) scores.moment = Math.min(scores.moment, 3);
  if (blur) scores.sharpness = Math.min(scores.sharpness, 3);
  const score = Math.min(photo.score, eyes && blur ? 3.5 : 4.5);
  const portrait = {
    source,
    originalScore: photo.score,
    originalScores: facts.scores,
    originalSuggested: photo.suggested,
    originalIssues: facts.issues,
  };
  return {
    ...photo,
    score,
    suggested: 1,
    facts: JSON.stringify({
      ...facts,
      scores,
      portrait,
      issues: [...new Set([...issues, ...facts.issues])],
    }),
  };
}

// Require both a weak composition reported by the model and a single
// large face pushed against the bottom edge, with excess space above it.
function lowFraming(faces, issues, scores) {
  if (
    !issues?.includes('framing') ||
    !Number.isFinite(scores?.composition) ||
    scores.composition > 5
  )
    return false;
  const foreground = faces.filter((f) => f.w * f.h >= 0.02);
  if (foreground.length !== 1) return false;
  const { y, w, h } = foreground[0];
  return w * h >= 0.08 && y >= 0.7 && y + h / 2 >= 0.96 && y - h / 2 >= 0.4;
}

// Low detail on a single face can also be compression or smooth skin.
// Require corroboration before downgrading an otherwise usable memory.
function usableMemory(p, facts, inSeries) {
  const original = facts.portrait;
  return (
    !inSeries &&
    p.kind === 'photo' &&
    p.visible === 0 &&
    !p.truncated &&
    facts.selection?.purpose === 'memory' &&
    (original?.originalSuggested ?? p.suggested) === 0 &&
    (original?.originalScore ?? p.score) >= 6 &&
    (original?.originalScores ?? facts.scores)?.sharpness >= 6
  );
}

// A blur tag alone is ambiguous. Use the unmodified subject scores and
// independent checks. Global edge energy cannot overrule a soft main face.
function readableSubject(p, facts, faces, preference) {
  const { originalScores: scores, originalSuggested } = facts.portrait;
  if (
    p.kind !== 'photo' || p.visible !== 0 || p.truncated || originalSuggested !== 0 ||
    !['not_posed', 'clear'].includes(facts.pose) ||
    !facts.issues?.includes('blur') || facts.issues.some((k) => !['blur', 'noise'].includes(k)) ||
    !(scores?.sharpness >= 6 && scores.lighting >= 5 && scores.composition >= 5) ||
    preference === 'strict' ||
    [facts.faceMotionCheck, facts.petMotionCheck, facts.animalMotionCheck, facts.sharedMotionCheck]
      .some((check) => check?.answer === 'soft')
  ) return false;
  const prominent = faces.filter((f) => f.w * f.h >= 0.03);
  if (prominent.length) {
    if (!['portraits', 'together', 'celebrations', 'everyday'].includes(p.category) ||
        prominent.some((f) => f.eye_opening === 0 || f.eye_detail < 60 || f.acutance < 0.4) ||
        (prominent.length >= 3 && scores.lighting <= 5))
      return false;
    return prominent.some((f) => f.eye_detail >= 100 && f.acutance >= 0.5) &&
      scores.composition >= 6 && scores.moment >= 6;
  }
  if (p.category === 'concerts') return facts.stageCheck?.answer === 'lit';
  if (p.category === 'animals')
    return scores.moment >= 6 && p.focus >= 200 && !/спиной к камере|лотк[аеу]/iu.test(p.label);
  if (p.category === 'portraits' && facts.extraTopics?.includes('animals'))
    return scores.sharpness >= 7 && scores.composition >= 6 && p.focus >= 600;
  if (['outdoors', 'travel'].includes(p.category) && !mentionsPeople(p.label))
    return p.focus >= 600 && scores.composition >= 6 &&
      (scores.moment >= 5 || p.focus >= 2000) &&
      (scores.lighting >= 6 || preference === 'lenient') &&
      !/светофор|в пробке|затор на дороге/iu.test(p.label);
  return false;
}

// One vote per shooting day and topic. Conflicting days abstain. Only
// isolated blur on a memory can inform another borderline blur decision.
export function motionPreferences(db) {
  const rows = db.prepare(`WITH days AS (
    SELECT p.category, substr(p.taken,1,10) AS day, min(p.review_example) AS vote
    FROM photos p WHERE p.review_example IN ('keep','recycled') AND p.kind='photo'
      AND ((p.review_example='keep' AND p.decision='keep' AND p.present)
        OR (p.review_example='recycled' AND NOT p.present))
      AND ${visibility}=0 AND p.taken IS NOT NULL AND p.duplicate_of IS NULL AND NOT p.truncated
      AND p.personal IS NOT 'review' AND p.personal IS NOT 'keep'
      AND json_extract(p.facts,'$.selection.purpose')='memory'
      AND json_extract(p.facts,'$.portrait.source')='model'
      AND json_extract(p.facts,'$.portrait.originalScores.sharpness')>=6
      AND json_array_length(p.facts,'$.issues')=1 AND json_extract(p.facts,'$.issues[0]')='blur'
    GROUP BY p.category,day HAVING min(p.review_example)=max(p.review_example))
    SELECT category,avg(vote='keep') AS kept FROM days GROUP BY category HAVING count(*)>=8`).all();
  const preferences = new Map();
  for (const { category, kept } of rows) {
    if (kept <= 0.2) preferences.set(category, 'strict');
    if (kept >= 0.8) preferences.set(category, 'lenient');
  }
  return preferences;
}

// Selection stores the pre-grouping assessment. Preserve it so a new
// alternative or a later face measurement can restore the exact penalty.
function updateMotionWarning(p, facts, standalone, faces, confirmed, preference) {
  const portrait = facts.portrait;
  const scores = portrait.originalScores;
  if (facts.selection?.purpose !== 'memory') return false;
  const candid =
    standalone &&
    facts.pose === 'not_posed' &&
    facts.issues?.length === 1 &&
    facts.issues[0] === 'blur' &&
    scores?.moment >= 8 &&
    scores.composition >= 6 &&
    scores.lighting >= 5 &&
    ['portraits', 'together', 'celebrations', 'travel', 'everyday', 'outdoors'].includes(p.category) &&
    mentionsPeople(p.label);
  const warning = !confirmed && Boolean(candid || readableSubject(p, facts, faces, preference));
  if (warning === Boolean(portrait.motionCap)) return false;
  if (warning) {
    portrait.motionCap = { score: p.score, scores: facts.scores, suggested: p.suggested };
    p.score = candid ? portrait.originalScore : Math.min(7, portrait.originalScore);
    p.suggested = portrait.originalSuggested;
    facts.scores = scores;
  } else {
    p.score = portrait.motionCap.score;
    p.suggested = portrait.motionCap.suggested;
    facts.scores = portrait.motionCap.scores;
    delete portrait.motionCap;
  }
  p.facts = JSON.stringify(facts);
  return true;
}

export function checkSeriesFocus(db, series, photos) {
  const preferences = motionPreferences(db);
  const faces = Map.groupBy(
    db
      .prepare(
        `SELECT f.photo AS id,f.person,f.y,f.w,f.h,f.eye_detail,f.acutance,f.eye_opening,p.taken_ms
    FROM faces f JOIN photos p ON p.id=f.photo WHERE f.person IS NOT NULL AND f.eye_detail>0
    AND p.present AND p.available AND ${visibility}=0`,
      )
      .all(),
    (f) => f.id,
  );
  const soft = new Set();
  const blinks = new Set();
  const paired = new Set();
  for (const group of series) {
    for (const p of group) paired.add(p.id);
    if (group.length < 4) continue;
    const members = group.flatMap((p) => faces.get(p.id) ?? []);
    for (const id of softPortraits(members)) soft.add(id);
    if (members.some((f) => f.eye_opening > 0)) {
      const clear = new Set(group.filter((p) => !p.suggested && !p.truncated).map((p) => p.id));
      for (const id of narrowerEyes(members, clear)) blinks.add(id);
    }
  }
  const edits = [];
  for (const p of photos) {
    const detected = faces.get(p.id) ?? [];
    const direct = detected.some(visiblyBlurred);
    if (
      !p.facts ||
      (!direct &&
        !soft.has(p.id) &&
        !p.facts.includes('"portrait":') &&
        !(detected.length && p.facts.includes('"framing"')))
    )
      continue;
    const facts = JSON.parse(p.facts);
    const previous = facts.portrait;
    const standalone = usableMemory(p, facts, paired.has(p.id));
    if (previous?.source === 'model') {
      const before = p.facts;
      // Advisory only. Never downgrade twice, and withdraw just our own
      // observation when a split, identity correction or exclusion removes support.
      const blink = blinks.has(p.id) && !p.truncated &&
        ['portraits', 'together'].includes(p.category) &&
        facts.selection?.purpose === 'memory' &&
        !/целу[еюя]|поцелу|спит|спящ|сме[ею]т|подмиг|зажмур|очках/iu.test(p.label);
      if (facts.seriesBlink && !blink) {
        delete facts.seriesBlink;
        facts.issues = facts.issues.filter((issue) => issue !== 'eyes');
        p.facts = JSON.stringify(facts);
      } else if (blink && facts.issues?.length === 1 && facts.issues[0] === 'blur') {
        facts.seriesBlink = true;
        facts.issues.push('eyes');
        p.facts = JSON.stringify(facts);
      }
      updateMotionWarning(p, facts, standalone, detected, direct || soft.has(p.id), preferences.get(p.category));
      if (p.facts !== before) edits.push({ id: p.id, before, row: p });
      continue;
    }
    if (previous && !['series', 'focus', 'framing'].includes(previous.source)) continue;
    const intentional = /целу[еюя]|поцелу|спит|спящ|сме[ею]т|подмиг/iu.test(p.label);
    let source;
    if (
      p.kind === 'photo' &&
      !['screens', 'documents'].includes(p.category) &&
      facts.scores &&
      !['inspection', 'record', 'fragment', 'accidental'].includes(facts.selection?.purpose)
    ) {
      const issues = previous?.originalIssues ?? facts.issues;
      // For a candid group, one moving face is not evidence that all
      // subjects are lost. Require both the visual recheck and a separate
      // prominent face with measurable edges. Keep the blur warning.
      const mixedFocus = facts.faceMotionCheck?.answer === 'partial' &&
        facts.pose === 'not_posed' && p.topics?.includes('together') &&
        issues?.length === 1 && issues[0] === 'blur' &&
        detected.some((f) => f.w * f.h >= 0.03 && f.acutance >= 0.5);
      if (direct && !mixedFocus && (!standalone || issues?.includes('blur') || issues?.includes('eyes')))
        source = 'focus';
      else if (soft.has(p.id) && !intentional && facts.pose !== 'not_posed') source = 'series';
      else if (
        !intentional &&
        p.category === 'portraits' &&
        lowFraming(
          detected,
          previous?.originalIssues ?? facts.issues,
          previous?.originalScores ?? facts.scores,
        )
      )
        source = 'framing';
    }
    if (source === previous?.source) continue;
    edits.push({ id: p.id, before: p.facts, row: p });
    // Restore once before switching reasons. Never stack penalties.
    if (previous) {
      p.score = previous.originalScore;
      p.suggested = previous.originalSuggested;
      facts.scores = previous.originalScores;
      facts.issues = previous.originalIssues;
      delete facts.portrait;
      p.facts = JSON.stringify(facts);
    }
    if (source)
      Object.assign(p, adjustPortrait(p, [source === 'framing' ? 'framing' : 'blur'], source));
  }
  return () => {
    const save = db.prepare('UPDATE photos SET score=?,suggested=?,facts=? WHERE id=? AND facts=?');
    for (const { id, before, row } of edits)
      save.run(row.score, row.suggested, row.facts, id, before);
  };
}
