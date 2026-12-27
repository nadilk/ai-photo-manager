import { instrument } from './instruments.js';
import { readoutReason } from './readout-review.js';

// A readable equipment label can be both useful information and a temporary
// record. Keep ordinary paperwork and screenshots out of this comparison.
const marking = /серийн\p{L}* номер|заводск\p{L}* номер|номер модел|шильд|маркировк|штрих[ -]?код|\b(?:serial (?:number|no)|model number|nameplate|barcode|product label|specification plate)\b/iu;
const condition = /трещин|вмятин|поломк|неисправност|поврежд[её]н|сломан|разобран|следы износа|\b(?:cracked|dent(?:ed)?|broken|damaged|disassembled|wear and tear)\b/iu;
const scene = /человек|мужчин|женщин|девушк|реб[её]н|мальчи|девоч|семь[яеи]|подар|коллекци|музе[йяе]|выставк|экспонат|праздни|выступлен|\b(?:person|people|man|woman|child|boy|girl|family|gift|collection|museum|exhibit|exhibition|celebration|performance)\b/iu;
const protectedTopics = new Set(['portraits', 'together', 'animals', 'celebrations', 'concerts', 'travel', 'outdoors', 'food']);
const context = /пейзаж|закат|на фоне гор|в движении|на трассе|едет по|за рул[её]м|интерьер комнаты|видеозвон|видеосвяз|скриншот|квитанци|договор|диплом|\b(?:landscape|sunset|driving|in motion|on the road|video call|screenshot|receipt|contract|diploma)\b/iu;

// Similarity is useful for grouping, but cannot establish why another shot
// was taken. Only use signals from the file under review.
export function objectReview(photos, nowMs = Date.now()) {
  const reasons = new Map();
  for (const p of photos) {
    if (p.visible !== 0 || p.analysis_state !== 'ready' || p.truncated || p.duplicate_of ||
        p.hasFace || !p.label || !p.facts || p.suggested ||
        (p.kind === 'video' && !(p.duration > 0 && p.duration <= 30))) continue;
    const topic = p.manual_category ?? p.category;
    if (!['tech', 'everyday', 'screens'].includes(topic)) continue;
    const facts = JSON.parse(p.facts);
    if (context.test(p.label) || creation.test(p.label)) continue;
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
    if (topic === 'screens' || facts.selection?.purpose !== 'memory' ||
        (facts.pose && facts.pose !== 'not_posed')) continue;
    if (marking.test(p.label)) reasons.set(p.id, 'marking');
    else if (condition.test(p.label)) reasons.set(p.id, 'condition');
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
const task = /замер|измерени|ремонт|царапин|дефект|упаковк|ценник|этикетк|индикатор|неполадк|ошибк|предупреждени|диагностик|\b(?:measurements?|repair|scratches?|defect|packaging|price tag|label|indicator|warning|error|diagnostic)\b/iu;

export function conflictsWithInspection(p, facts) {
  if (facts.faceCrop === 'inspection' || facts.topicChecks?.productDetail === 'detail' ||
      facts.topicChecks?.scale === 'readout') return false;
  const label = p.label ?? '';
  if (marking.test(label) || condition.test(label) || task.test(label)) return false;
  if (['keepsake', 'activity'].includes(facts.detailCheck) ||
      facts.topicChecks?.painting === 'painting' || creation.test(label)) return true;
  // Prefer the resolved topic over speculative tags from the initial caption.
  // A strong subject with no independent warning is poor evidence of a test shot.
  return (facts.pose === 'clear' || !!facts.event ||
      ['travel', 'animals', 'together', 'concerts', 'celebrations', 'food', 'outdoors'].includes(p.category)) &&
    facts.scores?.composition >= 6 && facts.scores.moment >= 6 &&
    !facts.issues?.some(issue => issue !== 'framing');
}
