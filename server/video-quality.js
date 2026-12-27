import sharp from './sharp.js';

// A night scene can be intentional. Require a separate sharpness problem,
// no clear subject tag and a uniformly dark sequence, not just a dark poster.
export function needsDarkCheck(row, facts) {
  return (
    row.kind === 'video' &&
    (row.manual_private ?? row.private) === 0 &&
    !row.suggested &&
    !facts.darkCheck &&
    facts.selection?.purpose === 'memory' &&
    facts.scores?.lighting <= 5 &&
    facts.scores.sharpness <= 5 &&
    facts.issues?.includes('blur') &&
    !facts.issues.includes('exposure') &&
    [row.category, ...(facts.extraTopics ?? [])].every((tag) =>
      ['everyday', 'travel', 'outdoors'].includes(tag),
    ) &&
    facts.sampleTimes?.length >= 3
  );
}

async function mostlyBlack(input) {
  const grey = await sharp(input).resize(96, 96, { fit: 'fill' }).greyscale().raw().toBuffer();
  let black = 0,
    shadow = 0;
  for (const value of grey) {
    if (value <= 6) black++;
    if (value <= 40) shadow++;
  }
  return black >= grey.length * 0.5 && shadow >= grey.length * 0.9;
}

export async function reviewDarkClip(photo, result, thumbnail, loadFrames) {
  const facts = JSON.parse(result.facts);
  const row = { ...photo, ...result };
  if (!needsDarkCheck(row, facts)) return result;
  const check = { darkFrames: 0 };
  facts.darkCheck = check;
  if (await mostlyBlack(thumbnail)) {
    const { images, times } = await loadFrames();
    if (coversClip(row.duration, images, times)) {
      for (const image of images) {
        if (!(await mostlyBlack(Buffer.from(image, 'base64')))) break;
        check.darkFrames++;
      }
      if (check.darkFrames === images.length) {
        check.originalLighting = facts.scores.lighting;
        check.originalScore = result.score;
        facts.scores.lighting = Math.min(3, facts.scores.lighting);
        facts.issues.push('exposure');
        result = { ...result, score: Math.min(4.5, result.score), suggested: 1 };
      }
    }
  }
  return { ...result, facts: JSON.stringify(facts) };
}

// Blur on a handheld portrait is sometimes a finger close to the lens.
// Keep the common path cheap and leave an existing model diagnosis alone.
export function needsLensCheck(row, facts) {
  return (
    row.kind === 'video' &&
    (row.manual_private ?? row.private) === 0 &&
    !facts.lensCheck &&
    facts.issues?.includes('blur') &&
    !facts.issues.includes('obstruction') &&
    (row.category === 'portraits' || facts.extraTopics?.includes('portraits'))
  );
}

// A joint model response can confuse faces or arms across frames. Verify
// two distinct moments in isolation before reporting a partial obstruction.
export async function blockedMoments({ images, times }, check) {
  if (images.length < 2 || (await check(images)) !== 'blocked') return [];
  const found = [];
  const count = Math.min(4, images.length);
  for (let i = 0; i < count && found.length + count - i >= 2; i++) {
    const index = Math.round((i * (images.length - 1)) / (count - 1));
    if (found.includes(times[index]) || !Number.isFinite(times[index])) continue;
    if ((await check([images[index]])) === 'blocked') found.push(times[index]);
    if (found.length === 2) return found;
  }
  return [];
}

export async function reviewLens(photo, result, loadFrames, check) {
  const facts = JSON.parse(result.facts);
  if (!needsLensCheck({ ...photo, category: result.category, private: result.private }, facts))
    return result;
  const frames = await loadFrames();
  if (!frames) return result;
  const blockedAt = await blockedMoments(frames, check);
  facts.lensCheck = { blockedAt };
  // Keep the clip and its score: other moments may still be valuable.
  if (blockedAt.length) facts.issues.push('obstruction');
  return { ...result, facts: JSON.stringify(facts) };
}

// A low clip-wide score describes quality, not whether the recording is
// disposable. Look for usable moments before acting on blur or exposure.
export function needsMomentCheck(row, facts) {
  return (
    row.kind === 'video' &&
    (row.manual_private ?? row.private) === 0 &&
    !!row.suggested &&
    !row.truncated &&
    !facts.momentCheck &&
    (facts.darkCheck?.darkFrames ?? 0) < facts.sampleTimes?.length &&
    facts.selection?.purpose === 'memory' &&
    facts.selection.original?.suggested === 0 &&
    facts.sampleTimes?.length >= 3 &&
    facts.scores?.sharpness >= 3 &&
    facts.scores.lighting >= 2 &&
    facts.issues?.some((issue) => issue === 'blur' || issue === 'exposure')
  );
}

function personalScene(row, facts) {
  return (
    [row.category, ...(facts.extraTopics ?? [])].some((topic) =>
      ['portraits', 'together', 'celebrations', 'concerts', 'animals'].includes(topic),
    ) || /\b(?:child|children|baby|toddler|friends|family)\b|реб[её]н|дети|младен|малыш|друзь|семь[яёй]|люди за столом/iu.test(row.label)
  );
}

// Compare adjacent pixels at a common resolution. Require both visible
// midtones and edges so a flat wall or a few lights in darkness don't count.
// A recognisable person or performance can matter even in deep shadow.
async function visibleMoment(input, personal) {
  const side = 128;
  const grey = await sharp(input).resize(side, side, { fit: 'fill' }).greyscale().raw().toBuffer();
  let lit = 0,
    edges = 0;
  for (let i = side; i < grey.length; i++) {
    if (i % side === 0) continue;
    const value = grey[i];
    if (value > 20) lit++;
    const contrast = Math.max(Math.abs(value - grey[i - side]), Math.abs(value - grey[i - 1]));
    if (contrast >= (personal ? 8 : 22)) edges++;
  }
  return lit >= grey.length * (personal ? 0.03 : 0.1) && edges >= grey.length * 0.02;
}

export async function reviewVideoMoments(photo, result, loadFrames) {
  const facts = JSON.parse(result.facts);
  const row = { ...photo, ...result };
  if (!needsMomentCheck(row, facts)) return result;
  const personal = personalScene(row, facts);
  const { images, times } = await loadFrames();
  if (!coversClip(row.duration, images, times)) return result;
  const visibleAt = [];
  for (const [i, image] of images.entries()) {
    if (await visibleMoment(Buffer.from(image, 'base64'), personal)) visibleAt.push(times[i]);
  }
  // A single flash, or two samples from nearly the same instant, aren't
  // enough. Short incidental pans need more than the presence of edges.
  const enough =
    visibleAt.length >= 2 &&
    visibleAt.at(-1) - visibleAt[0] >= row.duration * 0.15 &&
    (personal || row.duration >= 5);
  facts.momentCheck = { visibleAt, personal };
  return { ...result, suggested: enough ? 0 : result.suggested, facts: JSON.stringify(facts) };
}

export function coversClip(duration, images, times, minimum = 3) {
  return (
    Array.isArray(images) && Array.isArray(times) && Number.isFinite(duration) &&
    images.length >= minimum &&
    images.length === times.length &&
    duration > 0 &&
    times[0] <= duration * 0.15 &&
    times.at(-1) >= duration * 0.85 &&
    times.every((t, i) => Number.isFinite(t) && t >= 0 && t <= duration && (!i || times[i - 1] < t))
  );
}
