import sharp from 'sharp';
import { adjustPortrait } from './portrait-quality.js';

// On wider shots a head may be smaller than the detector's minimum
// box on the normal pass. Use the larger preview, without identity vectors.
export function needsGroupEyes(row, facts) {
  return (
    row.kind === 'photo' &&
    (row.manual_private ?? row.private) === 0 &&
    row.category === 'together' &&
    facts.pose === 'clear' &&
    facts.scores?.moment <= 7 &&
    facts.selection?.purpose === 'memory' &&
    !row.suggested &&
    !facts.portrait &&
    !facts.groupEyes &&
    !/селфи|очках|поцелу|целу[юе]|сме[ею]т|спит|подмиг|закрыв|зажмур/iu.test(row.label)
  );
}

// Project the nose onto the line between the eyes. A large offset means
// one eye may be hidden by a profile, even when the head is tilted.
export function frontal([ax, ay, bx, by, nx, ny]) {
  const dx = bx - ax,
    dy = by - ay;
  const fraction = ((nx - ax) * dx + (ny - ay) * dy) / (dx * dx + dy * dy);
  return Math.abs(fraction - 0.5) <= 0.2;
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

export async function reviewGroupEyes(photo, result, loadCrops, check, signal) {
  const facts = JSON.parse(result.facts);
  if (!needsGroupEyes({ ...photo, ...result }, facts)) return result;
  const crops = await loadCrops();
  const observations = [];
  // Inspect separately. Asking about multiple faces in a single prompt
  // confuses profile views with closed eyes.
  for (const crop of crops) {
    signal.throwIfAborted();
    const answer = await check(crop);
    observations.push(answer);
    if (answer === 'shut') break;
  }
  const reviewed = { ...result, facts: JSON.stringify({ ...facts, groupEyes: observations }) };
  if (!observations.includes('shut')) return reviewed;
  const { kind, ...adjusted } = adjustPortrait(
    { ...reviewed, kind: photo.kind },
    ['eyes'],
    'groupEyes',
  );
  return adjusted;
}
