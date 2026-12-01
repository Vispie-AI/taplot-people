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

/** Which requested statuses move the candidate, per current status (SPEC section 3 and addendum 2). */
const NONE: ReviewStatus[] = [];
const AI_MOVES: Record<ReviewStatus, ReviewStatus[]> = {
  received: ["ai_reviewed", "pushed", "stale"],
  ai_reviewed: ["pushed", "stale"],
  pushed: ["stale"],
  george_reviewed: NONE,
  interviewer_reviewed: NONE,
  scheduling: NONE,
  interviewed: NONE,
  rejected: NONE,
  hired: NONE,
  hired_left: NONE,
  // a re-screen does not bring an expired person back; a push does
  stale: ["pushed"],
  on_hold: NONE,
};
const SYSTEM_MOVES: Record<ReviewStatus, ReviewStatus[]> = {
  received: ["ai_reviewed", "pushed", "scheduling", "interviewed", "stale"],
  ai_reviewed: ["pushed", "scheduling", "interviewed", "stale"],
  pushed: ["scheduling", "interviewed", "stale"],
  george_reviewed: ["scheduling", "interviewed"],
  interviewer_reviewed: ["scheduling", "interviewed"],
  scheduling: ["interviewed"],
  interviewed: NONE,
  rejected: NONE,
  hired: NONE,
  hired_left: NONE,
  stale: ["pushed", "scheduling", "interviewed"],
  on_hold: NONE,
};
const HUMAN_MOVES: Record<ReviewStatus, ReviewStatus[]> = {
  received: ["ai_reviewed", "pushed", "george_reviewed", "interviewer_reviewed", "scheduling", "interviewed", "rejected", "hired", "hired_left", "stale", "on_hold"],
  ai_reviewed: ["pushed", "george_reviewed", "interviewer_reviewed", "scheduling", "interviewed", "rejected", "hired", "hired_left", "stale", "on_hold"],
  pushed: ["george_reviewed", "interviewer_reviewed", "scheduling", "interviewed", "rejected", "hired", "hired_left", "stale", "on_hold"],
  george_reviewed: ["interviewer_reviewed", "scheduling", "interviewed", "rejected", "hired", "hired_left", "stale", "on_hold"],
  interviewer_reviewed: ["scheduling", "interviewed", "rejected", "hired", "hired_left", "stale", "on_hold"],
  scheduling: ["interviewed", "rejected", "hired", "hired_left", "stale", "on_hold"],
  interviewed: ["rejected", "hired", "hired_left", "stale", "on_hold"],
  // Re-opening: any other status.
  rejected: S.filter((status) => status !== "rejected"),
  // Only a final decision, stale or a hold moves a closed person without force.
  hired: ["rejected", "hired_left", "stale", "on_hold"],
  hired_left: ["rejected", "hired", "stale", "on_hold"],
  stale: S.filter((status) => status !== "stale"),
  on_hold: [...S],
};

const ALLOWED: Record<ActorKind, readonly ReviewStatus[]> = {
  ai: ["received", "ai_reviewed", "pushed", "stale"],
  system: ["received", "ai_reviewed", "pushed", "scheduling", "interviewed", "stale"],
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

describe("decideTransition: stale", () => {
  it("is recorded without moving for ai and system unless the person was untouched", () => {
    for (const actor of ["ai", "system"] as const) {
      for (const current of ["george_reviewed", "interviewer_reviewed", "rejected", "hired", "hired_left"] as const) {
        expect(decide(actor, current, "stale"), `${actor} ${current}`).toMatchObject({ changed: false, reason: "protected" });
      }
      expect(decide(actor, "stale", "stale")).toMatchObject({ changed: false, reason: "same_status" });
      expect(decide(actor, "on_hold", "stale", { holdUntil: FUTURE })).toMatchObject({ changed: false, reason: "protected" });
      expect(decide(actor, "on_hold", "stale", { holdUntil: PAST })).toMatchObject({ changed: true, nextStatus: "stale" });
    }
    expect(decide("system", "scheduling", "stale")).toMatchObject({ changed: false, reason: "protected" });
    expect(decide("system", "interviewed", "stale")).toMatchObject({ changed: false, reason: "protected" });
  });

  it("does not come back through an ai re-screen, but does through a push, or any human move", () => {
    expect(decide("ai", "stale", "received")).toMatchObject({ changed: false, reason: "protected" });
    expect(decide("ai", "stale", "ai_reviewed")).toMatchObject({ changed: false, reason: "protected" });
    expect(decide("ai", "stale", "pushed")).toMatchObject({ changed: true, nextStatus: "pushed" });
    expect(decide("system", "stale", "interviewed")).toMatchObject({ changed: true });
    expect(decide("human", "stale", "received")).toMatchObject({ changed: true, reason: "reopened" });
    expect(decide("human", "stale", "pushed")).toMatchObject({ changed: true, reason: "reopened" });
  });

  it("is always a move for a human, like rejected", () => {
    for (const current of S) {
      if (current === "stale") continue;
      expect(decide("human", current, "stale"), current).toMatchObject({ changed: true, nextStatus: "stale" });
    }
  });
});

describe("decideTransition: the system force door", () => {
  const door = { force: true, allowSystemForce: true, reason: "Rejection letter sent on 2026-03-01" };
  const TARGETS = ["rejected", "hired", "hired_left"] as const;
  const MOVABLE: ReviewStatus[] = [
    "received", "ai_reviewed", "pushed", "george_reviewed", "interviewer_reviewed", "stale", "scheduling", "interviewed",
  ];

  it("lets system close a person no human has closed (a human review does not block it), for rejected, hired and hired_left only", () => {
    for (const current of MOVABLE) {
      for (const requested of TARGETS) {
        expect(decide("system", current, requested, door), `${current} -> ${requested}`).toMatchObject({
          ok: true,
          changed: true,
          reason: "forced",
          nextStatus: requested,
        });
      }
    }
  });

  it("only records the event once a human closed the person or a hold is running", () => {
    for (const current of ["rejected", "hired", "hired_left", "on_hold"] as const) {
      for (const requested of TARGETS) {
        expect(decide("system", current, requested, { ...door, holdUntil: FUTURE }), `${current} -> ${requested}`).toMatchObject({
          ok: true,
          changed: false,
          reason: "protected",
        });
      }
    }
    expect(decide("system", "on_hold", "hired", { ...door, holdUntil: PAST })).toMatchObject({ changed: true, reason: "forced" });
  });

  it("needs force, the door and a reason", () => {
    expect(decide("system", "received", "hired", { allowSystemForce: true, reason: "Employee record" })).toEqual({ ok: false, error: "actor_not_allowed" });
    expect(decide("system", "received", "hired", { force: true, reason: "Employee record" })).toEqual({ ok: false, error: "actor_not_allowed" });
    expect(decide("system", "received", "hired", { ...door, reason: undefined })).toEqual({ ok: false, error: "reason_required" });
    expect(decide("system", "received", "hired", { ...door, reason: "   " })).toEqual({ ok: false, error: "reason_required" });
  });

  it("never opens for ai, and never widens what system may ask for beyond the three closes", () => {
    for (const requested of TARGETS) {
      expect(decide("ai", "received", requested, door)).toEqual({ ok: false, error: "actor_not_allowed" });
    }
    for (const requested of ["george_reviewed", "interviewer_reviewed", "on_hold"] as const) {
      expect(decide("system", "received", requested, door)).toEqual({ ok: false, error: "actor_not_allowed" });
    }
    // ordinary system requests are unchanged by the flag
    expect(decide("system", "received", "pushed", door)).toMatchObject({ changed: true, reason: "moved" });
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
