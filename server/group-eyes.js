import sharp from './sharp.js';
import { adjustPortrait } from './portrait-quality.js';
import { frontal } from './eye-shape.js';

export function faceBoxes(db) {
  const read = db.prepare('SELECT x,y,w,h FROM faces WHERE photo=? ORDER BY w*h DESC LIMIT 2');
  return (id) => read.all(id);
}

// Indexing waits for the first privacy decision. Initial analysis may have
// no stored boxes yet. Share a lazy, geometry-only pass between light and
// eye checks after they have classified the photo as eligible.
export function photoBoxes(read, detect) {
  let pending;
  async function load() {
    const cached = read();
    if (cached.length) return cached;
    return (await detect()).toSorted((a, b) => b.w * b.h - a.w * a.h);
  }
  return () => (pending ??= load());
}

function eligible(row, facts) {
  return (
    row.kind === 'photo' &&
    (row.manual_private ?? row.private) === 0 &&
    (facts.pose === 'clear' || facts.pose === 'not_posed') &&
    facts.scores?.moment <= 7 &&
    facts.selection?.purpose === 'memory' &&
    !row.suggested &&
    !facts.portrait &&
    !facts.groupEyes &&
    !facts.soloEyes &&
    !/селфи|очках|поцелу|целу[юе]|сме[ею]т|спит|подмиг|закрыв|зажмур/iu.test(row.label)
  );
}

// On wide portraits a face can be too small in the general model input.
// Use the larger preview only for a sharp, solitary, central portrait or
// an established group. The detector supplies geometry without identities.
function eyeMode(row, facts) {
  if (!eligible(row, facts)) return null;
  if (row.category === 'together') return facts.pose === 'clear' ? 'groupEyes' : null;
  const topics = [row.category, ...(facts.extraTopics ?? [])];
  if (
    !topics.includes('portraits') ||
    topics.includes('together') ||
    !(facts.scores.sharpness >= 8)
  )
    return null;
  // A visible portrait can have intentionally closed eyes. With no
  // confident pose classification, report the observation without a penalty.
  if (facts.pose === 'not_posed')
    return row.category === 'portraits' && /(?:^|\s)(?:стоит|позирует)(?![а-яё])/iu.test(row.label)
      ? 'observeEyes'
      : null;
  return 'soloEyes';
}

function soloFace([face, second], mode) {
  if (!face || second || Math.abs(face.x - 0.5) >= 0.26) return null;
  const area = face.w * face.h;
  if (mode === 'observeEyes') return area >= 0.02 && area <= 0.15 ? face : null;
  return area >= 0.005 && area <= 0.02 ? face : null;
}

export function needsEyeCheck(row, facts, boxes) {
  const mode = eyeMode(row, facts);
  return mode === 'groupEyes' || Boolean(mode && soloFace(boxes(row.id), mode));
}

async function hasEyeContrast(image) {
  const pixels = await sharp(image)
    .resize(100)
    .greyscale()
    .extract({ top: 29, left: 20, width: 60, height: 22 })
    .raw()
    .toBuffer();
  pixels.sort();
  const quantile = (q) => pixels[Math.floor(pixels.length * q)];
  return quantile(0.9) - quantile(0.1) >= 70;
}

export async function groupCrops(file, detect, signal) {
  const { width, height } = await sharp(file).metadata();
  const side = Math.round(Math.min(width, height) * 0.78);
  const left = Math.round((width - side) / 2);
  const top = Math.round((height - side) * 0.36);
  const region = await sharp(file)
    .extract({ left, top, width: side, height: side })
    .resize(640)
    .jpeg()
    .toBuffer();
  signal.throwIfAborted();
  const faces = await detect(region);
  // Count everyone before discarding profiles. With a larger group we
  // cannot reliably tell a blink from a glance towards another person.
  if (faces.length < 2 || faces.length > 4) return [];
  const boxes = [];
  for (const { x, y, w, h, landmarks } of faces.toSorted((a, b) => b.w * b.h - a.w * a.h)) {
    const size = Math.min(width, height, Math.round(Math.max(w, h) * side * 1.28));
    // Skip tiny, clipped and already large faces. An uncertain eye is
    // never a reason to downgrade the picture.
    if (
      size < 90 ||
      size > 190 ||
      x < 0.08 ||
      x > 0.92 ||
      y < 0.08 ||
      y > 0.92 ||
      !frontal(landmarks)
    )
      continue;
    boxes.push({
      left: Math.max(0, Math.min(width - size, Math.round(x * side + left - size / 2))),
      top: Math.max(0, Math.min(height - size, Math.round(y * side + top - size / 2))),
      width: size,
      height: size,
    });
  }
  if (boxes.length < 2) return [];
  const crops = await Promise.all(
    boxes.map((box) => sharp(file).extract(box).resize(310).jpeg({ quality: 94 }).toBuffer()),
  );
  const reliable = await Promise.all(crops.map(hasEyeContrast));
  return crops.filter((_, i) => reliable[i]);
}

export async function reviewEyes(photo, result, boxes, loadCrops, check, signal) {
  const facts = JSON.parse(result.facts);
  const source = eyeMode({ ...photo, ...result }, facts);
  if (!source) return result;
  const face = source === 'groupEyes' ? null : soloFace(await boxes(photo.id), source);
  if (source !== 'groupEyes' && !face) return result;
  const observeOnly = source === 'observeEyes';
  const crops = await loadCrops(face, observeOnly);
  const observations = [];
  // Inspect separately. Asking about multiple faces in a single prompt
  // confuses profile views with closed eyes.
  for (const crop of crops) {
    signal.throwIfAborted();
    const answer = await check(crop);
    observations.push(answer);
    if (answer === 'shut') break;
  }
  if (observeOnly) {
    facts.soloEyes = observations;
    facts.issues ??= [];
    if (observations.includes('shut') && !facts.issues.includes('eyes')) facts.issues.push('eyes');
    return { ...result, facts: JSON.stringify(facts) };
  }
  const reviewed = { ...result, facts: JSON.stringify({ ...facts, [source]: observations }) };
  if (!observations.includes('shut')) return reviewed;
  const { kind, ...adjusted } = adjustPortrait({ ...reviewed, kind: photo.kind }, ['eyes'], source);
  return adjusted;
}
