import "server-only";

import { and, desc, eq, isNull } from "drizzle-orm";
import {
  applications,
  bossResumeImports,
  candidateBossProvenance,
  candidateFiles,
  candidates,
  db,
  jobs,
} from "@harly/db";

import {
  isUnknownChannelReadableName,
  readableResumeFileName,
} from "@/lib/resume/readable-file-name";

type DbLike = Pick<typeof db, "select" | "update">;

/**
 * Give one stored resume its readable display/download name
 * (`名字_职位_渠道_入库日期.ext`). Only `candidate_files.file_name` changes:
 * the storage key and `content_hash` stay as they are.
 *
 * mode "new": the file was just stored under its upload name.
 * mode "refresh_unknown": only rename a file this module named earlier with
 * channel 来源不明 (e.g. provenance arrived after the resume).
 */
export async function applyReadableResumeFileName(
  tx: DbLike,
  params: {
    workspaceId: string;
    fileId: string;
    mode: "new" | "refresh_unknown";
    source?: string | null;
  },
): Promise<string | null> {
  const [row] = await tx
    .select({ file: candidateFiles, candidate: candidates })
    .from(candidateFiles)
    .innerJoin(candidates, eq(candidates.id, candidateFiles.candidateId))
    .where(
      and(
        eq(candidateFiles.workspaceId, params.workspaceId),
        eq(candidateFiles.id, params.fileId),
      ),
    )
    .limit(1);
  if (!row) return null;
  if (
    params.mode === "refresh_unknown" &&
    !isUnknownChannelReadableName(row.file.fileName)
  ) {
    return row.file.fileName;
  }
  const [provenance] = await tx
    .select({
      bossChannel: candidateBossProvenance.bossChannel,
      bossPosition: candidateBossProvenance.bossPosition,
    })
    .from(candidateBossProvenance)
    .where(
      and(
        eq(candidateBossProvenance.workspaceId, params.workspaceId),
        eq(candidateBossProvenance.candidateId, row.candidate.id),
      ),
    )
    .limit(1);
  const [imported] = await tx
    .select({ sourceRecordId: bossResumeImports.sourceRecordId })
    .from(bossResumeImports)
    .where(
      and(
        eq(bossResumeImports.workspaceId, params.workspaceId),
        eq(bossResumeImports.fileId, row.file.id),
      ),
    )
    .limit(1);
  const [application] = await tx
    .select({ source: applications.source, title: jobs.title })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        eq(applications.workspaceId, params.workspaceId),
        eq(applications.candidateId, row.candidate.id),
      ),
    )
    .orderBy(desc(applications.appliedAt))
    .limit(1);

  const workspaceJobs = application?.title
    ? []
    : await tx
        .select({ title: jobs.title })
        .from(jobs)
        .where(
          and(eq(jobs.workspaceId, params.workspaceId), isNull(jobs.deletedAt)),
        );

  const named = readableResumeFileName({
    candidateName: [row.candidate.firstName, row.candidate.lastName]
      .filter(Boolean)
      .join(" "),
    jobTitle: application?.title,
    workspaceJobTitles: workspaceJobs.map((job) => job.title),
    bossPosition: provenance?.bossPosition,
    headline: row.candidate.headline,
    bossChannel: provenance?.bossChannel,
    sourceRecordId: imported?.sourceRecordId,
    source: params.source,
    applicationSource: application?.source,
    originalFileName: row.file.fileName,
    fileType: row.file.fileType,
    receivedAt: row.file.createdAt,
  });
  if (!named.known) {
    // Never guess a channel: keep 来源不明 and leave a trail to fix the source.
    console.warn(
      JSON.stringify({
        event: "resume_channel_unknown",
        workspaceId: params.workspaceId,
        candidateId: row.candidate.id,
        fileId: row.file.id,
        uploadedFileName: row.file.fileName,
        source: params.source ?? null,
        applicationSource: application?.source ?? null,
        sourceRecordId: imported?.sourceRecordId ?? null,
        bossChannel: provenance?.bossChannel ?? null,
      }),
    );
  }
  if (named.fileName !== row.file.fileName) {
    await tx
      .update(candidateFiles)
      .set({ fileName: named.fileName, updatedAt: new Date() })
      .where(eq(candidateFiles.id, row.file.id));
  }
  return named.fileName;
}

/** Re-derive names still marked 来源不明 for one candidate's files. */
export async function refreshUnknownResumeFileNames(
  tx: DbLike,
  workspaceId: string,
  candidateId: string,
) {
  const files = await tx
    .select({ id: candidateFiles.id, fileName: candidateFiles.fileName })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, workspaceId),
        eq(candidateFiles.candidateId, candidateId),
      ),
    );
  for (const file of files) {
    if (!isUnknownChannelReadableName(file.fileName)) continue;
    await applyReadableResumeFileName(tx, {
      workspaceId,
      fileId: file.id,
      mode: "refresh_unknown",
    });
  }
}
