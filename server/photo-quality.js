import sharp from 'sharp';

// A dark strip under a bright page can be a desktop taskbar. Search each
// column independently to tolerate camera tilt. This only gates a visual
// check: a sheet on a dark desk can have exactly the same silhouette.
export async function possibleTaskbar(thumbnail) {
  const width = 120,
    height = 90;
  const pixels = await sharp(thumbnail)
    .resize(width, height, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  let columns = 0;
  for (let x = 0; x < width; x++) {
    const at = (y) => pixels[y * width + x];
    if (at(height - 2) >= 90) continue;
    for (let y = height - 14; y < height - 2; y++) {
      if (at(y) > 140 && at(y) - at(y + 2) > 78) {
        columns++;
        break;
      }
    }
  }
  return columns >= width * 0.65;
}

export function weightedScore({ sharpness, lighting, composition, moment }) {
  return (
    Math.round((sharpness * 0.3 + lighting * 0.25 + composition * 0.2 + moment * 0.25) * 10) / 10
  );
}

export function needsGlareCheck(row, facts) {
  if (
    row.kind !== 'photo' ||
    (row.manual_private ?? row.private) !== 0 ||
    facts.glareCheck ||
    facts.portrait ||
    facts.issues?.includes('exposure') ||
    facts.selection?.purpose !== 'memory' ||
    !Number.isFinite(facts.scores?.lighting) ||
    facts.scores.lighting > 6
  )
    return false;
  const topics = [row.category, ...(facts.extraTopics ?? [])];
  return topics.includes('portraits') && topics.includes('outdoors');
}

// Veiling glare lifts even the deepest shadows while a small localized
// source clips. Exclude broad white skies, high-key scenes and silhouettes.
export async function veilingGlare(input) {
  const grid = 6,
    tileSize = 20,
    side = grid * tileSize;
  const pixels = await sharp(input)
    .resize(side, side, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  const tiles = new Uint16Array(grid * grid);
  let clipped = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] < 249) continue;
    clipped++;
    const y = Math.floor(i / (side * tileSize)),
      x = Math.floor((i % side) / tileSize);
    tiles[y * grid + x]++;
  }
  const fraction = clipped / pixels.length;
  if (fraction < 0.01 || fraction > 0.08 || Math.max(...tiles) < tileSize ** 2 / 4) return false;
  pixels.sort();
  const percentile = (q) => pixels[Math.floor(q * pixels.length)];
  return (
    percentile(0.005) >= 50 &&
    percentile(0.02) >= 65 &&
    percentile(0.5) < 170 &&
    percentile(0.9) - percentile(0.02) < 145
  );
}

// A lighting warning alone is not grounds for recommending deletion.
export async function reviewGlare(photo, result, thumbnail) {
  if (photo.kind !== 'photo') return result;
  const facts = JSON.parse(result.facts);
  if (!needsGlareCheck({ ...photo, category: result.category, private: result.private }, facts))
    return result;
  let glare;
  try {
    glare = await veilingGlare(thumbnail);
  } catch (error) {
    console.warn('Проверка освещения', photo.id, error.code);
    return result;
  }
  facts.glareCheck = { glare, originalLighting: facts.scores.lighting };
  if (glare) {
    facts.issues = [...(facts.issues ?? []), 'exposure'];
    facts.scores.lighting = Math.min(5, facts.scores.lighting);
  }
  return {
    ...result,
    score: glare ? Math.min(result.score, weightedScore(facts.scores)) : result.score,
    facts: JSON.stringify(facts),
  };
}
