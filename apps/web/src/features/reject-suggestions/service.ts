import "server-only";

import { createHash } from "node:crypto";

import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  applications,
  candidateAiScreenings,
  candidateFiles,
  candidateRejectSuggestions,
  candidates,
  candidateStatusEvents,
  db,
  jobs,
} from "@harly/db";

import { logAuditEvent } from "@/lib/audit-log";
import { readStoredResumeText } from "@/lib/mcp/tools/candidates/resume-input";

import {
  classifyRoleCategory,
  clusterRoleRejectHistory,
  mergeRejectSuggestionsWithLiveHistory,
  sanitizeUpsertReasons,
  type CandidateRejectGapInput,
  type LiveRoleRejectItem,
  type RoleRejectHistoryEntry,
} from "./rules";
import type {
  RejectSuggestionBundle,
  RejectSuggestionItem,
  UpsertRejectSuggestionCandidate,
} from "./types";

const PROMPT_CONTEXT_VERSION = "v1";
const DEFAULT_TTL_DAYS = 14;
const MAX_RESUME_CHARS = 3200;

export type RejectSuggestionAudit = {
  keyId?: string;
  actorId?: string | null;
  ipAddress?: string;
  userAgent?: string;
};

export type CachedRejectRow = {
  candidateId: string;
  roleCategory: string;
  jobTitle: string | null;
  reasons: RejectSuggestionItem[];
  contextHash: string;
  model: string | null;
  generatedAt: Date;
  expiresAt: Date;
};

/**
 * Batch-load recent human rejection reasons (newest 250) and cluster them
 * by `roleCategory` so role-specific review popovers pick up George's latest
 * rejection rules right away.
 */
export async function loadRecentHumanRejectHistory(
  workspaceId: string,
  limit = 250,
): Promise<{
  roleHistory: Record<string, RoleRejectHistoryEntry[]>;
  liveByRole: Record<string, LiveRoleRejectItem[]>;
}> {
  const rows = await db
    .select({
      reason: candidateStatusEvents.reason,
      jobTitle: candidateStatusEvents.jobTitle,
      occurredAt: candidateStatusEvents.occurredAt,
    })
    .from(candidateStatusEvents)
    .where(
      and(
        eq(candidateStatusEvents.workspaceId, workspaceId),
        eq(candidateStatusEvents.actorKind, "human"),
        eq(candidateStatusEvents.verdict, "reject"),
        isNotNull(candidateStatusEvents.reason),
      ),
    )
    .orderBy(desc(candidateStatusEvents.occurredAt), desc(candidateStatusEvents.createdAt))
    .limit(limit);

  const roleHistory = clusterRoleRejectHistory(rows);
  const liveByRole: Record<string, LiveRoleRejectItem[]> = {};
  for (const row of rows) {
    if (!row.reason) continue;
    const roleCategory = classifyRoleCategory(row.jobTitle);
    const list = liveByRole[roleCategory] ?? [];
    list.push({ reason: row.reason, occurredAt: row.occurredAt });
    liveByRole[roleCategory] = list;
  }
  return { roleHistory, liveByRole };
}

/** Batch-load cached AI reject suggestions for a list of candidates. */
export async function getCachedRejectSuggestionsMap(
  workspaceId: string,
  candidateIds: string[],
): Promise<Map<string, CachedRejectRow>> {
  const map = new Map<string, CachedRejectRow>();
  if (candidateIds.length === 0) return map;

  const rows = await db
    .select({
      candidateId: candidateRejectSuggestions.candidateId,
      roleCategory: candidateRejectSuggestions.roleCategory,
      jobTitle: candidateRejectSuggestions.jobTitle,
      reasons: candidateRejectSuggestions.reasons,
      contextHash: candidateRejectSuggestions.contextHash,
      model: candidateRejectSuggestions.model,
      generatedAt: candidateRejectSuggestions.generatedAt,
      expiresAt: candidateRejectSuggestions.expiresAt,
    })
    .from(candidateRejectSuggestions)
    .where(
      and(
        eq(candidateRejectSuggestions.workspaceId, workspaceId),
        inArray(candidateRejectSuggestions.candidateId, candidateIds),
      ),
    );

  for (const row of rows) {
    const rawReasons = Array.isArray(row.reasons) ? row.reasons : [];
    const normalized: RejectSuggestionItem[] = rawReasons
      .filter((item) => Boolean(item && typeof item.label === "string" && item.label.trim()))
      .map((item) => ({
        label: item.label.trim(),
        rationale: (item.rationale ?? "").trim() || "AI 结合简历与岗位口径生成",
        origin: "ai" as const,
      }));
    map.set(row.candidateId, {
      candidateId: row.candidateId,
      roleCategory: row.roleCategory,
      jobTitle: row.jobTitle,
      reasons: normalized,
      contextHash: row.contextHash,
      model: row.model,
      generatedAt: row.generatedAt,
      expiresAt: row.expiresAt,
    });
  }
  return map;
}

export function resolveCandidateSuggestionBundle(input: {
  cached: CachedRejectRow | undefined;
  candidate: CandidateRejectGapInput;
  roleHistory: Record<string, RoleRejectHistoryEntry[]>;
  liveByRole: Record<string, LiveRoleRejectItem[]>;
  now?: Date;
}): RejectSuggestionBundle {
  return mergeRejectSuggestionsWithLiveHistory({
    cached: input.cached
      ? {
          reasons: input.cached.reasons,
          model: input.cached.model,
          generatedAt: input.cached.generatedAt,
          expiresAt: input.cached.expiresAt,
        }
      : null,
    candidate: input.candidate,
    roleHistory: input.roleHistory,
    liveRoleRejects: input.liveByRole[input.candidate.roleCategory] ?? [],
    now: input.now,
  });
}

export type RejectContextCandidateItem = {
  candidateId: string;
  firstName: string;
  lastName: string;
  reviewStatus: string;
  location: string | null;
  headline: string | null;
  summary: string | null;
  roleCategory: string;
  job: {
    id: string;
    title: string;
    department: string | null;
    location: string | null;
    workplaceType: string;
    description: string;
    requirements: string | null;
    keywords: string[];
  } | null;
  aiScreening: {
    verdict: string;
    reason: string | null;
    criteria: Array<{ label: string; result: string; quote?: string }>;
    model: string | null;
    screenedAt: string;
    jobTitle: string | null;
  } | null;
  resume: {
    fileId: string;
    fileName: string;
    contentHash: string | null;
    text: string | null;
  } | null;
  contextHash: string;
  needsRefresh: boolean;
  cached: {
    contextHash: string;
    model: string | null;
    generatedAt: string;
    expiresAt: string;
    reasons: RejectSuggestionItem[];
  } | null;
};

export type RejectContextResponse = {
  generatedAt: string;
  totalCandidates: number;
  refreshNeeded: number;
  roleHistory: Record<string, RoleRejectHistoryEntry[]>;
  candidates: RejectContextCandidateItem[];
};

function computeContextHash(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 32);
}

/**
 * Supply everything an external subscription-pool LLM worker needs to pre-generate
 * 4-6 dynamic reject chips per pending candidate: job rubric, latest AI first-pass
 * screen, candidate resume excerpt, cached hash state, and role-clustered reject
 * history. Only candidates whose `needsRefresh` is true (or `includeText === "all"`)
 * trigger stored resume text extraction so frequent polls stay fast.
 */
export async function getRejectContextForIntegration(input: {
  workspaceId: string;
  limit?: number;
  includeOnHold?: boolean;
  includeText?: "stale" | "all" | "none";
}): Promise<RejectContextResponse> {
  const limit = Math.min(Math.max(input.limit ?? 60, 1), 100);
  const statuses = input.includeOnHold
    ? ["pushed", "on_hold", "ai_reviewed", "received"]
    : ["pushed", "ai_reviewed", "received"];
  const includeText = input.includeText ?? "stale";
  const now = new Date();

  const candidateRows = await db
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      reviewStatus: candidates.reviewStatus,
      location: candidates.location,
      headline: candidates.headline,
      summary: candidates.summary,
      createdAt: candidates.createdAt,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, input.workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
        inArray(candidates.reviewStatus, statuses),
      ),
    )
    .orderBy(
      sql`case ${candidates.reviewStatus}
        when 'pushed' then 0
        when 'on_hold' then 1
        when 'ai_reviewed' then 2
        else 3
      end`,
      desc(candidates.createdAt),
    )
    .limit(limit);

  const ids = candidateRows.map((row) => row.id);
  const { roleHistory } = await loadRecentHumanRejectHistory(input.workspaceId);

  if (ids.length === 0) {
    return {
      generatedAt: now.toISOString(),
      totalCandidates: 0,
      refreshNeeded: 0,
      roleHistory,
      candidates: [],
    };
  }

  const [appRows, screeningRows, fileRows, cachedMap] = await Promise.all([
    db
      .selectDistinctOn([applications.candidateId], {
        candidateId: applications.candidateId,
        jobId: jobs.id,
        jobTitle: jobs.title,
        department: jobs.department,
        jobLocation: jobs.location,
        workplaceType: jobs.workplaceType,
        description: jobs.description,
        requirements: jobs.requirements,
        keywords: jobs.keywords,
      })
      .from(applications)
      .innerJoin(
        jobs,
        and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)),
      )
      .where(
        and(
          eq(applications.workspaceId, input.workspaceId),
          inArray(applications.candidateId, ids),
        ),
      )
      .orderBy(applications.candidateId, desc(applications.createdAt)),
    db
      .selectDistinctOn([candidateAiScreenings.candidateId], {
        candidateId: candidateAiScreenings.candidateId,
        verdict: candidateAiScreenings.verdict,
        reason: candidateAiScreenings.reason,
        criteria: candidateAiScreenings.criteria,
        model: candidateAiScreenings.model,
        screenedAt: candidateAiScreenings.screenedAt,
        jobId: jobs.id,
        jobTitle: jobs.title,
        department: jobs.department,
        jobLocation: jobs.location,
        workplaceType: jobs.workplaceType,
        description: jobs.description,
        requirements: jobs.requirements,
        keywords: jobs.keywords,
      })
      .from(candidateAiScreenings)
      .leftJoin(jobs, eq(jobs.id, candidateAiScreenings.jobId))
      .where(
        and(
          eq(candidateAiScreenings.workspaceId, input.workspaceId),
          inArray(candidateAiScreenings.candidateId, ids),
        ),
      )
      .orderBy(
        candidateAiScreenings.candidateId,
        desc(candidateAiScreenings.screenedAt),
      ),
    db
      .selectDistinctOn([candidateFiles.candidateId], {
        candidateId: candidateFiles.candidateId,
        fileId: candidateFiles.id,
        fileName: candidateFiles.fileName,
        fileUrl: candidateFiles.fileUrl,
        fileType: candidateFiles.fileType,
        contentHash: candidateFiles.contentHash,
      })
      .from(candidateFiles)
      .where(
        and(
          eq(candidateFiles.workspaceId, input.workspaceId),
          inArray(candidateFiles.candidateId, ids),
        ),
      )
      .orderBy(candidateFiles.candidateId, desc(candidateFiles.createdAt)),
    getCachedRejectSuggestionsMap(input.workspaceId, ids),
  ]);

  const appById = new Map(appRows.map((row) => [row.candidateId, row]));
  const screenById = new Map(screeningRows.map((row) => [row.candidateId, row]));
  const fileById = new Map(fileRows.map((row) => [row.candidateId, row]));

  const assembled = candidateRows.map((cand) => {
    const app = appById.get(cand.id);
    const screen = screenById.get(cand.id);
    const file = fileById.get(cand.id);
    const existing = cachedMap.get(cand.id) ?? null;

    const jobTitle = screen?.jobTitle ?? app?.jobTitle ?? null;
    const roleCategory = classifyRoleCategory(jobTitle);
    const job =
      screen?.jobId && screen.jobTitle
        ? {
            id: screen.jobId,
            title: screen.jobTitle,
            department: screen.department,
            location: screen.jobLocation,
            workplaceType: screen.workplaceType ?? "onsite",
            description: screen.description ?? "",
            requirements: screen.requirements,
            keywords: Array.isArray(screen.keywords)
              ? screen.keywords.filter((k): k is string => typeof k === "string")
              : [],
          }
        : app
          ? {
              id: app.jobId,
              title: app.jobTitle,
              department: app.department,
              location: app.jobLocation,
              workplaceType: app.workplaceType,
              description: app.description,
              requirements: app.requirements,
              keywords: Array.isArray(app.keywords)
                ? app.keywords.filter((k): k is string => typeof k === "string")
                : [],
            }
          : null;

    const latestRoleHistoryAt = roleHistory[roleCategory]?.[0]?.latestAt ?? "";
    const criteriaList = Array.isArray(screen?.criteria)
      ? screen.criteria
          .filter(
            (c): c is { label: string; result: string; quote?: string } =>
              Boolean(c && typeof c.label === "string"),
          )
          .slice(0, 20)
      : [];

    const contextHash = computeContextHash({
      v: PROMPT_CONTEXT_VERSION,
      reviewStatus: cand.reviewStatus,
      location: cand.location,
      headline: cand.headline,
      summary: cand.summary?.slice(0, 800) ?? null,
      jobId: job?.id ?? null,
      jobTitle: job?.title ?? null,
      jobReq: job?.requirements?.slice(0, 800) ?? null,
      jobDesc: job?.description?.slice(0, 800) ?? null,
      screeningAt: screen?.screenedAt?.toISOString() ?? null,
      screeningReason: screen?.reason ?? null,
      fileId: file?.fileId ?? null,
      fileHash: file?.contentHash ?? null,
      latestRoleHistoryAt,
    });

    const needsRefresh =
      !existing ||
      existing.expiresAt.getTime() <= now.getTime() ||
      existing.contextHash !== contextHash;

    return {
      cand,
      screen,
      file,
      existing,
      job,
      roleCategory,
      criteriaList,
      contextHash,
      needsRefresh,
    };
  });

  // Extract resume text with bounded concurrency only when needed.
  const textByCandidate = new Map<string, string | null>();
  const toExtract = assembled.filter(
    (entry) =>
      entry.file &&
      (includeText === "all" || (includeText === "stale" && entry.needsRefresh)),
  );
  const CONCURRENCY = 6;
  for (let i = 0; i < toExtract.length; i += CONCURRENCY) {
    const chunk = toExtract.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (entry) => {
        if (!entry.file) return;
        const { text } = await readStoredResumeText({
          workspaceId: input.workspaceId,
          fileUrl: entry.file.fileUrl,
          fileName: entry.file.fileName,
          fileType: entry.file.fileType,
        });
        const cleaned = text?.replace(/\r\n?/g, "\n").trim() ?? null;
        textByCandidate.set(
          entry.cand.id,
          cleaned ? cleaned.slice(0, MAX_RESUME_CHARS) : null,
        );
      }),
    );
  }

  let refreshNeeded = 0;
  const items: RejectContextCandidateItem[] = assembled.map((entry) => {
    if (entry.needsRefresh) refreshNeeded += 1;
    return {
      candidateId: entry.cand.id,
      firstName: entry.cand.firstName,
      lastName: entry.cand.lastName,
      reviewStatus: entry.cand.reviewStatus,
      location: entry.cand.location,
      headline: entry.cand.headline,
      summary: entry.cand.summary,
      roleCategory: entry.roleCategory,
      job: entry.job
        ? {
            ...entry.job,
            description: entry.job.description.slice(0, 1200),
            requirements: entry.job.requirements?.slice(0, 1200) ?? null,
          }
        : null,
      aiScreening: entry.screen
        ? {
            verdict: entry.screen.verdict,
            reason: entry.screen.reason,
            criteria: entry.criteriaList,
            model: entry.screen.model,
            screenedAt: entry.screen.screenedAt.toISOString(),
            jobTitle: entry.screen.jobTitle,
          }
        : null,
      resume: entry.file
        ? {
            fileId: entry.file.fileId,
            fileName: entry.file.fileName,
            contentHash: entry.file.contentHash,
            text: textByCandidate.get(entry.cand.id) ?? null,
          }
        : null,
      contextHash: entry.contextHash,
      needsRefresh: entry.needsRefresh,
      cached: entry.existing
        ? {
            contextHash: entry.existing.contextHash,
            model: entry.existing.model,
            generatedAt: entry.existing.generatedAt.toISOString(),
            expiresAt: entry.existing.expiresAt.toISOString(),
            reasons: entry.existing.reasons,
          }
        : null,
    };
  });

  return {
    generatedAt: now.toISOString(),
    totalCandidates: items.length,
    refreshNeeded,
    roleHistory,
    candidates: items,
  };
}

export type UpsertRejectSuggestionsResult = {
  written: number;
  skipped: number;
  unresolved: Array<{ index: number; reason: "candidate_not_found" | "insufficient_reasons" }>;
};

export async function upsertRejectSuggestionsBatch(input: {
  workspaceId: string;
  items: UpsertRejectSuggestionCandidate[];
  audit: RejectSuggestionAudit;
}): Promise<UpsertRejectSuggestionsResult> {
  const result: UpsertRejectSuggestionsResult = {
    written: 0,
    skipped: 0,
    unresolved: [],
  };

  const ids = [...new Set(input.items.map((item) => item.candidateId))];
  const activeRows =
    ids.length > 0
      ? await db
          .select({ id: candidates.id })
          .from(candidates)
          .where(
            and(
              eq(candidates.workspaceId, input.workspaceId),
              inArray(candidates.id, ids),
              isNull(candidates.deletedAt),
              isNull(candidates.anonymizedAt),
            ),
          )
      : [];
  const activeSet = new Set(activeRows.map((row) => row.id));
  const now = new Date();

  for (let index = 0; index < input.items.length; index += 1) {
    const item = input.items[index]!;
    if (!activeSet.has(item.candidateId)) {
      result.unresolved.push({ index, reason: "candidate_not_found" });
      continue;
    }

    const sanitized = sanitizeUpsertReasons(item.reasons);
    if (sanitized.length < 4) {
      result.unresolved.push({ index, reason: "insufficient_reasons" });
      continue;
    }

    const generatedAt = item.generatedAt ? new Date(item.generatedAt) : now;
    const ttlDays = item.ttlDays ?? DEFAULT_TTL_DAYS;
    const expiresAt = new Date(generatedAt.getTime() + ttlDays * 86_400_000);
    const roleCategory =
      item.roleCategory?.trim() || classifyRoleCategory(item.jobTitle ?? null);

    await db
      .insert(candidateRejectSuggestions)
      .values({
        workspaceId: input.workspaceId,
        candidateId: item.candidateId,
        roleCategory,
        jobTitle: item.jobTitle ?? null,
        reasons: sanitized.map((r) => ({
          label: r.label,
          rationale: r.rationale,
          category: roleCategory,
        })),
        contextHash: item.contextHash,
        model: item.model ?? null,
        generatedAt,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [
          candidateRejectSuggestions.workspaceId,
          candidateRejectSuggestions.candidateId,
        ],
        set: {
          roleCategory,
          jobTitle: item.jobTitle ?? null,
          reasons: sanitized.map((r) => ({
            label: r.label,
            rationale: r.rationale,
            category: roleCategory,
          })),
          contextHash: item.contextHash,
          model: item.model ?? null,
          generatedAt,
          expiresAt,
          updatedAt: now,
        },
      });

    result.written += 1;
  }

  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.audit.actorId ?? undefined,
    action: "candidate.reject_suggestions.upserted",
    resourceType: "candidate",
    resourceId: ids.length === 1 ? ids[0] : undefined,
    ipAddress: input.audit.ipAddress,
    userAgent: input.audit.userAgent,
    metadata: {
      written: result.written,
      skipped: result.skipped,
      unresolved: result.unresolved.length,
    },
  });

  return result;
}

export async function resolveRejectSuggestionsForDashboardCandidate(input: {
  workspaceId: string;
  candidateId: string;
}): Promise<RejectSuggestionBundle | null> {
  const [cand] = await db
    .select({
      id: candidates.id,
      location: candidates.location,
      headline: candidates.headline,
      summary: candidates.summary,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, input.workspaceId),
        eq(candidates.id, input.candidateId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .limit(1);

  if (!cand) return null;

  const [[app], [screen], cachedMap, historyData] = await Promise.all([
    db
      .select({
        jobTitle: jobs.title,
        jobLocation: jobs.location,
        workplaceType: jobs.workplaceType,
      })
      .from(applications)
      .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
      .where(
        and(
          eq(applications.workspaceId, input.workspaceId),
          eq(applications.candidateId, input.candidateId),
        ),
      )
      .orderBy(desc(applications.createdAt))
      .limit(1),
    db
      .select({
        verdict: candidateAiScreenings.verdict,
        reason: candidateAiScreenings.reason,
        criteria: candidateAiScreenings.criteria,
        jobTitle: jobs.title,
        jobLocation: jobs.location,
        workplaceType: jobs.workplaceType,
      })
      .from(candidateAiScreenings)
      .leftJoin(jobs, eq(jobs.id, candidateAiScreenings.jobId))
      .where(
        and(
          eq(candidateAiScreenings.workspaceId, input.workspaceId),
          eq(candidateAiScreenings.candidateId, input.candidateId),
        ),
      )
      .orderBy(desc(candidateAiScreenings.screenedAt))
      .limit(1),
    getCachedRejectSuggestionsMap(input.workspaceId, [input.candidateId]),
    loadRecentHumanRejectHistory(input.workspaceId),
  ]);

  const jobTitle = screen?.jobTitle ?? app?.jobTitle ?? null;
  const roleCategory = classifyRoleCategory(jobTitle);

  return resolveCandidateSuggestionBundle({
    cached: cachedMap.get(input.candidateId),
    candidate: {
      roleCategory,
      jobTitle,
      jobLocation: screen?.jobLocation ?? app?.jobLocation ?? null,
      workplaceType: screen?.workplaceType ?? app?.workplaceType ?? null,
      candidateLocation: cand.location,
      headline: cand.headline,
      summary: cand.summary,
      aiVerdict: screen?.verdict ?? null,
      aiReason: screen?.reason ?? null,
      aiCriteria: Array.isArray(screen?.criteria)
        ? (screen.criteria as Array<{ label: string; result: string; quote?: string }>)
        : null,
    },
    roleHistory: historyData.roleHistory,
    liveByRole: historyData.liveByRole,
  });
}
