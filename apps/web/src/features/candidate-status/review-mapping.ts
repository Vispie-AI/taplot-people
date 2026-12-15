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

/** `HARLY_REVIEW_OWNER_EMAILS`: comma-, semicolon-, or whitespace-separated, case-insensitive. */
export function parseReviewOwnerEmails(raw: string | undefined | null): Set<string> {
  return new Set(
    (raw ?? "")
      .split(/[,;\s]+/)
      .map((email) => email.trim().replace(/^["']|["']$/g, "").toLowerCase())
      .filter(Boolean),
  );
}

export function isReviewOwnerEmail(userEmail: string, ownerEmails: ReadonlySet<string>): boolean {
  const normalized = userEmail.trim().toLowerCase();
  return normalized.length > 0 && ownerEmails.has(normalized);
}

/**
 * Resolves the display name stored on candidate status events for a dashboard
 * review action. When the signed-in user matches `HARLY_REVIEW_OWNER_EMAILS`
 * and `HARLY_REVIEW_OWNER_NAME` is configured, uses that canonical owner name
 * so reviews recorded via secondary/alias admin accounts are attributed to the
 * owner rather than a generic username such as `admin`.
 */
export function resolveReviewActorName(input: {
  userName?: string | null;
  userEmail: string;
  isOwner: boolean;
  ownerDisplayName?: string | null;
}): string {
  if (input.isOwner) {
    const configured = input.ownerDisplayName?.trim();
    if (configured) return configured;
  }
  return input.userName?.trim() || input.userEmail.trim();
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
  const isOwner = isReviewOwnerEmail(input.userEmail, input.ownerEmails);
  return { status: isOwner ? "george_reviewed" : "interviewer_reviewed", verdict: input.verdict };
}
