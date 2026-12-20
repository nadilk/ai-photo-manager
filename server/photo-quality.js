import sharp from 'sharp';
import { mentionsPeople } from './topics.js';

// Only reconsider a model-only blur cap. Measured focus, blinking, exposure
// or a second defect are independent evidence and must remain in force.
function modelBlurOnly(row, facts) {
  return (
    row.kind === 'photo' &&
    (row.manual_private ?? row.private) === 0 &&
    !row.truncated &&
    facts.pose === 'not_posed' &&
    facts.portrait?.source === 'model' &&
    Number.isFinite(facts.portrait.originalScore) &&
    facts.issues?.length === 1 &&
    facts.issues[0] === 'blur'
  );
}

function restoreModelBlur(result, facts) {
  const { originalScore, originalScores } = facts.portrait;
  delete facts.portrait;
  facts.scores = originalScores;
  const restored = { score: originalScore, suggested: 0 };
  if (facts.selection?.original) Object.assign(facts.selection.original, restored);
  Object.assign(result, restored);
}

// During initial analysis this runs before selection. On replay the cached
// purpose must still be a memory. A clear foreground eye can contradict blur
// of the background display, but cannot rescue an independently poor score.
export function reviewScreenPortrait(result, facts) {
  if (
    facts.topicChecks.screenPortrait !== 'clearFace' ||
    !modelBlurOnly(result, facts) ||
    facts.portrait.originalSuggested !== 0 ||
    !(facts.portrait.originalScores?.sharpness >= 6) ||
    (facts.selection && facts.selection.purpose !== 'memory')
  )
    return;
  facts.screenPortraitCap = facts.portrait;
  restoreModelBlur(result, facts);
}

export function needsStageCheck(row, facts) {
  const scores = facts.portrait?.originalScores;
  return (
    row.category === 'concerts' &&
    !facts.stageCheck &&
    facts.selection?.purpose === 'memory' &&
    facts.selection.original &&
    modelBlurOnly(row, facts) &&
    scores?.sharpness >= 4 &&
    scores.composition >= 6 &&
    scores.moment >= 7
  );
}

// Only lift the automatic portrait cap on a clearly outlined performer.
// Preserve the original sharpness score and blur warning for comparison.
export async function reviewStage(photo, result, verify) {
  if (result.category !== 'concerts') return result;
  const facts = JSON.parse(result.facts);
  if (!needsStageCheck({ ...photo, ...result }, facts)) return result;
  const answer = await verify();
  facts.stageCheck = { answer };
  if (answer === 'outline') {
    facts.stageCheck.previous = facts.portrait;
    result = { ...result };
    restoreModelBlur(result, facts);
  }
  return { ...result, facts: JSON.stringify(facts) };
}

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

function canCheckLighting(row, facts) {
  return (
    row.kind === 'photo' &&
    (row.manual_private ?? row.private) === 0 &&
    facts.selection?.purpose === 'memory' &&
    !facts.issues?.includes('exposure') &&
    Number.isFinite(facts.scores?.lighting) &&
    facts.scores.lighting <= 6
  );
}

// Backlighting can hide a person even when the face detector fails.
// Use the caption as well as the tags, and skip previously reviewed files.
export function needsBacklightCheck(row, facts) {
  return (
    canCheckLighting(row, facts) &&
    !facts.backlightCheck &&
    !['screens', 'documents'].includes(row.category) &&
    (mentionsPeople(row.label) ||
      [row.category, ...(facts.extraTopics ?? [])].some(
        (tag) => tag === 'portraits' || tag === 'together',
      ))
  );
}

// Shortlist a blown-out light source above a dark foreground. A well-lit
// central subject in a dark coat can still have a bright sky behind them.
export async function possibleBacklight(thumbnail) {
  const size = 120;
  const pixels = await sharp(thumbnail)
    .resize(size, size, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  let highlights = 0,
    lowerBright = 0,
    subjectDark = 0;
  const half = pixels.length / 2;
  for (let i = 0; i < half; i++) {
    if (pixels[i] >= 245) highlights++;
    if (pixels[i + half] >= 230) lowerBright++;
  }
  if (highlights < half * 0.05 || lowerBright > half * 0.02) return false;
  for (let y = 30; y < 65; y++)
    for (let x = 40; x < 80; x++) if (pixels[y * size + x] < 85) subjectDark++;
  return subjectDark > (40 * 35) / 2;
}

export async function reviewBacklight(photo, result, thumbnail, verify) {
  const facts = JSON.parse(result.facts);
  if (!needsBacklightCheck({ ...photo, ...result }, facts)) return result;
  const answer = (await possibleBacklight(thumbnail)) ? await verify() : 'not_candidate';
  facts.backlightCheck = { answer, originalLighting: facts.scores.lighting };
  return lightingResult(result, facts, answer === 'backlit');
}

export function needsGlareCheck(row, facts) {
  if (!canCheckLighting(row, facts) || facts.glareCheck || facts.portrait) return false;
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
  return lightingResult(result, facts, glare);
}

// A lighting warning alone is not grounds for recommending deletion.
function lightingResult(result, facts, warning) {
  if (warning) {
    facts.issues = [...(facts.issues ?? []), 'exposure'];
    facts.scores.lighting = Math.min(5, facts.scores.lighting);
  }
  return {
    ...result,
    score: warning ? Math.min(result.score, weightedScore(facts.scores)) : result.score,
    facts: JSON.stringify(facts),
  };
}
