import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  getStatus: vi.fn(),
  setStatus: vi.fn(),
  setBatch: vi.fn(),
  check: vi.fn(),
  list: vi.fn(),
}));

vi.mock("@/features/candidate-status/service", () => ({
  CandidateStatusError: class CandidateStatusError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  },
  apiKeyLabel: async () => "synthetic-key",
  getCandidateStatus: mocks.getStatus,
  setCandidateStatus: mocks.setStatus,
  setCandidateStatusBatch: mocks.setBatch,
  checkCandidatesBeforePush: mocks.check,
  listCandidatesByStatus: mocks.list,
}));
vi.mock("@/lib/audit-log", () => ({ extractRequestMeta: () => ({ ipAddress: "203.0.113.5", userAgent: "test" }) }));
vi.mock("@/lib/public-origin", () => ({ getHarlyPublicOrigin: () => "https://people.example.test" }));
vi.mock("@/server/api/auth", () => ({
  authenticateApiKey: mocks.authenticate,
  hasApiScope: (scopes: string[], scope: string) => scopes.includes(scope),
  getRequestRateLimit: () => null,
}));
vi.mock("@/server/api/idempotency", () => ({
  reserveIdempotencyKey: vi.fn(),
  releaseIdempotencyReservation: vi.fn(async () => undefined),
}));

import { GET as getStatus, POST as postStatus } from "../candidates/[id]/status/route";
import { POST as postBatch } from "./set/route";
import { POST as postCheck } from "./check/route";
import { GET as listStatus } from "./route";
import { CandidateStatusError } from "@/features/candidate-status/service";

const ID = "6f0a1c3e-52a4-4f5e-9d0a-0f6f6d3f7a11";
const params = { params: Promise.resolve({ id: ID }) };
const auth = (type: "secret" | "publishable" = "secret", scopes = ["candidates:read", "candidates:write"]) =>
  mocks.authenticate.mockResolvedValue({ workspaceId: "ws-1", keyId: "key-1", createdById: "user-1", type, scopes });
const post = (url: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const body = { status: "pushed", actor: { kind: "ai", name: "screen-model" }, reason: "Card sent" };

describe("candidate status routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth();
  });

  it("GET status asks for candidates:read, scopes by workspace and 404s an unknown candidate", async () => {
    mocks.getStatus.mockResolvedValue({ candidateId: ID, status: "received" });
    const ok = await getStatus(new Request(`https://x.test/api/v1/candidates/${ID}/status`), params);
    expect(ok.status).toBe(200);
    expect(mocks.authenticate).toHaveBeenCalledWith(expect.anything(), "candidates:read");
    expect(mocks.getStatus).toHaveBeenCalledWith({ workspaceId: "ws-1", appOrigin: "https://people.example.test" }, ID);
    mocks.getStatus.mockResolvedValue(null);
    expect((await getStatus(new Request(`https://x.test/api/v1/candidates/${ID}/status`), params)).status).toBe(404);
  });

  it("POST status needs a secret key with candidates:write, and passes the key name and audit context", async () => {
    mocks.setStatus.mockResolvedValue({ candidateId: ID, status: "pushed", changed: true });
    const response = await postStatus(post(`https://x.test/api/v1/candidates/${ID}/status`, body), params);
    expect(response.status).toBe(200);
    expect(mocks.authenticate).toHaveBeenCalledWith(expect.anything(), "candidates:write");
    expect(mocks.setStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        candidateId: ID,
        status: "pushed",
        recordedBy: "synthetic-key",
        audit: expect.objectContaining({ keyId: "key-1", actorId: "user-1" }),
      }),
    );
    auth("publishable");
    const denied = await postStatus(post(`https://x.test/api/v1/candidates/${ID}/status`, body), params);
    expect(denied.status).toBe(403);
    expect(mocks.setStatus).toHaveBeenCalledTimes(1);
  });

  it("maps service refusals to 404, 409 and 422, and a bad body to 422", async () => {
    const url = `https://x.test/api/v1/candidates/${ID}/status`;
    for (const [code, status] of [
      ["candidate_not_found", 404],
      ["event_key_conflict", 409],
      ["actor_not_allowed", 422],
      ["invalid_hold_until", 422],
    ] as const) {
      mocks.setStatus.mockRejectedValueOnce(new (CandidateStatusError as unknown as new (code: string) => Error)(code));
      expect((await postStatus(post(url, body), params)).status, code).toBe(status);
    }
    expect((await postStatus(post(url, { ...body, status: "approved" }), params)).status).toBe(422);
    expect((await postStatus(post(url, { ...body, stage: "Hired" }), params)).status).toBe(422);
  });

  it("batch and check validate their bodies and pass the workspace from the key", async () => {
    mocks.setBatch.mockResolvedValue({ results: [], unresolved: [] });
    mocks.check.mockResolvedValue({ allowed: 0, blocked: 0, resubmit: 0, results: [] });
    const item = { ...body, candidateId: ID };
    expect((await postBatch(post("https://x.test/api/v1/candidate-status/set", { items: [item] }))).status).toBe(200);
    expect(mocks.setBatch).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "ws-1", recordedBy: "synthetic-key" }));
    expect((await postBatch(post("https://x.test/api/v1/candidate-status/set", { items: [] }))).status).toBe(422);

    expect((await postCheck(post("https://x.test/api/v1/candidate-status/check", { items: [{ name: "Ada Lovelace" }] }))).status).toBe(200);
    expect(mocks.authenticate).toHaveBeenLastCalledWith(expect.anything(), "candidates:read");
    expect(mocks.check).toHaveBeenCalledWith({ workspaceId: "ws-1", appOrigin: "https://people.example.test" }, [{ name: "Ada Lovelace" }]);
    // the check is read-only: a publishable key with candidates:read may call it
    auth("publishable", ["candidates:read"]);
    expect((await postCheck(post("https://x.test/api/v1/candidate-status/check", { items: [{ name: "x" }] }))).status).toBe(200);
  });

  it("list parses status and dates, and rejects unknown statuses and bad dates with 400", async () => {
    mocks.list.mockResolvedValue({ total: 0, byStatus: {}, candidates: [] });
    const ok = await listStatus(new Request("https://x.test/api/v1/candidate-status?status=pushed,on_hold&changedBefore=2026-11-26&limit=5"));
    expect(ok.status).toBe(200);
    const filters = mocks.list.mock.calls[0]![1];
    expect(filters.statuses).toEqual(["pushed", "on_hold"]);
    expect(filters.changedBefore.toISOString()).toBe("2026-11-25T16:00:00.000Z");
    expect(filters.limit).toBe(5);
    expect((await listStatus(new Request("https://x.test/api/v1/candidate-status?status=bogus"))).status).toBe(400);
    expect((await listStatus(new Request("https://x.test/api/v1/candidate-status?createdAfter=soon"))).status).toBe(400);
  });
});
