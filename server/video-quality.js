import sharp from 'sharp';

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
    if (
      images.length >= 3 &&
      images.length === times.length &&
      row.duration > 0 &&
      times[0] <= row.duration * 0.15 &&
      times.at(-1) >= row.duration * 0.85 &&
      times.every((t, i) => t >= 0 && t <= row.duration && (!i || times[i - 1] < t))
    ) {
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
