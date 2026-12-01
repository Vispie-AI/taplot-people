import { z } from "zod";

import { CANDIDATE_REVIEW_STATUSES, type CandidateReviewStatus } from "@harly/db/review-status";

/**
 * Per-candidate review status: keys, labels, ranks and request shapes. Pure and
 * client-safe; the API routes, the MCP tools, the dashboard action and the tests
 * share it. The transition rules are in `rules.ts`, the duplicate check in
 * `check-rules.ts`, the database in `service.ts`.
 */

export { CANDIDATE_REVIEW_STATUSES };
export type ReviewStatus = CandidateReviewStatus;

/** Product labels returned by the API as `statusLabel` (the recruiting team's wording). */
export const STATUS_LABELS: Record<ReviewStatus, string> = {
  received: "新收到",
  ai_reviewed: "AI 已审",
  pushed: "已推给 George",
  george_reviewed: "George 看过",
  interviewer_reviewed: "面试官看过或有面评",
  scheduling: "约面中",
  interviewed: "已面",
  rejected: "拒",
  hired: "已录用·在职",
  hired_left: "已录用·已离职",
  stale: "已过期·未跟进",
  on_hold: "搁置",
};

/** Position in the review flow. `rejected`, `hired`, `hired_left`, `stale` and `on_hold` are outside it (see rules.ts). */
export const STATUS_RANK: Record<ReviewStatus, number> = {
  received: 0,
  ai_reviewed: 1,
  pushed: 2,
  george_reviewed: 3,
  interviewer_reviewed: 4,
  scheduling: 5,
  interviewed: 6,
  rejected: 7,
  hired: 8,
  hired_left: 8,
  stale: 7,
  on_hold: 9,
};

export const ACTOR_KINDS = ["human", "ai", "system"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export const EVENT_VERDICTS = ["advance", "reject", "hold"] as const;
export type EventVerdict = (typeof EVENT_VERDICTS)[number];

export const NEW_INFO_KINDS = ["new_resume", "new_job", "new_fact", "hold_expired"] as const;

export const MAX_BATCH_ITEMS = 100;
export const MAX_CHECK_ITEMS = 200;
export const DEFAULT_HOLD_DAYS = 30;
export const MAX_EVENTS_IN_VIEW = 100;

export function isReviewStatus(value: string): value is ReviewStatus {
  return (CANDIDATE_REVIEW_STATUSES as readonly string[]).includes(value);
}

export function statusLabel(status: string): string {
  return isReviewStatus(status) ? STATUS_LABELS[status] : status;
}

const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.iso.datetime({ offset: true });

/** Only web links: the dashboard renders the evidence link as an anchor. */
const evidenceUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((value) => {
    try {
      const protocol = new URL(value).protocol;
      return protocol === "https:" || protocol === "http:";
    } catch {
      return false;
    }
  }, "evidenceUrl must be an http(s) URL.");

export const actorSchema = z
  .object({
    kind: z.enum(ACTOR_KINDS),
    name: text(120),
    id: text(200).optional(),
  })
  .strict();

const statusFields = {
  status: z.enum(CANDIDATE_REVIEW_STATUSES),
  actor: actorSchema,
  action: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{1,60}$/, "action must match [a-z0-9_]{1,60}.")
    .optional(),
  verdict: z.enum(EVENT_VERDICTS).optional(),
  reason: text(1000).optional(),
  evidenceUrl: evidenceUrl.optional(),
  jobTitle: text(200).optional(),
  occurredAt: instant.optional(),
  eventKey: text(200).optional(),
  holdUntil: instant.optional(),
  force: z.boolean().optional(),
};

function holdOnlyWithOnHold(value: { status: string; holdUntil?: string }) {
  return value.holdUntil === undefined || value.status === "on_hold";
}
const HOLD_MESSAGE = { message: "holdUntil is only allowed with status on_hold.", path: ["holdUntil"] };

export const setStatusBodySchema = z
  .object(statusFields)
  .strict()
  .refine(holdOnlyWithOnHold, HOLD_MESSAGE);

export const batchItemSchema = z
  .object({ candidateId: z.uuid(), ...statusFields })
  .strict()
  .refine(holdOnlyWithOnHold, HOLD_MESSAGE);

export const batchSetRequestSchema = z
  .object({ items: z.array(batchItemSchema).min(1).max(MAX_BATCH_ITEMS) })
  .strict();

export type SetStatusBody = z.output<typeof setStatusBodySchema>;
export type BatchItem = z.output<typeof batchItemSchema>;

export const checkItemSchema = z
  .object({
    candidateId: z.uuid().optional(),
    name: text(200).optional(),
    email: text(254).optional(),
    phone: text(60).optional(),
    sha256: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{64}$/, "sha256 must be 64 hex characters.")
      .optional(),
    sourceRecordId: text(64).optional(),
    newInfo: z.object({ kind: z.enum(NEW_INFO_KINDS), note: z.string().trim().max(1000) }).strict().optional(),
    confirmedDistinctFrom: z.array(z.uuid()).max(50).optional(),
  })
  .strict();

export const checkRequestSchema = z
  .object({
    intent: z.literal("push").optional(),
    items: z.array(checkItemSchema).min(1).max(MAX_CHECK_ITEMS),
  })
  .strict();

export type CheckItem = z.output<typeof checkItemSchema>;
export type CheckRequest = z.output<typeof checkRequestSchema>;

/** `YYYY-MM-DD` means that day in Asia/Shanghai (the recruiting team's calendar); anything else is an instant. */
export function parseStatusTime(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00+08:00`) : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function parseStatusList(value: string | undefined): ReviewStatus[] | "invalid" {
  if (!value) return [];
  const parts = value.split(",").map((part) => part.trim()).filter(Boolean);
  if (!parts.every(isReviewStatus)) return "invalid";
  return [...new Set(parts as ReviewStatus[])];
}
