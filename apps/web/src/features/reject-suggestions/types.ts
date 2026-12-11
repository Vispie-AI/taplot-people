import { z } from "zod";

export const REJECT_CHIP_MIN = 4;
export const REJECT_CHIP_MAX = 6;
export const MAX_REJECT_SUGGESTION_WRITE_ITEMS = 100;

export const REJECT_SUGGESTION_ORIGINS = [
  "ai",
  "history",
  "screening_gap",
  "role_default",
] as const;

export type RejectReasonOrigin = (typeof REJECT_SUGGESTION_ORIGINS)[number];

export type RejectSuggestionSource =
  | "ai_cache"
  | "ai_cache_plus_live"
  | "role_fallback";

export const rejectSuggestionItemSchema = z
  .object({
    label: z.string().trim().min(2).max(40),
    rationale: z.string().trim().min(1).max(200).default(""),
    origin: z.enum(REJECT_SUGGESTION_ORIGINS).optional(),
  })
  .strict();

export type RejectSuggestionItem = {
  label: string;
  rationale: string;
  origin: RejectReasonOrigin;
};

export type RejectSuggestionBundle = {
  roleCategory: string;
  source: RejectSuggestionSource;
  model: string | null;
  generatedAt: string | null;
  chips: RejectReasonChip[];
};

export type RejectReasonChip = {
  label: string;
  rationale: string;
  origin: RejectReasonOrigin;
};

export const upsertRejectSuggestionCandidateSchema = z
  .object({
    candidateId: z.string().uuid(),
    roleCategory: z.string().trim().min(1).max(40).optional(),
    jobTitle: z.string().trim().max(160).nullable().optional(),
    contextHash: z.string().trim().min(8).max(128),
    model: z.string().trim().min(1).max(120).nullable().optional(),
    generatedAt: z.string().datetime({ offset: true }).optional(),
    ttlDays: z.number().int().min(1).max(90).optional(),
    reasons: z
      .array(
        z
          .object({
            label: z.string().trim().min(2).max(40),
            rationale: z.string().trim().max(200).default(""),
            category: z.string().trim().max(40).optional(),
          })
          .strict(),
      )
      .min(REJECT_CHIP_MIN)
      .max(REJECT_CHIP_MAX),
  })
  .strict();

export const upsertRejectSuggestionsRequestSchema = z
  .object({
    items: z
      .array(upsertRejectSuggestionCandidateSchema)
      .min(1)
      .max(MAX_REJECT_SUGGESTION_WRITE_ITEMS),
  })
  .strict();

export type UpsertRejectSuggestionCandidate = z.output<
  typeof upsertRejectSuggestionCandidateSchema
>;
