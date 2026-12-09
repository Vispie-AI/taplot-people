import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const bucketResults: Array<Array<Record<string, unknown>>> = [];
  const callLog: Array<{ statuses: string[]; limit: number | null }> = [];
  return { bucketResults, callLog };
});

function makeBuilder(resultRows: Array<Record<string, unknown>>, onLimit?: (n: number) => void) {
  const builder: Record<string, unknown> = {
    from: vi.fn(() => builder),
    innerJoin: vi.fn(() => builder),
    leftJoin: vi.fn(() => builder),
    where: vi.fn((expr: unknown) => {
      void expr;
      return builder;
    }),
    orderBy: vi.fn(() => builder),
    limit: vi.fn(async (n: number) => {
      onLimit?.(n);
      return resultRows;
    }),
    then: (resolve: (val: unknown) => unknown) => Promise.resolve(resultRows).then(resolve),
  };
  return builder;
}

vi.mock("@harly/db", () => {
  const mkCol = (name: string) => ({ name });
  return {
    candidates: {
      id: mkCol("id"),
      workspaceId: mkCol("workspaceId"),
      firstName: mkCol("firstName"),
      lastName: mkCol("lastName"),
      headline: mkCol("headline"),
      location: mkCol("location"),
      email: mkCol("email"),
      phone: mkCol("phone"),
      summary: mkCol("summary"),
      experienceEntries: mkCol("experienceEntries"),
      reviewStatus: mkCol("reviewStatus"),
      reviewStatusChangedAt: mkCol("reviewStatusChangedAt"),
      reviewHoldUntil: mkCol("reviewHoldUntil"),
      createdAt: mkCol("createdAt"),
      deletedAt: mkCol("deletedAt"),
      anonymizedAt: mkCol("anonymizedAt"),
    },
    candidateAiScreenings: {
      candidateId: mkCol("candidateId"),
      verdict: mkCol("verdict"),
      reason: mkCol("reason"),
      criteria: mkCol("criteria"),
      sourceJobId: mkCol("sourceJobId"),
      jobId: mkCol("jobId"),
      model: mkCol("model"),
      screenedAt: mkCol("screenedAt"),
      workspaceId: mkCol("workspaceId"),
    },
    candidateBossProvenance: {
      candidateId: mkCol("candidateId"),
      bossAccountLabel: mkCol("bossAccountLabel"),
      bossPosition: mkCol("bossPosition"),
      workspaceId: mkCol("workspaceId"),
    },
    candidateFiles: {
      id: mkCol("id"),
      candidateId: mkCol("candidateId"),
      fileName: mkCol("fileName"),
      fileUrl: mkCol("fileUrl"),
      fileType: mkCol("fileType"),
      parsedSummary: mkCol("parsedSummary"),
      parsedExperience: mkCol("parsedExperience"),
      createdAt: mkCol("createdAt"),
      workspaceId: mkCol("workspaceId"),
    },
    candidateStatusEvents: {
      id: mkCol("id"),
      candidateId: mkCol("candidateId"),
      workspaceId: mkCol("workspaceId"),
      actorKind: mkCol("actorKind"),
      occurredAt: mkCol("occurredAt"),
      createdAt: mkCol("createdAt"),
    },
    applications: {
      candidateId: mkCol("candidateId"),
      jobId: mkCol("jobId"),
      workspaceId: mkCol("workspaceId"),
      appliedAt: mkCol("appliedAt"),
    },
    jobs: {
      id: mkCol("id"),
      title: mkCol("title"),
    },
    db: {
      select: vi.fn(() => {
        const idx = state.callLog.length;
        const nextRows = state.bucketResults[idx] ?? [];
        const entry = { statuses: [] as string[], limit: null as number | null };
        state.callLog.push(entry);
        return makeBuilder(nextRows, (n) => {
          entry.limit = n;
        });
      }),
      selectDistinctOn: vi.fn(() => makeBuilder([])),
    },
  };
});

vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ op: "and", args }),
  desc: (col: unknown) => ({ op: "desc", col }),
  eq: (a: unknown, b: unknown) => ({ op: "eq", a, b }),
  inArray: (col: unknown, vals: string[]) => ({ op: "inArray", col, vals }),
  isNull: (col: unknown) => ({ op: "isNull", col }),
  sql: () => ({ op: "sql" }),
}));

vi.mock("@/features/project-intel/service", () => ({
  getCachedIntelForKeys: vi.fn(async () => ({})),
  listSyncedCompanyNames: vi.fn(async () => []),
}));

import { loadFastReviewStream } from "./data";

function fakeRow(id: string, status: string, holdUntil: Date | null = null) {
  const now = new Date("2026-12-08T12:00:00Z");
  return {
    id,
    firstName: "Synthetic",
    lastName: id.slice(0, 6),
    headline: "Game Designer",
    location: "Shenzhen",
    email: null,
    phone: null,
    summary: "Shipped mobile title",
    experienceEntries: [],
    reviewStatus: status,
    reviewStatusChangedAt: now,
    reviewHoldUntil: holdUntil,
    createdAt: now,
  };
}

describe("loadFastReviewStream", () => {
  beforeEach(() => {
    state.bucketResults.length = 0;
    state.callLog.length = 0;
  });

  it("queries active pushed and on_hold buckets separately so large ai_reviewed/rejected pools never hide expired holds", async () => {
    const expiredHold = fakeRow("11111111-1111-4111-8111-111111111111", "on_hold", new Date("2026-12-01T00:00:00Z"));
    const pushedCandidate = fakeRow("22222222-2222-4222-8222-222222222222", "pushed");
    const aiReviewedCandidate = fakeRow("33333333-3333-4333-8333-333333333333", "ai_reviewed");
    const rejectedCandidate = fakeRow("44444444-4444-4444-8444-444444444444", "rejected");

    // 0: active bucket (pushed, on_hold, george_reviewed), 1: ai_reviewed bucket, 2: history bucket
    state.bucketResults.push([expiredHold, pushedCandidate], [aiReviewedCandidate], [rejectedCandidate]);

    const res = await loadFastReviewStream({
      workspaceId: "ws-synthetic",
      tab: "hold_expired",
    });

    expect(state.callLog.slice(0, 3).map((c) => c.limit)).toEqual([1000, 500, 300]);
    expect(res.counts.hold_expired).toBe(1);
    expect(res.counts.pending_top).toBe(1); // pushedCandidate (expiredHold without strong screening stays in hold_expired / pending_all)
    expect(res.counts.pending_all).toBe(3); // pushed + expiredHold + ai_reviewed
    expect(res.items.map((i) => i.candidateId)).toEqual([expiredHold.id]);
  });

  it("ignores malformed selectedCandidateId query strings instead of throwing UUID SQL errors", async () => {
    const pushedCandidate = fakeRow("22222222-2222-4222-8222-222222222222", "pushed");
    state.bucketResults.push([pushedCandidate], [], []);

    const res = await loadFastReviewStream({
      workspaceId: "ws-synthetic",
      tab: "pending_top",
      selectedCandidateId: "not-a-uuid",
    });

    // Only 3 candidate bucket queries + 2 join queries ran (explicit selectedId lookup skipped for malformed id).
    expect(state.callLog.slice(0, 3).map((c) => c.limit)).toEqual([1000, 500, 300]);
    expect(state.callLog).toHaveLength(5);
    expect(res.items.map((i) => i.candidateId)).toEqual([pushedCandidate.id]);
  });
});
