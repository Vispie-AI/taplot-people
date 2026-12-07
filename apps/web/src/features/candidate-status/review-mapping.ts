import { DEFAULT_HOLD_DAYS, type EventVerdict, type ReviewStatus } from "./input";

/**
 * "Record my review" on the candidate page: a signed-in reviewer picks advance,
 * do not advance or hold. This maps that choice to the status request sent to
 * the status service. Pure, so the mapping is tested without a database.
 *
 * "Do not advance" is still a review: it blocks re-pushing the person and is
 * stored as verdict `reject`, but it never sets the `rejected` status.
 */

export const REVIEW_VERDICTS = ["advance", "reject", "hold"] as const satisfies readonly EventVerdict[];
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/** `HARLY_REVIEW_OWNER_EMAILS`: comma-separated, case-insensitive. */
export function parseReviewOwnerEmails(raw: string | undefined | null): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

export type ReviewRequest = {
  status: ReviewStatus;
  verdict: ReviewVerdict;
  /** Only with `on_hold`. */
  holdUntil?: Date;
};

export function reviewRequestFor(input: {
  verdict: ReviewVerdict;
  userEmail: string;
  ownerEmails: ReadonlySet<string>;
  now: Date;
  holdDays?: number;
}): ReviewRequest {
  if (input.verdict === "hold") {
    const days =
      typeof input.holdDays === "number" && Number.isFinite(input.holdDays) && input.holdDays >= 1 && input.holdDays <= 180
        ? Math.round(input.holdDays)
        : DEFAULT_HOLD_DAYS;
    return {
      status: "on_hold",
      verdict: "hold",
      holdUntil: new Date(input.now.getTime() + days * DAY_MS),
    };
  }
  const isOwner = input.ownerEmails.has(input.userEmail.trim().toLowerCase());
  return { status: isOwner ? "george_reviewed" : "interviewer_reviewed", verdict: input.verdict };
}
