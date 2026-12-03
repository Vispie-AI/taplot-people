import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@harly/api";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  upsertBatch: vi.fn(),
}));
vi.mock("@/server/api/auth", () => ({
  authenticateApiKey: mocks.authenticate,
  getRequestRateLimit: () => null,
}));
vi.mock("@/features/boss-provenance/service", () => ({
  upsertBossProvenanceBatch: mocks.upsertBatch,
}));

import { PUT } from "./route";

function makeRequest(body: unknown) {
  return new Request(
    "https://example.test/api/v1/integrations/boss/provenance",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

describe("BOSS provenance machine endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue({
      workspaceId: "ws-synthetic",
      type: "secret",
      keyId: "key-1",
      createdById: "user-1",
    });
    mocks.upsertBatch.mockResolvedValue({
      written: 1,
      unresolved: [],
      items: [],
    });
  });

  it("upserts provenance items with candidates:write secret key", async () => {
    const response = await PUT(
      makeRequest({
        items: [
          {
            sourceRecordId: "rec-synthetic-1",
            recruiterSalutation: "王女士",
            contactDirection: "outbound",
            greetedAt: "2026-12-01T06:00:00.000Z",
          },
        ],
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.authenticate).toHaveBeenCalledWith(
      expect.any(Request),
      "candidates:write",
    );
    expect(mocks.upsertBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-synthetic",
        items: [
          expect.objectContaining({
            sourceRecordId: "rec-synthetic-1",
            recruiterSalutation: "王女士",
          }),
        ],
      }),
    );
  });

  it("rejects unauthenticated and publishable keys", async () => {
    mocks.authenticate.mockRejectedValueOnce(ApiError.unauthorized());
    expect((await PUT(makeRequest({ items: [] }))).status).toBe(401);

    mocks.authenticate.mockResolvedValueOnce({
      workspaceId: "ws-synthetic",
      type: "publishable",
    });
    expect(
      (
        await PUT(
          makeRequest({
            items: [{ sourceRecordId: "rec-synthetic-1" }],
          }),
        )
      ).status,
    ).toBe(403);
    expect(mocks.upsertBatch).not.toHaveBeenCalled();
  });
});
