import { describe, expect, it } from "vitest";

import { CANDIDATE_REVIEW_STATUSES, type ActorKind, type ReviewStatus } from "./input";
import { decideTransition, defaultHoldUntil, isHoldExpired, type TransitionInput } from "./rules";

const NOW = new Date("2026-12-01T00:00:00Z");
const FUTURE = new Date("2026-12-20T00:00:00Z");
const PAST = new Date("2026-11-20T00:00:00Z");
const S = CANDIDATE_REVIEW_STATUSES;

function decide(
  actorKind: ActorKind,
  current: ReviewStatus,
  requested: ReviewStatus,
  extra: Partial<TransitionInput> = {},
) {
  return decideTransition({
    current,
    requested,
    actorKind,
    now: NOW,
    occurredAt: NOW,
    holdUntil: current === "on_hold" ? FUTURE : null,
    ...extra,
  });
}

/** Which requested statuses move the candidate, per current status (SPEC section 3). */
const AI_MOVES: Record<ReviewStatus, ReviewStatus[]> = {
  received: ["ai_reviewed", "pushed"],
  ai_reviewed: ["pushed"],
  pushed: [],
  george_reviewed: [],
  interviewer_reviewed: [],
  scheduling: [],
  interviewed: [],
  rejected: [],
  hired: [],
  on_hold: [],
};
const SYSTEM_MOVES: Record<ReviewStatus, ReviewStatus[]> = {
  received: ["ai_reviewed", "pushed", "scheduling", "interviewed"],
  ai_reviewed: ["pushed", "scheduling", "interviewed"],
  pushed: ["scheduling", "interviewed"],
  george_reviewed: ["scheduling", "interviewed"],
  interviewer_reviewed: ["scheduling", "interviewed"],
  scheduling: ["interviewed"],
  interviewed: [],
  rejected: [],
  hired: [],
  on_hold: [],
};
const HUMAN_MOVES: Record<ReviewStatus, ReviewStatus[]> = {
  received: ["ai_reviewed", "pushed", "george_reviewed", "interviewer_reviewed", "scheduling", "interviewed", "rejected", "hired", "on_hold"],
  ai_reviewed: ["pushed", "george_reviewed", "interviewer_reviewed", "scheduling", "interviewed", "rejected", "hired", "on_hold"],
  pushed: ["george_reviewed", "interviewer_reviewed", "scheduling", "interviewed", "rejected", "hired", "on_hold"],
  george_reviewed: ["interviewer_reviewed", "scheduling", "interviewed", "rejected", "hired", "on_hold"],
  interviewer_reviewed: ["scheduling", "interviewed", "rejected", "hired", "on_hold"],
  scheduling: ["interviewed", "rejected", "hired", "on_hold"],
  interviewed: ["rejected", "hired", "on_hold"],
  // Re-opening: any non-terminal status, plus hired and a hold.
  rejected: ["received", "ai_reviewed", "pushed", "george_reviewed", "interviewer_reviewed", "scheduling", "interviewed", "hired", "on_hold"],
  // Only a final decision or a hold moves a hired person without force.
  hired: ["rejected", "on_hold"],
  on_hold: [...S],
};

const ALLOWED: Record<ActorKind, readonly ReviewStatus[]> = {
  ai: ["received", "ai_reviewed", "pushed"],
  system: ["received", "ai_reviewed", "pushed", "scheduling", "interviewed"],
  human: S,
};
const MOVES: Record<ActorKind, Record<ReviewStatus, ReviewStatus[]>> = {
  ai: AI_MOVES,
  system: SYSTEM_MOVES,
  human: HUMAN_MOVES,
};

describe("decideTransition: every actor kind x current status x requested status", () => {
  for (const actor of ["ai", "system", "human"] as const) {
    describe(actor, () => {
      for (const current of S) {
        it(`current ${current}`, () => {
          for (const requested of S) {
            const decision = decide(actor, current, requested);
            const label = `${actor}: ${current} -> ${requested}`;
            if (!ALLOWED[actor].includes(requested)) {
              expect(decision, label).toEqual({ ok: false, error: "actor_not_allowed" });
              continue;
            }
            expect(decision.ok, label).toBe(true);
            if (!decision.ok) continue;
            const moves = MOVES[actor][current].includes(requested);
            expect(decision.changed, label).toBe(moves);
            expect(decision.nextStatus, label).toBe(moves ? requested : current);
          }
        });
      }
    });
  }

  it("lets ai and system start again from an expired hold, but never from an unexpired one", () => {
    for (const actor of ["ai", "system"] as const) {
      for (const requested of ALLOWED[actor]) {
        const expired = decide(actor, "on_hold", requested, { holdUntil: PAST });
        expect(expired.ok && expired.changed, `${actor} ${requested} expired`).toBe(true);
        const open = decide(actor, "on_hold", requested, { holdUntil: FUTURE });
        expect(open.ok && open.changed, `${actor} ${requested} unexpired`).toBe(false);
        expect(open.ok && open.reason).toBe("protected");
      }
    }
  });
});

describe("decideTransition details", () => {
  it("names the reason for a refusal to move", () => {
    expect(decide("ai", "pushed", "ai_reviewed")).toMatchObject({ changed: false, reason: "lower_rank" });
    expect(decide("ai", "pushed", "pushed")).toMatchObject({ changed: false, reason: "same_status" });
    expect(decide("ai", "rejected", "ai_reviewed")).toMatchObject({ changed: false, reason: "protected" });
    expect(decide("system", "hired", "interviewed")).toMatchObject({ changed: false, reason: "protected" });
    expect(decide("human", "interviewed", "george_reviewed")).toMatchObject({ changed: false, reason: "lower_rank" });
    expect(decide("human", "hired", "george_reviewed")).toMatchObject({ changed: false, reason: "lower_rank" });
    expect(decide("human", "pushed", "pushed")).toMatchObject({ changed: false, reason: "same_status" });
    expect(decide("human", "rejected", "pushed")).toMatchObject({ changed: true, reason: "reopened" });
    expect(decide("human", "on_hold", "george_reviewed")).toMatchObject({ changed: true, reason: "reopened" });
  });

  it("lets a human force any non-terminal move, including backwards and out of hired", () => {
    expect(decide("human", "interviewed", "george_reviewed", { force: true })).toMatchObject({
      changed: true,
      reason: "forced",
      nextStatus: "george_reviewed",
    });
    expect(decide("human", "hired", "received", { force: true })).toMatchObject({ changed: true, nextStatus: "received" });
    // force never widens what ai and system may ask for or do
    expect(decide("ai", "pushed", "received", { force: true })).toMatchObject({ changed: false });
    expect(decide("ai", "pushed", "hired", { force: true })).toEqual({ ok: false, error: "actor_not_allowed" });
    expect(decide("system", "hired", "scheduling", { force: true })).toMatchObject({ changed: false });
  });

  it("sets the hold date: given, or occurredAt + 30 days; clears it when leaving the hold", () => {
    const given = new Date("2026-12-31T00:00:00Z");
    expect(decide("human", "pushed", "on_hold", { requestedHoldUntil: given })).toMatchObject({
      changed: true,
      nextStatus: "on_hold",
      nextHoldUntil: given,
    });
    const defaulted = decide("human", "pushed", "on_hold");
    expect(defaulted.ok && defaulted.nextHoldUntil?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
    expect(defaultHoldUntil(new Date("2026-01-01T00:00:00Z")).toISOString()).toBe("2026-01-31T00:00:00.000Z");
    expect(decide("human", "on_hold", "george_reviewed")).toMatchObject({ nextHoldUntil: null });
    // asking for a hold again extends it
    expect(decide("human", "on_hold", "on_hold", { requestedHoldUntil: given })).toMatchObject({
      changed: true,
      nextHoldUntil: given,
    });
    // a recorded-only event keeps the stored hold date
    expect(decide("ai", "on_hold", "ai_reviewed")).toMatchObject({ changed: false, nextHoldUntil: FUTURE });
  });

  it("reads a hold as expired once holdUntil has passed", () => {
    expect(isHoldExpired("on_hold", PAST, NOW)).toBe(true);
    expect(isHoldExpired("on_hold", NOW, NOW)).toBe(true);
    expect(isHoldExpired("on_hold", FUTURE, NOW)).toBe(false);
    expect(isHoldExpired("on_hold", null, NOW)).toBe(false);
    expect(isHoldExpired("pushed", PAST, NOW)).toBe(false);
  });
});
