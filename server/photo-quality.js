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

export function motionReviewFor(row, facts) {
  const scores = facts.portrait?.originalScores;
  if (
    facts.selection?.purpose !== 'memory' ||
    !facts.selection.original ||
    !modelBlurOnly(row, facts) ||
    !(scores?.composition >= 6 && scores.moment >= 7)
  )
    return null;
  if (row.category === 'concerts' && !facts.stageCheck && scores.sharpness >= 4) return 'stage';
  if (
    row.category === 'animals' &&
    !facts.animalMotionCheck &&
    scores.sharpness >= 6 &&
    facts.portrait.originalSuggested === 0 &&
    !facts.extraTopics?.includes('portraits')
  )
    return 'animalMotion';
  return null;
}

// Movement in one part of the scene does not always spoil the whole shot.
// Keep the original sharpness and warning even when lifting the portrait cap.
export async function reviewMotion(photo, result, verify) {
  if (!['concerts', 'animals'].includes(result.category)) return result;
  const facts = JSON.parse(result.facts);
  const topic = motionReviewFor({ ...photo, ...result }, facts);
  if (!topic) return result;
  const answer = await verify(topic);
  const check = { answer };
  facts[topic + 'Check'] = check;
  if (answer === (topic === 'stage' ? 'outline' : 'partial')) {
    check.previous = facts.portrait;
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

function canCheckLighting(row, facts, maxLighting = 6) {
  return (
    row.kind === 'photo' &&
    (row.manual_private ?? row.private) === 0 &&
    facts.selection?.purpose === 'memory' &&
    !facts.issues?.includes('exposure') &&
    Number.isFinite(facts.scores?.lighting) &&
    facts.scores.lighting <= maxLighting
  );
}

// Backlighting can hide a person even when the face detector fails.
// Use the caption as well as the tags, and skip previously reviewed files.
function standingPortrait(row, facts) {
  const topics = [row.category, ...(facts.extraTopics ?? [])];
  return (
    facts.pose === 'clear' &&
    topics.includes('portraits') &&
    !topics.includes('together') &&
    !topics.includes('outdoors') &&
    /(?:^|\s)(?:стоит|стоя[щл][а-яё]*|позиру[а-яё]*|в полный рост)(?![а-яё])/iu.test(row.label) &&
    (topics.includes('travel') ||
      /окн[аеуоы]|окном|витраж|остекл|стеклянн|панорамн/iu.test(row.label))
  );
}

export function needsBacklightCheck(row, facts) {
  if (!canCheckLighting(row, facts, 7) || ['screens', 'documents'].includes(row.category))
    return false;
  if (facts.backlightCheck)
    return (
      facts.backlightCheck.answer === 'not_candidate' &&
      !facts.backlightCheck.windowChecked &&
      standingPortrait(row, facts)
    );
  return (
    standingPortrait(row, facts) ||
    (facts.scores.lighting <= 6 &&
      (mentionsPeople(row.label) ||
        [row.category, ...(facts.extraTopics ?? [])].some(
          (tag) => tag === 'portraits' || tag === 'together',
        )))
  );
}

// A full-length subject can be much smaller than the central foreground.
// Compare a dark head and torso with both sides at head height. This is a
// shortlist only: the model must also see bright glass behind the person.
export async function possibleWindowPortrait(thumbnail) {
  const size = 20;
  const pixels = await sharp(thumbnail)
    .resize(size, size, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  const tile = (x, y) => {
    const i = y * size + x;
    return (pixels[i] + pixels[i + 1] + pixels[i + size] + pixels[i + size + 1]) / 4;
  };
  for (let y = 4; y <= 9; y++) {
    for (let x = 5; x <= 13; x++) {
      const head = tile(x, y);
      if (head > 95 || tile(x, y + 3) > 90) continue;
      const left = Math.max(tile(x - 2, y), tile(x - 3, y));
      const right = Math.max(tile(x + 2, y), tile(x + 3, y));
      const background = (left + right) / 2;
      // A narrow dark strip alone may just be a window frame. Expect a
      // wider shadow across the shoulders below the narrower head.
      const shoulders = (tile(x - 2, y + 3) + tile(x + 2, y + 3)) / 2;
      if (Math.min(left, right) >= 140 && background - head >= 80 && background - shoulders >= 40)
        return true;
    }
  }
  return false;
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
  const row = { ...photo, ...result };
  if (!needsBacklightCheck(row, facts)) return result;
  const windowChecked = standingPortrait(row, facts);
  let answer = 'not_candidate';
  if (windowChecked && (await possibleWindowPortrait(thumbnail)))
    answer = await verify('windowBackground');
  else if (
    !facts.backlightCheck &&
    facts.scores.lighting <= 6 &&
    (await possibleBacklight(thumbnail))
  )
    answer = await verify('backlight');
  facts.backlightCheck = { answer, windowChecked, originalLighting: facts.scores.lighting };
  return lightingResult(result, facts, answer === 'backlit' || answer === 'glass');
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
