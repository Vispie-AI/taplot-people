/**
 * Per-candidate review status (one per person, not per application). The keys
 * are stored in `candidates.review_status`; the transition rules live in
 * `apps/web/src/features/candidate-status`. Pipeline stages are separate.
 */
export const CANDIDATE_REVIEW_STATUSES = [
  "received",
  "ai_reviewed",
  "pushed",
  "george_reviewed",
  "interviewer_reviewed",
  "scheduling",
  "interviewed",
  "rejected",
  "hired",
  "hired_left",
  "stale",
  "on_hold",
] as const;

export type CandidateReviewStatus = (typeof CANDIDATE_REVIEW_STATUSES)[number];
