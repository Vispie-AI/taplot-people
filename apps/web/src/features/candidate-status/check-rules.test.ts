import { describe, expect, it } from "vitest";

import {
  decideCheckItem,
  decidePush,
  mergeMatches,
  nameMatches,
  normalizeName,
  personNameKeys,
  type CheckMatch,
  type MatchedBy,
} from "./check-rules";
import { CANDIDATE_REVIEW_STATUSES, type ReviewStatus } from "./input";

const NOW = new Date("2026-12-01T00:00:00Z");
const PAST = new Date("2026-11-01T00:00:00Z");
const FUTURE = new Date("2026-12-20T00:00:00Z");
const NEW_INFO = { kind: "new_resume" as const, note: "Updated resume with two shipped titles" };

const EXPECTED: Record<ReviewStatus, { decision: string; reason: string; withNewInfo: { decision: string; reason: string } }> = {
  received: { decision: "allow", reason: "new", withNewInfo: { decision: "allow", reason: "new" } },
  ai_reviewed: { decision: "allow", reason: "new", withNewInfo: { decision: "allow", reason: "new" } },
  pushed: { decision: "block", reason: "already_pushed", withNewInfo: { decision: "resubmit", reason: "new_info" } },
  george_reviewed: { decision: "block", reason: "already_reviewed", withNewInfo: { decision: "resubmit", reason: "new_info" } },
  interviewer_reviewed: { decision: "block", reason: "already_reviewed", withNewInfo: { decision: "resubmit", reason: "new_info" } },
  scheduling: { decision: "block", reason: "in_interview_process", withNewInfo: { decision: "block", reason: "in_interview_process" } },
  interviewed: { decision: "block", reason: "in_interview_process", withNewInfo: { decision: "block", reason: "in_interview_process" } },
  rejected: { decision: "block", reason: "closed", withNewInfo: { decision: "resubmit", reason: "new_info" } },
  hired: { decision: "block", reason: "closed", withNewInfo: { decision: "block", reason: "closed" } },
  hired_left: { decision: "block", reason: "closed", withNewInfo: { decision: "resubmit", reason: "new_info" } },
  stale: { decision: "allow", reason: "stale", withNewInfo: { decision: "allow", reason: "stale" } },
  on_hold: { decision: "block", reason: "on_hold", withNewInfo: { decision: "resubmit", reason: "new_info" } },
};

describe("decidePush", () => {
  for (const status of CANDIDATE_REVIEW_STATUSES) {
    it(`${status}: by status, with new info, and with an empty note`, () => {
      const holdUntil = status === "on_hold" ? FUTURE : null;
      const expected = EXPECTED[status];
      expect(decidePush({ status, holdUntil, now: NOW })).toEqual({ decision: expected.decision, reason: expected.reason });
      expect(decidePush({ status, holdUntil, now: NOW, newInfo: NEW_INFO })).toEqual(expected.withNewInfo);
      expect(decidePush({ status, holdUntil, now: NOW, newInfo: { kind: "new_fact", note: "   " } })).toEqual({
        decision: expected.decision,
        reason: expected.reason,
      });
    });
  }

  it("allows a stale person, and lets a person who has left be resubmitted but never one still employed", () => {
    expect(decidePush({ status: "stale", holdUntil: null, now: NOW })).toEqual({ decision: "allow", reason: "stale" });
    expect(decidePush({ status: "hired_left", holdUntil: null, now: NOW, newInfo: NEW_INFO })).toEqual({ decision: "resubmit", reason: "new_info" });
    expect(decidePush({ status: "hired", holdUntil: null, now: NOW, newInfo: NEW_INFO })).toEqual({ decision: "block", reason: "closed" });
  });

  it("allows a hold that has passed holdUntil, with or without new info", () => {
    expect(decidePush({ status: "on_hold", holdUntil: PAST, now: NOW })).toEqual({ decision: "allow", reason: "hold_expired" });
    expect(decidePush({ status: "on_hold", holdUntil: PAST, now: NOW, newInfo: NEW_INFO })).toEqual({
      decision: "allow",
      reason: "hold_expired",
    });
  });
});

type Subject = { candidateId: string; status: ReviewStatus; holdUntil: Date | null };
function match(candidateId: string, status: ReviewStatus, matchedBy: MatchedBy, holdUntil: Date | null = null): CheckMatch<Subject> {
  return { candidateId, status, holdUntil, matchedBy };
}

describe("decideCheckItem", () => {
  it("is unknown / not_found when nobody matches", () => {
    expect(decideCheckItem({ now: NOW, strong: [], byName: [] })).toEqual({
      decision: "unknown",
      reason: "not_found",
      primary: null,
      matches: [],
    });
  });

  it("counts one person once when several identifiers point at them, reporting the strongest", () => {
    const outcome = decideCheckItem({
      now: NOW,
      strong: [match("a", "pushed", "email"), match("a", "pushed", "id"), match("a", "pushed", "phone")],
      byName: [],
    });
    expect(outcome).toMatchObject({ decision: "block", reason: "already_pushed" });
    expect(outcome.matches).toEqual([match("a", "pushed", "id")]);
    expect(mergeMatches([match("a", "received", "name"), match("a", "received", "sha256")])[0]!.matchedBy).toBe("sha256");
  });

  it("allows a known person who is only received or ai_reviewed", () => {
    expect(decideCheckItem({ now: NOW, strong: [match("a", "ai_reviewed", "sha256")], byName: [] })).toMatchObject({
      decision: "allow",
      reason: "new",
    });
  });

  it("returns resubmit for a blocked person when new info is given, except scheduling, interviewed and hired", () => {
    const run = (status: ReviewStatus) =>
      decideCheckItem({ now: NOW, newInfo: NEW_INFO, strong: [match("a", status, "id")], byName: [] });
    expect(run("george_reviewed")).toMatchObject({ decision: "resubmit", reason: "new_info" });
    expect(run("scheduling")).toMatchObject({ decision: "block", reason: "in_interview_process" });
    expect(run("hired")).toMatchObject({ decision: "block", reason: "closed" });
  });

  it("blocks a new-looking person when another candidate with the same name is already pushed", () => {
    const outcome = decideCheckItem({
      now: NOW,
      strong: [match("new", "received", "email")],
      byName: [match("new", "received", "name"), match("old", "pushed", "name")],
    });
    expect(outcome).toMatchObject({ decision: "block", reason: "suspected_duplicate" });
    expect(outcome.primary?.candidateId).toBe("new");
    expect(outcome.matches.map((m) => m.candidateId)).toEqual(["old", "new"]);
  });

  it("does not suspect a same-name candidate the caller confirmed as different, or one who may be pushed", () => {
    const base = { now: NOW, strong: [match("new", "received", "id")] };
    expect(
      decideCheckItem({ ...base, confirmedDistinctFrom: ["old"], byName: [match("old", "pushed", "name")] }),
    ).toMatchObject({ decision: "allow", reason: "new" });
    expect(decideCheckItem({ ...base, byName: [match("old", "received", "name")] })).toMatchObject({ decision: "allow" });
    expect(decideCheckItem({ ...base, byName: [match("old", "on_hold", "name", PAST)] })).toMatchObject({
      decision: "allow",
    });
    expect(decideCheckItem({ ...base, byName: [match("old", "on_hold", "name", FUTURE)] })).toMatchObject({
      decision: "block",
      reason: "suspected_duplicate",
    });
  });

  it("treats a name that matches exactly one candidate as that candidate", () => {
    expect(decideCheckItem({ now: NOW, strong: [], byName: [match("a", "george_reviewed", "name")] })).toMatchObject({
      decision: "block",
      reason: "already_reviewed",
    });
    expect(decideCheckItem({ now: NOW, strong: [], byName: [match("a", "received", "name")] })).toMatchObject({
      decision: "allow",
    });
  });

  it("uses the most advanced status among several name matches and lists them all", () => {
    const outcome = decideCheckItem({
      now: NOW,
      strong: [],
      byName: [match("a", "received", "name"), match("b", "interviewed", "name"), match("c", "pushed", "name")],
    });
    expect(outcome).toMatchObject({ decision: "block", reason: "in_interview_process" });
    expect(outcome.primary?.candidateId).toBe("b");
    expect(outcome.matches).toHaveLength(3);
  });

  it("treats a stale person as barely started when ranking same-name matches", () => {
    const outcome = decideCheckItem({
      now: NOW,
      strong: [],
      byName: [match("a", "stale", "name"), match("b", "pushed", "name")],
    });
    expect(outcome.primary?.candidateId).toBe("b");
    const only = decideCheckItem({ now: NOW, strong: [match("a", "stale", "id")], byName: [] });
    expect(only).toMatchObject({ decision: "allow", reason: "stale" });
  });

  it("ranks a closed or held person above an interview in progress, and an expired hold as barely started", () => {
    const outcome = decideCheckItem({
      now: NOW,
      strong: [],
      byName: [match("a", "interviewed", "name"), match("b", "rejected", "name")],
    });
    expect(outcome.primary?.candidateId).toBe("b");
    const expired = decideCheckItem({
      now: NOW,
      strong: [],
      byName: [match("a", "on_hold", "name", PAST), match("b", "ai_reviewed", "name")],
    });
    expect(expired.decision).toBe("allow");
  });
});

describe("name matching", () => {
  it("normalizes whitespace (including ideographic spaces) and case", () => {
    expect(normalizeName("  Ada \u3000 LOVELACE ")).toBe("adalovelace");
  });

  it("matches the full name in either order", () => {
    expect(nameMatches("Ada Lovelace", "Ada", "Lovelace")).toBe(true);
    expect(nameMatches("lovelace ada", "Ada", "Lovelace")).toBe(true);
    expect(nameMatches("AdaLovelace", "Ada", "Lovelace")).toBe(true);
  });

  it("matches a whole display name stored in firstName, with or without a romanised suffix", () => {
    expect(nameMatches("李嘉文", "李嘉文", "")).toBe(true);
    expect(nameMatches("李嘉文", "李嘉文 JIAWEN LI", "")).toBe(true);
    expect(nameMatches("李嘉文 Jiawen Li", "李嘉文 JIAWEN LI", "")).toBe(true);
    expect(personNameKeys("李嘉文 JIAWEN LI", "")).toContain("李嘉文");
  });

  it("stays exact: no substring or fuzzy matches", () => {
    expect(nameMatches("李嘉", "李嘉文 JIAWEN LI", "")).toBe(false);
    expect(nameMatches("李嘉文文", "李嘉文", "")).toBe(false);
    expect(nameMatches("Ada", "Ada", "Lovelace")).toBe(false);
    expect(nameMatches("Jiawen", "李嘉文 JIAWEN LI", "")).toBe(false);
    expect(nameMatches("   ", "", "")).toBe(false);
    // the CJK shortcut applies to the leading run only
    expect(nameMatches("嘉文", "李嘉文", "")).toBe(false);
    expect(nameMatches("文", "Li 李嘉文", "")).toBe(false);
  });
});
