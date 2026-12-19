import { ambiguousTopics, topicsFor } from './topics.js';

// Count simultaneous foreground faces in separate samples. Alternating
// close-ups, distant spectators or a single passer-by are insufficient.
export async function videoGroup(images, detect, signal) {
  let matches = 0;
  for (const image of images) {
    signal.throwIfAborted();
    const faces = await detect(Buffer.from(image, 'base64'));
    const [first, second] = faces.map((f) => f.w * f.h).sort((a, b) => b - a);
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
  if (
    row.kind === 'video' &&
    isPublic &&
    topics.includes('portraits') &&
    !topics.includes('together') &&
    !facts.topicChecks?.together
  )
    pending.push('together');
  return {
    primary,
    extras,
    pose,
    topics,
    pending,
  };
}

export function refreshTopics(db) {
  const rows =
    db.prepare(`SELECT id, kind, category, label, facts, topics, private, manual_private FROM photos
    WHERE analysis_state='ready' AND label IS NOT NULL AND category IS NOT NULL AND facts IS NOT NULL`);
  const queue = db.prepare(`UPDATE photos SET analysis_state='retry',
    facts=json_set(facts,'$.pendingTopics',1) WHERE id=?`);
  const save = db.prepare('UPDATE photos SET category=?,topics=?,facts=? WHERE id=?');
  for (const row of rows.all()) {
    const facts = JSON.parse(row.facts);
    const { primary, extras, topics, pending } = observation(row, facts);
    const previous = [row.category, ...(facts.extraTopics ?? [])];
    if (JSON.stringify(previous) !== JSON.stringify(topics)) {
      // Keep tags added independently by face detection and series grouping.
      const dynamic = (JSON.parse(row.topics) ?? []).filter(
        (topic) => !previous.includes(topic) && !topics.includes(topic),
      );
      facts.observedTopics = [primary, ...extras];
      facts.extraTopics = topics.slice(1);
      save.run(topics[0], JSON.stringify([...topics, ...dynamic]), JSON.stringify(facts), row.id);
    }
    if (pending.length) queue.run(row.id);
  }
}

export async function refineTopics(row, check) {
  const facts = JSON.parse(row.facts);
  const { primary, extras, pose, pending } = observation(row, facts);
  if (!pending.length && !facts.pendingTopics) return row;
  facts.topicChecks ??= {};
  for (const topic of pending) facts.topicChecks[topic] = await check(topic);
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

// Keep privacy, scores and manual decisions intact. Invalidate a prompt
// match only when its input changed. Reject stale GPU responses.
export function commitTopicReview(db, before, result) {
  const topics = [result.category, ...JSON.parse(result.facts).extraTopics];
  return db
    .prepare(
      `UPDATE photos SET analysis_state='ready',analysis_error=NULL,
    personal=CASE WHEN label=? THEN personal END,label=?,category=?,topics=?,facts=?
    WHERE id=? AND modified=? AND size=? AND facts=?
    AND analysis_state='retry' AND present AND available`,
    )
    .run(
      result.label,
      result.label,
      result.category,
      JSON.stringify(topics),
      result.facts,
      before.id,
      before.modified,
      before.size,
      before.facts,
    ).changes;
}
