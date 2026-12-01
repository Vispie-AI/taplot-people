import { describe, expect, it } from "vitest";

import { parseReviewOwnerEmails, reviewRequestFor } from "./review-mapping";

const NOW = new Date("2026-12-01T00:00:00Z");
const owners = parseReviewOwnerEmails(" Owner@Example.test, second@example.test ,,");

describe("review owner emails", () => {
  it("parses a comma list, lower-cased and trimmed; empty means nobody", () => {
    expect([...owners]).toEqual(["owner@example.test", "second@example.test"]);
    expect(parseReviewOwnerEmails(undefined).size).toBe(0);
    expect(parseReviewOwnerEmails("").size).toBe(0);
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
