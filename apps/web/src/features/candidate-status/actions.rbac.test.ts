import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireCandidatePermission: vi.fn(),
  getWorkspaceContext: vi.fn(),
  setCandidateStatus: vi.fn(),
  undoCandidateReview: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/features/workspaces/context", () => ({ getWorkspaceContext: mocks.getWorkspaceContext }));
vi.mock("@/features/workspaces/permissions-server", () => ({
  requireCandidatePermission: mocks.requireCandidatePermission,
}));
vi.mock("./service", () => ({
  CandidateStatusError: class CandidateStatusError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  },
  REVIEW_UNDO_WINDOW_MS: 5 * 60 * 1000,
  setCandidateStatus: mocks.setCandidateStatus,
  undoCandidateReview: mocks.undoCandidateReview,
}));

import { recordMyReview, undoMyReview } from "./actions";

const CANDIDATE_ID = "6f0a1c3e-52a4-4f5e-9d0a-0f6f6d3f7a11";

describe("recordMyReview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getWorkspaceContext.mockResolvedValue({
      organization: { id: "ws-1" },
      user: { id: "user-1", name: "Rae Reviewer", email: "Rae@Example.test" },
    });
    mocks.requireCandidatePermission.mockResolvedValue(undefined);
    mocks.setCandidateStatus.mockResolvedValue({});
  });

  it("requires the note permission for this candidate before writing anything", async () => {
    mocks.requireCandidatePermission.mockRejectedValue(new Error("forbidden"));
    const result = await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "advance" });
    expect(result).toEqual({ success: false, error: "unableToRecordReview" });
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith("collab:write", CANDIDATE_ID);
    expect(mocks.setCandidateStatus).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("records a human review as the signed-in user, in their workspace, and revalidates the page", async () => {
    const result = await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "reject", reason: "  Not a fit  " });
    expect(result).toEqual({ success: true });
    expect(mocks.setCandidateStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        candidateId: CANDIDATE_ID,
        status: "interviewer_reviewed",
        verdict: "reject",
        action: "review",
        reason: "Not a fit",
        actor: { kind: "human", name: "Rae Reviewer", id: "user-1" },
        recordedBy: "dashboard:user-1",
      }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/candidates/${CANDIDATE_ID}`);
  });

  it("uses george_reviewed for a listed owner email, case-insensitively", async () => {
    vi.stubEnv("HARLY_REVIEW_OWNER_EMAILS", "other@example.test, rae@example.test");
    await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "advance" });
    expect(mocks.setCandidateStatus).toHaveBeenCalledWith(expect.objectContaining({ status: "george_reviewed", verdict: "advance" }));
  });

  it("normalizes actor name to HARLY_REVIEW_OWNER_NAME for alias owner accounts across advance, reject, and hold", async () => {
    mocks.getWorkspaceContext.mockResolvedValue({
      organization: { id: "ws-1" },
      user: { id: "user-admin", name: "admin", email: "admin.alias@example.test" },
    });
    vi.stubEnv("HARLY_REVIEW_OWNER_EMAILS", "primary@example.test, admin.alias@example.test");
    vi.stubEnv("HARLY_REVIEW_OWNER_NAME", "Workspace Owner");

    await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "advance" });
    expect(mocks.setCandidateStatus).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        status: "george_reviewed",
        verdict: "advance",
        actor: { kind: "human", name: "Workspace Owner", id: "user-admin" },
      }),
    );

    await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "hold", holdDays: 14 });
    expect(mocks.setCandidateStatus).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        status: "on_hold",
        verdict: "hold",
        actor: { kind: "human", name: "Workspace Owner", id: "user-admin" },
      }),
    );
  });

  it("does not apply HARLY_REVIEW_OWNER_NAME to non-owner reviewers", async () => {
    vi.stubEnv("HARLY_REVIEW_OWNER_EMAILS", "owner@example.test");
    vi.stubEnv("HARLY_REVIEW_OWNER_NAME", "Workspace Owner");
    await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "advance" });
    expect(mocks.setCandidateStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "interviewer_reviewed",
        actor: { kind: "human", name: "Rae Reviewer", id: "user-1" },
      }),
    );
  });

  it("puts a hold on for 30 days by default and respects custom holdDays", async () => {
    await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "hold" });
    const call = mocks.setCandidateStatus.mock.calls[0]![0];
    expect(call.status).toBe("on_hold");
    const days = (call.holdUntil.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "hold", holdDays: 7 });
    const customCall = mocks.setCandidateStatus.mock.calls[1]![0];
    const customDays = (customCall.holdUntil.getTime() - Date.now()) / 86_400_000;
    expect(customDays).toBeGreaterThan(6.9);
    expect(customDays).toBeLessThan(7.1);
  });

  it("rejects an unknown verdict or a malformed id without touching the database", async () => {
    expect(await recordMyReview({ candidateId: CANDIDATE_ID, verdict: "pass" as never })).toEqual({
      success: false,
      error: "invalidReview",
    });
    expect(await recordMyReview({ candidateId: "nope", verdict: "advance" })).toEqual({
      success: false,
      error: "invalidReview",
    });
    expect(mocks.requireCandidatePermission).not.toHaveBeenCalled();
  });
});

describe("undoMyReview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    mocks.getWorkspaceContext.mockResolvedValue({
      organization: { id: "ws-1" },
      user: { id: "user-1", name: "Rae Reviewer", email: "Rae@Example.test" },
    });
    mocks.requireCandidatePermission.mockResolvedValue(undefined);
    mocks.undoCandidateReview.mockResolvedValue({ ok: true, restoredStatus: "pushed" });
  });

  it("checks permission and delegates to undoCandidateReview", async () => {
    const result = await undoMyReview({ candidateId: CANDIDATE_ID });
    expect(result).toEqual({ success: true, restoredStatus: "pushed" });
    expect(mocks.requireCandidatePermission).toHaveBeenCalledWith("collab:write", CANDIDATE_ID);
    expect(mocks.undoCandidateReview).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        candidateId: CANDIDATE_ID,
        actor: { name: "Rae Reviewer", id: "user-1", isOwner: false },
      }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard/review");
  });

  it("returns localized error when undo window expired", async () => {
    mocks.undoCandidateReview.mockResolvedValue({ ok: false, code: "undo_window_expired" });
    const result = await undoMyReview({ candidateId: CANDIDATE_ID });
    expect(result).toEqual({ success: false, error: "已超过 5 分钟撤回窗口。" });
  });

  it("attributes undo to HARLY_REVIEW_OWNER_NAME for alias owner accounts", async () => {
    mocks.getWorkspaceContext.mockResolvedValue({
      organization: { id: "ws-1" },
      user: { id: "user-admin", name: "admin", email: "admin.alias@example.test" },
    });
    vi.stubEnv("HARLY_REVIEW_OWNER_EMAILS", "admin.alias@example.test");
    vi.stubEnv("HARLY_REVIEW_OWNER_NAME", "Workspace Owner");

    const result = await undoMyReview({ candidateId: CANDIDATE_ID });
    expect(result).toEqual({ success: true, restoredStatus: "pushed" });
    expect(mocks.undoCandidateReview).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { name: "Workspace Owner", id: "user-admin", isOwner: true },
      }),
    );
  });
});
