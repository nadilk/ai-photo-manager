import { sameSubject } from './review-learning.js';
import { distance } from './geography.js';

// A readable equipment label can be both useful information and a temporary
// record. Keep ordinary paperwork and screenshots out of this comparison.
const marking = /серийн\p{L}* номер|заводск\p{L}* номер|номер модел|шильд|маркировк|штрих[ -]?код|\b(?:serial (?:number|no)|model number|nameplate|barcode|product label|specification plate)\b/iu;
const condition = /трещин|вмятин|поломк|неисправност|поврежд[её]н|сломан|разобран|следы износа|\b(?:cracked|dent(?:ed)?|broken|damaged|disassembled|wear and tear)\b/iu;
const scene = /человек|мужчин|женщин|девушк|реб[её]н|мальчи|девоч|семь[яеи]|подар|коллекци|музе[йяе]|выставк|экспонат|праздни|выступлен|\b(?:person|people|man|woman|child|boy|girl|family|gift|collection|museum|exhibit|exhibition|celebration|performance)\b/iu;
const protectedTopics = new Set(['portraits', 'together', 'animals', 'celebrations', 'concerts', 'travel', 'outdoors', 'food']);
const context = /пейзаж|закат|на фоне гор|в движении|на трассе|едет по|за рул[её]м|интерьер комнаты|видеозвон|видеосвяз|скриншот|квитанци|договор|диплом|\b(?:landscape|sunset|driving|in motion|on the road|video call|screenshot|receipt|contract|diploma)\b/iu;
// Avoid matching unrelated items just because both are on a white table.
const background = /(?<![а-яё])(?:(?:бел|ч[её]рн|сер|красн|зел[её]н|крупн|деревянн)(?:ы[еймх]|ая|ое|ой|ом|ого)|лежит|стоит|столе|поверхности|виден|видна|плане)(?![а-яё])|\b(?:white|black|green|large|small|wooden|table|surface|background|foreground|sitting|standing|lying|shown|visible|closeup)\b/giu;

function candidate(p) {
  if (p.visible !== 0 || p.analysis_state !== 'ready' || p.truncated || p.duplicate_of ||
      p.hasFace || !p.label || !p.facts || (p.kind === 'video' && !(p.duration > 0 && p.duration <= 30)))
    return;
  const topic = p.manual_category ?? p.category;
  if (topic !== 'tech' && topic !== 'everyday') return;
  const facts = JSON.parse(p.facts);
  const purpose = facts.selection?.purpose;
  if (!['memory', 'record', 'inspection'].includes(purpose) ||
      (facts.pose && facts.pose !== 'not_posed') || facts.detailCheck === 'keepsake' ||
      facts.detailCheck === 'activity' || facts.observedTopics?.some(t => protectedTopics.has(t)) ||
      p.topics?.some(t => protectedTopics.has(t)) || scene.test(p.label) || context.test(p.label)) return;
  const reason = marking.test(p.label) ? 'marking' :
    purpose !== 'record' && condition.test(p.label) ? 'condition' : null;
  if (purpose === 'record' && !reason) return;
  return {
    photo: p, label: p.label.replace(background, ' '), visual: p.embedding, reason, topic,
    practical: !!reason || purpose === 'inspection',
    framed: facts.issues?.includes('framing') && facts.scores?.composition <= 6,
    matches: 0, framedMatches: 0, hasPractical: false,
  };
}

// Compare independent views of the subject, including short clips without a
// CLIP vector. Never propagate a verdict through a chain of unrelated shots.
export function objectReview(photos) {
  const reasons = new Map();
  const recentBySource = new Map();
  const seen = new Set();
  const items = photos.map(candidate).filter(Boolean).sort((a, b) => a.photo.taken_ms - b.photo.taken_ms);
  for (const item of items) {
    const p = item.photo;
    if (p.digest && seen.has(p.digest)) continue;
    if (p.digest) seen.add(p.digest);
    if (item.reason && !p.suggested) reasons.set(p.id, item.reason);
    if (!Number.isFinite(p.taken_ms)) continue;
    if (!recentBySource.has(p.source_id)) recentBySource.set(p.source_id, []);
    const recent = recentBySource.get(p.source_id);
    // Bound work on imports where hundreds of files share a timestamp.
    while (recent.length && (recent.length >= 64 || p.taken_ms - recent[0].photo.taken_ms > 3600000))
      recent.shift();
    for (const other of recent) {
      const q = other.photo;
      if (p.lat != null && q.lat != null && distance(p.lat, p.lon, q.lat, q.lon) > 0.35) continue;
      if (!sameSubject(item, other)) continue;
      consider(item, other);
      consider(other, item);
    }
    recent.push(item);
  }
  return reasons;

  function consider(item, other) {
    if (item.photo.suggested || item.reason) return;
    item.matches++;
    if (other.framed) item.framedMatches++;
    if (other.practical) item.hasPractical = true;
    const documented = item.hasPractical && (item.framed || item.matches >= 2);
    const repeated = item.topic === 'tech' && item.framed && item.matches >= 2 && item.framedMatches >= 1;
    if (documented || repeated)
      reasons.set(item.photo.id, 'objectSet');
  }
}
