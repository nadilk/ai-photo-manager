import {
  ambiguousTopics,
  animalBesideProp,
  animalProductOnly,
  heldSubject,
  mentionsOnePerson,
  mentionsPeople,
  needsSceneryCheck,
  parkedVehicleCandidate,
  topicsFor,
  wildlifeCandidate,
} from './topics.js';
import {
  needsBacklightCheck,
  needsGlareCheck,
  motionReviewFor,
  reviewScreenPortrait,
} from './photo-quality.js';
import { applySelection, needsScreenCheck } from './selection.js';
import { needsDarkCheck, needsLensCheck, needsMomentCheck } from './video-quality.js';
import { needsEyeCheck, faceBoxes } from './group-eyes.js';
import { needsWorkoutCheck, weighingScale } from './instruments.js';
import { adjustPortrait } from './portrait-quality.js';

// These checks concern the medium. Stop checking the people depicted
// inside a confirmed graphic, article or painting.
const mediaLabels = {
  editor: 'Снимок экрана с редактором фотографии',
  article: 'Публикация с фотографией',
  painting: 'Портрет в раме',
};

// Use face geometry only. A solo portrait needs a sustained, central
// close-up. Group evidence requires simultaneous foreground faces.
export async function videoGroup(images, detect, signal, target = 'together') {
  let matches = 0;
  for (const image of images) {
    signal.throwIfAborted();
    const faces = await detect(Buffer.from(image, 'base64'));
    const [a, b] = faces.toSorted((a, b) => b.w * b.h - a.w * a.h);
    if (target === 'soloPortrait') {
      if (
        a &&
        a.w * a.h >= 0.12 &&
        Math.abs(a.x - 0.5) <= 0.22 &&
        Math.abs(a.y - 0.5) <= 0.25 &&
        (!b || b.w * b.h < 0.03)
      )
        matches++;
      if (matches >= Math.max(2, Math.ceil(images.length * 0.6))) return 'closeUp';
      continue;
    }
    if (!b) continue;
    const first = a.w * a.h,
      second = b.w * b.h;
    // When a group is already established, one clear joint close-up
    // is sufficient for a portrait, even in a clip that pans away.
    if (target === 'portraits') {
      if (
        first + second >= 0.1 &&
        second >= Math.max(0.04, first * 0.5) &&
        Math.abs(a.y - b.y) <= 0.18 &&
        Math.abs(a.x - b.x) >= 0.15
      )
        return 'closePair';
      continue;
    }
    if (first >= 0.03 && second >= Math.max(0.015, first * 0.2)) matches++;
    if (matches === 2) return 'group';
  }
  return 'unconfirmed';
}

// A visor can obscure the face detector. Ask about the subject only when the
// caption describes someone wearing the equipment, not the item on its own.
const wornEquipment =
  /(?:^|\s)в (?:[а-яё-]+ ){0,2}(?:шлеме|каске|маске|забрале|респираторе|очках)(?![а-яё])|\b(?:helmet|mask|visor|respirator|goggles)\b/iu;
const athlete =
  /(?:^|\s)(?:спортсмен|хоккеист|футболист|лыжник|сноубордист|велосипедист|вратарь|гонщик|бокс[её]р)(?:ка)?(?![а-яё])|\b(?:athlete|skier|snowboarder|cyclist|goalkeeper|racer|boxer)\b/iu;

// A back view and a pose looking over a shoulder can have the same caption.
// Check a visible, prominent face before asking for a second opinion.
export function standingFace([face, second]) {
  return Boolean(face && !second && face.w * face.h >= 0.01 && Math.abs(face.x - 0.5) <= 0.3);
}

const paving =
  /брусчатк|мостов(?:ая|ой|ую)|асфальт|(?:тротуарн|каменн)[а-яё]+ (?:плит|доро|троп)|(?:мощ[её]н|вымощен)[а-яё]* (?:площад|доро|улиц)|дорожн[а-яё]+ покрыти|\b(?:pavement|cobblestones|asphalt|stone tiles)\b/iu;

// Always start with the model's own tags. Re-running the rules on already
// filtered tags would lose evidence and could make a past rejection permanent.
function observation(row, facts, checkMedium = true) {
  const [primary, ...extras] = facts.observedTopics ?? [row.category, ...(facts.extraTopics ?? [])];
  const pose = row.kind === 'video' ? 'not_posed' : facts.pose;
  const topics = topicsFor(primary, row.label, extras, pose, facts.topicChecks);
  if (
    facts.topicChecks?.textCard === 'card' ||
    facts.topicChecks?.mobile === 'mobile' ||
    Object.keys(mediaLabels).some((key) => facts.topicChecks?.[key] === key)
  )
    return { primary, extras, pose, topics, pending: [] };
  const isPublic = (row.manual_private ?? row.private) === 0;
  // A generic screenshot caption conflicts with every original tag. Resolve
  // the medium first: the corrected caption can change which checks apply.
  if (checkMedium && isPublic && row.kind === 'photo' && topics[0] === 'screens' &&
      ![primary, ...extras].includes('screens') && !facts.topicChecks?.medium &&
      !facts.topicChecks?.desktop && /^(?:a )?screenshot|^(?:скриншот|снимок экрана)/iu.test(row.label))
    return { primary, extras, pose, topics, pending: ['medium'] };
  const posedEvent =
    row.kind === 'photo' &&
    Boolean(pose && pose !== 'not_posed') &&
    [primary, ...extras].includes('celebrations');
  const pending = ambiguousTopics(topics, row.label, facts.topicChecks, isPublic, posedEvent);
  if (
    isPublic &&
    primary === 'animals' &&
    !facts.topicChecks?.animals &&
    animalBesideProp(row.label)
  )
    pending.push('animals');
  // Shared graphics can contain a convincing posed group. Size only
  // shortlists candidates. Require visible layout or phone controls.
  if (isPublic && row.kind === 'photo' && !facts.topicChecks?.mobile &&
      !['screens', 'documents'].includes(topics[0]) &&
      /\b(?:toy|packaging|printed|inscription)\b|игруш|упаковк|с изображением|с надписью/iu.test(row.label) &&
      row.width > 0 && row.width <= 1080 && row.height >= row.width * 1.7)
    pending.unshift('mobile');
  if (
    isPublic &&
    row.kind === 'photo' &&
    !facts.topicChecks?.textCard &&
    !['screens', 'documents'].includes(topics[0])
  ) {
    // A physical card may just be underneath the actual subject.
    const greeting =
      /^(?:a )?(?:greeting card|birthday card|invitation)|^(?:поздравительная открытка|открытка с (?:надписью|поздравлени)|поздравление с |с (?:рождением |дн[её]м |новым годом|праздником))| на фоне текста(?![а-яё])/iu.test(
        row.label,
      );
    const group = topics.includes('together') && row.width > 0 && row.width <= 1080;
    const tall = group && row.height >= row.width * 1.7 && pose === 'not_posed';
    const small = group && row.height > 0 && row.height <= 1080;
    const card = /^(?:(?:[а-яё-]+ ){0,2}открытка(?![а-яё])|приглашение на |поздравлени[ея] с )/iu.test(row.label);
    const smallAnimal = topics[0] === 'animals' && row.width > 0 && row.height > 0 &&
      Math.max(row.width, row.height) <= 1080 && facts.issues?.includes('blur');
    if (smallAnimal) pending.unshift('animalCaption');
    else if (
      greeting || card || /құтты болсын|мерекесімен|туған күнің/iu.test(row.label) ||
      (small && pose === 'clear') ||
      ((small || tall) && facts.scores?.moment <= 6)
    )
      pending.unshift('textCard');
    if (((tall && !pending.includes('textCard')) || (card && row.height >= row.width * 1.7)) &&
        !facts.topicChecks?.mobile && !pending.includes('mobile'))
      pending.unshift('mobile');
    // A full-screen editor hides the system status bar.
    if (
      tall &&
      topics.includes('portraits') &&
      !facts.topicChecks?.editor &&
      (!facts.topicChecks?.mobile || facts.topicChecks.mobile === 'other')
    )
      pending.push('editor');
  }
  if (
    isPublic &&
    row.kind === 'photo' &&
    topics.includes('portraits') &&
    !topics.includes('together')
  ) {
    if (
      extras.includes('documents') &&
      !facts.topicChecks?.article &&
      row.width > 0 &&
      row.width <= 1080 &&
      row.height <= 1600
    )
      pending.unshift('article');
    if (
      topics.includes('travel') &&
      !facts.topicChecks?.painting &&
      /^(?:a )?portrait |^портрет /iu.test(row.label) &&
      ((row.width > 0 && Math.max(row.width, row.height) <= 1600) ||
        /\b(?:halo|historical|frame|canvas|painting|museum)\b|нимб|историческ|в раме|полотно|живопис|в музее/iu.test(row.label))
    )
      pending.unshift('painting');
    if (
      topics[0] === 'portraits' &&
      pose === 'clear' &&
      !facts.topicChecks?.inverted &&
      !facts.portrait &&
      facts.issues?.includes('framing') &&
      facts.scores?.composition <= 5
    )
      pending.push('inverted');
  }
  if (
    isPublic &&
    row.kind === 'photo' &&
    topics[0] === 'tech' &&
    !facts.topicChecks?.productDetail &&
    pose === 'not_posed' &&
    facts.issues?.includes('framing') &&
    facts.scores?.composition <= 5 &&
    (!facts.selection || facts.selection.purpose === 'memory') &&
    /\b(?:logo|markings?|label|sticker|fastener)\b|логотип|маркировк|этикетк|наклейк|фурнитур|креплени/iu.test(row.label)
  )
    pending.push('productDetail');
  if (
    isPublic &&
    row.kind === 'photo' &&
    topics.length === 1 &&
    topics[0] === 'tech' &&
    !facts.topicChecks?.equipmentPortrait &&
    (wornEquipment.test(row.label) || (pose === 'clear' && athlete.test(row.label))) &&
    !/\b(?:toy|cartoon|drawing|mannequin)\b|игруш|мультяш|рисунк|изображени|манекен/iu.test(row.label)
  )
    pending.push('equipmentPortrait');
  if (
    isPublic &&
    row.kind === 'photo' &&
    primary === 'everyday' &&
    topics[0] === 'everyday' &&
    pose === 'not_posed' &&
    !facts.topicChecks?.standingPortrait &&
    facts.scores?.composition >= 6 &&
    !facts.issues?.length &&
    mentionsOnePerson(row.label) &&
    /\b(?:stands?|standing|posing)\b|(?:^|\s)(?:стоит|позирует)(?![а-яё])/iu.test(row.label)
  )
    pending.push('standingPortrait');
  if (
    isPublic &&
    row.kind === 'photo' &&
    !facts.topicChecks?.parkedVehicle &&
    topics.every((topic) => ['travel', 'outdoors', 'everyday'].includes(topic)) &&
    parkedVehicleCandidate(row.label)
  )
    pending.push('parkedVehicle');
  // A TV can be behind the sitter, while the faces of a film or an avatar
  // are inside the screen. A portrait tag alone doesn't distinguish these.
  if (
    isPublic &&
    row.kind === 'photo' &&
    topics[0] === 'screens' &&
    !facts.topicChecks?.screenPortrait &&
    ((facts.topicChecks?.medium?.scene !== 'screen' && [primary, ...extras].includes('portraits')) ||
      /\b(?:looking at|in front of) (?:a |the )?(?:screen|monitor|tv)\b|смотрит на экран|у экрана|(?:перед|на фоне) (?:экран|монитор|телевизор)/iu.test(row.label))
  )
    pending.push('screenPortrait');
  // A phone browser may display a useful document. Preserve both the content
  // and the medium. Dimensions only bound the cost of the status-bar check.
  if (
    isPublic &&
    row.kind === 'photo' &&
    primary === 'documents' &&
    topics[0] === 'documents' &&
    row.width > 0 &&
    row.width <= 1600 &&
    row.height >= row.width * 1.7 &&
    !facts.topicChecks?.mobile
  )
    pending.push('mobile');
  if (
    isPublic &&
    row.kind === 'video' &&
    topics[0] === 'screens' &&
    extras.includes('food') &&
    !facts.topicChecks?.meal
  )
    pending.push('meal');
  if (
    isPublic &&
    row.kind === 'photo' &&
    ['outdoors', 'travel'].includes(topics[0]) &&
    !facts.topicChecks?.surface &&
    pose === 'not_posed' &&
    facts.issues?.includes('framing') &&
    (facts.scores?.composition <= 4 ||
      (facts.scores?.composition === 5 && paving.test(row.label))) &&
    !topics.includes('portraits') &&
    !topics.includes('together') &&
    (!facts.selection || facts.selection.purpose === 'memory') &&
    !facts.issues.includes('truncated')
  )
    pending.push('surface');
  if (
    isPublic &&
    !facts.topicChecks?.wildlife &&
    (pending.includes('animals') || facts.topicChecks?.animals === 'none') &&
    wildlifeCandidate(primary, row.label)
  )
    pending.push('wildlife');
  if (isPublic && needsSceneryCheck(primary, extras, topics, row.label, facts.topicChecks))
    pending.push('scenery');
  // A playground can be a paved yard or sit under a canopy of trees.
  if (
    isPublic &&
    row.kind === 'video' &&
    topics[0] === 'everyday' &&
    !facts.topicChecks?.park &&
    /\b(?:playground|bench)\b|(?:детской|игровой) площадке|на скамейке|на лавочке/iu.test(row.label)
  )
    pending.push('park');
  if (
    isPublic &&
    row.kind === 'photo' &&
    row.width > row.height &&
    pose === 'not_posed' &&
    primary === 'everyday' &&
    !extras.length &&
    topics[0] === 'everyday' &&
    !facts.topicChecks?.desktop
  )
    pending.push('desktop');
  if (
    row.kind === 'photo' &&
    isPublic &&
    ['screens', 'tech'].includes(primary) &&
    !facts.topicChecks?.workout &&
    needsWorkoutCheck(row.label)
  )
    pending.push('workout');
  if (
    isPublic &&
    row.kind === 'photo' &&
    ['food', 'tech', 'everyday', 'screens'].includes(primary) &&
    !facts.topicChecks?.scale &&
    weighingScale(row.label)
  )
    pending.push('scale');
  if (
    row.kind === 'photo' &&
    isPublic &&
    !facts.topicChecks?.together &&
    (topics.includes('together')
      ? mentionsOnePerson(row.label)
      : posedEvent &&
        topics.includes('celebrations') &&
        topics.includes('portraits') &&
        !mentionsPeople(row.label))
  )
    pending.push('together');
  if (
    row.kind === 'photo' &&
    isPublic &&
    topics[0] === 'together' &&
    !topics.includes('portraits') &&
    !facts.topicChecks?.groupPose &&
    /\b(?:sitting|standing)\b|(?:^|\s)(?:сидят|стоят)(?![а-яё])/iu.test(row.label)
  )
    pending.push('groupPose');
  if (
    row.kind === 'video' &&
    isPublic &&
    topics.includes('portraits') &&
    !topics.includes('together') &&
    facts.topicChecks?.soloPortrait !== 'closeUp' &&
    !facts.topicChecks?.together
  )
    pending.push('together');
  if (
    row.kind === 'video' &&
    isPublic &&
    topics.includes('together') &&
    !topics.includes('portraits') &&
    !facts.topicChecks?.portraits
  )
    pending.push('portraits');
  if (
    isPublic &&
    row.kind === 'video' &&
    topics.length === 1 &&
    topics[0] === 'everyday' &&
    primary === 'everyday' &&
    !facts.topicChecks?.soloPortrait &&
    mentionsOnePerson(row.label)
  )
    pending.push('soloPortrait');
  return {
    primary,
    extras,
    pose,
    topics,
    pending,
  };
}

// Keep topics supplied by face detection and sequence grouping across
// both immediate changes and deferred visual checks.
function withDynamicTopics(row, previous, topics) {
  const dynamic = (JSON.parse(row.topics ?? 'null') ?? []).filter(
    (topic) => !previous.includes(topic) && !topics.includes(topic),
  );
  return JSON.stringify([...topics, ...dynamic]);
}

export function refreshTopics(db) {
  const boxes = faceBoxes(db);
  const rows =
    db.prepare(`SELECT id, kind, width, height, focus, truncated, category, label, facts, topics, private, manual_private, suggested FROM photos
    WHERE analysis_state='ready' AND label IS NOT NULL AND category IS NOT NULL AND facts IS NOT NULL`);
  const queue = db.prepare(`UPDATE photos SET analysis_state='retry',
    facts=json_set(facts,'$.pendingTopics',1) WHERE id=?`);
  const save = db.prepare('UPDATE photos SET category=?,topics=?,facts=? WHERE id=?');
  for (const row of rows.all()) {
    const facts = JSON.parse(row.facts);
    const { primary, extras, topics, pending } = observation(row, facts);
    const previous = [row.category, ...(facts.extraTopics ?? [])];
    if (JSON.stringify(previous) !== JSON.stringify(topics)) {
      facts.observedTopics = [primary, ...extras];
      facts.extraTopics = topics.slice(1);
      save.run(topics[0], withDynamicTopics(row, previous, topics), JSON.stringify(facts), row.id);
    }
    const updated = { ...row, category: topics[0] };
    if (
      pending.length ||
      needsGlareCheck(updated, facts) ||
      motionReviewFor(updated, facts) ||
      needsBacklightCheck(updated, facts) ||
      needsScreenCheck(updated, facts) ||
      needsDarkCheck(updated, facts) ||
      needsMomentCheck(updated, facts) ||
      needsLensCheck(updated, facts) ||
      needsEyeCheck(updated, facts, boxes)
    )
      queue.run(row.id);
  }
}

export async function refineTopics(row, check) {
  const facts = JSON.parse(row.facts);
  const plan = observation(row, facts);
  const { primary, extras, pose } = plan;
  let pending = plan.pending;
  if (!pending.length && !facts.pendingTopics) return row;
  facts.topicChecks ??= {};
  if (pending[0] === 'medium') {
    const medium = await check('medium');
    if (medium) facts.topicChecks.medium = medium;
    if (medium?.scene === 'physical') {
      facts.observedLabel ??= row.label;
      row = { ...row, label: medium.caption };
    }
    // Uncertain or unavailable evidence must not suppress a foreground
    // portrait check. Do not repeat the failed request within this pass.
    pending = observation(row, facts, false).pending;
  }
  for (const topic of new Set(pending)) {
    // Keep a positive species check. Only resolve a disagreement between
    // the primary subject and the narrower classifier (new or cached).
    if (topic === 'wildlife' && facts.topicChecks.animals !== 'none') continue;
    if (topic === 'groupPose' && facts.topicChecks.together === 'solo') continue;
    const held = topic === 'wildlife' && heldSubject.test(row.label);
    const posedGroup = topic === 'together' && row.kind === 'photo' && !mentionsOnePerson(row.label);
    const answer = await check(held ? 'heldAnimal' : posedGroup ? 'eventGroup' : topic);
    // An optional failure supplies neither positive nor negative evidence.
    if (answer === undefined) continue;
    if (topic === 'animalCaption') {
      facts.topicChecks.textCard = answer;
      if (answer === 'card') break;
      continue;
    }
    facts.topicChecks[topic] = answer;
    if (Object.hasOwn(mediaLabels, topic) && answer === topic) break;
    if ((topic === 'textCard' && answer === 'card') || (topic === 'mobile' && answer === 'mobile'))
      break;
    if (topic === 'wildlife') {
      facts.topicChecks.previousAnimalCheck = facts.topicChecks.animals;
      facts.topicChecks.animals = answer === 'wildlife' ? 'other_animal' : 'none';
    }
    if (
      topic === 'animals' &&
      answer !== 'none' &&
      (row.manual_private ?? row.private) === 0 &&
      animalProductOnly(row.label)
    ) {
      // With no animal mentioned independently of its supplies, require
      // agreement across two visual questions before tagging the photo.
      const product = await check('animalProduct');
      if (product === undefined) {
        delete facts.topicChecks.animals;
        continue;
      }
      const family = ['cat', 'dog'].includes(answer) ? answer : 'other_animal';
      facts.topicChecks.animalProduct = { answer, product };
      if (family !== product) facts.topicChecks.animals = 'none';
    }
  }
  delete facts.pendingTopics;
  facts.observedTopics = [primary, ...extras];
  let label = row.label;
  const english = facts.language === 'en';
  if (facts.topicChecks.medium?.scene === 'physical') {
    facts.observedLabel ??= label;
    label = facts.topicChecks.medium.caption;
  }
  const [category, ...other] = topicsFor(primary, label, extras, pose, facts.topicChecks);
  facts.extraTopics = other;
  if (facts.topicChecks.food === 'cleaning') {
    facts.observedLabel ??= label;
    label = english ? 'Cleaning product or dish soap' : 'Средство для уборки или мытья посуды';
  }
  const result = { ...row, label, category };
  const medium = Object.keys(mediaLabels).find((key) => facts.topicChecks[key] === key);
  if (medium) {
    facts.observedLabel ??= label;
    result.label = english
      ? { editor: 'Photo editor screenshot', article: 'Article with a photo', painting: 'Framed portrait' }[medium]
      : mediaLabels[medium];
  } else if (facts.topicChecks.mobile === 'mobile' && primary !== 'documents') {
    facts.observedLabel ??= label;
    result.label = english ? 'Phone screenshot' : 'Снимок экрана телефона';
  } else if (facts.topicChecks.textCard === 'card') {
    facts.observedLabel ??= label;
    result.label = english ? 'Illustration with text' : 'Иллюстрация с текстом';
  }
  reviewScreenPortrait(result, facts);
  // A printed or overlaid animal face must not keep a motion exemption
  // granted before the medium was known. Replay only that exemption.
  const previous = facts.petMotionCheck?.previous;
  if (category === 'screens' && previous && !facts.portrait && facts.selection?.purpose === 'memory') {
    facts.scores = previous.originalScores;
    result.score = previous.originalScore;
    result.suggested = previous.originalSuggested;
    Object.assign(facts.selection.original, { score: result.score, suggested: result.suggested });
    delete facts.petMotionCheck.previous;
    return adjustPortrait({ ...result, facts: JSON.stringify(facts) }, facts.issues, 'model');
  }
  result.facts = JSON.stringify(facts);
  if (facts.topicChecks.inverted === 'inverted' && !facts.portrait && category === 'portraits')
    return adjustPortrait(result, [], 'inverted');
  // A fresh analysis runs selection after this pass. Replay the same
  // policy on cached observations without replacing a stronger penalty.
  const selection = facts.selection;
  if (
    (facts.topicChecks.surface === 'fragment' || facts.topicChecks.productDetail === 'detail') &&
    selection?.purpose === 'memory' &&
    selection.original &&
    !row.truncated
  ) {
    const revised = applySelection(result, selection, selection.model, selection.verification);
    result.score = Math.min(result.score, revised.score);
    result.suggested = revised.suggested;
    result.facts = revised.facts;
  }
  return result;
}

// Keep privacy and manual decisions intact. Invalidate a prompt
// match only when its input changed. Reject stale GPU responses.
export function commitTopicReview(db, before, result) {
  const after = JSON.parse(result.facts);
  const prior = JSON.parse(before.facts);
  const topics = [result.category, ...after.extraTopics];
  const previous = [before.category, ...(prior.extraTopics ?? [])];
  const newReading = ['workout', 'scale'].some(
    (key) => after.topicChecks?.[key] === 'readout' && !prior.topicChecks?.[key],
  );
  return db
    .prepare(
      `UPDATE photos SET analysis_state='ready',analysis_error=NULL,
    personal=CASE WHEN label=? AND NOT (personal='default' AND ?) THEN personal END,
    label=?,category=?,topics=?,facts=?,score=?,suggested=?
    WHERE id=? AND modified=? AND size=? AND facts=?
    AND analysis_state='retry' AND present AND available`,
    )
    .run(
      result.label,
      Number(newReading),
      result.label,
      result.category,
      withDynamicTopics(before, previous, topics),
      result.facts,
      result.score,
      result.suggested,
      before.id,
      before.modified,
      before.size,
      before.facts,
    ).changes;
}
