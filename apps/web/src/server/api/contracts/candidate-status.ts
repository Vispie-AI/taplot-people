import { z } from "zod";

import {
  CANDIDATE_REVIEW_STATUSES,
  MAX_BATCH_ITEMS,
  MAX_CHECK_ITEMS,
  batchSetRequestSchema,
  checkRequestSchema,
  setStatusBodySchema,
} from "@/features/candidate-status/input";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const statusEnum = z.enum(CANDIDATE_REVIEW_STATUSES);
const candidateIdPath = z.object({ id: z.string().uuid() });

const eventSchema = z.object({
  id: z.string().uuid(),
  fromStatus: z.string(),
  toStatus: z.string(),
  changed: z.boolean(),
  actorKind: z.enum(["human", "ai", "system"]),
  actorName: z.string(),
  actorId: z.string().nullable(),
  action: z.string(),
  verdict: z.string().nullable(),
  reason: z.string().nullable(),
  evidenceUrl: z.string().nullable(),
  jobTitle: z.string().nullable(),
  recordedBy: z.string(),
  occurredAt: z.string(),
});

const lastEventSchema = z.object({
  actorName: z.string(),
  actorKind: z.string(),
  status: z.string(),
  verdict: z.string().nullable(),
  reason: z.string().nullable(),
  evidenceUrl: z.string().nullable(),
  occurredAt: z.string(),
});

const statusViewSchema = z.object({
  candidateId: z.string().uuid(),
  candidateName: z.string(),
  url: z.string(),
  status: statusEnum,
  statusLabel: z.string(),
  changedAt: z.string().nullable(),
  holdUntil: z.string().nullable(),
  holdExpired: z.boolean(),
  lastHumanEvent: eventSchema.nullable(),
  reviewers: z.array(
    z.object({
      actorName: z.string(),
      actorKind: z.string(),
      lastAt: z.string(),
      lastStatus: z.string(),
      lastVerdict: z.string().nullable(),
      lastReason: z.string().nullable(),
      count: z.number().int(),
    }),
  ),
  events: z.array(eventSchema),
});

export const getCandidateStatusContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates/{id}/status",
  operationId: "getCandidateStatus",
  summary: "Get a candidate's review status",
  description:
    "The review status of one person (not of an application), when it changed, the hold date when on hold (`holdExpired` is true once it has passed), who has looked at the person (`reviewers`, newest first, each with the last status, verdict and reason) and the newest 100 events with who, when, why and the evidence link. `statusLabel` is the team's product label.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  parameters: { path: candidateIdPath },
  responses: {
    200: successEnvelopeSchema(statusViewSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

const setResultSchema = z.object({
  candidateId: z.string().uuid(),
  status: statusEnum,
  previousStatus: statusEnum,
  changed: z.boolean(),
  forced: z.boolean(),
  replayed: z.boolean(),
  event: eventSchema,
});

export const setCandidateStatusContract = defineContract({
  method: "POST",
  path: "/api/v1/candidates/{id}/status",
  operationId: "setCandidateStatus",
  summary: "Record a review-status action on a candidate",
  description:
    "Appends one event (who, when, why, evidence link) and moves the person's status when the rules allow. `ai` actors may request only received, ai_reviewed, pushed and stale, `system` actors also scheduling and interviewed; anything else is refused with 422 and no event is written. ai and system never move a status backwards and never touch rejected, hired, hired_left or an unexpired on_hold: the event is recorded with `changed: false`. `stale` (expired, no follow-up; not a judgment) moves an ai or system request only from received, ai_reviewed, pushed or an expired hold, and an ai or system re-screen (received, ai_reviewed) does not bring a stale person back, while a push does; a human always can. A `system` actor may also close a person with `force: true` for `rejected`, `hired` or `hired_left` (history clean-up, REST only): a `reason` is then required (422 `reason_required` without one), and it moves only while no human has closed the person: from received, ai_reviewed, pushed, george_reviewed, interviewer_reviewed, stale, scheduling, interviewed or an expired hold (a human review is an opinion, not a closure); from rejected, hired, hired_left or a running on_hold the event is recorded with `changed: false`. The response says `forced: true` when it moved that way. `ai` never has this door. A human moves the status forward (or to rejected, hired, hired_left, stale, on_hold), may re-open a rejected or on-hold person, and may send `force: true`; a lower-rank human review of someone further along is recorded with `changed: false`. `on_hold` carries `holdUntil` (default: occurredAt + 30 days). Replaying the same `eventKey` returns the stored event with `replayed: true` and changes nothing. The pipeline stage is never touched. Each request is recorded in the audit log with counts only.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:write"], keyTypes: ["secret"] },
  parameters: { path: candidateIdPath },
  requestBody: setStatusBodySchema,
  responses: {
    200: successEnvelopeSchema(setResultSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const batchSetCandidateStatusContract = defineContract({
  method: "POST",
  path: "/api/v1/candidate-status/set",
  operationId: "batchSetCandidateStatus",
  summary: "Record review-status actions on up to 100 candidates",
  description: `The same rules as the single-candidate endpoint, for up to ${MAX_BATCH_ITEMS} items that each name a \`candidateId\`. Items are written independently: one that cannot be written (unknown candidate, an actor kind that may not set that status, an \`eventKey\` already used for another candidate) is listed under \`unresolved\` with its reason and the rest are still written. Recorded in the audit log with counts only.`,
  tags: ["Candidates"],
  auth: { scopes: ["candidates:write"], keyTypes: ["secret"] },
  requestBody: batchSetRequestSchema,
  responses: {
    200: successEnvelopeSchema(
      z.object({
        results: z.array(
          z.object({
            index: z.number().int(),
            candidateId: z.string().uuid(),
            status: statusEnum,
            previousStatus: statusEnum,
            changed: z.boolean(),
            forced: z.boolean(),
            replayed: z.boolean(),
          }),
        ),
        unresolved: z.array(
          z.object({
            index: z.number().int(),
            reason: z.enum([
              "candidate_not_found",
              "actor_not_allowed",
              "event_key_conflict",
              "invalid_occurred_at",
              "invalid_hold_until",
              "reason_required",
            ]),
          }),
        ),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

const matchSchema = z.object({
  candidateId: z.string().uuid(),
  candidateName: z.string(),
  url: z.string(),
  status: statusEnum,
  matchedBy: z.enum(["id", "sha256", "email", "phone", "source_record", "name"]),
  last: lastEventSchema.nullable(),
});

export const checkCandidateStatusContract = defineContract({
  method: "POST",
  path: "/api/v1/candidate-status/check",
  operationId: "checkCandidateStatus",
  summary: "Check candidates before pushing them to a reviewer",
  description: `Call this before sending a card or message with a person to a human reviewer (up to ${MAX_CHECK_ITEMS} items). Each item names the person by \`candidateId\`, BOSS \`sourceRecordId\`, resume file \`sha256\`, \`email\` (@boss.invalid placeholders are ignored), \`phone\` (digits, at least 7) or \`name\`. Identifiers that point at the same person count once; if they point at several people the most advanced one decides. A name alone is only a suspicion: it matches exact names (whitespace and case ignored; full name in either order, or the leading CJK run of a first name that holds a display name with a romanised suffix). Decisions: \`allow\` (new; \`stale\`, expired without follow-up, where \`last\` still says when; or on_hold past its date. Received and ai_reviewed people may be pushed), \`block\` (already_pushed, already_reviewed, in_interview_process, closed, on_hold, or suspected_duplicate when the identifiers say \`allow\` but another candidate with the same name is blocked and is not in \`confirmedDistinctFrom\`), \`resubmit\` (a blocked person, except scheduling, interviewed or hired (still employed; hired_left behaves like rejected), when \`newInfo\` carries a non-empty note: print \`last\` on the card) and \`unknown\` (nobody matches; a new person). \`allowed\` counts allow, resubmit and unknown; \`blocked\` counts block. \`last\` is the person's last human event, else their last event; each match also carries its own \`last\`. Read-only.`,
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  requestBody: checkRequestSchema,
  responses: {
    200: successEnvelopeSchema(
      z.object({
        allowed: z.number().int(),
        blocked: z.number().int(),
        resubmit: z.number().int(),
        results: z.array(
          z.object({
            index: z.number().int(),
            decision: z.enum(["allow", "block", "resubmit", "unknown"]),
            reason: z.enum([
              "new",
              "hold_expired",
              "stale",
              "already_pushed",
              "already_reviewed",
              "in_interview_process",
              "closed",
              "on_hold",
              "suspected_duplicate",
              "new_info",
              "not_found",
            ]),
            candidateId: z.string().uuid().nullable(),
            candidateName: z.string().nullable(),
            url: z.string().nullable(),
            status: statusEnum.nullable(),
            statusLabel: z.string().nullable(),
            changedAt: z.string().nullable(),
            holdUntil: z.string().nullable(),
            holdExpired: z.boolean(),
            last: lastEventSchema.nullable(),
            matches: z.array(matchSchema),
          }),
        ),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const listCandidateStatusQuery = z.object({
  status: z.string().max(300).optional().describe("Comma-separated status keys, e.g. pushed,george_reviewed."),
  changedBefore: z
    .string()
    .max(40)
    .optional()
    .describe("The status has held since before this YYYY-MM-DD date (Asia/Shanghai) or ISO time; a person who never changed counts from their creation."),
  changedAfter: z.string().max(40).optional().describe("The status changed on or after this date or time."),
  createdBefore: z.string().max(40).optional().describe("Candidate created before this date or time."),
  createdAfter: z.string().max(40).optional().describe("Candidate created on or after this date or time."),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const listCandidateStatusContract = defineContract({
  method: "GET",
  path: "/api/v1/candidate-status",
  operationId: "listCandidatesByStatus",
  summary: "List candidates by review status",
  description:
    "People by review status for boards and reminders, newest status first. `total` counts the full filter; `byStatus` counts every status under the date filters only, so a board sees the whole distribution. Dates are YYYY-MM-DD (that day in Asia/Shanghai) or ISO times.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  parameters: { query: listCandidateStatusQuery },
  responses: {
    200: successEnvelopeSchema(
      z.object({
        total: z.number().int(),
        byStatus: z.object(Object.fromEntries(CANDIDATE_REVIEW_STATUSES.map((key) => [key, z.number().int()]))),
        limit: z.number().int(),
        offset: z.number().int(),
        nextOffset: z.number().int().nullable(),
        candidates: z.array(
          z.object({
            candidateId: z.string().uuid(),
            candidateName: z.string(),
            url: z.string(),
            headline: z.string().nullable(),
            status: statusEnum,
            statusLabel: z.string(),
            changedAt: z.string().nullable(),
            createdAt: z.string(),
            holdUntil: z.string().nullable(),
            lastEvent: eventSchema.nullable(),
            lastHumanEvent: eventSchema.nullable(),
          }),
        ),
      }),
    ),
    400: errorEnvelopeSchema,
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const candidateStatusContracts = [
  getCandidateStatusContract,
  setCandidateStatusContract,
  batchSetCandidateStatusContract,
  checkCandidateStatusContract,
  listCandidateStatusContract,
];
