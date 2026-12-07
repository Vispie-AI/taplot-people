import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  lookup: vi.fn(),
  batchLookup: vi.fn(),
  upsertCompanies: vi.fn(),
}));

vi.mock("@/features/project-intel/service", () => ({
  lookupProjectIntel: mocks.lookup,
  batchLookupProjectIntel: mocks.batchLookup,
  upsertBossCompanyIntelBatch: mocks.upsertCompanies,
}));
vi.mock("@/server/api/auth", () => ({
  authenticateApiKey: mocks.authenticate,
  hasApiScope: (scopes: string[], scope: string) => scopes.includes(scope),
  getRequestRateLimit: () => null,
}));
vi.mock("@/server/api/idempotency", () => ({
  reserveIdempotencyKey: vi.fn(),
  releaseIdempotencyReservation: vi.fn(async () => undefined),
}));

import { GET as lookupIntel } from "./lookup/route";
import { POST as batchIntel } from "./batch/route";
import { PUT as syncCompanies } from "../integrations/intel/companies/route";

const auth = (
  type: "secret" | "publishable" = "secret",
  scopes = ["candidates:read", "candidates:write"],
) =>
  mocks.authenticate.mockResolvedValue({
    workspaceId: "ws-1",
    keyId: "key-1",
    createdById: "user-1",
    type,
    scopes,
  });

const sampleResult = {
  query: "晨昏线",
  normalizedKey: "晨昏线",
  kind: "game",
  found: true,
  cached: false,
  fetchedAt: "2026-12-07T08:00:00.000Z",
  sources: [{ name: "Steam", url: "https://store.steampowered.com/app/2461050/" }],
  summaryLine: "Steam 427评 (76%好评)",
};

describe("project intel API routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth();
  });

  it("GET /api/v1/intel/lookup requires candidates:read and supports refresh", async () => {
    mocks.lookup.mockResolvedValue(sampleResult);
    const res = await lookupIntel(
      new Request("https://people.example.test/api/v1/intel/lookup?q=%E6%99%A8%E6%98%8F%E7%BA%BF&kind=game&refresh=1"),
    );
    expect(res.status).toBe(200);
    expect(mocks.authenticate).toHaveBeenCalledWith(expect.anything(), "candidates:read");
    expect(mocks.lookup).toHaveBeenCalledWith("ws-1", {
      query: "晨昏线",
      kind: "game",
      forceRefresh: true,
    });
    const payload = await res.json();
    expect(payload.data.summaryLine).toContain("427评");
  });

  it("POST /api/v1/intel/batch rejects empty items and passes valid batch", async () => {
    mocks.batchLookup.mockResolvedValue([sampleResult]);
    const bad = await batchIntel(
      new Request("https://people.example.test/api/v1/intel/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [] }),
      }),
    );
    expect(bad.status).toBe(422);

    const ok = await batchIntel(
      new Request("https://people.example.test/api/v1/intel/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [{ query: "晨昏线", kind: "game" }] }),
      }),
    );
    expect(ok.status).toBe(200);
    expect(mocks.batchLookup).toHaveBeenCalledWith("ws-1", [{ query: "晨昏线", kind: "game" }]);
  });

  it("PUT /api/v1/integrations/intel/companies requires a secret key with candidates:write", async () => {
    mocks.upsertCompanies.mockResolvedValue({ upserted: 1 });
    const req = () =>
      new Request("https://people.example.test/api/v1/integrations/intel/companies", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          companies: [{ name: "Example Studio", tier: "A", products: ["Example Game"] }],
        }),
      });

    const ok = await syncCompanies(req());
    expect(ok.status).toBe(200);
    expect(mocks.authenticate).toHaveBeenCalledWith(expect.anything(), "candidates:write");

    auth("publishable", ["candidates:write"]);
    const denied = await syncCompanies(req());
    expect(denied.status).toBe(403);
    expect(mocks.upsertCompanies).toHaveBeenCalledTimes(1);
  });
});
