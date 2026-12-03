import { z } from "zod";
import {
  BOSS_CONTACT_DIRECTIONS,
  BOSS_INGEST_PATHS,
} from "@harly/db/boss-provenance";

import { bossProvenanceBatchRequestSchema } from "@/features/boss-provenance/input";
import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

export const bossProvenanceSchema = z.object({
  id: z.string().uuid(),
  candidateId: z.string().uuid(),
  bossChannel: z.string(),
  bossAccountLabel: z.string(),
  recruiterSalutation: z.string().nullable(),
  machine: z.string().nullable(),
  ingestPath: z.enum(BOSS_INGEST_PATHS).nullable(),
  contactDirection: z.enum(BOSS_CONTACT_DIRECTIONS),
  greetedAt: z.string().nullable(),
  greetEventKey: z.string().nullable(),
  bossPosition: z.string().nullable(),
  bossCandidateId: z.string().nullable(),
  bossCandidateUrl: z.string().nullable(),
  resumeReceivedAt: z.string().nullable(),
  sourceRecordId: z.string().nullable(),
  sourceEmailMessageId: z.string().nullable(),
  rawMetadata: z.record(z.string(), z.unknown()),
  updatedAt: z.string(),
});

export const putBossProvenanceContract = defineContract({
  method: "PUT",
  path: "/api/v1/integrations/boss/provenance",
  operationId: "putBossProvenance",
  summary: "Upsert BOSS channel provenance for candidates",
  description:
    "Idempotently record or enrich BOSS Zhipin channel provenance (concrete recruiter account / Mac machine, outbound vs inbound direction, greeting timestamp, autopilot event_key, BOSS job posting, and resume receipt timestamp) for up to 200 candidates per request. Resolve candidates by candidateId, BOSS import sourceRecordId, or resume SHA-256. Merging never overwrites a known channel or earlier greeting timestamp with unknown/empty values.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:write"], keyTypes: ["secret"] },
  requestBody: bossProvenanceBatchRequestSchema,
  responses: {
    200: successEnvelopeSchema(
      z.object({
        written: z.number().int(),
        unresolved: z.array(
          z.object({
            index: z.number().int(),
            reason: z.enum([
              "candidate_not_found",
              "source_record_unknown",
              "sha256_unknown",
            ]),
          }),
        ),
        items: z.array(bossProvenanceSchema),
      }),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const getCandidateBossProvenanceContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates/{id}/boss-provenance",
  operationId: "getCandidateBossProvenance",
  summary: "Read BOSS channel provenance for one candidate",
  description:
    "Returns the candidate's recorded BOSS Zhipin channel, recruiter account, Mac machine, first-contact direction, greeting time, BOSS job posting, and correlation keys, or null if none is recorded.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  parameters: {
    path: z.object({ id: z.string().uuid() }),
  },
  responses: {
    200: successEnvelopeSchema(bossProvenanceSchema.nullable()),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const bossProvenanceContracts = [
  putBossProvenanceContract,
  getCandidateBossProvenanceContract,
];
