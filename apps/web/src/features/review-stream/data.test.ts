import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const bucketQueue: Array<Array<Record<string, unknown>>> = [];
  const callLog: Array<{ statuses?: string[]; limit?: number }> = [];
  const tableRows: Record<string, Array<Record<string, unknown>>> = {
    candidateAiScreenings: [],
    candidateBossProvenance: [],
    applications: [],
    candidateFiles: [],
    candidateStatusEvents: [],
    interviews: [],
  };
  return { bucketQueue, callLog, tableRows };
});

function makeBuilder(
  getRows: (entry: { statuses?: string[]; limit?: number }) => Array<Record<string, unknown>>,
) {
  let tableTag = "";
  const entry: { statuses?: string[]; limit?: number } = {};
  const builder: Record<string, unknown> = {
    from: vi.fn((tbl: { __table?: string }) => {
      tableTag = tbl?.__table ?? "";
      if (tableTag === "candidates") state.callLog.push(entry);
      return builder;
    }),
    innerJoin: vi.fn(() => builder),
    leftJoin: vi.fn(() => builder),
    where: vi.fn((expr: unknown) => {
      void expr;
      return builder;
    }),
    orderBy: vi.fn(() => builder),
    limit: vi.fn(async (n: number) => {
      entry.limit = n;
      return getRows({ ...entry, statuses: [tableTag] });
    }),
    then: (resolve: (val: unknown) => unknown) =>
      Promise.resolve(
        tableTag === "candidates"
          ? getRows({ ...entry, statuses: [tableTag] })
          : (state.tableRows[tableTag] ?? []),
      ).then(resolve),
  };
  return builder;
}

vi.mock("@/features/project-intel/service", () => ({
  getCachedIntelForKeys: vi.fn(async () => ({})),
  listSyncedCompanyNames: vi.fn(async () => []),
}));

vi.mock("@harly/db", () => {
  const mkTable = (table: string, cols: string[]) =>
    Object.fromEntries([
      ["__table", table],
      ...cols.map((c) => [c, { table, name: c }]),
    ]);

  return {
    candidates: mkTable("candidates", [
      "id",
      "workspaceId",
      "firstName",
      "lastName",
      "headline",
      "location",
      "email",
      "phone",
      "summary",
      "experienceEntries",
      "reviewStatus",
      "reviewStatusChangedAt",
      "reviewHoldUntil",
      "createdAt",
      "deletedAt",
      "anonymizedAt",
    ]),
    candidateAiScreenings: mkTable("candidateAiScreenings", [
      "candidateId",
      "verdict",
      "reason",
      "criteria",
      "sourceJobId",
      "jobId",
      "model",
      "screenedAt",
      "workspaceId",
    ]),
    candidateBossProvenance: mkTable("candidateBossProvenance", [
      "candidateId",
      "bossAccountLabel",
      "bossPosition",
      "workspaceId",
    ]),
    candidateFiles: mkTable("candidateFiles", [
      "id",
      "candidateId",
      "fileName",
      "fileUrl",
      "fileType",
      "parsedSummary",
      "parsedExperience",
      "createdAt",
      "workspaceId",
    ]),
    candidateStatusEvents: mkTable("candidateStatusEvents", [
      "id",
      "candidateId",
      "workspaceId",
      "actorKind",
      "actorName",
      "toStatus",
      "action",
      "verdict",
      "reason",
      "jobTitle",
      "occurredAt",
      "createdAt",
    ]),
    interviews: mkTable("interviews", ["id", "candidateId", "workspaceId", "status"]),
    applications: mkTable("applications", ["candidateId", "jobId", "workspaceId", "appliedAt"]),
    jobs: mkTable("jobs", ["id", "title"]),
    db: {
      select: vi.fn(() =>
        makeBuilder(() => {
          const next = state.bucketQueue.shift() ?? [];
          return next;
        }),
      ),
      selectDistinctOn: vi.fn(() => makeBuilder(() => [])),
    },
  };
});

vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ op: "and", args }),
  or: (...args: unknown[]) => ({ op: "or", args }),
  desc: (col: unknown) => ({ op: "desc", col }),
  eq: (a: unknown, b: unknown) => ({ op: "eq", a, b }),
  inArray: (col: unknown, vals: string[]) => ({ op: "inArray", col, vals }),
  isNull: (col: unknown) => ({ op: "isNull", col }),
  sql: Object.assign(() => ({}), { raw: () => ({}) }),
}));

import { hasPriorHumanOrInterviewActivity, loadFastReviewStream } from "./data";

function makeCandidate(overrides: Partial<Record<string, unknown>> & { id: string; firstName: string }) {
  const now = new Date("2026-12-09T12:00:00.000Z");
  return {
    lastName: "",
    headline: null,
    location: "上海",
    email: null,
    phone: null,
    summary: "Summary",
    experienceEntries: [],
    reviewStatus: "pushed",
    reviewStatusChangedAt: now,
    reviewHoldUntil: null,
    createdAt: now,
    ...overrides,
  };
}

describe("hasPriorHumanOrInterviewActivity", () => {
  it("ignores AI screening/push events and undone human reviews", () => {
    expect(
      hasPriorHumanOrInterviewActivity([
        { actorKind: "ai", toStatus: "pushed", action: "pushed" },
        { actorKind: "human", toStatus: "pushed", action: "review_undo" },
        { actorKind: "human", toStatus: "george_reviewed", action: "review" },
      ]),
    ).toBe(false);
  });

  it("flags human reviews, dispatch_now, and interview progression events", () => {
    expect(
      hasPriorHumanOrInterviewActivity([
        { actorKind: "ai", toStatus: "pushed", action: "pushed" },
        { actorKind: "human", toStatus: "george_reviewed", action: "review" },
      ]),
    ).toBe(true);
    expect(
      hasPriorHumanOrInterviewActivity([
        { actorKind: "system", toStatus: "scheduling", action: "interview_scheduling" },
      ]),
    ).toBe(true);
    expect(
      hasPriorHumanOrInterviewActivity([
        { actorKind: "system", toStatus: "interviewed", action: "interviewed" },
      ]),
    ).toBe(true);
  });
});

describe("loadFastReviewStream", () => {
  beforeEach(() => {
    state.bucketQueue.length = 0;
    state.callLog.length = 0;
    for (const k of Object.keys(state.tableRows)) state.tableRows[k] = [];
  });

  it("shows only clean pushed candidates in pending tabs, excluding interviews, prior human events, ai_reviewed, and expired holds", async () => {
    const cleanTop = "11111111-1111-4111-8111-111111111111";
    const cleanMaybe = "22222222-2222-4222-8222-222222222222";
    const hasInterview = "33333333-3333-4333-8333-333333333333";
    const hasHumanEv = "44444444-4444-4444-8444-444444444444";
    const aiOnly = "55555555-5555-4555-8555-555555555555";
    const expiredHold = "66666666-6666-4666-8666-666666666666";
    const undonePushed = "77777777-7777-4777-8777-777777777777";

    state.bucketQueue.push(
      [
        makeCandidate({ id: cleanTop, firstName: "CleanTop", reviewStatus: "pushed" }),
        makeCandidate({ id: cleanMaybe, firstName: "CleanMaybe", reviewStatus: "pushed" }),
        makeCandidate({ id: hasInterview, firstName: "AlreadyInterviewed", reviewStatus: "pushed" }),
        makeCandidate({ id: hasHumanEv, firstName: "AlreadyReviewed", reviewStatus: "pushed" }),
        makeCandidate({ id: aiOnly, firstName: "AiOnly", reviewStatus: "ai_reviewed" }),
        makeCandidate({
          id: expiredHold,
          firstName: "ExpiredHold",
          reviewStatus: "on_hold",
          reviewHoldUntil: new Date("2026-12-01T00:00:00.000Z"),
        }),
        makeCandidate({ id: undonePushed, firstName: "UndonePushed", reviewStatus: "pushed" }),
      ],
      [],
    );

    state.tableRows.candidateAiScreenings = [
      {
        candidateId: cleanTop,
        verdict: "strong",
        reason: "Top match",
        criteria: [],
        sourceJobId: "j1",
        jobTitle: "PM",
        model: "m",
        screenedAt: new Date("2026-12-09T12:00:00.000Z"),
      },
      {
        candidateId: cleanMaybe,
        verdict: "maybe",
        reason: "Maybe match",
        criteria: [],
        sourceJobId: "j1",
        jobTitle: "PM",
        model: "m",
        screenedAt: new Date("2026-12-09T12:00:00.000Z"),
      },
    ];
    state.tableRows.interviews = [{ candidateId: hasInterview }];
    state.tableRows.candidateStatusEvents = [
      {
        id: "ev-1",
        candidateId: hasHumanEv,
        actorKind: "human",
        actorName: "Reviewer",
        toStatus: "interviewer_reviewed",
        action: "review",
        verdict: "advance",
        reason: "First round",
        jobTitle: "PM",
        occurredAt: new Date("2026-12-09T10:00:00.000Z"),
      },
      {
        id: "ev-2",
        candidateId: undonePushed,
        actorKind: "human",
        actorName: "Owner",
        toStatus: "pushed",
        action: "review_undo",
        verdict: null,
        reason: "Undo",
        jobTitle: "PM",
        occurredAt: new Date("2026-12-09T11:05:00.000Z"),
      },
      {
        id: "ev-3",
        candidateId: undonePushed,
        actorKind: "human",
        actorName: "Owner",
        toStatus: "george_reviewed",
        action: "review",
        verdict: "advance",
        reason: "Reviewed",
        jobTitle: "PM",
        occurredAt: new Date("2026-12-09T11:02:00.000Z"),
      },
    ];

    const topRes = await loadFastReviewStream({
      workspaceId: "ws-1",
      tab: "pending_top",
      selectedCandidateId: "not-a-uuid",
    });

    expect(topRes.counts).toEqual({
      pending_top: 2,
      pending_maybe: 1,
      hold_expired: 1,
      pending_all: 3,
      reviewed: 2,
    });
    expect(topRes.items.map((i) => i.candidateId)).toEqual([cleanTop, undonePushed]);
    expect(topRes.selectedEvents).toEqual([]);
  });
});
