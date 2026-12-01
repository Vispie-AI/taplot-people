/**
 * Review-queue rules: pure, no I/O, safe to import from client components.
 *
 * "My review queue" is the set of ACTIVE applications that sit in a
 * review-type stage (stage kind `screening` or `interview`, never the display
 * name) where the CURRENT USER has not submitted a scorecard for that
 * application at its CURRENT stage. Other people's scorecards do not clear it.
 * An interview-stage application with no interview on the books has nothing to
 * give feedback on yet; it needs scheduling instead and is not in the queue.
 *
 * Stale resume reviews: a screening-stage (resume review) request whose last
 * activity is older than `STALE_RESUME_REVIEW_DAYS` is not owed by anyone by
 * default. It stays pending underneath, so it is reversible: the queue page's
 * "show older than 3 months" switch lists it again, and any new activity on
 * the candidate (re-application, stage move, new resume file, inbound reply)
 * moves its last activity forward and puts it back in the default queue.
 * Interview feedback is never treated as stale.
 *
 * Settled review status: the candidate's review status (features/candidate-status,
 * one per person) says no review is owed, so the application leaves the queue
 * without moving or deleting anything; changing the status back puts it back.
 * See `isReviewStatusSettled`.
 */

import { isHoldExpired } from "@/features/candidate-status/rules";

/** Resume reviews older than this many days are hidden from the default queue. */
export const STALE_RESUME_REVIEW_DAYS = 90;

export const REVIEW_STAGE_KINDS = ["screening", "interview"] as const;
export type ReviewStageKind = (typeof REVIEW_STAGE_KINDS)[number];

/** An active application currently in a review-type stage. */
export type ReviewStageRow = {
  applicationId: string;
  stageId: string;
  stageName: string;
  kind: ReviewStageKind;
  /** At least one non-canceled interview exists for the application. */
  hasInterview: boolean;
  /**
   * Whole days since the latest of: the application entering its stage, the
   * application date, a new resume file, an inbound candidate message.
   * Omitted means unknown, which is never stale.
   */
  lastActivityAgeDays?: number;
  /** The candidate's review status. Omitted means unknown, which is never settled. */
  reviewStatus?: string;
  /** When the candidate's hold ends, if on hold. */
  reviewHoldUntil?: Date | null;
};

/** A scorecard the current user authored. */
export type MyScorecard = {
  applicationId: string | null;
  stageId: string | null;
  stageName: string | null;
};

const byStageId = (applicationId: string, stageId: string) => `${applicationId}::id:${stageId}`;
// Scorecards written before stage ids were stored (or whose stage row was
// later removed) only carry the stage name.
const byStageName = (applicationId: string, stageName: string) =>
  `${applicationId}::name:${stageName}`;

/** Index of the scorecards the current user already submitted. */
export function indexMyScorecards(scorecards: readonly MyScorecard[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const card of scorecards) {
    if (!card.applicationId) continue;
    if (card.stageId) keys.add(byStageId(card.applicationId, card.stageId));
    else if (card.stageName) keys.add(byStageName(card.applicationId, card.stageName));
  }
  return keys;
}

function reviewedByMe(row: ReviewStageRow, mine: ReadonlySet<string>): boolean {
  return (
    mine.has(byStageId(row.applicationId, row.stageId)) ||
    mine.has(byStageName(row.applicationId, row.stageName))
  );
}

/** The current user owes a review: screening, or interview with something to review. */
export function isPendingMyReview(row: ReviewStageRow, mine: ReadonlySet<string>): boolean {
  if (row.kind === "interview" && !row.hasInterview) return false;
  return !reviewedByMe(row, mine);
}

/** A resume review nobody needs to act on by default: no activity for over 90 days. */
export function isStaleResumeReview(row: ReviewStageRow): boolean {
  return (
    row.kind === "screening" &&
    row.lastActivityAgeDays !== undefined &&
    row.lastActivityAgeDays > STALE_RESUME_REVIEW_DAYS
  );
}

/** Review statuses after which no review of any kind is owed (resume review or interview feedback). */
export const SETTLED_STATUSES_ANY_KIND: readonly string[] = ["rejected", "hired", "hired_left", "stale"];

/** Review statuses that mean the resume has been reviewed (or the process moved past it). */
export const SETTLED_STATUSES_RESUME_REVIEW: readonly string[] = [
  "george_reviewed",
  "interviewer_reviewed",
  "scheduling",
  "interviewed",
];

/**
 * The candidate's review status says no review is owed. Any row: rejected,
 * hired, hired_left, stale, or on_hold with a hold that has not ended.
 * Resume-review (screening) rows only: also george_reviewed,
 * interviewer_reviewed, scheduling, interviewed. An interview-feedback row
 * stays while the person is being scheduled or interviewed.
 */
export function isReviewStatusSettled(row: ReviewStageRow, now: Date): boolean {
  const status = row.reviewStatus;
  if (!status) return false;
  if (SETTLED_STATUSES_ANY_KIND.includes(status)) return true;
  if (status === "on_hold") return !isHoldExpired(status, row.reviewHoldUntil ?? null, now);
  return row.kind === "screening" && SETTLED_STATUSES_RESUME_REVIEW.includes(status);
}

/** Interview stage, but no interview has been scheduled yet. */
export function needsScheduling(row: ReviewStageRow): boolean {
  return row.kind === "interview" && !row.hasInterview;
}

/** The review queue itself. Candidates open in queue mode from here. */
export const REVIEW_QUEUE_HREF = "/dashboard/candidates?queue=review";

/** The review queue including resume reviews older than 90 days. */
export const REVIEW_QUEUE_STALE_HREF = "/dashboard/candidates?queue=review&stale=1";

/** A candidate's application, opened in queue mode. */
export function reviewApplicationHref(candidateId: string, applicationId: string): string {
  return `/dashboard/candidates/${candidateId}?queue=review&application=${applicationId}`;
}
