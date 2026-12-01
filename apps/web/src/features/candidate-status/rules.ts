import {
  DEFAULT_HOLD_DAYS,
  STATUS_RANK,
  type ActorKind,
  type ReviewStatus,
} from "./input";

/**
 * The transition rules for a candidate's review status (SPEC section 3), as one
 * pure function. `recordCandidateStatusEvent` (service.ts) is the only caller;
 * REST, batch, MCP, the dashboard and the AI-screening hook all go through it.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Statuses an actor kind may ask for. Humans may ask for any. */
export const ACTOR_ALLOWED_STATUSES: Record<ActorKind, readonly ReviewStatus[]> = {
  ai: ["received", "ai_reviewed", "pushed"],
  system: ["received", "ai_reviewed", "pushed", "scheduling", "interviewed"],
  human: [
    "received",
    "ai_reviewed",
    "pushed",
    "george_reviewed",
    "interviewer_reviewed",
    "scheduling",
    "interviewed",
    "rejected",
    "hired",
    "on_hold",
  ],
};

export type TransitionReason =
  /** The status moved to the requested one. */
  | "moved"
  /** A human re-opened a rejected or on-hold person. */
  | "reopened"
  /** A human forced the move. */
  | "forced"
  /** Already in the requested status. */
  | "same_status"
  /** The requested step is behind the current one (ai/system never go back; a human's lower review is only recorded). */
  | "lower_rank"
  /** ai/system may not touch rejected, hired or an unexpired hold. */
  | "protected";

export type TransitionInput = {
  current: ReviewStatus;
  /** `candidates.review_hold_until`; only meaningful while on hold. */
  holdUntil: Date | null;
  now: Date;
  actorKind: ActorKind;
  requested: ReviewStatus;
  force?: boolean;
  occurredAt: Date;
  /** Hold end asked for with `on_hold`; defaults to occurredAt + 30 days. */
  requestedHoldUntil?: Date | null;
};

export type TransitionDecision =
  | { ok: false; error: "actor_not_allowed" }
  | {
      ok: true;
      /** The candidate's status (or hold date) moves; false = event recorded, candidate unchanged. */
      changed: boolean;
      reason: TransitionReason;
      nextStatus: ReviewStatus;
      nextHoldUntil: Date | null;
    };

export function defaultHoldUntil(occurredAt: Date): Date {
  return new Date(occurredAt.getTime() + DEFAULT_HOLD_DAYS * DAY_MS);
}

/** An `on_hold` whose `holdUntil` has passed. A hold without a date never expires. */
export function isHoldExpired(status: string, holdUntil: Date | null, now: Date): boolean {
  return status === "on_hold" && holdUntil !== null && holdUntil.getTime() <= now.getTime();
}

export function decideTransition(input: TransitionInput): TransitionDecision {
  const { current, requested, actorKind, now, occurredAt } = input;
  if (!ACTOR_ALLOWED_STATUSES[actorKind].includes(requested)) {
    return { ok: false, error: "actor_not_allowed" };
  }

  const stay = (reason: TransitionReason): TransitionDecision => ({
    ok: true,
    changed: false,
    reason,
    nextStatus: current,
    nextHoldUntil: current === "on_hold" ? input.holdUntil : null,
  });
  const move = (reason: TransitionReason): TransitionDecision => ({
    ok: true,
    changed: true,
    reason,
    nextStatus: requested,
    nextHoldUntil:
      requested === "on_hold" ? (input.requestedHoldUntil ?? defaultHoldUntil(occurredAt)) : null,
  });

  if (actorKind !== "human") {
    if (current === "rejected" || current === "hired") return stay("protected");
    const expired = isHoldExpired(current, input.holdUntil, now);
    if (current === "on_hold" && !expired) return stay("protected");
    // An expired hold reads as the start of the flow again.
    const currentRank = current === "on_hold" ? STATUS_RANK.received : STATUS_RANK[current];
    if (STATUS_RANK[requested] < currentRank) return stay("lower_rank");
    if (requested === current) return stay("same_status");
    return move("moved");
  }

  // A human extending or setting a hold always writes the date.
  if (requested === "on_hold") return move("moved");
  if (requested === current) return stay("same_status");
  if (requested === "rejected" || requested === "hired") return move("moved");
  if (input.force) return move("forced");
  if (current === "on_hold" || current === "rejected") return move("reopened");
  // `hired` is the end of the flow: a lower-rank review of a hired person is only recorded.
  if (current === "hired") return stay("lower_rank");
  return STATUS_RANK[requested] >= STATUS_RANK[current] ? move("moved") : stay("lower_rank");
}
