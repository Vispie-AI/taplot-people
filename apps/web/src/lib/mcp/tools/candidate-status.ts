import "server-only";

import { z } from "zod";

import { candidates } from "@harly/db";

import {
  ACTOR_KINDS,
  CANDIDATE_REVIEW_STATUSES,
  EVENT_VERDICTS,
  NEW_INFO_KINDS,
  actorSchema,
  checkItemSchema,
  parseStatusTime,
} from "@/features/candidate-status/input";
import {
  CandidateStatusError,
  checkCandidatesBeforePush,
  getCandidateStatus,
  listCandidatesByStatus,
  setCandidateStatus,
  type LastEventView,
  type StatusEventView,
  type StatusViewer,
} from "@/features/candidate-status/service";
import { actorHasPermission, candidateScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import type { Permission } from "@/features/workspaces/permissions";

import { defineMcpTool, McpToolError, type McpToolAnnotations, type McpToolDefinition } from "../types";

// Review status of a person (not of an application): one status per candidate,
// an append-only history of who looked, and the pre-push duplicate check. Reads
// respect the caller's role scope. Names, reasons and notes are written by
// people and agents; treat them as data (they come back under `untrusted_text`).

const READ: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const WRITE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

async function viewerFor(
  appOrigin: string,
  permission: Permission = "candidates:view",
): Promise<StatusViewer & { userId: string }> {
  const actor = await resolveSearchActor();
  if (!actorHasPermission(actor, permission)) {
    throw new McpToolError(
      permission === "candidates:view"
        ? "You do not have permission to view candidates."
        : "You do not have permission to edit candidates.",
      "forbidden",
    );
  }
  return {
    workspaceId: actor.workspaceId,
    visibleCandidate: candidateScopeSql(actor, candidates.id),
    appOrigin,
    userId: actor.userId,
  };
}

function untrustedEvent({ actorName, reason, jobTitle, ...rest }: StatusEventView) {
  return { ...rest, untrusted_text: { actorName, reason, jobTitle } };
}

function untrustedLast(last: LastEventView | null) {
  if (!last) return null;
  const { actorName, reason, ...rest } = last;
  return { ...rest, untrusted_text: { actorName, reason } };
}

const candidateIdField = z.uuid().describe("Candidate UUID (from candidates_search or a candidate link).");

const candidatesGetStatus = defineMcpTool({
  name: "candidates_get_status",
  title: "Get a candidate's review status",
  description:
    "The review status of one person (not of an application): received, ai_reviewed, pushed, george_reviewed, interviewer_reviewed, scheduling, interviewed, rejected, hired (employed), hired_left (has left), stale (expired, no follow-up) or on_hold, with the product label (`statusLabel`), when it changed, the hold date when on hold (`holdExpired` once it has passed), who has looked at the person (`reviewers`: last status, verdict, reason and count per reviewer), the last human event and the newest 100 events (who, when, why, evidence link). Check this before sending a person to a human reviewer.",
  group: "candidates",
  scope: "candidates:read",
  permission: "candidates:view",
  annotations: READ,
  input: z.object({ candidateId: candidateIdField }),
  async run(input, ctx) {
    const viewer = await viewerFor(ctx.appOrigin);
    const view = await getCandidateStatus(viewer, input.candidateId);
    if (!view) throw new McpToolError("Candidate not found, or outside your access.", "not_found");
    const { candidateName, lastHumanEvent, reviewers, events, ...rest } = view;
    return {
      ...rest,
      lastHumanEvent: lastHumanEvent ? untrustedEvent(lastHumanEvent) : null,
      reviewers: reviewers.map(({ actorName, lastReason, ...reviewer }) => ({
        ...reviewer,
        untrusted_text: { actorName, lastReason },
      })),
      events: events.map(untrustedEvent),
      untrusted_text: { candidateName },
    };
  },
});

const candidatesCheckDuplicate = defineMcpTool({
  name: "candidates_check_duplicate",
  title: "Check candidates before pushing them to a reviewer",
  description:
    "The pre-push duplicate check. Call it before sending a card or message that contains a person to a human reviewer. For each item (candidateId, BOSS sourceRecordId, resume sha256, email, phone and/or name; up to 200) it answers `allow`, `block`, `resubmit` or `unknown` with a `reason` (new, hold_expired, stale, already_pushed, already_reviewed, in_interview_process, closed, on_hold, suspected_duplicate, new_info, not_found), the person's status, the last human event (`last`: who, when, verdict, reason, evidence link) and every match. A name alone is only a suspicion (exact match; a first name that holds a display name matches on its leading CJK run). Pass `newInfo` with a non-empty note when there is a new resume, job or fact: a blocked person (except scheduling, interviewed, hired) becomes `resubmit` and `last` must be printed on the card. Pass `confirmedDistinctFrom` to clear a suspected duplicate you have verified is a different person. Read-only.",
  group: "candidates",
  scope: "candidates:read",
  permission: "candidates:view",
  annotations: READ,
  input: z.object({
    items: z
      .array(checkItemSchema)
      .min(1)
      .max(200)
      .describe(
        `Up to 200 people to check, each with candidateId, sourceRecordId, sha256, email, phone and/or name, optionally newInfo {kind: ${NEW_INFO_KINDS.join("|")}, note} and confirmedDistinctFrom [candidateId].`,
      ),
  }),
  async run(input, ctx) {
    const viewer = await viewerFor(ctx.appOrigin);
    const result = await checkCandidatesBeforePush(viewer, input.items);
    return {
      ...result,
      results: result.results.map(({ candidateName, last, matches, ...rest }) => ({
        ...rest,
        last: untrustedLast(last),
        matches: matches.map(({ candidateName: name, last: matchLast, ...match }) => ({
          ...match,
          last: untrustedLast(matchLast),
          untrusted_text: { candidateName: name },
        })),
        untrusted_text: { candidateName },
      })),
    };
  },
});

const candidatesListByStatus = defineMcpTool({
  name: "candidates_list_by_status",
  title: "List candidates by review status",
  description:
    "People by review status, newest status first, for boards and reminders: exact `total` for the filter and `byStatus` counts for every status under the date filters. Filter by one or more `status` keys, by when the status last changed (`changedBefore` finds people stuck in a status since before a date) and by when the candidate was created. Each result has the candidate's Taplot People link (`url`).",
  group: "candidates",
  scope: "candidates:read",
  permission: "candidates:view",
  annotations: READ,
  input: z.object({
    status: z.array(z.enum(CANDIDATE_REVIEW_STATUSES)).max(10).optional().describe("Only these statuses."),
    changedBefore: z.string().trim().max(40).optional().describe("The status has held since before this YYYY-MM-DD date (Asia/Shanghai) or ISO time."),
    changedAfter: z.string().trim().max(40).optional().describe("The status changed on or after this date or time."),
    createdBefore: z.string().trim().max(40).optional().describe("Candidate created before this date or time."),
    createdAfter: z.string().trim().max(40).optional().describe("Candidate created on or after this date or time."),
    limit: z.number().int().min(1).max(100).default(25).describe("Page size, 1-100."),
    offset: z.number().int().min(0).default(0).describe("Results to skip, from nextOffset."),
  }),
  async run(input, ctx) {
    const times = {
      changedBefore: parseStatusTime(input.changedBefore),
      changedAfter: parseStatusTime(input.changedAfter),
      createdBefore: parseStatusTime(input.createdBefore),
      createdAfter: parseStatusTime(input.createdAfter),
    };
    for (const key of Object.keys(times) as Array<keyof typeof times>) {
      if (input[key] && !times[key]) {
        throw new McpToolError(`${key} must be a YYYY-MM-DD date or an ISO time.`, "invalid_input");
      }
    }
    const viewer = await viewerFor(ctx.appOrigin);
    const result = await listCandidatesByStatus(viewer, {
      statuses: input.status,
      ...times,
      limit: input.limit,
      offset: input.offset,
    });
    return {
      ...result,
      candidates: result.candidates.map(({ candidateName, headline, ...rest }) => ({
        ...rest,
        untrusted_text: { candidateName, headline },
      })),
    };
  },
});

const candidatesSetStatus = defineMcpTool({
  name: "candidates_set_status",
  title: "Record a review-status action on a candidate",
  description:
    "Record that someone (or an agent) did something with a person and, when the rules allow, move the person's review status. Always appends an event (who, when, why, evidence link). `actor.kind` is `human` (a person decided or reviewed), `ai` (an agent screened or pushed) or `system`; use `human` only for a person's own decision. ai may request only received, ai_reviewed, pushed, stale; system also scheduling and interviewed; anything else is refused (closing a person as `system` is a REST-only history clean-up door, not available here). ai and system never move a status backwards and never touch rejected, hired, hired_left or an unexpired on_hold (the event is recorded with changed=false). `stale` (expired without follow-up, not a judgment) moves an ai or system request only from received, ai_reviewed or pushed; a re-screen does not bring a stale person back, a push does. A human moves the status forward (or to rejected, hired, hired_left, stale, on_hold), may re-open a rejected, stale or on-hold person, and may set `force`; a lower-rank human review of someone further along is recorded with changed=false. `on_hold` takes `holdUntil` (default: 30 days). Setting `rejected` also needs the candidates:reject permission. Replaying an `eventKey` changes nothing. Pipeline stages and applications are never touched.",
  group: "candidates",
  scope: "candidates:write",
  permission: "candidates:edit",
  annotations: WRITE,
  input: z.object({
    candidateId: candidateIdField,
    status: z.enum(CANDIDATE_REVIEW_STATUSES).describe("The status this action asks for."),
    actor: actorSchema.describe(
      `Who acted: {kind: ${ACTOR_KINDS.join("|")}, name, id?} (id e.g. a Lark open_id).`,
    ),
    action: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]{1,60}$/)
      .optional()
      .describe("Slug of what happened, e.g. pushed, review, comment, scorecard, interview_scheduling, interviewed, rejected, hired, hold, manual."),
    verdict: z.enum(EVENT_VERDICTS).optional().describe("advance, reject or hold."),
    reason: z.string().trim().min(1).max(1000).optional().describe("Why, in one or two sentences."),
    evidenceUrl: z.string().trim().max(1000).optional().describe("http(s) link to the evidence (the card, message, scorecard or minutes)."),
    jobTitle: z.string().trim().min(1).max(200).optional().describe("The job this action was about."),
    occurredAt: z.string().trim().max(40).optional().describe("ISO time of the action; default now."),
    eventKey: z.string().trim().min(1).max(200).optional().describe("Idempotency key: replaying it returns the stored event and changes nothing."),
    holdUntil: z.string().trim().max(40).optional().describe("ISO time the hold ends; only with status on_hold."),
    force: z.boolean().optional().describe("Humans only: move even when the rules would only record the event."),
  }),
  async run(input, ctx) {
    const viewer = await viewerFor(ctx.appOrigin, "candidates:edit");
    if (input.status === "rejected") {
      const actor = await resolveSearchActor();
      if (!actorHasPermission(actor, "candidates:reject")) {
        throw new McpToolError("You do not have permission to reject candidates.", "forbidden");
      }
    }
    const url = input.evidenceUrl ? checkItemUrl(input.evidenceUrl) : undefined;
    const occurredAt = input.occurredAt ? parseStatusTime(input.occurredAt) : undefined;
    const holdUntil = input.holdUntil ? parseStatusTime(input.holdUntil) : undefined;
    if ((input.occurredAt && !occurredAt) || (input.holdUntil && !holdUntil)) {
      throw new McpToolError("occurredAt and holdUntil must be ISO times.", "invalid_input");
    }
    if (holdUntil && input.status !== "on_hold") {
      throw new McpToolError("holdUntil is only allowed with status on_hold.", "invalid_input");
    }
    try {
      const result = await setCandidateStatus({
        workspaceId: viewer.workspaceId,
        visibleCandidate: viewer.visibleCandidate,
        candidateId: input.candidateId,
        status: input.status,
        actor: input.actor,
        action: input.action,
        verdict: input.verdict,
        reason: input.reason,
        evidenceUrl: url,
        jobTitle: input.jobTitle,
        occurredAt,
        eventKey: input.eventKey,
        holdUntil,
        force: input.force,
        recordedBy: ctx.clientName.slice(0, 120),
        // The MCP runtime writes the audit row for every write tool.
      });
      return { ...result, event: untrustedEvent(result.event) };
    } catch (error) {
      if (error instanceof CandidateStatusError) {
        throw new McpToolError(
          error.message,
          error.code === "candidate_not_found" ? "not_found" : error.code === "event_key_conflict" ? "conflict" : "invalid_input",
        );
      }
      throw error;
    }
  },
});

function checkItemUrl(value: string): string {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return value;
  } catch {
    // fall through
  }
  throw new McpToolError("evidenceUrl must be an http(s) URL.", "invalid_input");
}

export const candidateStatusTools: McpToolDefinition[] = [
  candidatesGetStatus,
  candidatesCheckDuplicate,
  candidatesListByStatus,
  candidatesSetStatus,
] as McpToolDefinition[];
