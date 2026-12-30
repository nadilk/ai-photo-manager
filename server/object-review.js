import { confirmsRecord } from './video-origin.js';
import { valuableScreen } from './selection.js';
import { instrument } from './instruments.js';
import { pastGracePeriod, protectedRecord, readoutReason, shortRecord } from './readout-review.js';

// A readable equipment label can be both useful information and a temporary
// record. Keep ordinary paperwork and screenshots out of this comparison.
const identifier = /серийн\p{L}* номер|заводск\p{L}* номер|номер модел|штрих[ -]?код|\b(?:serial (?:number|no)|model number|barcode)\b/iu;
const marking = /шильд|маркировк|\b(?:nameplate|product label|specification plate)\b/iu;
const condition = /трещин|вмятин|поломк|неисправност|поврежд[её]н|сломан|разобран|следы износа|\b(?:cracked|dent(?:ed)?|broken|damaged|disassembled|wear and tear)\b/giu;
const scene = /человек|мужчин|женщин|девушк|реб[её]н|мальчи|девоч|семь[яеи]|подар|коллекци|музе[йяе]|выставк|экспонат|праздни|выступлен|\b(?:person|people|man|woman|child|boy|girl|family|gift|collection|museum|exhibit|exhibition|celebration|performance)\b/iu;
const protectedTopics = new Set(['portraits', 'together', 'animals', 'celebrations', 'concerts', 'travel', 'outdoors', 'food']);
const screenshot = /скриншот|\bscreenshot\b/iu;
const context = /пейзаж|закат|на фоне гор|в движении|на трассе|едет по|за рул[её]м|интерьер комнаты|видеозвон|видеосвяз|квитанци|договор|диплом|\b(?:landscape|sunset|driving|in motion|on the road|video call|receipt|contract|diploma)\b/iu;

const task = /замер|измерени|ремонт|царапин|дефект|упаковк|ценник|этикетк|индикатор|неполадк|ошибк|предупреждени|диагностик|\b(?:measurements?|repair|scratches?|defect|packaging|price tag|label|indicator|warning|error|diagnostic)\b/giu;
const cue = new RegExp(
  '(?<identifier>' + identifier.source + ')|(?<marking>' + marking.source +
  ')|(?<condition>' + condition.source + ')|(?<task>' + task.source + ')',
  'giu',
);
// An absence can qualify the whole list ("no barcode or dent", "трещин
// и вмятин нет"). A different predicate starts a new piece of evidence.
const absence = /нет|отсутству\p{L}*|не (?:вид\p{L}*|чита\p{L}*|обнаруж\p{L}*)|missing|absent|unreadable|not (?:visible|readable|present)/u;
const qualifier = /видим\p{L}*|заметн\p{L}*|явн\p{L}*|никак\p{L}*|a|any|visible|obvious|visibly/u;
const absentBefore = new RegExp(
  '(?:^|[^\\p{L}])(?:не|(?:без|не|ни|no|not|without|neither|' + absence.source +
  ')\\s+(?:(?:' + qualifier.source + ')\\s+){0,2})$', 'iu');
const absentAfter = new RegExp('^\\p{L}*\\s+(?:is |are )?(?:' + absence.source + ')(?!\\p{L})', 'iu');
const linked = /^\p{L}*(?:\s+(?:и|или|and)|,?\s+(?:ни|or|nor)(?:\s+(?:a|an|any))?)\s+$/iu;
const comma = /^\p{L}*,\s*$/u;
const asserted = /(?:^|[^\p{L}])(?:есть|видн[аоы]?|заметн[аоы]?|имеется|имеются|has|shows|with)\s+(?:(?:a|an)\s+)?$/iu;

function evidence(label) {
  const found = new Set();
  const matches = [...label.matchAll(cue)];
  const endOf = match => match.index + match[0].length;
  // A bare comma may start another clause. Include comma-separated
  // items only when a conjunction closes the list.
  const joinsNext = [];
  for (let j = matches.length - 2; j >= 0; j--) {
    const gap = label.slice(endOf(matches[j]), matches[j + 1].index);
    joinsNext[j] = linked.test(gap) || (comma.test(gap) && joinsNext[j + 1]);
  }
  for (let i = 0; i < matches.length;) {
    const start = i++;
    while (joinsNext[i - 1]) i++;
    const end = endOf(matches[i - 1]);
    const before = label.slice(0, matches[start].index);
    if (absentBefore.test(before)) continue;
    // An explicit predicate ("there is a dent") survives a negative
    // predicate attached to the last item of the same list.
    const until = !absentAfter.test(label.slice(end)) ? i : asserted.test(before) ? i - 1 : start;
    for (let j = start; j < until; j++) {
      const { identifier, marking, condition } = matches[j].groups;
      if (identifier) found.add('identifier');
      found.add(identifier || marking ? 'marking' : condition ? 'condition' : 'task');
    }
  }
  return found;
}

// A record deserves a stronger standard than an incidental marking. Require
// a physical tag, an asserted identifier and a matching equipment topic.
const physicalTag = /наклейк|этикетк|шильд|табличк|\b(?:sticker|label|nameplate|plate|tag)\b/iu;
const attached = /на (?:\p{L}+ ){0,2}(?:корпусе|устройстве|приборе|оборудовании|панели|крышке)|\bon (?:the |an? )?(?:\w+ ){0,2}(?:device|equipment|housing|casing|panel|appliance|machine)\b/iu;

function equipmentRecord(p, facts, nowMs) {
  if (p.manual_category || !pastGracePeriod(p, nowMs) || facts.event || facts.pose !== 'not_posed' ||
      !facts.observedTopics?.includes('tech') || facts.observedTopics.includes('screens') ||
      facts.topicChecks?.productDetail === 'memory' || !physicalTag.test(p.label) ||
      !attached.test(p.label) || !evidence(p.label).has('identifier') || protectedRecord(p, facts))
    return false;
  return shortRecord(p, facts);
}

// A set of instructions can describe a single action and still be useful
// every time the task recurs. This veto also applies to cached observations.
const guidance = /(?:^|[^\p{L}])(?:правил(?:а|ам|ами|ах)?|памятк\p{L}*|руководств\p{L}*|справочник\p{L}*|пособи\p{L}*|рекомендации по|пошагов\p{L}*)(?!\p{L})|\b(?:rules|guidelines?|handbooks?|tutorials?|manuals?|how[- ]to|step[- ]by[- ]step|reference guides?)\b/iu;

// Date is used only at recommendation time. A recent record can be assessed
// during import and remain outside Review until the grace period has elapsed.
const lastingEvidence = /медицин|лаборатор|результат\p{L}* анализ|диагноз|истори\p{L}* болезни|рецепт|страхов|удостоверени|свидетельств|сертификат|выписк|лицензи|\b(?:health|clinical|laboratory|diagnosis|prescription|insurance|identity|certificate|licen[cs]e|statement)\b/iu;

// "Memory" is also the default when intent is unclear. Resolve that conflict
// from the independent content observations without changing the privacy vote,
// technical rating, or the raw purpose needed by the video origin queue.
export function informationConflict(p, facts) {
  const selection = facts.selection;
  const purpose = selection?.purpose;
  if (purpose !== 'memory' || selection.observedPurpose !== 'memory' ||
      (selection.initialPurpose && selection.initialPurpose !== 'memory') ||
      (p.visible ?? p.manual_private ?? p.private) !== 0 ||
      p.truncated || p.hasFace || p.manual_category || facts.pose !== 'not_posed' ||
      facts.event || protectedScene(p, facts) || creation.test(p.label) ||
      facts.topicChecks?.productDetail === 'memory' || !shortRecord(p, facts)) return false;
  if (facts.observedTopics?.[0] !== p.category) return false;
  if (p.category === 'documents') return facts.observedTopics.length === 1;
  return p.kind === 'video' && ['tech', 'screens'].includes(p.category);
}

export function capturePurpose(p, facts) {
  if (facts.informationCheck === true && informationConflict(p, facts) &&
      (p.category === 'documents' || confirmsRecord(p.origin, p.duration))) return 'record';
  return facts.selection?.purpose;
}

function recordSubject(p, facts) {
  if (capturePurpose(p, facts) !== 'record') return false;
  const { purpose, observedPurpose } = facts.selection;
  // Keep the stronger corroboration requirement for an inspection that
  // became a record, e.g. a personal measurement or a screen in a video.
  if (purpose === 'record' && observedPurpose !== 'record' &&
      !(observedPurpose === 'inspection' && p.category === 'documents' &&
        facts.observedTopics?.[0] === 'documents')) return false;
  if (['chat', 'code', 'page'].includes(facts.screenContent) ||
      facts.pose !== 'not_posed' || facts.topicChecks?.productDetail === 'memory' ||
      !shortRecord(p, facts) || protectedScene(p, facts)) return false;
  const label = [p.label, facts.observedLabel, facts.event].filter(Boolean).join(' ');
  const screen = p.category === 'screens' && facts.observedTopics?.[0] === 'screens';
  return (screen || !screenshot.test(label)) && !valuableScreen.test(label) &&
    !guidance.test(label) && !lastingEvidence.test(label) &&
    !creation.test(label) && !context.test(label) && !scene.test(label) &&
    !protectedRecord({ label }, facts, screen);
}

export function needsRecordValue(p) {
  if (!Number.isSafeInteger(p.taken_ms) || p.taken_ms < Date.UTC(2000, 0, 1) ||
      !p.digest || p.analysis_state !== 'ready' || !p.label || !p.facts || p.truncated ||
      (p.visible ?? p.manual_private ?? p.private) !== 0 || p.hasFace || p.duplicate_of ||
      p.decision || p.favourite || p.manual_category || p.suggested ||
      p.personal === 'keep' || p.personal === 'review' || p.learned_review != null ||
      !['tech', 'screens', 'documents'].includes(p.category)) return false;
  return recordSubject(p, JSON.parse(p.facts));
}

// Similarity is useful for grouping, but cannot establish why another shot
// was taken. Only use signals from the file under review.
export function objectReview(photos, nowMs = Date.now()) {
  const reasons = new Map();
  for (const p of photos) {
    if (p.visible !== 0 || p.analysis_state !== 'ready' || p.truncated || p.duplicate_of ||
        p.hasFace || !p.label || !p.facts || p.suggested ||
        (p.kind === 'video' && !(p.duration > 0 && p.duration <= 30))) continue;
    const topic = p.manual_category ?? p.category;
    if (!['tech', 'everyday', 'screens', 'documents'].includes(topic)) continue;
    const facts = JSON.parse(p.facts);
    if (context.test(p.label) || creation.test(p.label) ||
        (screenshot.test(p.label) && topic !== 'screens')) continue;
    const measurement = readoutReason(p, facts, nowMs);
    // Distinguish an initial guess about the setting from a verified
    // reading on the main subject. Final topics always retain their veto.
    let incidental;
    if (measurement && topic === 'screens' && p.topics?.includes('tech') &&
        (facts.topicChecks?.workout === 'readout' || instrument.test(p.label))) incidental = 'outdoors';
    if (measurement && topic === 'tech' && facts.topicChecks?.scale === 'readout')
      incidental = 'food';
    if (protectedScene(p, facts, incidental)) continue;
    if (measurement) {
      reasons.set(p.id, measurement);
      continue;
    }
    if (topic !== 'screens' && facts.selection?.purpose === 'record' && equipmentRecord(p, facts, nowMs)) {
      reasons.set(p.id, 'marking');
      continue;
    }
    if (p.recordValue === 'transient' && !p.manual_category &&
        ['tech', 'screens', 'documents'].includes(topic) && pastGracePeriod(p, nowMs) &&
        recordSubject(p, facts)) {
      reasons.set(p.id, 'transient');
      continue;
    }
    if (topic === 'screens' || topic === 'documents' || facts.selection?.purpose !== 'memory' ||
        (facts.pose && facts.pose !== 'not_posed')) continue;
    // A secondary identifier must not bypass readout retention or a visual
    // check that found no dominant label. An independent defect still counts.
    const cues = evidence(p.label);
    if (facts.topicChecks?.productDetail !== 'memory' && cues.has('marking') && !protectedRecord(p, facts))
      reasons.set(p.id, 'marking');
    else if (cues.has('condition')) reasons.set(p.id, 'condition');
  }
  return reasons;
}

function protectedScene(p, facts, incidental) {
  return ['keepsake', 'activity'].includes(facts.detailCheck) ||
    facts.observedTopics?.some(t => protectedTopics.has(t) && t !== incidental) ||
    facts.extraTopics?.some(t => protectedTopics.has(t)) ||
    (Array.isArray(p.topics) && p.topics.some(t => protectedTopics.has(t))) || scene.test(p.label);
}

// A confidently identified activity or keepsake contradicts a generic
// inspection. A product pictured in the scene is not itself a defect.
const creation = /(?:^|[^а-яё])(?:картин[аыеуой]|рисунок|рисунк|холст|скульптур|открытк|поделк|букет|подарок|ручная работа|произведени[ея] искусства)|\b(?:painting|artwork|drawing|canvas|sculpture|handmade|craft|bouquet|gift)\b/iu;

export function conflictsWithInspection(p, facts) {
  if (facts.faceCrop === 'inspection' || facts.topicChecks?.productDetail === 'detail' ||
      facts.topicChecks?.scale === 'readout') return false;
  const label = p.label ?? '';
  if (evidence(label).size) return false;
  if (['keepsake', 'activity'].includes(facts.detailCheck) ||
      facts.topicChecks?.painting === 'painting' || creation.test(label)) return true;
  // Prefer the resolved topic over speculative tags from the initial caption.
  // A strong subject with no independent warning is poor evidence of a test shot.
  return (facts.pose === 'clear' || !!facts.event ||
      ['travel', 'animals', 'together', 'concerts', 'celebrations', 'food', 'outdoors'].includes(p.category)) &&
    facts.scores?.composition >= 6 && facts.scores.moment >= 6 &&
    !facts.issues?.some(issue => issue !== 'framing');
}
