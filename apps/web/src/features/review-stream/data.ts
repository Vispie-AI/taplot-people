import "server-only";

import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  applications,
  candidateAiScreenings,
  candidateBossProvenance,
  candidateFiles,
  candidateStatusEvents,
  candidates,
  db,
  interviews,
  jobs,
} from "@harly/db";

import { isReviewStatus, statusLabel, type ReviewStatus } from "@/features/candidate-status/input";
import { isHoldExpired } from "@/features/candidate-status/rules";
import { extractCandidateEntities } from "@/features/project-intel/extract";
import { getCachedIntelForKeys, listSyncedCompanyNames } from "@/features/project-intel/service";
import type { ExtractedEntity, ProjectIntelResult } from "@/features/project-intel/types";

export type FastReviewTab =
  | "pending_top"
  | "pending_maybe"
  | "hold_expired"
  | "pending_all"
  | "reviewed";

export type ReviewStreamFile = {
  id: string;
  fileName: string;
  fileUrl: string;
  fileType: string | null;
};

export type ReviewStreamEvent = {
  id: string;
  actorKind: string;
  actorName: string;
  toStatus: string;
  action: string;
  verdict: string | null;
  reason: string | null;
  jobTitle: string | null;
  occurredAt: string;
};

export type ReviewStreamScreening = {
  verdict: "strong" | "maybe" | "no";
  reason: string | null;
  criteria: Array<{ label: string; result: string; quote?: string }>;
  jobTitle: string | null;
  sourceJobId: string;
  model: string | null;
  screenedAt: string;
};

export type ReviewStreamItem = {
  candidateId: string;
  name: string;
  headline: string | null;
  location: string | null;
  email: string | null;
  phone: string | null;
  summary: string | null;
  status: ReviewStatus;
  statusLabel: string;
  changedAt: string | null;
  createdAt: string;
  holdUntil: string | null;
  holdExpired: boolean;
  jobTitle: string | null;
  roleCategory: string;
  bossChannelLabel: string | null;
  bossPosition: string | null;
  screening: ReviewStreamScreening | null;
  lastHumanEvent: ReviewStreamEvent | null;
  lastEvent: ReviewStreamEvent | null;
  files: ReviewStreamFile[];
  entities: ExtractedEntity[];
  initialIntel: Record<string, ProjectIntelResult>;
};

export type FastReviewCounts = Record<FastReviewTab, number>;

const PLACEHOLDER_EMAIL = /@boss\.invalid$/i;

const ROLE_PATTERNS: Array<[string, RegExp]> = [
  ["研发", /Agent\s*工程师|Agent Engineer|全栈|算法|Engineer|服务端|后端|自动化工程师|研发|ML/i],
  ["剪辑", /剪辑|素材|Clipping|视频生成|抽卡/i],
  ["投放", /投放|媒介|Paid User Acquisition|广告优化|买量|商业化策略/i],
  ["短剧编导", /编导|导演/i],
  ["制片", /制片/i],
  ["游戏策划", /策划|游戏设计|Game Design|独立游戏|玩法|Interactive Game/i],
  ["编剧", /编剧|Narrative|Story Creator|叙事内容|Interactive Story|Storytelling/i],
];

export function classifyRoleCategory(jobTitle: string | null | undefined): string {
  const text = (jobTitle ?? "").trim();
  if (!text) return "其他";
  for (const [label, re] of ROLE_PATTERNS) {
    if (re.test(text)) return label;
  }
  return "其他";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HUMAN_OR_INTERVIEW_STATUSES: ReadonlySet<string> = new Set([
  "george_reviewed",
  "interviewer_reviewed",
  "scheduling",
  "interviewed",
  "rejected",
  "hired",
  "hired_left",
]);

const INTERVIEW_OR_REVIEW_ACTIONS: ReadonlySet<string> = new Set([
  "review",
  "dispatch_now",
  "interview_scheduling",
  "interviewed",
  "interview",
  "scorecard",
]);

const STREAM_CANDIDATE_COLUMNS = {
  id: candidates.id,
  firstName: candidates.firstName,
  lastName: candidates.lastName,
  headline: candidates.headline,
  location: candidates.location,
  email: candidates.email,
  phone: candidates.phone,
  summary: candidates.summary,
  experienceEntries: candidates.experienceEntries,
  reviewStatus: candidates.reviewStatus,
  reviewStatusChangedAt: candidates.reviewStatusChangedAt,
  reviewHoldUntil: candidates.reviewHoldUntil,
  createdAt: candidates.createdAt,
};

function asStatus(raw: string): ReviewStatus {
  return isReviewStatus(raw) ? raw : "received";
}

/**
 * Returns true when newest-first `candidate_status_events` contain an interview
 * progression or un-reverted human review. A 5-minute `review_undo` cancels out
 * one immediately preceding human `review` so restored candidates re-enter review.
 */
export function hasPriorHumanOrInterviewActivity(
  events: ReadonlyArray<{ actorKind: string; toStatus: string; action: string }>,
): boolean {
  let pendingUndo = 0;
  for (const ev of events) {
    if (ev.action === "review_undo") {
      pendingUndo++;
      continue;
    }
    if (pendingUndo > 0 && ev.actorKind === "human" && ev.action === "review") {
      pendingUndo--;
      continue;
    }
    if (
      ev.actorKind === "human" ||
      HUMAN_OR_INTERVIEW_STATUSES.has(ev.toStatus) ||
      INTERVIEW_OR_REVIEW_ACTIONS.has(ev.action)
    ) {
      return true;
    }
  }
  return false;
}

function isPendingShortlistStatus(
  status: ReviewStatus,
  hasInterview: boolean,
  hasPriorEvent: boolean,
): boolean {
  return status === "pushed" && !hasInterview && !hasPriorEvent;
}

function fetchCandidateBucket(
  workspaceId: string,
  statuses: readonly ReviewStatus[],
  limitNum: number,
) {
  return db
    .select(STREAM_CANDIDATE_COLUMNS)
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
        inArray(candidates.reviewStatus, [...statuses]),
      ),
    )
    .orderBy(
      desc(sql`coalesce(${candidates.reviewStatusChangedAt}, ${candidates.createdAt})`),
      candidates.id,
    )
    .limit(limitNum);
}

/**
 * Loads the People Shortlist & split-screen review stream directly from
 * `candidates.reviewStatus` (LEFT JOIN screenings / BOSS provenance / files /
 * applications / interviews / status events), so BOSS resumes without an
 * `applications` row are never dropped and pending tabs only show pushed
 * candidates with zero prior interviews or un-reverted human reviews.
 */
export async function loadFastReviewStream(input: {
  workspaceId: string;
  tab?: FastReviewTab;
  role?: string;
  q?: string;
  selectedCandidateId?: string | null;
}): Promise<{
  tab: FastReviewTab;
  counts: FastReviewCounts;
  items: ReviewStreamItem[];
  roles: string[];
  selectedEvents: ReviewStreamEvent[];
}> {
  const now = new Date();
  const tab: FastReviewTab = input.tab ?? "pending_top";
  const selectedId =
    input.selectedCandidateId && UUID_RE.test(input.selectedCandidateId)
      ? input.selectedCandidateId
      : null;

  // Query active (`pushed`, `on_hold`) and reviewed/historical buckets separately
  // and exclude `ai_reviewed` from bulk stream buckets so screening backlogs never
  // crowd out pushed Top candidates or expired holds.
  const [activeRows, historyRows, explicitRows] = await Promise.all([
    fetchCandidateBucket(input.workspaceId, ["pushed", "on_hold"], 1000),
    fetchCandidateBucket(
      input.workspaceId,
      ["george_reviewed", "interviewer_reviewed", "scheduling", "interviewed", "rejected"],
      500,
    ),
    selectedId
      ? db
          .select(STREAM_CANDIDATE_COLUMNS)
          .from(candidates)
          .where(
            and(
              eq(candidates.workspaceId, input.workspaceId),
              eq(candidates.id, selectedId),
              isNull(candidates.deletedAt),
              isNull(candidates.anonymizedAt),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const rowById = new Map<string, (typeof activeRows)[number]>();
  for (const row of [...activeRows, ...historyRows, ...explicitRows]) {
    if (!rowById.has(row.id)) {
      rowById.set(row.id, row);
    }
  }
  const candidateRows = [...rowById.values()];

  const ids = candidateRows.map((c) => c.id);
  if (ids.length === 0) {
    return {
      tab,
      counts: { pending_top: 0, pending_maybe: 0, hold_expired: 0, pending_all: 0, reviewed: 0 },
      items: [],
      roles: [],
      selectedEvents: [],
    };
  }

  const [
    screeningRows,
    provRows,
    appRows,
    fileRows,
    latestEvRows,
    latestHumanRows,
    interviewRows,
    priorActivityRows,
    syncedCompanyNames,
  ] =
    await Promise.all([
      db
        .selectDistinctOn([candidateAiScreenings.candidateId], {
          candidateId: candidateAiScreenings.candidateId,
          verdict: candidateAiScreenings.verdict,
          reason: candidateAiScreenings.reason,
          criteria: candidateAiScreenings.criteria,
          sourceJobId: candidateAiScreenings.sourceJobId,
          jobTitle: jobs.title,
          model: candidateAiScreenings.model,
          screenedAt: candidateAiScreenings.screenedAt,
        })
        .from(candidateAiScreenings)
        .leftJoin(jobs, eq(jobs.id, candidateAiScreenings.jobId))
        .where(
          and(
            eq(candidateAiScreenings.workspaceId, input.workspaceId),
            inArray(candidateAiScreenings.candidateId, ids),
          ),
        )
        .orderBy(candidateAiScreenings.candidateId, desc(candidateAiScreenings.screenedAt)),
      db
        .select({
          candidateId: candidateBossProvenance.candidateId,
          bossAccountLabel: candidateBossProvenance.bossAccountLabel,
          bossPosition: candidateBossProvenance.bossPosition,
        })
        .from(candidateBossProvenance)
        .where(
          and(
            eq(candidateBossProvenance.workspaceId, input.workspaceId),
            inArray(candidateBossProvenance.candidateId, ids),
          ),
        ),
      db
        .selectDistinctOn([applications.candidateId], {
          candidateId: applications.candidateId,
          jobTitle: jobs.title,
        })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .where(
          and(
            eq(applications.workspaceId, input.workspaceId),
            inArray(applications.candidateId, ids),
          ),
        )
        .orderBy(applications.candidateId, desc(applications.appliedAt)),
      db
        .select({
          id: candidateFiles.id,
          candidateId: candidateFiles.candidateId,
          fileName: candidateFiles.fileName,
          fileUrl: candidateFiles.fileUrl,
          fileType: candidateFiles.fileType,
          parsedSummary: candidateFiles.parsedSummary,
          parsedExperience: candidateFiles.parsedExperience,
          createdAt: candidateFiles.createdAt,
        })
        .from(candidateFiles)
        .where(
          and(
            eq(candidateFiles.workspaceId, input.workspaceId),
            inArray(candidateFiles.candidateId, ids),
          ),
        )
        .orderBy(desc(candidateFiles.createdAt)),
      db
        .selectDistinctOn([candidateStatusEvents.candidateId])
        .from(candidateStatusEvents)
        .where(
          and(
            eq(candidateStatusEvents.workspaceId, input.workspaceId),
            inArray(candidateStatusEvents.candidateId, ids),
          ),
        )
        .orderBy(
          candidateStatusEvents.candidateId,
          desc(candidateStatusEvents.occurredAt),
          desc(candidateStatusEvents.createdAt),
        ),
      db
        .selectDistinctOn([candidateStatusEvents.candidateId])
        .from(candidateStatusEvents)
        .where(
          and(
            eq(candidateStatusEvents.workspaceId, input.workspaceId),
            inArray(candidateStatusEvents.candidateId, ids),
            eq(candidateStatusEvents.actorKind, "human"),
          ),
        )
        .orderBy(
          candidateStatusEvents.candidateId,
          desc(candidateStatusEvents.occurredAt),
          desc(candidateStatusEvents.createdAt),
        ),
      db
        .select({
          candidateId: interviews.candidateId,
        })
        .from(interviews)
        .where(
          and(
            eq(interviews.workspaceId, input.workspaceId),
            inArray(interviews.candidateId, ids),
          ),
        ),
      db
        .select({
          candidateId: candidateStatusEvents.candidateId,
          actorKind: candidateStatusEvents.actorKind,
          toStatus: candidateStatusEvents.toStatus,
          action: candidateStatusEvents.action,
        })
        .from(candidateStatusEvents)
        .where(
          and(
            eq(candidateStatusEvents.workspaceId, input.workspaceId),
            inArray(candidateStatusEvents.candidateId, ids),
            or(
              eq(candidateStatusEvents.actorKind, "human"),
              eq(candidateStatusEvents.action, "review_undo"),
              inArray(candidateStatusEvents.toStatus, [...HUMAN_OR_INTERVIEW_STATUSES]),
              inArray(candidateStatusEvents.action, [...INTERVIEW_OR_REVIEW_ACTIONS]),
            ),
          ),
        )
        .orderBy(
          candidateStatusEvents.candidateId,
          desc(candidateStatusEvents.occurredAt),
          desc(candidateStatusEvents.createdAt),
        ),
      listSyncedCompanyNames(input.workspaceId),
    ]);

  const screeningById = new Map(screeningRows.map((s) => [s.candidateId, s]));
  const provById = new Map(provRows.map((p) => [p.candidateId, p]));
  const appJobById = new Map(appRows.map((a) => [a.candidateId, a.jobTitle]));
  const interviewCandidateIds = new Set(interviewRows.map((r) => r.candidateId));
  const priorActivityById = new Map<string, typeof priorActivityRows>();
  for (const ev of priorActivityRows) {
    const list = priorActivityById.get(ev.candidateId) ?? [];
    list.push(ev);
    priorActivityById.set(ev.candidateId, list);
  }
  const filesById = new Map<string, typeof fileRows>();
  for (const f of fileRows) {
    const list = filesById.get(f.candidateId) ?? [];
    list.push(f);
    filesById.set(f.candidateId, list);
  }
  const toEv = (row: typeof candidateStatusEvents.$inferSelect | undefined): ReviewStreamEvent | null =>
    row
      ? {
          id: row.id,
          actorKind: row.actorKind,
          actorName: row.actorName,
          toStatus: row.toStatus,
          action: row.action,
          verdict: row.verdict,
          reason: row.reason,
          jobTitle: row.jobTitle,
          occurredAt: row.occurredAt.toISOString(),
        }
      : null;
  const latestEvById = new Map(latestEvRows.map((e) => [e.candidateId, toEv(e)!]));
  const latestHumanById = new Map(latestHumanRows.map((e) => [e.candidateId, toEv(e)!]));

  const counts: FastReviewCounts = {
    pending_top: 0,
    pending_maybe: 0,
    hold_expired: 0,
    pending_all: 0,
    reviewed: 0,
  };

  type Enriched = Omit<ReviewStreamItem, "initialIntel"> & { _priority: number };
  const enrichedAll: Enriched[] = [];

  for (const row of candidateRows) {
    const status = asStatus(row.reviewStatus);
    const holdExp = isHoldExpired(status, row.reviewHoldUntil, now);
    const hasInterview = interviewCandidateIds.has(row.id);
    const hasPriorActivity = hasPriorHumanOrInterviewActivity(priorActivityById.get(row.id) ?? []);
    const pending = isPendingShortlistStatus(status, hasInterview, hasPriorActivity);
    const scr = screeningById.get(row.id);
    const verdict = scr?.verdict === "strong" || scr?.verdict === "maybe" || scr?.verdict === "no" ? scr.verdict : null;
    const prov = provById.get(row.id);
    const lastEv = latestEvById.get(row.id) ?? null;
    const lastHuman = latestHumanById.get(row.id) ?? null;
    const files = filesById.get(row.id) ?? [];

    const jobTitle =
      prov?.bossPosition ||
      scr?.jobTitle ||
      appJobById.get(row.id) ||
      lastEv?.jobTitle ||
      row.headline ||
      null;

    const isTop = pending && (verdict === "strong" || (verdict !== "maybe" && verdict !== "no"));
    const isMaybe = pending && verdict === "maybe";
    const isReviewed =
      !pending &&
      !holdExp &&
      status !== "ai_reviewed" &&
      status !== "received" &&
      status !== "stale";

    if (isTop) counts.pending_top++;
    if (isMaybe) counts.pending_maybe++;
    if (holdExp) counts.hold_expired++;
    if (pending) counts.pending_all++;
    if (isReviewed) counts.reviewed++;

    const inTab =
      (tab === "pending_top" && isTop) ||
      (tab === "pending_maybe" && isMaybe) ||
      (tab === "hold_expired" && holdExp) ||
      (tab === "pending_all" && pending) ||
      (tab === "reviewed" && isReviewed);
    const isExplicitlySelected = selectedId === row.id;
    if (!inTab && !isExplicitlySelected) continue;

    const criteria = Array.isArray(scr?.criteria)
      ? (scr.criteria as Array<{ label: string; result: string; quote?: string }>)
      : [];
    const expCompanies: Array<string | null | undefined> = [];
    if (Array.isArray(row.experienceEntries)) {
      for (const e of row.experienceEntries) expCompanies.push(e?.company);
    }
    for (const f of files.slice(0, 2)) {
      if (Array.isArray(f.parsedExperience)) {
        for (const e of f.parsedExperience) expCompanies.push(e?.company);
      }
    }

    const entities = extractCandidateEntities({
      texts: [
        scr?.reason,
        ...criteria.map((c) => c.quote),
        row.summary,
        row.headline,
        files[0]?.parsedSummary,
      ],
      experienceCompanies: expCompanies,
      knownCompanyNames: syncedCompanyNames,
      maxItems: 8,
    });

    const priority =
      (status === "pushed" ? 30 : holdExp ? 25 : 10) +
      (verdict === "strong" ? 20 : verdict === "maybe" ? 10 : 0);

    enrichedAll.push({
      candidateId: row.id,
      name: `${row.firstName} ${row.lastName}`.trim(),
      headline: row.headline,
      location: row.location,
      email: row.email && !PLACEHOLDER_EMAIL.test(row.email) ? row.email : null,
      phone: row.phone,
      summary: row.summary || files[0]?.parsedSummary || null,
      status,
      statusLabel: statusLabel(status),
      changedAt: row.reviewStatusChangedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      holdUntil: row.reviewHoldUntil?.toISOString() ?? null,
      holdExpired: holdExp,
      jobTitle,
      roleCategory: classifyRoleCategory(jobTitle),
      bossChannelLabel: prov?.bossAccountLabel ?? null,
      bossPosition: prov?.bossPosition ?? null,
      screening:
        scr && verdict
          ? {
              verdict,
              reason: scr.reason,
              criteria,
              jobTitle: scr.jobTitle,
              sourceJobId: scr.sourceJobId,
              model: scr.model,
              screenedAt: scr.screenedAt.toISOString(),
            }
          : null,
      lastHumanEvent: lastHuman,
      lastEvent: lastEv,
      files: files.map((f) => ({
        id: f.id,
        fileName: f.fileName,
        fileUrl: f.fileUrl,
        fileType: f.fileType,
      })),
      entities,
      _priority: priority,
    });
  }

  // Sort pending tabs by priority desc then newest; reviewed tab by newest decision first.
  enrichedAll.sort((a, b) => {
    if (tab !== "reviewed" && b._priority !== a._priority) return b._priority - a._priority;
    const at = a.changedAt ?? a.createdAt;
    const bt = b.changedAt ?? b.createdAt;
    return bt.localeCompare(at);
  });

  const roles = [...new Set(enrichedAll.map((i) => i.roleCategory))].sort();
  const qNorm = (input.q ?? "").trim().toLowerCase();
  const filtered = enrichedAll
    .filter((item) => {
      if (selectedId === item.candidateId) return true;
      if (input.role && input.role !== "all" && item.roleCategory !== input.role) return false;
      if (qNorm) {
        const hay = [item.name, item.jobTitle, item.location, item.screening?.reason, item.summary]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    })
    .slice(0, 150);

  // Batch-read pre-fetched cached intel for visible items (single SQL query).
  const allKeys = [...new Set(filtered.slice(0, 40).flatMap((i) => i.entities.map((e) => e.normalizedKey)))];
  const cachedMap = await getCachedIntelForKeys(input.workspaceId, allKeys);

  const items: ReviewStreamItem[] = filtered.map((item) => {
    const initialIntel: Record<string, ProjectIntelResult> = {};
    for (const ent of item.entities) {
      if (cachedMap[ent.normalizedKey]) {
        initialIntel[ent.normalizedKey] = cachedMap[ent.normalizedKey]!;
      }
    }
    return {
      candidateId: item.candidateId,
      name: item.name,
      headline: item.headline,
      location: item.location,
      email: item.email,
      phone: item.phone,
      summary: item.summary,
      status: item.status,
      statusLabel: item.statusLabel,
      changedAt: item.changedAt,
      createdAt: item.createdAt,
      holdUntil: item.holdUntil,
      holdExpired: item.holdExpired,
      jobTitle: item.jobTitle,
      roleCategory: item.roleCategory,
      bossChannelLabel: item.bossChannelLabel,
      bossPosition: item.bossPosition,
      screening: item.screening,
      lastHumanEvent: item.lastHumanEvent,
      lastEvent: item.lastEvent,
      files: item.files,
      entities: item.entities,
      initialIntel,
    };
  });

  let selectedEvents: ReviewStreamEvent[] = [];
  if (selectedId) {
    const evRows = await db
      .select()
      .from(candidateStatusEvents)
      .where(
        and(
          eq(candidateStatusEvents.workspaceId, input.workspaceId),
          eq(candidateStatusEvents.candidateId, selectedId),
        ),
      )
      .orderBy(desc(candidateStatusEvents.occurredAt), desc(candidateStatusEvents.createdAt))
      .limit(12);
    selectedEvents = evRows.map((r) => toEv(r)!);
  }

  return { tab, counts, items, roles, selectedEvents };
}
