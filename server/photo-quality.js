import sharp from './sharp.js';
import { mentionsPeople } from './topics.js';

// Only reconsider a model-only blur cap. Measured focus, blinking, exposure
// or a second defect are independent evidence and must remain in force.
function modelBlurOnly(row, facts, allowClearPose = false) {
  return (
    row.kind === 'photo' &&
    (row.manual_private ?? row.private) === 0 &&
    !row.truncated &&
    (facts.pose === 'not_posed' || (allowClearPose && facts.pose === 'clear')) &&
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
  const shared = row.category === 'animals' && mentionsPeople(row.label);
  const people = ['portraits', 'together', 'celebrations', 'everyday'].includes(row.category) &&
    mentionsPeople(row.label);
  if (
    facts.selection?.purpose !== 'memory' ||
    !facts.selection.original ||
    !modelBlurOnly(row, facts, shared || people) ||
    facts.portrait.motionCap ||
    !(scores?.composition >= 5 && scores.moment >= 7)
  )
    return null;
  // The first pass scores the entire frame. Verify the actual subject
  // separately before rescuing a candid memory with a single blur warning.
  if (people && !facts.faceMotionCheck && scores.moment >= 8 && scores.lighting >= 5 &&
      scores.sharpness >= 5 && facts.portrait.originalSuggested === 0)
    return 'faceMotion';
  if (row.category === 'animals' && !shared && !facts.petMotionCheck && scores.lighting >= 5 &&
      scores.sharpness >= 4 && scores.sharpness < 6 &&
      /\b(?:kitten|puppy|cat|dog)\b|(?:^|\s)(?:кот[её]нок|кошка|кот|собака|щенок|п[её]с)(?![а-яё])/iu.test(row.label))
    return 'petMotion';
  if (scores.composition < 6) return null;
  if (row.category === 'concerts' && !facts.stageCheck && scores.sharpness >= 4) return 'stage';
  if (
    row.category === 'animals' &&
    scores.sharpness >= 6 &&
    facts.portrait.originalSuggested === 0 &&
    !facts.extraTopics?.includes('portraits')
  ) {
    if (facts.animalMotionCheck?.answer === 'soft') return null;
    if (shared) return facts.sharedMotionCheck ? null : 'sharedMotion';
    if (!facts.animalMotionCheck) return 'animalMotion';
  }
  return null;
}

// Movement in one part of the scene does not always spoil the whole shot.
// Keep the original sharpness and warning even when lifting the portrait cap.
export async function reviewMotion(photo, result, verify) {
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
    Number.isFinite(facts.scores?.lighting) &&
    facts.scores.lighting <= maxLighting
  );
}

// Backlighting can hide a person even when the face detector fails.
// Use the caption as well as the tags, and skip previously reviewed files.
function standingScene(row, facts) {
  const topics = [row.category, ...(facts.extraTopics ?? [])];
  if (
    facts.pose !== 'clear' ||
    !topics.includes('portraits') ||
    topics.includes('together') ||
    !/\b(?:stands?|standing|posing|full[- ]length)\b|(?:^|\s)(?:стоит|стоя[щл][а-яё]*|позиру[а-яё]*|в полный рост)(?![а-яё])/iu.test(row.label)
  )
    return null;
  if (topics.includes('outdoors')) return 'outdoors';
  return topics.includes('travel') ||
    /\b(?:windows?|glass|panoramic)\b|окн[аеуоы]|окном|витраж|остекл|стеклянн|панорамн/iu.test(row.label)
    ? 'window'
    : null;
}

export function needsBacklightCheck(row, facts) {
  if (
    !canCheckLighting(row, facts, 7) ||
    facts.issues?.includes('exposure') ||
    ['screens', 'documents'].includes(row.category)
  )
    return false;
  const scene = standingScene(row, facts);
  if (facts.backlightCheck)
    return (
      facts.backlightCheck.answer === 'not_candidate' &&
      Boolean(scene) &&
      !facts.backlightCheck[scene + 'Checked']
    );
  return (
    Boolean(scene) ||
    (facts.scores.lighting <= 6 &&
      (mentionsPeople(row.label) ||
        [row.category, ...(facts.extraTopics ?? [])].some(
          (tag) => tag === 'portraits' || tag === 'together',
        )))
  );
}

// A dark shirt can have the same outline. Prefer direct facial exposure
// when the local detector has a reliable foreground box.
async function wellLitFace(thumbnail, face) {
  if (!face || face.w * face.h < 0.003) return false;
  const size = 120;
  const grey = await sharp(thumbnail)
    .resize(size, size, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  const center = grey.filter(
    (_, index) =>
      Math.abs((index % size) / size - face.x) < face.w / 3 &&
      Math.abs(Math.floor(index / size) / size - face.y) < face.h / 3,
  );
  return center.length >= 8 && center.reduce((a, b) => a + b, 0) / center.length >= 90;
}

// At a distance the head may be only one cell wide. Look for a continuous
// dark figure with light above and to either side, then verify the exposure
// visually: a well-lit skier in dark clothes can produce the same pattern.
async function possibleSilhouette(thumbnail, getFace) {
  const size = 20;
  const pixels = await sharp(thumbnail)
    .resize(size, size, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  for (let y = 3; y <= 10; y++) {
    for (let x = 4; x <= 15; x++) {
      const i = y * size + x;
      // The head should still separate from the near-black torso. A solid
      // stripe without that transition is often a pole, tree or frame.
      if (pixels[i] < 25 || pixels[i] > 65) continue;
      const torso = [1, 2, 3, 4].map((offset) => pixels[i + offset * size]);
      if (
        Math.max(...torso) > 40 ||
        torso.reduce((sum, value) => sum + value, 0) / torso.length > 25
      )
        continue;
      if (Math.max(pixels[i - size], pixels[i - 2 * size]) < 110) continue;
      for (let offset = 1; offset <= 3; offset++) {
        if (Math.max(pixels[i - offset], pixels[i + offset]) < 130) continue;
        return !(await wellLitFace(thumbnail, await getFace?.()));
      }
    }
  }
  return false;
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

export async function reviewBacklight(photo, result, thumbnail, verify, getFace) {
  const facts = JSON.parse(result.facts);
  const row = { ...photo, ...result };
  if (!needsBacklightCheck(row, facts)) return result;
  const scene = standingScene(row, facts);
  let answer = 'not_candidate';
  if (scene === 'window' && (await possibleWindowPortrait(thumbnail)))
    answer = await verify('windowBackground');
  else if (
    (scene === 'outdoors' && (await possibleSilhouette(thumbnail, getFace))) ||
    (!facts.backlightCheck && facts.scores.lighting <= 6 && (await possibleBacklight(thumbnail)))
  )
    answer = await verify('backlight');
  facts.backlightCheck = {
    ...facts.backlightCheck,
    answer,
    originalLighting: facts.scores.lighting,
  };
  if (scene) facts.backlightCheck[scene + 'Checked'] = true;
  return lightingResult(result, facts, answer === 'backlit' || answer === 'glass');
}

function dimCandidate(row, facts) {
  return row.kind === 'photo' && (row.manual_private ?? row.private) === 0 &&
    row.focus != null && row.focus < 15 && facts.selection?.purpose === 'memory' &&
    facts.portrait?.originalSuggested === 1 && modelBlurOnly(row, facts);
}

export function needsGlareCheck(row, facts) {
  if (!facts.glareCheck && dimCandidate(row, facts)) return true;
  if (!canCheckLighting(row, facts, 7) || facts.glareCheck || facts.portrait) return false;
  const topics = [row.category, ...(facts.extraTopics ?? [])];
  if (
    !facts.issues?.includes('exposure') &&
    topics.includes('outdoors') &&
    (topics.includes('together') ||
      (facts.pose === 'not_posed' && facts.scores.lighting <= 6 && !row.suggested))
  )
    return true;
  if (!topics.includes('portraits') || facts.scores.lighting > 6) return false;
  if (facts.issues?.includes('exposure'))
    return facts.observedIssues?.includes('exposure') && facts.scores.lighting <= 5;
  return topics.includes('outdoors');
}

function lightingPixels(input) {
  return sharp(input).resize(120, 120, { fit: 'fill' }).greyscale().raw().toBuffer();
}

// Hard sun can clip a group in the foreground even with deep shadows.
// Require lost highlights extending into the scene, beyond a white border.
function clippedForeground(pixels) {
  let shadows = 0,
    clipped = 0,
    lower = 0,
    bottom = 0;
  const band = pixels.length / 6;
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] < 60) shadows++;
    if (pixels[i] < 245) continue;
    clipped++;
    if (i >= 5 * band) bottom++;
    else if (i >= 4 * band) lower++;
  }
  return (
    shadows >= pixels.length * 0.1 &&
    clipped >= pixels.length * 0.03 &&
    lower >= band * 0.03 &&
    bottom >= band * 0.06
  );
}

export async function veilingGlare(input, severeOnly = false) {
  return liftedShadows(await lightingPixels(input), severeOnly);
}

// Veiling glare lifts even the deepest shadows while a small localized
// source clips. Exclude broad white skies, high-key scenes and silhouettes.
function liftedShadows(pixels, severeOnly, scenery = false) {
  const grid = 6,
    tileSize = 20,
    side = grid * tileSize;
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
  // A large clipped sky alone says little. For an already reported exposure
  // problem, require both missing blacks and compressed midtones as well.
  if (severeOnly) {
    if (fraction < 0.1) return false;
    pixels.sort();
    const floor = pixels[Math.floor(0.01 * pixels.length)];
    const median = pixels[Math.floor(0.5 * pixels.length)];
    return floor >= 80 && median < 170 && median - floor <= 65;
  }
  // Sunlight through foliage produces scattered highlights. With no
  // portrait to check, require much stronger evidence of lost contrast.
  if (scenery) {
    if (fraction < 0.005 || fraction > 0.06) return false;
    pixels.sort();
    const p = (q) => pixels[Math.floor(q * pixels.length)];
    return p(0.005) >= 65 && p(0.02) >= 70 && p(0.5) < 165 && p(0.9) - p(0.02) < 125;
  }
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
  if (!needsGlareCheck({ ...photo, ...result }, facts)) return result;
  let glare, clipped;
  const existing = facts.issues?.includes('exposure');
  try {
    const pixels = await lightingPixels(thumbnail);
    // Only refine the rating of an already rejected low-detail shot.
    // Sparse lights in the dark are not themselves grounds for deletion.
    if (dimCandidate({ ...photo, ...result }, facts)) {
      const dark = pixels.every((v) => v < 32) && pixels.filter((v) => v >= 16).length < pixels.length * 0.001;
      facts.glareCheck = { dark, originalLighting: facts.scores.lighting };
      const rated = lightingResult(result, facts, dark, 2);
      if (dark) rated.score = Math.min(3.5, rated.score);
      return rated;
    }
    const topics = [result.category, ...(facts.extraTopics ?? [])];
    clipped = !existing && topics.includes('together') && clippedForeground(pixels);
    glare =
      facts.scores.lighting <= 6 &&
      (topics.includes('portraits') || facts.pose === 'not_posed') &&
      liftedShadows(pixels, existing, !topics.includes('portraits'));
  } catch (error) {
    console.warn('Lighting check', photo.id, error.code);
    return result;
  }
  facts.glareCheck = { glare, clipped, originalLighting: facts.scores.lighting };
  return lightingResult(result, facts, glare || clipped, existing ? 3 : 5);
}

// A lighting warning alone is not grounds for recommending deletion.
function lightingResult(result, facts, warning, limit = 5) {
  if (warning) {
    if (!facts.issues?.includes('exposure')) facts.issues = [...(facts.issues ?? []), 'exposure'];
    facts.scores.lighting = Math.min(limit, facts.scores.lighting);
  }
  return {
    ...result,
    score: warning ? Math.min(result.score, weightedScore(facts.scores)) : result.score,
    facts: JSON.stringify(facts),
  };
}
