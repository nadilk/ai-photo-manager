import { ambiguousTopics, topicsFor } from './topics.js';

// Always start with the model's own tags. Re-running the rules on already
// filtered tags would lose evidence and could make a past rejection permanent.
function observation(row, facts) {
  const [primary, ...extras] = facts.observedTopics ?? [row.category, ...(facts.extraTopics ?? [])];
  const topics = topicsFor(primary, row.label, extras, facts.pose, facts.topicChecks);
  return {
    primary,
    extras,
    topics,
    pending: ambiguousTopics(topics, row.label, facts.topicChecks),
  };
}

export function queueTopicReviews(db) {
  const rows = db.prepare(`SELECT id, category, label, facts FROM photos
    WHERE analysis_state='ready' AND label IS NOT NULL AND category IS NOT NULL AND facts IS NOT NULL
      AND (category IN ('tech','food') OR topics LIKE '%"animals"%' OR topics LIKE '%"outdoors"%')`);
  const queue = db.prepare(`UPDATE photos SET analysis_state='retry',
    facts=json_set(facts,'$.pendingTopics',1) WHERE id=?`);
  const screen = db.prepare(`UPDATE photos SET category='screens',topics=?,facts=? WHERE id=?`);
  for (const row of rows.all()) {
    const facts = JSON.parse(row.facts);
    const { primary, extras, topics, pending } = observation(row, facts);
    if (row.category === 'tech' && topics[0] === 'screens') {
      facts.observedTopics = [primary, ...extras];
      facts.extraTopics = topics.slice(1);
      screen.run(JSON.stringify(topics), JSON.stringify(facts), row.id);
    }
    if (pending.length) queue.run(row.id);
  }
}

export async function refineTopics(row, check) {
  const facts = JSON.parse(row.facts);
  const { primary, extras, pending } = observation(row, facts);
  if (!pending.length && !facts.pendingTopics) return row;
  facts.topicChecks ??= {};
  for (const topic of pending) facts.topicChecks[topic] = await check(topic);
  delete facts.pendingTopics;
  facts.observedTopics = [primary, ...extras];
  const [category, ...other] = topicsFor(primary, row.label, extras, facts.pose, facts.topicChecks);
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
