import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  readFileContent: vi.fn(),
}));

vi.mock("@/features/candidates/files-service", () => ({
  readCandidateFileContentForApi: mocks.readFileContent,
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

import { GET } from "./route";

const CAND_ID = "6f0a1c3e-52a4-4f5e-9d0a-0f6f6d3f7a11";
const FILE_ID = "1a2b3c4d-52a4-4f5e-9d0a-0f6f6d3f7a22";

describe("GET /api/v1/candidates/[id]/files/[fileId]/content", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue({
      workspaceId: "ws-1",
      keyId: "key-1",
      createdById: "user-1",
      type: "secret",
      scopes: ["files:read"],
    });
  });

  it("streams file bytes for a secret key with files:read", async () => {
    mocks.readFileContent.mockResolvedValue({
      fileName: "resume.pdf",
      contentType: "application/pdf",
      bytes: Buffer.from("%PDF-1.4\n"),
    });
    const res = await GET(
      new Request(`https://people.example.test/api/v1/candidates/${CAND_ID}/files/${FILE_ID}/content`),
      { params: Promise.resolve({ id: CAND_ID, fileId: FILE_ID }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toContain("resume.pdf");
    expect(await res.text()).toBe("%PDF-1.4\n");
    expect(mocks.readFileContent).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      candidateId: CAND_ID,
      fileId: FILE_ID,
    });
  });

  it("rejects publishable API keys with 403", async () => {
    mocks.authenticate.mockResolvedValue({
      workspaceId: "ws-1",
      keyId: "key-2",
      createdById: "user-1",
      type: "publishable",
      scopes: ["files:read"],
    });
    const res = await GET(
      new Request(`https://people.example.test/api/v1/candidates/${CAND_ID}/files/${FILE_ID}/content`),
      { params: Promise.resolve({ id: CAND_ID, fileId: FILE_ID }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.readFileContent).not.toHaveBeenCalled();
  });
});
