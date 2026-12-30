import { getSetting, setSetting, transaction } from './db.js';
import { reviewAssessment } from './review-policy.js';
import { topicsFor } from './topics.js';
import {
  applySelection,
  needsDetailCheck,
  needsFaceCropCheck,
  needsFramingCheck,
  privateAssessment,
  resolvePurpose,
  temporaryFood,
} from './selection.js';
import { modelResult } from './model.js';
import { refreshTopics } from './topic-review.js';
import { revisitReadouts } from './personal.js';
import { sceneBlurWarning } from './portrait-quality.js';

function replayPortrait(row, facts, selection) {
  const [category, ...extraTopics] = facts.observedTopics;
  const base = modelResult(
    {
      caption: row.label,
      category,
      extraTopics,
      event: facts.event ?? '',
      portrait: facts.pose,
      privacy: selection.original.privacy,
      scores: facts.portrait.originalScores,
      issues: facts.observedIssues ?? facts.portrait.originalIssues,
    },
    row.kind,
  );
  const revised = applySelection(
    { ...base, kind: row.kind },
    selection,
    selection.model,
    selection.verification,
  );
  row.score = revised.score;
  row.suggested = revised.suggested;
  row.facts = revised.facts;
}

// Replay measured observations through current policy, preserving manual edits,
// vision data and model evidence. Schedule only the required visual checks.
export function upgradeObservations(db) {
  const key = 'catalogRules';
  const version = getSetting(db, key);
  if (Number(version) >= 42) return;
  if (!version || Number(version) < 2) upgradeSelection(db, version);
  transaction(db, () => {
    if (Number(version) < 35) upgradeCatalog(db, Number(version));
    if (Number(version) < 37) restorePrivateScores(db);
    if (Number(version) < 38) queueDetails(db);
    replayReview(db);
    setSetting(db, key, '42');
  });
}

function replayReview(db) {
  // Old cross-file recommendations are invalid even for disconnected sources.
  db.exec("UPDATE photos SET utility_reason=NULL WHERE utility_reason='objectSet'");
  const rows = db.prepare(`SELECT id,kind,label,category,manual_category,private,manual_private,score,suggested,
    facts,duration FROM photos WHERE analysis_state='ready' AND NOT truncated
    AND coalesce(manual_private,private)=0 AND suggested=1 AND facts IS NOT NULL`);
  const save = db.prepare('UPDATE photos SET facts=?,score=?,suggested=? WHERE id=?');
  for (const row of rows.all()) {
    const result = reviewAssessment(row, row);
    if (result !== row) save.run(result.facts, result.score, result.suggested, row.id);
  }
}

function queueDetails(db) {
  const rows = db.prepare(`SELECT id,kind,label,category,facts,private,manual_private,suggested FROM photos
    WHERE kind='photo' AND private=0 AND manual_private IS NULL AND NOT truncated
    AND analysis_state='ready' AND decision IS NULL AND NOT favourite
    AND present AND available AND duplicate_of IS NULL AND coalesce(personal,'default')='default'
    AND ((suggested AND json_extract(facts,'$.selection.purpose') IN ('fragment','inspection'))
      OR (NOT suggested AND category IN ('portraits','food')
        AND json_extract(facts,'$.selection.purpose')='memory'))`);
  const update = db.prepare('UPDATE photos SET score=?,suggested=?,facts=? WHERE id=?');
  const queue = db.prepare(`UPDATE photos SET analysis_state='retry',
    facts=json_set(facts,'$.pendingTopics',1) WHERE id=?`);
  for (const row of rows.all()) {
    const facts = JSON.parse(row.facts);
    if (needsDetailCheck(row, facts) || needsFaceCropCheck(row, facts)) queue.run(row.id);
    else if (temporaryFood(row, facts) && facts.selection.original && !facts.portrait) {
      const s = facts.selection;
      const result = applySelection(row, s, s.model, s.verification);
      update.run(result.score, result.suggested, result.facts, row.id);
    }
  }
}

function restorePrivateScores(db) {
  const save = db.prepare('UPDATE photos SET score=?,suggested=?,facts=? WHERE id=?');
  const rows = db.prepare(`SELECT id,kind,label,facts FROM photos
      WHERE coalesce(manual_private,private)=1 AND NOT truncated
      AND analysis_state IN ('ready','retry') AND facts IS NOT NULL
      AND ((suggested AND decision IS NULL AND personal IS NOT 'review' AND personal IS NOT 'keep')
        OR json_extract(facts,'$.selection.purpose') IN ('fragment','inspection')
        OR json_extract(facts,'$.selection.observedPurpose')='fragment')`);
  for (const row of rows.all()) {
    const result = privateAssessment(JSON.parse(row.facts), row);
    if (result) save.run(result.score, result.suggested, result.facts, row.id);
  }
}

function upgradeCatalog(db, version) {
  if (version < 16) restoreSceneScores(db);
  restoreVideoPurpose(db);
  refreshTopics(db);
  if (version < 31) {
    if (version < 15) restoreExhibits(db);
    revisitReadouts(db, version >= 8);
  }
  // Retry only sampling failures and public short clips missing their
  // ending. Retain all previous observations until a new analysis succeeds.
  if (version < 26)
    db.exec(`UPDATE photos SET analysis_state='retry',analysis_error=NULL
     WHERE kind='video' AND media_state='ready' AND duration>0 AND duration<1
     AND analysis_state='error' AND analysis_error='Не удалось получить кадры по длительности ролика.';
    UPDATE photos SET analysis_state='retry',facts=json_set(facts,'$.pendingVideo',1)
     WHERE kind='video' AND media_state='ready' AND duration>0 AND duration<8
     AND coalesce(manual_private,private)=0 AND (analysis_state='ready' OR
        (analysis_state='retry' AND json_extract(facts,'$.pendingTopics')=1))
     AND json_extract(facts,'$.sampleTimes[#-1]') < duration*0.85;`);
  // Older probes discarded FFmpeg's reason. Recheck these files once.
  db.exec(`UPDATE photos SET media_state='pending',media_error=NULL
    WHERE kind='video' AND present AND available AND media_state='error'
    AND media_error='В файле не найден видеопоток.'`);
}

function restoreVideoPurpose(db) {
  const rows = db.prepare(`SELECT id,kind,category,label,facts FROM photos
    WHERE kind='video' AND analysis_state='ready' AND suggested AND NOT truncated
      AND coalesce(manual_private,private)=0
      AND json_extract(facts,'$.selection.purpose') IN ('inspection','fragment')`);
  const save = db.prepare('UPDATE photos SET score=?,suggested=?,facts=? WHERE id=?');
  for (const row of rows.all()) {
    const facts = JSON.parse(row.facts);
    const { selection } = facts;
    if (
      !selection.original ||
      selection.purpose !== selection.observedPurpose ||
      resolvePurpose(row, selection.purpose, facts) === selection.purpose
    )
      continue;
    const result = applySelection(row, selection, selection.model, selection.verification);
    save.run(result.score, result.suggested, result.facts, row.id);
  }
}

// Only restore the model's own cap on complete memories. Keep subsequent
// topic checks, privacy decisions and other reasons for review intact.
function restoreSceneScores(db) {
  const rows = db.prepare(`SELECT id,facts FROM photos
    WHERE analysis_state='ready' AND kind='photo' AND NOT truncated
      AND coalesce(manual_private,private)=0
      AND json_extract(facts,'$.portrait.source')='model'
      AND json_extract(facts,'$.selection.purpose')='memory'`);
  const save = db.prepare('UPDATE photos SET score=?,suggested=?,facts=? WHERE id=?');
  for (const row of rows.all()) {
    const facts = JSON.parse(row.facts);
    const { originalScore, originalScores, originalSuggested } = facts.portrait;
    if (
      !facts.selection.original ||
      !Number.isFinite(originalScore) ||
      ![0, 1].includes(originalSuggested) ||
      !sceneBlurWarning(facts, originalScores)
    )
      continue;
    facts.scores = originalScores;
    delete facts.portrait;
    Object.assign(facts.selection.original, { score: originalScore, suggested: originalSuggested });
    save.run(originalScore, originalSuggested, JSON.stringify(facts), row.id);
  }
}

// Undo only the inspection cap. Other quality checks and user choices win.
function restoreExhibits(db) {
  const rows = db.prepare(`SELECT id,kind,category,label,facts FROM photos
    WHERE analysis_state IN ('ready','retry') AND category='travel' AND kind='photo'
      AND coalesce(manual_private,private)=0 AND NOT truncated
      AND json_extract(facts,'$.selection.purpose')='inspection'`);
  const save = db.prepare('UPDATE photos SET score=?,suggested=?,facts=? WHERE id=?');
  for (const row of rows.all()) {
    const { selection, portrait, glareCheck } = JSON.parse(row.facts);
    if (
      !selection.original ||
      portrait ||
      glareCheck ||
      resolvePurpose(row, selection.purpose) !== 'memory'
    )
      continue;
    const result = applySelection(row, selection, selection.model, selection.verification);
    save.run(result.score, result.suggested, result.facts, row.id);
  }
}

function upgradeSelection(db, version) {
  const update = db.prepare(
    `UPDATE photos SET topics=?,category=?,score=?,suggested=?,facts=? WHERE id=?`,
  );
  const retry = db.prepare("UPDATE photos SET analysis_state='retry' WHERE id=?");
  transaction(db, () => {
    // Old decisions lacked per-item confirmation. Recheck descriptions only.
    db.exec('UPDATE photos SET personal=NULL WHERE personal IS NOT NULL');
    const rows = db
      .prepare(
        `SELECT id,kind,label,category,score,suggested,facts,truncated FROM photos
      WHERE analysis_state='ready' AND facts IS NOT NULL AND category IS NOT NULL`,
      )
      .all();
    for (const row of rows) {
      const facts = JSON.parse(row.facts);
      const [primary, ...extras] = facts.observedTopics ?? [
        row.category,
        ...(facts.extraTopics ?? []),
      ];
      const topics = topicsFor(primary, row.label, extras, facts.pose, facts.topicChecks);
      facts.observedTopics = [primary, ...extras];
      facts.extraTopics = topics.slice(1);
      row.facts = JSON.stringify(facts);
      row.category = topics[0];
      const selection = facts.selection;
      if (
        row.kind === 'photo' &&
        !row.truncated &&
        selection?.original &&
        facts.portrait?.source === 'model' &&
        facts.pose === 'not_posed' &&
        facts.issues.includes('eyes')
      ) {
        replayPortrait(row, facts, selection);
      } else if (
        selection?.original &&
        resolvePurpose(row, selection.observedPurpose ?? selection.purpose) !== selection.purpose &&
        !facts.portrait &&
        !row.truncated
      ) {
        const revised = applySelection(
          row,
          { ...selection, purpose: selection.observedPurpose ?? selection.purpose },
          selection.model,
          selection.verification,
        );
        row.score = revised.score;
        row.suggested = revised.suggested;
        row.facts = revised.facts;
      }
      update.run(JSON.stringify(topics), row.category, row.score, row.suggested, row.facts, row.id);
      if (
        !version &&
        !facts.portrait &&
        needsFramingCheck(row.kind, row.category, facts, selection?.purpose)
      )
        retry.run(row.id);
    }
    setSetting(db, 'catalogRules', '2');
  });
}
