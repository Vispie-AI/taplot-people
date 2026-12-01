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
  ai: ["received", "ai_reviewed", "pushed", "stale"],
  system: ["received", "ai_reviewed", "pushed", "scheduling", "interviewed", "stale"],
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
    "hired_left",
    "stale",
    "on_hold",
  ],
};

/** Closed statuses: the person's process has ended. */
export const CLOSED_STATUSES: readonly ReviewStatus[] = ["rejected", "hired", "hired_left"];

/**
 * The one door through which a `system` actor may close a person (history
 * clean-up): `force: true`, a reason, and only these targets. The routes that
 * offer it (REST) pass `allowSystemForce`; the MCP tool and the dashboard never do.
 */
export const SYSTEM_FORCE_TARGETS: readonly ReviewStatus[] = ["rejected", "hired", "hired_left"];

/**
 * Where a forced system close may land: no human has closed the person yet. A
 * human review is an opinion, not a closure, and the clean-up evidence (an
 * employee record, a sent rejection letter) is a later fact. Protected: a human
 * closure (rejected, hired, hired_left) and a running hold.
 */
const SYSTEM_FORCE_FROM: ReadonlySet<ReviewStatus> = new Set([
  "received",
  "ai_reviewed",
  "pushed",
  "george_reviewed",
  "interviewer_reviewed",
  "stale",
  "scheduling",
  "interviewed",
]);

/** `stale` (expired without follow-up) is only ever put on people nobody has looked at. */
const STALE_FROM: ReadonlySet<ReviewStatus> = new Set(["received", "ai_reviewed", "pushed"]);

export type TransitionReason =
  /** The status moved to the requested one. */
  | "moved"
  /** A human re-opened a rejected or on-hold person. */
  | "reopened"
  /** A human forced the move, or a system actor closed the person through the REST `force` door. */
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
  /** The request's reason; a forced system close needs one. */
  reason?: string | null;
  /** The entry point offers the system `force` door (REST only). */
  allowSystemForce?: boolean;
};

export type TransitionDecision =
  | { ok: false; error: "actor_not_allowed" | "reason_required" }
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
  const forcedClose =
    actorKind === "system" &&
    input.force === true &&
    input.allowSystemForce === true &&
    SYSTEM_FORCE_TARGETS.includes(requested);
  if (!forcedClose && !ACTOR_ALLOWED_STATUSES[actorKind].includes(requested)) {
    return { ok: false, error: "actor_not_allowed" };
  }
  if (forcedClose && !input.reason?.trim()) return { ok: false, error: "reason_required" };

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
  const expiredHold = isHoldExpired(current, input.holdUntil, now);

  if (forcedClose) {
    if (SYSTEM_FORCE_FROM.has(current) || expiredHold) return move("forced");
    return stay("protected");
  }

  if (actorKind !== "human") {
    if (CLOSED_STATUSES.includes(current)) return stay("protected");
    if (current === "on_hold" && !expiredHold) return stay("protected");
    if (requested === current) return stay("same_status");
    if (requested === "stale") {
      // Not a judgment: only people nobody has looked at (or an expired hold) expire.
      return STALE_FROM.has(current) || expiredHold ? move("moved") : stay("protected");
    }
    if (current === "stale") {
      // A re-screen does not bring an expired person back; a push or an interview does.
      return requested === "received" || requested === "ai_reviewed" ? stay("protected") : move("moved");
    }
    // An expired hold reads as the start of the flow again.
    const currentRank = current === "on_hold" ? STATUS_RANK.received : STATUS_RANK[current];
    if (STATUS_RANK[requested] < currentRank) return stay("lower_rank");
    return move("moved");
  }

  // A human extending or setting a hold always writes the date.
  if (requested === "on_hold") return move("moved");
  if (requested === current) return stay("same_status");
  if (requested === "rejected" || requested === "hired" || requested === "hired_left" || requested === "stale") {
    return move("moved");
  }
  if (input.force) return move("forced");
  if (current === "on_hold" || current === "rejected" || current === "stale") return move("reopened");
  // `hired` and `hired_left` end the flow: a lower-rank review of such a person is only recorded.
  if (current === "hired" || current === "hired_left") return stay("lower_rank");
  return STATUS_RANK[requested] >= STATUS_RANK[current] ? move("moved") : stay("lower_rank");
}
