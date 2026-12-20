import {
  ambiguousTopics,
  animalProductOnly,
  needsGroupCheck,
  needsSceneryCheck,
  topicsFor,
} from './topics.js';
import { needsGlareCheck } from './photo-quality.js';
import { needsLensCheck } from './video-quality.js';
import { needsWorkoutCheck } from './instruments.js';

// Count simultaneous foreground faces in separate samples. Alternating
// close-ups, distant spectators or a single passer-by are insufficient.
export async function videoGroup(images, detect, signal, target = 'together') {
  let matches = 0;
  for (const image of images) {
    signal.throwIfAborted();
    const faces = await detect(Buffer.from(image, 'base64'));
    const [a, b] = faces.toSorted((a, b) => b.w * b.h - a.w * a.h);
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

// Always start with the model's own tags. Re-running the rules on already
// filtered tags would lose evidence and could make a past rejection permanent.
function observation(row, facts) {
  const [primary, ...extras] = facts.observedTopics ?? [row.category, ...(facts.extraTopics ?? [])];
  const pose = row.kind === 'video' ? 'not_posed' : facts.pose;
  const topics = topicsFor(primary, row.label, extras, pose, facts.topicChecks);
  const isPublic = (row.manual_private ?? row.private) === 0;
  const pending = ambiguousTopics(topics, row.label, facts.topicChecks, isPublic);
  if (isPublic && needsSceneryCheck(primary, extras, topics, row.label, facts.topicChecks))
    pending.push('scenery');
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
    row.kind === 'photo' &&
    isPublic &&
    topics.includes('together') &&
    !facts.topicChecks?.together &&
    needsGroupCheck(row.label)
  )
    pending.push('together');
  if (
    row.kind === 'video' &&
    isPublic &&
    topics.includes('portraits') &&
    !topics.includes('together') &&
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
  const rows =
    db.prepare(`SELECT id, kind, width, height, category, label, facts, topics, private, manual_private FROM photos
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
    if (pending.length || needsGlareCheck(updated, facts) || needsLensCheck(updated, facts))
      queue.run(row.id);
  }
}

export async function refineTopics(row, check) {
  const facts = JSON.parse(row.facts);
  const { primary, extras, pose, pending } = observation(row, facts);
  if (!pending.length && !facts.pendingTopics) return row;
  facts.topicChecks ??= {};
  for (const topic of pending) {
    const answer = await check(topic);
    facts.topicChecks[topic] = answer;
    if (
      topic === 'animals' &&
      answer !== 'none' &&
      (row.manual_private ?? row.private) === 0 &&
      animalProductOnly(row.label)
    ) {
      // With no animal mentioned independently of its supplies, require
      // agreement across two visual questions before tagging the photo.
      const product = await check('animalProduct');
      const family = ['cat', 'dog'].includes(answer) ? answer : 'other_animal';
      facts.topicChecks.animalProduct = { answer, product };
      if (family !== product) facts.topicChecks.animals = 'none';
    }
  }
  delete facts.pendingTopics;
  facts.observedTopics = [primary, ...extras];
  const [category, ...other] = topicsFor(primary, row.label, extras, pose, facts.topicChecks);
  facts.extraTopics = other;
  let label = row.label;
  if (facts.topicChecks.food === 'cleaning') {
    facts.observedLabel ??= label;
    label = 'Средство для уборки или мытья посуды';
  }
  return { ...row, label, category, facts: JSON.stringify(facts) };
}

// Keep privacy and manual decisions intact. Invalidate a prompt
// match only when its input changed. Reject stale GPU responses.
export function commitTopicReview(db, before, result) {
  const after = JSON.parse(result.facts);
  const prior = JSON.parse(before.facts);
  const topics = [result.category, ...after.extraTopics];
  const previous = [before.category, ...(prior.extraTopics ?? [])];
  const newReading = after.topicChecks?.workout === 'readout' && !prior.topicChecks?.workout;
  return db
    .prepare(
      `UPDATE photos SET analysis_state='ready',analysis_error=NULL,
    personal=CASE WHEN label=? AND NOT (personal='default' AND ?) THEN personal END,
    label=?,category=?,topics=?,facts=?,score=?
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
      before.id,
      before.modified,
      before.size,
      before.facts,
    ).changes;
}
