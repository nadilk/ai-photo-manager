import { conflictsWithInspection } from './object-review.js';
import { isMeasurement } from './readout-review.js';
import { temporaryFood } from './selection.js';
import { coversClip } from './video-quality.js';

// Apply the same final rules to fresh predictions and cached observations.
// Never turn an abstention into a user decision or lose the original evidence.
export function reviewAssessment(photo, result) {
  if (!result.suggested || !result.facts || photo.truncated ||
      (photo.manual_private ?? result.private) !== 0) return result;
  const facts = JSON.parse(result.facts);
  const selection = facts?.selection;
  const original = selection?.original;
  if (!Number.isFinite(original?.score) || facts.issues?.includes('truncated')) return result;
  const row = { ...photo, ...result };
  // A practical close-up can still be a personal record. Remove only the
  // purpose penalty. Preserve independent quality failures and incomplete clips.
  if (selection.purpose === 'inspection' && original.suggested != null &&
      (row.kind !== 'video' || !facts.issues?.length) && isMeasurement(row, facts)) {
    selection.observedPurpose ??= selection.purpose;
    selection.purpose = 'record';
    return { ...result, score: original.score, suggested: original.suggested, facts: JSON.stringify(facts) };
  }
  if (row.kind === 'video') {
    // A low rating on a partial sample cannot condemn the whole clip.
    if (selection.purpose === 'memory' && original.suggested === 0 &&
        facts.issues?.some(i => i === 'blur' || i === 'exposure') &&
        !facts.darkCheck?.originalScore &&
        !coversClip(row.duration, facts.sampleTimes, facts.sampleTimes, 2))
      return { ...result, suggested: 0 };
    return result;
  }
  if (row.kind !== 'photo') return result;
  const { portrait, issues } = facts;
  let revised = result;
  if (selection.purpose === 'inspection' && original.suggested != null &&
      conflictsWithInspection(row, facts) && !temporaryFood(row, facts)) {
    selection.observedPurpose ??= selection.purpose;
    selection.purpose = 'memory';
    revised = { ...result, score: original.score, suggested: original.suggested, facts: JSON.stringify(facts) };
  }
  if (selection.purpose === 'memory' && portrait?.source === 'model' &&
      portrait.originalSuggested === 0 && Number.isFinite(portrait.originalScore) &&
      portrait.originalScores?.sharpness >= 7 && issues?.length === 1 && issues[0] === 'blur' &&
      facts.pose === 'not_posed' && !portrait.motionCap &&
      facts.stageCheck?.answer !== 'haze' &&
      ![facts.faceMotionCheck, facts.petMotionCheck, facts.animalMotionCheck, facts.sharedMotionCheck]
        .some(check => check?.answer === 'soft')) {
    // Keep the raw warning. A measured focus problem can still override this
    // during grouping, as it does for all other uncapped photos.
    facts.disputedBlur = portrait;
    delete facts.portrait;
    facts.scores = portrait.originalScores;
    original.score = portrait.originalScore;
    original.suggested = 0;
    return { ...result, score: original.score, suggested: 0, facts: JSON.stringify(facts) };
  }
  return revised;
}
