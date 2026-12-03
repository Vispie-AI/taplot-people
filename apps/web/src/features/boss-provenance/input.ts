import { z } from "zod";
import {
  BOSS_CONTACT_DIRECTIONS,
  BOSS_INGEST_PATHS,
} from "@harly/db/boss-provenance";

const optionalTrimmedString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value.length > 0 ? value : undefined))
    .optional();

const safeHttpUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine(
    (value) => {
      if (!value) return true;
      try {
        const parsed = new URL(value);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "URL must use http or https." },
  )
  .transform((value) => (value.length > 0 ? value : undefined))
  .optional();

const optionalIsoDateTime = z
  .string()
  .trim()
  .refine(
    (value) => {
      if (!value) return true;
      return !Number.isNaN(Date.parse(value));
    },
    { message: "Must be a valid ISO-8601 timestamp." },
  )
  .transform((value) => (value.length > 0 ? new Date(value).toISOString() : undefined))
  .optional();

export const bossProvenancePayloadSchema = z
  .object({
    bossChannel: optionalTrimmedString(64),
    bossAccountLabel: optionalTrimmedString(120),
    recruiterSalutation: optionalTrimmedString(64),
    machine: optionalTrimmedString(64),
    ingestPath: z.enum(BOSS_INGEST_PATHS).optional(),
    contactDirection: z.enum(BOSS_CONTACT_DIRECTIONS).optional(),
    greetedAt: optionalIsoDateTime,
    greetEventKey: optionalTrimmedString(160),
    bossPosition: optionalTrimmedString(255),
    bossCandidateId: optionalTrimmedString(128),
    bossCandidateUrl: safeHttpUrlSchema,
    resumeReceivedAt: optionalIsoDateTime,
    sourceRecordId: optionalTrimmedString(128),
    sourceEmailMessageId: optionalTrimmedString(160),
    rawMetadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type BossProvenancePayload = z.infer<typeof bossProvenancePayloadSchema>;

export const bossProvenanceUpsertItemSchema = bossProvenancePayloadSchema
  .extend({
    candidateId: z.string().uuid().optional(),
    sha256: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/)
      .transform((value) => value.toLowerCase())
      .optional(),
  })
  .refine(
    (item) => Boolean(item.candidateId || item.sourceRecordId || item.sha256),
    {
      message: "Provide at least one of candidateId, sourceRecordId, or sha256.",
    },
  );

export type BossProvenanceUpsertItem = z.infer<
  typeof bossProvenanceUpsertItemSchema
>;

export const bossProvenanceBatchRequestSchema = z
  .object({
    items: z.array(bossProvenanceUpsertItemSchema).min(1).max(200),
  })
  .strict();

export type BossProvenanceBatchRequest = z.infer<
  typeof bossProvenanceBatchRequestSchema
>;
