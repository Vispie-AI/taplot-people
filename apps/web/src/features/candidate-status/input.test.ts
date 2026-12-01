import { describe, expect, it } from "vitest";

import {
  CANDIDATE_REVIEW_STATUSES,
  STATUS_LABELS,
  batchSetRequestSchema,
  checkRequestSchema,
  parseStatusList,
  parseStatusTime,
  setStatusBodySchema,
  statusLabel,
} from "./input";

const body = { status: "pushed", actor: { kind: "ai", name: "screen-model" } };
const id = "6f0a1c3e-52a4-4f5e-9d0a-0f6f6d3f7a11";

describe("candidate status input", () => {
  it("has a product label for every status", () => {
    for (const status of CANDIDATE_REVIEW_STATUSES) expect(STATUS_LABELS[status].length).toBeGreaterThan(0);
    expect(statusLabel("on_hold")).toBe("搁置");
    expect(statusLabel("something_else")).toBe("something_else");
  });

  it("accepts a minimal set-status body and the full one", () => {
    expect(setStatusBodySchema.safeParse(body).success).toBe(true);
    expect(
      setStatusBodySchema.safeParse({
        status: "on_hold",
        actor: { kind: "human", name: "Rae Reviewer", id: "ou_rae" },
        action: "hold",
        verdict: "hold",
        reason: "Revisit after the launch",
        evidenceUrl: "https://chat.example.test/card/1",
        jobTitle: "Narrative designer",
        occurredAt: "2026-12-01T01:00:00Z",
        eventKey: "k1",
        holdUntil: "2027-01-01T00:00:00Z",
        force: false,
      }).success,
    ).toBe(true);
  });

  it("refuses unknown statuses, actor kinds, verdicts, action slugs, extra keys and non-web evidence links", () => {
    for (const bad of [
      { ...body, status: "approved" },
      { ...body, actor: { kind: "robot", name: "x" } },
      { ...body, actor: { kind: "ai", name: "" } },
      { ...body, verdict: "maybe" },
      { ...body, action: "Bad Slug" },
      { ...body, stage: "Hired" },
      { ...body, evidenceUrl: "javascript:alert(1)" },
      { ...body, evidenceUrl: "not a url" },
      { ...body, occurredAt: "yesterday" },
      { ...body, holdUntil: "2027-01-01T00:00:00Z" },
    ]) {
      expect(setStatusBodySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("limits the batch to 1..100 items that each name a candidate", () => {
    const item = { ...body, candidateId: id };
    expect(batchSetRequestSchema.safeParse({ items: [item] }).success).toBe(true);
    expect(batchSetRequestSchema.safeParse({ items: [] }).success).toBe(false);
    expect(batchSetRequestSchema.safeParse({ items: Array(101).fill(item) }).success).toBe(false);
    expect(batchSetRequestSchema.safeParse({ items: [body] }).success).toBe(false);
  });

  it("limits the check to 1..200 items and validates identifiers", () => {
    expect(checkRequestSchema.safeParse({ intent: "push", items: [{ name: "Ada Lovelace" }] }).success).toBe(true);
    expect(checkRequestSchema.safeParse({ items: Array(201).fill({ name: "x" }) }).success).toBe(false);
    expect(checkRequestSchema.safeParse({ items: [{ sha256: "abc" }] }).success).toBe(false);
    expect(checkRequestSchema.safeParse({ items: [{ newInfo: { kind: "gossip", note: "x" } }] }).success).toBe(false);
    expect(
      checkRequestSchema.safeParse({
        items: [{ candidateId: id, newInfo: { kind: "new_resume", note: "v2" }, confirmedDistinctFrom: [id] }],
      }).success,
    ).toBe(true);
  });

  it("reads a plain date as that day in Asia/Shanghai, and a status list strictly", () => {
    expect(parseStatusTime("2026-11-26")!.toISOString()).toBe("2026-11-25T16:00:00.000Z");
    expect(parseStatusTime("2026-11-26T01:02:03Z")!.toISOString()).toBe("2026-11-26T01:02:03.000Z");
    expect(parseStatusTime("nope")).toBeUndefined();
    expect(parseStatusList("pushed, george_reviewed,pushed")).toEqual(["pushed", "george_reviewed"]);
    expect(parseStatusList("pushed,bogus")).toBe("invalid");
    expect(parseStatusList(undefined)).toEqual([]);
  });
});
