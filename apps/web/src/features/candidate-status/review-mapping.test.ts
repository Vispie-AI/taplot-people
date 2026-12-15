import { describe, expect, it } from "vitest";

import { isReviewOwnerEmail, parseReviewOwnerEmails, resolveReviewActorName, reviewRequestFor } from "./review-mapping";

const NOW = new Date("2026-12-01T00:00:00Z");
const owners = parseReviewOwnerEmails(" Owner@Example.test, second@example.test ,,");

describe("review owner emails", () => {
  it("parses comma-, semicolon-, or whitespace-separated lists, lower-cased and trimmed; empty means nobody", () => {
    expect([...owners]).toEqual(["owner@example.test", "second@example.test"]);
    expect([...parseReviewOwnerEmails(' "Alpha@Example.test"; beta@example.test \n gamma@example.test ')]).toEqual([
      "alpha@example.test",
      "beta@example.test",
      "gamma@example.test",
    ]);
    expect(parseReviewOwnerEmails(undefined).size).toBe(0);
    expect(parseReviewOwnerEmails("").size).toBe(0);
  });

  it("matches owner emails case-insensitively", () => {
    expect(isReviewOwnerEmail("  OWNER@example.test ", owners)).toBe(true);
    expect(isReviewOwnerEmail("other@example.test", owners)).toBe(false);
    expect(isReviewOwnerEmail("", owners)).toBe(false);
  });
});

describe("resolveReviewActorName", () => {
  it("uses the configured owner display name for matched owners even when the account name is generic", () => {
    expect(
      resolveReviewActorName({
        userName: "admin",
        userEmail: "admin@example.test",
        isOwner: true,
        ownerDisplayName: "  Workspace Owner  ",
      }),
    ).toBe("Workspace Owner");
  });

  it("falls back to user name or email when no owner display name is configured", () => {
    expect(
      resolveReviewActorName({
        userName: "Rae Reviewer",
        userEmail: "rae@example.test",
        isOwner: true,
        ownerDisplayName: "   ",
      }),
    ).toBe("Rae Reviewer");
    expect(
      resolveReviewActorName({
        userName: "   ",
        userEmail: "rae@example.test",
        isOwner: true,
        ownerDisplayName: undefined,
      }),
    ).toBe("rae@example.test");
  });

  it("never applies the owner display name to non-owners", () => {
    expect(
      resolveReviewActorName({
        userName: "Sam Interviewer",
        userEmail: "sam@example.test",
        isOwner: false,
        ownerDisplayName: "Workspace Owner",
      }),
    ).toBe("Sam Interviewer");
  });
});

describe("reviewRequestFor", () => {
  it("maps advance and do-not-advance to george_reviewed for a listed owner (case-insensitive)", () => {
    for (const verdict of ["advance", "reject"] as const) {
      expect(reviewRequestFor({ verdict, userEmail: "OWNER@example.test", ownerEmails: owners, now: NOW })).toEqual({
        status: "george_reviewed",
        verdict,
      });
    }
  });

  it("maps them to interviewer_reviewed for everyone else, and when no owner is configured", () => {
    for (const verdict of ["advance", "reject"] as const) {
      expect(reviewRequestFor({ verdict, userEmail: "someone@example.test", ownerEmails: owners, now: NOW })).toEqual({
        status: "interviewer_reviewed",
        verdict,
      });
      expect(
        reviewRequestFor({ verdict, userEmail: "owner@example.test", ownerEmails: new Set(), now: NOW }),
      ).toMatchObject({ status: "interviewer_reviewed" });
    }
  });

  it("never turns do-not-advance into the rejected status", () => {
    const request = reviewRequestFor({ verdict: "reject", userEmail: "owner@example.test", ownerEmails: owners, now: NOW });
    expect(request.status).not.toBe("rejected");
    expect(request.verdict).toBe("reject");
  });

  it("maps hold to on_hold for 30 days, for owners and others alike", () => {
    for (const userEmail of ["owner@example.test", "someone@example.test"]) {
      const request = reviewRequestFor({ verdict: "hold", userEmail, ownerEmails: owners, now: NOW });
      expect(request.status).toBe("on_hold");
      expect(request.verdict).toBe("hold");
      expect(request.holdUntil?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
    }
  });
});
