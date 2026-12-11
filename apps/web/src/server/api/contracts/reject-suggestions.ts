import { z } from "zod";

import { upsertRejectSuggestionsRequestSchema } from "@/features/reject-suggestions/types";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const rejectReasonEntrySchema = z.object({
  label: z.string(),
  rationale: z.string(),
  origin: z.string().optional(),
});

const roleHistoryEntrySchema = z.object({
  label: z.string(),
  count: z.number().int(),
  latestAt: z.string(),
  score: z.number(),
});

const rejectContextCandidateSchema = z.object({
  candidateId: z.string().uuid(),
  firstName: z.string(),
  lastName: z.string(),
  reviewStatus: z.string(),
  location: z.string().nullable(),
  headline: z.string().nullable(),
  summary: z.string().nullable(),
  roleCategory: z.string(),
  job: z
    .object({
      id: z.string().uuid(),
      title: z.string(),
      department: z.string().nullable(),
      location: z.string().nullable(),
      workplaceType: z.string(),
      description: z.string(),
      requirements: z.string().nullable(),
      keywords: z.array(z.string()),
    })
    .nullable(),
  aiScreening: z
    .object({
      verdict: z.string(),
      reason: z.string().nullable(),
      criteria: z.array(
        z.object({
          label: z.string(),
          result: z.string(),
          quote: z.string().optional(),
        }),
      ),
      model: z.string().nullable(),
      screenedAt: z.string(),
      jobTitle: z.string().nullable(),
    })
    .nullable(),
  resume: z
    .object({
      fileId: z.string().uuid(),
      fileName: z.string(),
      contentHash: z.string().nullable(),
      text: z.string().nullable(),
    })
    .nullable(),
  contextHash: z.string(),
  needsRefresh: z.boolean(),
  cached: z
    .object({
      contextHash: z.string(),
      model: z.string().nullable(),
      generatedAt: z.string(),
      expiresAt: z.string(),
      reasons: z.array(rejectReasonEntrySchema),
    })
    .nullable(),
});

export const getRejectContextQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  includeOnHold: z.enum(["true", "false"]).optional(),
  includeText: z.enum(["stale", "all", "none"]).optional(),
});

export const getRejectContextContract = defineContract({
  method: "GET",
  path: "/api/v1/integrations/review/reject-context",
  operationId: "getReviewRejectContext",
  summary: "Fetch candidate context for dynamic rejection chip generation",
  description:
    "Returns pending review candidates with job rubric, first-pass AI screening, extracted resume text (when stale/requested), role-clustered historical rejection reasons, and cached context hashes.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"], keyTypes: ["secret"] },
  parameters: { query: getRejectContextQuery },
  responses: {
    200: successEnvelopeSchema(
      z.object({
        generatedAt: z.string(),
        totalCandidates: z.number().int(),
        refreshNeeded: z.number().int(),
        roleHistory: z.record(z.string(), z.array(roleHistoryEntrySchema)),
        candidates: z.array(rejectContextCandidateSchema),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const upsertRejectSuggestionsContract = defineContract({
  method: "PUT",
  path: "/api/v1/integrations/review/reject-reasons",
  operationId: "upsertReviewRejectReasons",
  summary: "Upsert per-candidate AI rejection quick-tag suggestions",
  description:
    "Stores 4-6 AI-generated, candidate-specific rejection reason quick-tags in `candidate_reject_suggestions` for zero-wait rendering in `/dashboard/review`.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:write"], keyTypes: ["secret"] },
  requestBody: upsertRejectSuggestionsRequestSchema,
  responses: {
    200: successEnvelopeSchema(
      z.object({
        written: z.number().int(),
        skipped: z.number().int(),
        unresolved: z.array(
          z.object({
            index: z.number().int(),
            reason: z.enum(["candidate_not_found", "insufficient_reasons"]),
          }),
        ),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const rejectSuggestionsContracts = [
  getRejectContextContract,
  upsertRejectSuggestionsContract,
];
