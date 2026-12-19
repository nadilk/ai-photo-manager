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
