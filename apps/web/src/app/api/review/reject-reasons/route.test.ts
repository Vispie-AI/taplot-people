import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContextOrNull: vi.fn(),
  can: vi.fn(),
  requireCandidatePermission: vi.fn(),
  resolveSuggestions: vi.fn(),
}));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContextOrNull: mocks.getWorkspaceContextOrNull,
}));

vi.mock("@/features/workspaces/permissions-server", () => ({
  can: mocks.can,
  requireCandidatePermission: mocks.requireCandidatePermission,
}));

vi.mock("@/features/reject-suggestions/service", () => ({
  resolveRejectSuggestionsForDashboardCandidate: mocks.resolveSuggestions,
}));

import { GET } from "./route";

describe("GET /api/review/reject-reasons", () => {
  const candId = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getWorkspaceContextOrNull.mockResolvedValue({
      organization: { id: "org-1" },
      user: { id: "user-1" },
    });
    mocks.can.mockResolvedValue(true);
    mocks.requireCandidatePermission.mockResolvedValue({});
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.getWorkspaceContextOrNull.mockResolvedValue(null);
    const res = await GET(
      new Request(`https://harly.example/api/review/reject-reasons?candidateId=${candId}`),
    );
    expect(res.status).toBe(401);
  });

  it("returns 403 when caller lacks candidates:view", async () => {
    mocks.can.mockResolvedValue(false);
    const res = await GET(
      new Request(`https://harly.example/api/review/reject-reasons?candidateId=${candId}`),
    );
    expect(res.status).toBe(403);
  });

  it("returns 400 when candidateId is invalid", async () => {
    const res = await GET(
      new Request("https://harly.example/api/review/reject-reasons?candidateId=bad-id"),
    );
    expect(res.status).toBe(400);
  });

  it("returns 403 when candidate scope check rejects caller", async () => {
    mocks.requireCandidatePermission.mockRejectedValue(new Error("forbidden"));
    const res = await GET(
      new Request(`https://harly.example/api/review/reject-reasons?candidateId=${candId}`),
    );
    expect(res.status).toBe(403);
  });

  it("returns 200 with resolved candidate reject suggestions", async () => {
    mocks.resolveSuggestions.mockResolvedValue({
      roleCategory: "投放",
      source: "ai_cache",
      model: "gemini-4-hydrogen",
      generatedAt: "2026-12-11T08:00:00.000Z",
      chips: [
        { label: "缺海外Meta买量实操", rationale: "仅国内渠道", origin: "ai" },
        { label: "缺短剧买量经历", rationale: "电商背景偏主", origin: "ai" },
        { label: "缺少放量ROI数据", rationale: "未写量级", origin: "ai" },
        { label: "薪资预期超预算", rationale: "超岗位预算", origin: "ai" },
      ],
    });

    const res = await GET(
      new Request(`https://harly.example/api/review/reject-reasons?candidateId=${candId}`),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.data.chips).toHaveLength(4);
    expect(mocks.resolveSuggestions).toHaveBeenCalledWith({
      workspaceId: "org-1",
      candidateId: candId,
    });
  });
});
