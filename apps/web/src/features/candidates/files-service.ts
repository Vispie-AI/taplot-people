import "server-only";

import { and, desc, eq } from "drizzle-orm";

import { candidateFiles, db } from "@harly/db";

import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { storage } from "@/lib/storage";
import { ApiError } from "@harly/api";

import { getCandidateForApi } from "./service";

/**
 * Safe, read-only file metadata for the public API. Storage locations,
 * content hashes, parsed resume data, and uploader identities stay private.
 */
export type CandidateFileApi = {
  id: string;
  fileName: string;
  fileType: string | null;
  fileSize: number | null;
  createdAt: string;
};

export async function listCandidateFilesForApi(input: {
  workspaceId: string;
  candidateId: string;
}): Promise<CandidateFileApi[]> {
  // This also rejects soft-deleted candidates and prevents cross-workspace
  // probing before any file metadata is returned.
  await getCandidateForApi({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
  });

  const rows = await db
    .select({
      id: candidateFiles.id,
      fileName: candidateFiles.fileName,
      fileType: candidateFiles.fileType,
      fileSize: candidateFiles.fileSize,
      createdAt: candidateFiles.createdAt,
    })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, input.workspaceId),
        eq(candidateFiles.candidateId, input.candidateId),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt), desc(candidateFiles.id));

  return rows.map((file) => ({
    ...file,
    createdAt: file.createdAt.toISOString(),
  }));
}

export async function readCandidateFileContentForApi(input: {
  workspaceId: string;
  candidateId: string;
  fileId: string;
}): Promise<{ fileName: string; contentType: string; bytes: Buffer }> {
  await getCandidateForApi({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
  });

  const [row] = await db
    .select({
      fileName: candidateFiles.fileName,
      fileUrl: candidateFiles.fileUrl,
      fileType: candidateFiles.fileType,
    })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, input.workspaceId),
        eq(candidateFiles.candidateId, input.candidateId),
        eq(candidateFiles.id, input.fileId),
      ),
    )
    .limit(1);

  if (!row) throw ApiError.notFound("Candidate file not found.");

  const key = resumeKeyFromUrl(row.fileUrl);
  if (!key) throw ApiError.notFound("Candidate file is unavailable.");
  const keyWorkspaceId = key.match(/^workspaces\/([^/]+)\/resumes\//)?.[1] ?? null;
  if (keyWorkspaceId && keyWorkspaceId !== input.workspaceId) {
    throw ApiError.notFound("Candidate file not found.");
  }

  let bytes: Buffer;
  try {
    bytes = await storage.read(key);
  } catch {
    throw ApiError.notFound("Candidate file content not found in storage.");
  }

  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  const fallbackType =
    ext === "pdf"
      ? "application/pdf"
      : ext === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : ext === "doc"
          ? "application/msword"
          : "application/octet-stream";

  return {
    fileName: row.fileName,
    contentType: row.fileType || fallbackType,
    bytes,
  };
}
