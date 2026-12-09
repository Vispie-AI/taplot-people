import "server-only";

import { and, desc, eq, gte, inArray, isNull, lt, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import {
  apiKeys,
  bossResumeImports,
  candidateFiles,
  candidateStatusEvents,
  candidates,
  db,
} from "@harly/db";

import { logAuditEvent } from "@/lib/audit-log";
import { createLogger } from "@/lib/logger";
import { emitWebhookEvent } from "@/server/webhooks/emit";

import {
  decideCheckItem,
  nameMatches,
  normalizeName,
  type CheckMatch,
  type MatchedBy,
  type PushDecision,
  type PushReason,
} from "./check-rules";
import {
  CANDIDATE_REVIEW_STATUSES,
  MAX_EVENTS_IN_VIEW,
  isReviewStatus,
  statusLabel,
  type ActorKind,
  type BatchItem,
  type CheckItem,
  type EventVerdict,
  type ReviewStatus,
} from "./input";
import { decideTransition, isHoldExpired } from "./rules";

const log = createLogger("candidate-status");

/**
 * The one place a candidate's review status changes. REST, the batch endpoint,
 * the MCP tools, the dashboard form and the AI-screening hook all call
 * `recordCandidateStatusEvent`; the rules themselves are in `rules.ts`.
 * Readers pass a viewer: API keys see the whole workspace; signed-in members
 * (MCP, dashboard) add their role scope through `visibleCandidate`.
 */
export type StatusViewer = {
  workspaceId: string;
  visibleCandidate?: SQL;
  /** Public origin for candidate links. */
  appOrigin: string;
};

export type StatusWriteAudit = {
  keyId?: string;
  actorId?: string | null;
  ipAddress?: string;
  userAgent?: string;
};

export type StatusErrorCode =
  | "candidate_not_found"
  | "actor_not_allowed"
  | "event_key_conflict"
  | "invalid_occurred_at"
  | "invalid_hold_until"
  | "reason_required";

export class CandidateStatusError extends Error {
  constructor(
    readonly code: StatusErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CandidateStatusError";
  }
}

const ERROR_MESSAGES: Record<StatusErrorCode, string> = {
  candidate_not_found: "Candidate not found.",
  actor_not_allowed: "This actor kind may not set that status.",
  event_key_conflict: "This eventKey was already used for another candidate.",
  invalid_occurred_at: "occurredAt cannot be in the future.",
  invalid_hold_until: "holdUntil must be after occurredAt.",
  reason_required: "A system actor closing a person with force needs a reason.",
};

function fail(code: StatusErrorCode): never {
  throw new CandidateStatusError(code, ERROR_MESSAGES[code]);
}

const MAX_FUTURE_SKEW_MS = 10 * 60 * 1000;

const DEFAULT_ACTION: Record<ReviewStatus, string> = {
  received: "manual",
  ai_reviewed: "ai_screened",
  pushed: "pushed",
  george_reviewed: "review",
  interviewer_reviewed: "review",
  scheduling: "interview_scheduling",
  interviewed: "interviewed",
  rejected: "rejected",
  hired: "hired",
  hired_left: "hired",
  stale: "expired",
  on_hold: "hold",
};

export type StatusEventView = {
  id: string;
  fromStatus: string;
  toStatus: string;
  changed: boolean;
  actorKind: string;
  actorName: string;
  actorId: string | null;
  action: string;
  verdict: string | null;
  reason: string | null;
  evidenceUrl: string | null;
  jobTitle: string | null;
  recordedBy: string;
  occurredAt: string;
};

type EventRow = typeof candidateStatusEvents.$inferSelect;

function eventView(row: EventRow): StatusEventView {
  return {
    id: row.id,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    changed: row.changed,
    actorKind: row.actorKind,
    actorName: row.actorName,
    actorId: row.actorId,
    action: row.action,
    verdict: row.verdict,
    reason: row.reason,
    evidenceUrl: row.evidenceUrl,
    jobTitle: row.jobTitle,
    recordedBy: row.recordedBy,
    occurredAt: row.occurredAt.toISOString(),
  };
}

function activeCandidate(workspaceId: string, visible?: SQL): SQL {
  return and(
    eq(candidates.workspaceId, workspaceId),
    isNull(candidates.deletedAt),
    isNull(candidates.anonymizedAt),
    visible,
  )!;
}

function personName(row: { firstName: string; lastName: string }): string {
  return `${row.firstName} ${row.lastName}`.trim();
}

function candidateUrl(origin: string, candidateId: string): string {
  return `${origin.replace(/\/$/, "")}/dashboard/candidates/${candidateId}`;
}

function asStatus(value: string): ReviewStatus {
  return isReviewStatus(value) ? value : "received";
}

// ---------------------------------------------------------------- writing

export type RecordStatusInput = {
  workspaceId: string;
  candidateId: string;
  /** Role scope of a signed-in caller; API keys leave it out. */
  visibleCandidate?: SQL;
  status: ReviewStatus;
  actor: { kind: ActorKind; name: string; id?: string };
  action?: string;
  verdict?: EventVerdict;
  reason?: string;
  evidenceUrl?: string;
  jobTitle?: string;
  occurredAt?: Date;
  eventKey?: string;
  holdUntil?: Date;
  force?: boolean;
  /**
   * Offer the narrow `system` + `force` door that closes a person (rejected,
   * hired, hired_left) when no human has closed the person yet. Only the REST routes set
   * it; the MCP tools and the dashboard never do.
   */
  allowSystemForce?: boolean;
  /** API key name, MCP client name or `dashboard:<user id>`. */
  recordedBy: string;
  /** For tests. */
  now?: Date;
};

export type RecordStatusResult = {
  candidateId: string;
  /** The candidate's status after this call. */
  status: ReviewStatus;
  previousStatus: ReviewStatus;
  changed: boolean;
  /** A system actor closed the person through the REST `force` door. */
  forced: boolean;
  replayed: boolean;
  event: StatusEventView;
};

const FORCED_CLOSE_STATUSES = ["rejected", "hired", "hired_left"];

/**
 * Append one event and, when the rules allow, move the candidate. One
 * transaction: the candidate row is locked, so two writers never interleave.
 * Replaying an `eventKey` returns the stored event and changes nothing.
 * Throws `CandidateStatusError`; nothing is written when it does.
 */
export async function recordCandidateStatusEvent(input: RecordStatusInput): Promise<RecordStatusResult> {
  const now = input.now ?? new Date();
  const occurredAt = input.occurredAt ?? now;
  if (occurredAt.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) fail("invalid_occurred_at");
  if (input.holdUntil && input.holdUntil.getTime() <= occurredAt.getTime()) fail("invalid_hold_until");

  return db.transaction(async (tx) => {
    const [candidate] = await tx
      .select({
        id: candidates.id,
        status: candidates.reviewStatus,
        holdUntil: candidates.reviewHoldUntil,
      })
      .from(candidates)
      .where(and(eq(candidates.id, input.candidateId), activeCandidate(input.workspaceId, input.visibleCandidate)))
      .for("update")
      .limit(1);
    if (!candidate) fail("candidate_not_found");
    const current = asStatus(candidate.status);

    const replay = async (): Promise<RecordStatusResult | null> => {
      if (!input.eventKey) return null;
      const [existing] = await tx
        .select()
        .from(candidateStatusEvents)
        .where(
          and(
            eq(candidateStatusEvents.workspaceId, input.workspaceId),
            eq(candidateStatusEvents.eventKey, input.eventKey),
          ),
        )
        .limit(1);
      if (!existing) return null;
      if (existing.candidateId !== input.candidateId) fail("event_key_conflict");
      return {
        candidateId: input.candidateId,
        status: current,
        previousStatus: asStatus(existing.fromStatus),
        changed: existing.changed,
        // Only the force door lets a system actor write a closed status.
        forced: existing.changed && existing.actorKind === "system" && FORCED_CLOSE_STATUSES.includes(existing.toStatus),
        replayed: true,
        event: eventView(existing),
      };
    };
    const replayed = await replay();
    if (replayed) return replayed;

    const decision = decideTransition({
      current,
      holdUntil: candidate.holdUntil,
      now,
      actorKind: input.actor.kind,
      requested: input.status,
      force: input.force,
      occurredAt,
      requestedHoldUntil: input.holdUntil,
      reason: input.reason,
      allowSystemForce: input.allowSystemForce,
    });
    if (!decision.ok) fail(decision.error);

    const [event] = await tx
      .insert(candidateStatusEvents)
      .values({
        workspaceId: input.workspaceId,
        candidateId: input.candidateId,
        fromStatus: current,
        toStatus: input.status,
        changed: decision.changed,
        actorKind: input.actor.kind,
        actorName: input.actor.name,
        actorId: input.actor.id ?? null,
        action: input.action ?? DEFAULT_ACTION[input.status],
        verdict: input.verdict ?? null,
        reason: input.reason ?? null,
        evidenceUrl: input.evidenceUrl ?? null,
        jobTitle: input.jobTitle ?? null,
        recordedBy: input.recordedBy,
        eventKey: input.eventKey ?? null,
        occurredAt,
      })
      .onConflictDoNothing()
      .returning();
    if (!event) {
      // The same eventKey was inserted by a writer on another candidate.
      const raced = await replay();
      if (raced) return raced;
      fail("event_key_conflict");
    }

    if (decision.changed) {
      await tx
        .update(candidates)
        .set({
          reviewStatus: decision.nextStatus,
          reviewStatusChangedAt: occurredAt,
          reviewHoldUntil: decision.nextHoldUntil,
        })
        .where(eq(candidates.id, input.candidateId));
    }
    return {
      candidateId: input.candidateId,
      status: decision.nextStatus,
      previousStatus: current,
      changed: decision.changed,
      forced: decision.changed && decision.reason === "forced" && input.actor.kind === "system",
      replayed: false,
      event: eventView(event),
    };
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Display name of an API key, for `recordedBy`. Never fails the write it labels. */
export async function apiKeyLabel(workspaceId: string, keyId: string | undefined): Promise<string> {
  if (!keyId || !UUID.test(keyId)) return "api";
  try {
    const [row] = await db
      .select({ name: apiKeys.name })
      .from(apiKeys)
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.workspaceId, workspaceId)))
      .limit(1);
    return row?.name.slice(0, 120) ?? "api";
  } catch {
    return "api";
  }
}

async function audit(
  workspaceId: string,
  action: string,
  resourceId: string | undefined,
  context: StatusWriteAudit,
  counts: Record<string, unknown>,
) {
  await logAuditEvent({
    workspaceId,
    actorId: context.actorId ?? undefined,
    action,
    resourceType: "candidate",
    resourceId,
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
    // Counts and ids only: never the reason, names or links.
    metadata: { apiKeyId: context.keyId ?? null, counts },
  });
}

async function emitCandidateStatusWebhook(
  workspaceId: string,
  result: RecordStatusResult,
  actorId?: string | null,
): Promise<void> {
  if (result.replayed) return;
  try {
    await emitWebhookEvent(
      workspaceId,
      "candidate_status.changed",
      {
        candidateId: result.candidateId,
        status: result.status,
        previousStatus: result.previousStatus,
        changed: result.changed,
        event: result.event,
      },
      {
        eventId: result.event.id,
        actorId: actorId ?? undefined,
      },
    );
  } catch (error) {
    log.warn({ error, candidateId: result.candidateId }, "candidate_status.changed webhook failed");
  }
}

/** One set-status request. Audited when `audit` is given (MCP writes its own audit row). */
export async function setCandidateStatus(
  input: RecordStatusInput & { audit?: StatusWriteAudit },
): Promise<RecordStatusResult> {
  const { audit: auditContext, ...record } = input;
  const result = await recordCandidateStatusEvent(record);
  if (auditContext) {
    await audit(input.workspaceId, "candidate.status.recorded", result.candidateId, auditContext, {
      status: result.status,
      previousStatus: result.previousStatus,
      requested: input.status,
      actorKind: input.actor.kind,
      changed: result.changed,
      forced: result.forced,
      replayed: result.replayed,
    });
  }
  await emitCandidateStatusWebhook(input.workspaceId, result, auditContext?.actorId);
  return result;
}

export const REVIEW_UNDO_WINDOW_MS = 5 * 60 * 1000;

export type UndoReviewErrorCode =
  | "candidate_not_found"
  | "nothing_to_undo"
  | "undo_window_expired"
  | "already_progressed"
  | "not_reviewer";

export type UndoReviewResult =
  | { ok: true; restoredStatus: ReviewStatus; undoneEventId: string; event: StatusEventView }
  | { ok: false; code: UndoReviewErrorCode };

const NON_UNDOABLE_CURRENT_STATUSES = new Set<ReviewStatus>([
  "scheduling",
  "interviewed",
  "hired",
  "hired_left",
]);

/**
 * Undo a human review within the 5-minute safety window: restores the candidate's
 * reviewStatus back to `fromStatus` with an auditable `review_undo` event and emits
 * `candidate_status.changed` so downstream automation cancels pending handoff.
 */
export async function undoCandidateReview(input: {
  workspaceId: string;
  candidateId: string;
  actor: { name: string; id: string; isOwner?: boolean };
  eventId?: string;
  audit?: StatusWriteAudit;
  windowMs?: number;
  now?: Date;
}): Promise<UndoReviewResult> {
  const now = input.now ?? new Date();
  const windowMs = input.windowMs ?? REVIEW_UNDO_WINDOW_MS;
  const [candidate] = await db
    .select({
      id: candidates.id,
      status: candidates.reviewStatus,
    })
    .from(candidates)
    .where(and(eq(candidates.id, input.candidateId), activeCandidate(input.workspaceId)))
    .limit(1);
  if (!candidate) return { ok: false, code: "candidate_not_found" };
  const current = asStatus(candidate.status);
  if (NON_UNDOABLE_CURRENT_STATUSES.has(current)) {
    return { ok: false, code: "already_progressed" };
  }

  const [latestHuman] = await db
    .select()
    .from(candidateStatusEvents)
    .where(
      and(
        eq(candidateStatusEvents.workspaceId, input.workspaceId),
        eq(candidateStatusEvents.candidateId, input.candidateId),
        eq(candidateStatusEvents.actorKind, "human"),
      ),
    )
    .orderBy(desc(candidateStatusEvents.occurredAt), desc(candidateStatusEvents.createdAt))
    .limit(1);

  if (!latestHuman || latestHuman.action !== "review") {
    return { ok: false, code: "nothing_to_undo" };
  }
  if (input.eventId && latestHuman.id !== input.eventId) {
    return { ok: false, code: "nothing_to_undo" };
  }
  if (!input.actor.isOwner && latestHuman.actorId && latestHuman.actorId !== input.actor.id) {
    return { ok: false, code: "not_reviewer" };
  }
  if (now.getTime() - latestHuman.occurredAt.getTime() > windowMs) {
    return { ok: false, code: "undo_window_expired" };
  }

  const rawFrom = asStatus(latestHuman.fromStatus);
  const restoreStatus: ReviewStatus =
    rawFrom === "george_reviewed" || rawFrom === "interviewer_reviewed" ? "pushed" : rawFrom;

  const written = await setCandidateStatus({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    status: restoreStatus,
    actor: { kind: "human", name: input.actor.name, id: input.actor.id },
    action: "review_undo",
    reason: `撤回 ${latestHuman.verdict ?? "review"}（5 分钟防误触窗口）`,
    force: true,
    recordedBy: `dashboard:${input.actor.id}`,
    audit: input.audit,
    now,
  });

  return {
    ok: true,
    restoredStatus: written.status,
    undoneEventId: latestHuman.id,
    event: written.event,
  };
}

export type DispatchNowResult =
  | { ok: true; alreadyRequested?: boolean; event?: StatusEventView }
  | { ok: false; code: "candidate_not_found" | "not_awaiting_dispatch" };

/**
 * Record an explicit human "dispatch now" signal on a candidate currently in
 * `george_reviewed` with verdict `advance`, letting the downstream Lark handoff loop
 * flush the interview group card immediately instead of waiting out the batch window.
 */
export async function dispatchCandidateNow(input: {
  workspaceId: string;
  candidateId: string;
  actor: { name: string; id: string };
  jobTitle?: string;
  audit?: StatusWriteAudit;
  now?: Date;
}): Promise<DispatchNowResult> {
  const now = input.now ?? new Date();
  const [candidate] = await db
    .select({
      id: candidates.id,
      status: candidates.reviewStatus,
    })
    .from(candidates)
    .where(and(eq(candidates.id, input.candidateId), activeCandidate(input.workspaceId)))
    .limit(1);
  if (!candidate) return { ok: false, code: "candidate_not_found" };
  if (asStatus(candidate.status) !== "george_reviewed") {
    return { ok: false, code: "not_awaiting_dispatch" };
  }

  const [latestHuman] = await db
    .select()
    .from(candidateStatusEvents)
    .where(
      and(
        eq(candidateStatusEvents.workspaceId, input.workspaceId),
        eq(candidateStatusEvents.candidateId, input.candidateId),
        eq(candidateStatusEvents.actorKind, "human"),
      ),
    )
    .orderBy(desc(candidateStatusEvents.occurredAt), desc(candidateStatusEvents.createdAt))
    .limit(1);

  if (!latestHuman || latestHuman.verdict !== "advance") {
    return { ok: false, code: "not_awaiting_dispatch" };
  }
  if (latestHuman.action === "dispatch_now") {
    return { ok: true, alreadyRequested: true, event: eventView(latestHuman) };
  }

  const written = await setCandidateStatus({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    status: "george_reviewed",
    verdict: "advance",
    actor: { kind: "human", name: input.actor.name, id: input.actor.id },
    action: "dispatch_now",
    reason: "手动点击立即派发",
    jobTitle: input.jobTitle || latestHuman.jobTitle || undefined,
    recordedBy: `dashboard:${input.actor.id}`,
    audit: input.audit,
    now,
  });
  return { ok: true, alreadyRequested: false, event: written.event };
}

export type BatchStatusResult = {
  results: Array<{
    index: number;
    candidateId: string;
    status: ReviewStatus;
    previousStatus: ReviewStatus;
    changed: boolean;
    forced: boolean;
    replayed: boolean;
  }>;
  unresolved: Array<{ index: number; reason: StatusErrorCode }>;
};

/**
 * Up to 100 items, each its own transaction: an item that cannot be written is
 * listed under `unresolved` and the rest still are. One audit row per request.
 */
export async function setCandidateStatusBatch(input: {
  workspaceId: string;
  items: BatchItem[];
  recordedBy: string;
  audit: StatusWriteAudit;
  /** The REST batch endpoint offers the system `force` door. */
  allowSystemForce?: boolean;
}): Promise<BatchStatusResult> {
  const result: BatchStatusResult = { results: [], unresolved: [] };
  for (const [index, item] of input.items.entries()) {
    try {
      const written = await recordCandidateStatusEvent({
        workspaceId: input.workspaceId,
        candidateId: item.candidateId,
        status: item.status,
        actor: item.actor,
        action: item.action,
        verdict: item.verdict,
        reason: item.reason,
        evidenceUrl: item.evidenceUrl,
        jobTitle: item.jobTitle,
        occurredAt: item.occurredAt ? new Date(item.occurredAt) : undefined,
        eventKey: item.eventKey,
        holdUntil: item.holdUntil ? new Date(item.holdUntil) : undefined,
        force: item.force,
        allowSystemForce: input.allowSystemForce,
        recordedBy: input.recordedBy,
      });
      result.results.push({
        index,
        candidateId: written.candidateId,
        status: written.status,
        previousStatus: written.previousStatus,
        changed: written.changed,
        forced: written.forced,
        replayed: written.replayed,
      });
      await emitCandidateStatusWebhook(input.workspaceId, written, input.audit.actorId);
    } catch (error) {
      if (!(error instanceof CandidateStatusError)) throw error;
      result.unresolved.push({ index, reason: error.code });
    }
  }
  await audit(input.workspaceId, "candidate.status.batch_recorded", undefined, input.audit, {
    items: input.items.length,
    written: result.results.length,
    changed: result.results.filter((r) => r.changed).length,
    replayed: result.results.filter((r) => r.replayed).length,
    unresolved: result.unresolved.length,
  });
  return result;
}

/**
 * The AI-screening hook: a written screen records `ai_reviewed` as the
 * screening engine. It never fails the screening write; a refused or failed
 * event is logged and dropped.
 */
export async function recordAiScreenedStatus(input: {
  workspaceId: string;
  candidateId: string;
  sourceJobId: string;
  jobTitle?: string | null;
  model?: string | null;
  reason?: string | null;
  verdict: "strong" | "maybe" | "no";
  screenedAt: Date;
  recordedBy: string;
}): Promise<RecordStatusResult | null> {
  try {
    return await recordCandidateStatusEvent({
      workspaceId: input.workspaceId,
      candidateId: input.candidateId,
      status: "ai_reviewed",
      actor: { kind: "ai", name: input.model?.trim() || "AI screen" },
      action: "ai_screened",
      verdict: input.verdict === "strong" ? "advance" : input.verdict === "no" ? "reject" : undefined,
      reason: input.reason?.trim().slice(0, 1000) || undefined,
      jobTitle: input.jobTitle?.slice(0, 200) || undefined,
      eventKey: `ai-screen:${input.candidateId}:${input.sourceJobId}:${input.screenedAt.toISOString()}`,
      // A screen is evidence from the past; never let a skewed clock reject it.
      occurredAt: input.screenedAt.getTime() > Date.now() ? new Date() : input.screenedAt,
      recordedBy: input.recordedBy,
    });
  } catch (error) {
    log.warn(
      { candidateId: input.candidateId, err: error instanceof Error ? error.message : "unknown" },
      "ai screen status event not recorded",
    );
    return null;
  }
}

// ---------------------------------------------------------------- reading

export type LastEventView = {
  actorName: string;
  actorKind: string;
  status: string;
  verdict: string | null;
  reason: string | null;
  evidenceUrl: string | null;
  occurredAt: string;
};

function lastView(row: EventRow): LastEventView {
  return {
    actorName: row.actorName,
    actorKind: row.actorKind,
    status: row.toStatus,
    verdict: row.verdict,
    reason: row.reason,
    evidenceUrl: row.evidenceUrl,
    occurredAt: row.occurredAt.toISOString(),
  };
}

export type CandidateStatusView = {
  candidateId: string;
  candidateName: string;
  url: string;
  status: ReviewStatus;
  statusLabel: string;
  changedAt: string | null;
  holdUntil: string | null;
  holdExpired: boolean;
  lastHumanEvent: StatusEventView | null;
  reviewers: Array<{
    actorName: string;
    actorKind: string;
    lastAt: string;
    lastStatus: string;
    lastVerdict: string | null;
    lastReason: string | null;
    count: number;
  }>;
  events: StatusEventView[];
};

/** The status, who looked and the newest events of one candidate; null when not found or out of scope. */
export async function getCandidateStatus(
  viewer: StatusViewer,
  candidateId: string,
  now = new Date(),
): Promise<CandidateStatusView | null> {
  const [candidate] = await db
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      status: candidates.reviewStatus,
      changedAt: candidates.reviewStatusChangedAt,
      holdUntil: candidates.reviewHoldUntil,
    })
    .from(candidates)
    .where(and(eq(candidates.id, candidateId), activeCandidate(viewer.workspaceId, viewer.visibleCandidate)))
    .limit(1);
  if (!candidate) return null;

  const scope = and(
    eq(candidateStatusEvents.workspaceId, viewer.workspaceId),
    eq(candidateStatusEvents.candidateId, candidateId),
  );
  const newestFirst = [desc(candidateStatusEvents.occurredAt), desc(candidateStatusEvents.createdAt)] as const;
  const latestInGroup = (column: AnyColumn) =>
    sql`(array_agg(${column} order by ${candidateStatusEvents.occurredAt} desc, ${candidateStatusEvents.createdAt} desc))[1]`;
  const lastAt = sql<Date>`max(${candidateStatusEvents.occurredAt})`.mapWith(candidateStatusEvents.occurredAt);

  const [events, humanRows, reviewers] = await Promise.all([
    db
      .select()
      .from(candidateStatusEvents)
      .where(scope)
      .orderBy(...newestFirst)
      .limit(MAX_EVENTS_IN_VIEW),
    db
      .select()
      .from(candidateStatusEvents)
      .where(and(scope, eq(candidateStatusEvents.actorKind, "human")))
      .orderBy(...newestFirst)
      .limit(1),
    db
      .select({
        actorName: candidateStatusEvents.actorName,
        actorKind: candidateStatusEvents.actorKind,
        lastAt,
        lastStatus: sql<string>`${latestInGroup(candidateStatusEvents.toStatus)}`,
        lastVerdict: sql<string | null>`${latestInGroup(candidateStatusEvents.verdict)}`,
        lastReason: sql<string | null>`${latestInGroup(candidateStatusEvents.reason)}`,
        count: sql<number>`count(*)::int`,
      })
      .from(candidateStatusEvents)
      .where(scope)
      .groupBy(candidateStatusEvents.actorKind, candidateStatusEvents.actorName)
      .orderBy(desc(lastAt)),
  ]);

  const status = asStatus(candidate.status);
  return {
    candidateId: candidate.id,
    candidateName: personName(candidate),
    url: candidateUrl(viewer.appOrigin, candidate.id),
    status,
    statusLabel: statusLabel(status),
    changedAt: candidate.changedAt?.toISOString() ?? null,
    holdUntil: candidate.holdUntil?.toISOString() ?? null,
    holdExpired: isHoldExpired(status, candidate.holdUntil, now),
    lastHumanEvent: humanRows[0] ? eventView(humanRows[0]) : null,
    reviewers: reviewers.map((row) => ({
      actorName: row.actorName,
      actorKind: row.actorKind,
      lastAt: row.lastAt.toISOString(),
      lastStatus: row.lastStatus,
      lastVerdict: row.lastVerdict,
      lastReason: row.lastReason,
      count: row.count,
    })),
    events: events.map(eventView),
  };
}

// ---------------------------------------------------------------- duplicate check

export type CheckMatchView = {
  candidateId: string;
  candidateName: string;
  url: string;
  status: ReviewStatus;
  matchedBy: MatchedBy;
  last: LastEventView | null;
};

export type CheckResultView = {
  index: number;
  decision: PushDecision;
  reason: PushReason;
  candidateId: string | null;
  candidateName: string | null;
  url: string | null;
  status: ReviewStatus | null;
  statusLabel: string | null;
  changedAt: string | null;
  holdUntil: string | null;
  holdExpired: boolean;
  /** The last human event of the person the answer is about, else their last event. */
  last: LastEventView | null;
  matches: CheckMatchView[];
};

export type CheckResponse = {
  /** Items the caller may push: allow, resubmit and unknown. */
  allowed: number;
  /** Items the caller must not push. */
  blocked: number;
  /** Of `allowed`, items that need the previous review printed on the card. */
  resubmit: number;
  results: CheckResultView[];
};

type PersonRow = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  status: string;
  holdUntil: Date | null;
  changedAt: Date | null;
};

type Subject = {
  candidateId: string;
  status: ReviewStatus;
  holdUntil: Date | null;
  candidateName: string;
  firstName: string;
  lastName: string;
  changedAt: Date | null;
};

function subjectOf(row: PersonRow): Subject {
  return {
    candidateId: row.id,
    status: asStatus(row.status),
    holdUntil: row.holdUntil,
    candidateName: personName(row),
    firstName: row.firstName,
    lastName: row.lastName,
    changedAt: row.changedAt,
  };
}

const personColumns = {
  id: candidates.id,
  firstName: candidates.firstName,
  lastName: candidates.lastName,
  email: candidates.email,
  phone: candidates.phone,
  status: candidates.reviewStatus,
  holdUntil: candidates.reviewHoldUntil,
  changedAt: candidates.reviewStatusChangedAt,
};

const PLACEHOLDER_EMAIL = /@boss\.invalid$/i;

export function phoneDigits(value: string | undefined | null): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length >= 7 ? digits : null;
}

/** Postgres side of `normalizeName`: whitespace (incl. U+3000) removed, lower-cased. */
function sqlNameKey(expression: SQL): SQL {
  return sql`lower(regexp_replace(${expression}, '[[:space:]\u3000]', '', 'g'))`;
}

const MAX_NAME_ROWS = 2000;

/**
 * Pre-push duplicate check for a batch of items (SPEC section 4): resolve each
 * to a person (id, BOSS source record, file hash, email, phone; a bare name is
 * only a suspicion), then decide with `decideCheckItem`.
 */
export async function checkCandidatesBeforePush(
  viewer: StatusViewer,
  items: CheckItem[],
  now = new Date(),
): Promise<CheckResponse> {
  const active = activeCandidate(viewer.workspaceId, viewer.visibleCandidate);

  const ids = [...new Set(items.flatMap((item) => (item.candidateId ? [item.candidateId] : [])))];
  const records = [...new Set(items.flatMap((item) => (item.sourceRecordId ? [item.sourceRecordId] : [])))];
  const hashes = [...new Set(items.flatMap((item) => (item.sha256 ? [item.sha256.toLowerCase()] : [])))];
  const emails = [
    ...new Set(
      items.flatMap((item) => {
        const email = item.email?.trim().toLowerCase();
        return email && !PLACEHOLDER_EMAIL.test(email) ? [email] : [];
      }),
    ),
  ];
  const phones = [...new Set(items.flatMap((item) => phoneDigits(item.phone) ?? []))];
  const names = [...new Set(items.flatMap((item) => (item.name && normalizeName(item.name) ? [normalizeName(item.name)] : [])))];

  const [byIdRows, byRecordRows, byHashRows, byEmailRows, byPhoneRows, byNameRows] = await Promise.all([
    ids.length
      ? db.select(personColumns).from(candidates).where(and(active, inArray(candidates.id, ids)))
      : Promise.resolve([] as PersonRow[]),
    records.length
      ? db
          .select({ ...personColumns, key: bossResumeImports.sourceRecordId })
          .from(bossResumeImports)
          .innerJoin(candidates, eq(candidates.id, bossResumeImports.candidateId))
          .where(and(active, eq(bossResumeImports.workspaceId, viewer.workspaceId), inArray(bossResumeImports.sourceRecordId, records)))
      : Promise.resolve([] as Array<PersonRow & { key: string }>),
    hashes.length
      ? db
          .select({ ...personColumns, key: sql<string>`lower(${candidateFiles.contentHash})` })
          .from(candidateFiles)
          .innerJoin(candidates, eq(candidates.id, candidateFiles.candidateId))
          .where(and(active, eq(candidateFiles.workspaceId, viewer.workspaceId), inArray(sql`lower(${candidateFiles.contentHash})`, hashes)))
      : Promise.resolve([] as Array<PersonRow & { key: string }>),
    emails.length
      ? db.select(personColumns).from(candidates).where(and(active, inArray(sql`lower(${candidates.email})`, emails)))
      : Promise.resolve([] as PersonRow[]),
    phones.length
      ? db
          .select(personColumns)
          .from(candidates)
          .where(and(active, inArray(sql`regexp_replace(${candidates.phone}, '\\D', '', 'g')`, phones)))
      : Promise.resolve([] as PersonRow[]),
    names.length
      ? db
          .select(personColumns)
          .from(candidates)
          .where(
            and(
              active,
              or(
                inArray(sqlNameKey(sql`${candidates.firstName} || ${candidates.lastName}`), names),
                inArray(sqlNameKey(sql`${candidates.lastName} || ${candidates.firstName}`), names),
                inArray(
                  sqlNameKey(sql`substring(btrim(${candidates.firstName}) from '^[\u3400-\u4dbf\u4e00-\u9fff]+')`),
                  names,
                ),
              ),
            ),
          )
          .limit(MAX_NAME_ROWS)
      : Promise.resolve([] as PersonRow[]),
  ]);

  const byId = new Map(byIdRows.map((row) => [row.id, row]));
  const group = (rows: Array<PersonRow & { key: string }>) => {
    const map = new Map<string, PersonRow[]>();
    for (const row of rows) map.set(row.key, [...(map.get(row.key) ?? []), row]);
    return map;
  };
  const byRecord = group(byRecordRows);
  const byHash = group(byHashRows);

  const outcomes = items.map((item) => {
    const strong: CheckMatch<Subject>[] = [];
    const add = (rows: PersonRow[] | undefined, matchedBy: MatchedBy) => {
      for (const row of rows ?? []) strong.push({ ...subjectOf(row), matchedBy });
    };
    if (item.candidateId) add(byId.has(item.candidateId) ? [byId.get(item.candidateId)!] : [], "id");
    if (item.sourceRecordId) add(byRecord.get(item.sourceRecordId), "source_record");
    if (item.sha256) add(byHash.get(item.sha256.toLowerCase()), "sha256");
    const email = item.email?.trim().toLowerCase();
    if (email && !PLACEHOLDER_EMAIL.test(email)) add(byEmailRows.filter((row) => row.email.toLowerCase() === email), "email");
    const phone = phoneDigits(item.phone);
    if (phone) add(byPhoneRows.filter((row) => phoneDigits(row.phone) === phone), "phone");
    const byName: CheckMatch<Subject>[] = item.name
      ? byNameRows
          .filter((row) => nameMatches(item.name!, row.firstName, row.lastName))
          .map((row) => ({ ...subjectOf(row), matchedBy: "name" as const }))
      : [];
    return decideCheckItem<Subject>({
      now,
      newInfo: item.newInfo,
      confirmedDistinctFrom: item.confirmedDistinctFrom,
      strong,
      byName,
    });
  });

  // Last events of everyone the answers mention: the last human event, else the last event.
  const involved = [...new Set(outcomes.flatMap((o) => o.matches.map((m) => m.candidateId)))];
  const lastByCandidate = new Map<string, LastEventView>();
  if (involved.length > 0) {
    const scope = and(
      eq(candidateStatusEvents.workspaceId, viewer.workspaceId),
      inArray(candidateStatusEvents.candidateId, involved),
    );
    const newest = [
      candidateStatusEvents.candidateId,
      desc(candidateStatusEvents.occurredAt),
      desc(candidateStatusEvents.createdAt),
    ] as const;
    const [latest, latestHuman] = await Promise.all([
      db.selectDistinctOn([candidateStatusEvents.candidateId]).from(candidateStatusEvents).where(scope).orderBy(...newest),
      db
        .selectDistinctOn([candidateStatusEvents.candidateId])
        .from(candidateStatusEvents)
        .where(and(scope, eq(candidateStatusEvents.actorKind, "human")))
        .orderBy(...newest),
    ]);
    for (const row of latest) lastByCandidate.set(row.candidateId, lastView(row));
    for (const row of latestHuman) lastByCandidate.set(row.candidateId, lastView(row));
  }

  const results: CheckResultView[] = outcomes.map((outcome, index) => {
    const primary = outcome.primary;
    return {
      index,
      decision: outcome.decision,
      reason: outcome.reason,
      candidateId: primary?.candidateId ?? null,
      candidateName: primary?.candidateName ?? null,
      url: primary ? candidateUrl(viewer.appOrigin, primary.candidateId) : null,
      status: primary?.status ?? null,
      statusLabel: primary ? statusLabel(primary.status) : null,
      changedAt: primary?.changedAt?.toISOString() ?? null,
      holdUntil: primary?.holdUntil?.toISOString() ?? null,
      holdExpired: primary ? isHoldExpired(primary.status, primary.holdUntil, now) : false,
      last: primary ? (lastByCandidate.get(primary.candidateId) ?? null) : null,
      matches: outcome.matches.map((match) => ({
        candidateId: match.candidateId,
        candidateName: match.candidateName,
        url: candidateUrl(viewer.appOrigin, match.candidateId),
        status: match.status,
        matchedBy: match.matchedBy,
        last: lastByCandidate.get(match.candidateId) ?? null,
      })),
    };
  });
  return {
    allowed: results.filter((r) => r.decision !== "block").length,
    blocked: results.filter((r) => r.decision === "block").length,
    resubmit: results.filter((r) => r.decision === "resubmit").length,
    results,
  };
}

// ---------------------------------------------------------------- list by status

export type StatusListFilters = {
  statuses?: ReviewStatus[];
  /** The status has held since before this instant (changed, or created when never changed). */
  changedBefore?: Date;
  changedAfter?: Date;
  createdBefore?: Date;
  createdAfter?: Date;
  limit?: number;
  offset?: number;
};

export type StatusListRow = {
  candidateId: string;
  candidateName: string;
  url: string;
  headline: string | null;
  status: ReviewStatus;
  statusLabel: string;
  changedAt: string | null;
  createdAt: string;
  holdUntil: string | null;
  lastEvent: StatusEventView | null;
  lastHumanEvent: StatusEventView | null;
};

/**
 * People by status, for boards and reminders. `total` counts the full filter;
 * `byStatus` counts every status under the date filters only, so a board sees
 * the whole distribution next to the page it asked for.
 */
export async function listCandidatesByStatus(viewer: StatusViewer, filters: StatusListFilters = {}) {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const offset = Math.max(filters.offset ?? 0, 0);
  // A person who never changed has held `received` since they were created.
  const since = sql`coalesce(${candidates.reviewStatusChangedAt}, ${candidates.createdAt})`;
  const instant = (value: Date) => sql`${value.toISOString()}::timestamptz`;
  const dateFilters = [
    activeCandidate(viewer.workspaceId, viewer.visibleCandidate),
    filters.changedBefore ? sql`${since} < ${instant(filters.changedBefore)}` : undefined,
    filters.changedAfter ? sql`${since} >= ${instant(filters.changedAfter)}` : undefined,
    filters.createdBefore ? lt(candidates.createdAt, filters.createdBefore) : undefined,
    filters.createdAfter ? gte(candidates.createdAt, filters.createdAfter) : undefined,
  ];
  const statusFilter = filters.statuses?.length ? inArray(candidates.reviewStatus, filters.statuses) : undefined;

  const [rows, counts] = await Promise.all([
    db
      .select({
        id: candidates.id,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        headline: candidates.headline,
        status: candidates.reviewStatus,
        changedAt: candidates.reviewStatusChangedAt,
        createdAt: candidates.createdAt,
        holdUntil: candidates.reviewHoldUntil,
      })
      .from(candidates)
      .where(and(...dateFilters, statusFilter))
      .orderBy(desc(since), candidates.id)
      .limit(limit)
      .offset(offset),
    db
      .select({ status: candidates.reviewStatus, n: sql<number>`count(*)::int` })
      .from(candidates)
      .where(and(...dateFilters))
      .groupBy(candidates.reviewStatus),
  ]);
  const byStatus = Object.fromEntries(CANDIDATE_REVIEW_STATUSES.map((key) => [key, 0])) as Record<ReviewStatus, number>;
  for (const row of counts) if (isReviewStatus(row.status)) byStatus[row.status] = row.n;
  const total = filters.statuses?.length
    ? filters.statuses.reduce((sum, key) => sum + byStatus[key], 0)
    : Object.values(byStatus).reduce((sum, n) => sum + n, 0);

  const pageIds = rows.map((row) => row.id);
  const lastEventByCandidate = new Map<string, StatusEventView>();
  const lastHumanByCandidate = new Map<string, StatusEventView>();
  if (pageIds.length > 0) {
    const scope = and(
      eq(candidateStatusEvents.workspaceId, viewer.workspaceId),
      inArray(candidateStatusEvents.candidateId, pageIds),
    );
    const newest = [
      candidateStatusEvents.candidateId,
      desc(candidateStatusEvents.occurredAt),
      desc(candidateStatusEvents.createdAt),
    ] as const;
    const [latestRows, latestHumanRows] = await Promise.all([
      db.selectDistinctOn([candidateStatusEvents.candidateId]).from(candidateStatusEvents).where(scope).orderBy(...newest),
      db
        .selectDistinctOn([candidateStatusEvents.candidateId])
        .from(candidateStatusEvents)
        .where(and(scope, eq(candidateStatusEvents.actorKind, "human")))
        .orderBy(...newest),
    ]);
    for (const ev of latestRows) lastEventByCandidate.set(ev.candidateId, eventView(ev));
    for (const ev of latestHumanRows) lastHumanByCandidate.set(ev.candidateId, eventView(ev));
  }

  const candidatesView: StatusListRow[] = rows.map((row) => {
    const status = asStatus(row.status);
    return {
      candidateId: row.id,
      candidateName: personName(row),
      url: candidateUrl(viewer.appOrigin, row.id),
      headline: row.headline,
      status,
      statusLabel: statusLabel(status),
      changedAt: row.changedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      holdUntil: row.holdUntil?.toISOString() ?? null,
      lastEvent: lastEventByCandidate.get(row.id) ?? null,
      lastHumanEvent: lastHumanByCandidate.get(row.id) ?? null,
    };
  });
  return {
    total,
    byStatus,
    limit,
    offset,
    nextOffset: offset + rows.length < total ? offset + rows.length : null,
    candidates: candidatesView,
  };
}
