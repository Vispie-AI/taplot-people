import { z } from "zod";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const intelKindEnum = z.enum(["auto", "game", "company"]);

const intelSourceRefSchema = z.object({
  label: z.string(),
  url: z.string(),
  fetchedAt: z.string(),
});

const steamIntelSchema = z.object({
  appId: z.number().int(),
  name: z.string(),
  storeUrl: z.string(),
  releaseDate: z.string().nullable(),
  developers: z.array(z.string()),
  publishers: z.array(z.string()),
  reviewCount: z.number().int().nullable(),
  positivePercent: z.number().nullable(),
  reviewSummary: z.string().nullable(),
  reviewTooltip: z.string().nullable(),
  steamSpyOwners: z.string().nullable(),
  steamSpyPositive: z.number().int().nullable(),
  steamSpyNegative: z.number().int().nullable(),
  steamSpyUrl: z.string().nullable(),
  tags: z.array(z.string()),
  fetchedAt: z.string(),
});

const tapTapIntelSchema = z.object({
  appId: z.number().int(),
  title: z.string(),
  url: z.string(),
  score: z.string().nullable(),
  reviewCount: z.number().int().nullable(),
  reserveCount: z.number().int().nullable(),
  fansCount: z.number().int().nullable(),
  playTotal: z.number().int().nullable(),
  developers: z.array(z.string()),
  fetchedAt: z.string(),
});

const appStoreIntelSchema = z.object({
  trackName: z.string(),
  sellerName: z.string().nullable(),
  url: z.string(),
  rating: z.number().nullable(),
  ratingCount: z.number().int().nullable(),
  releaseDate: z.string().nullable(),
  genre: z.string().nullable(),
  country: z.enum(["us", "cn"]),
  fetchedAt: z.string(),
});

const companyIntelSchema = z.object({
  name: z.string(),
  tier: z.string().nullable(),
  families: z.record(z.string(), z.string()),
  products: z.array(z.string()),
  scale: z.string().nullable(),
  notes: z.string().nullable(),
  sourceLabel: z.string(),
  sourceUrl: z.string().nullable(),
  fetchedAt: z.string(),
});

export const projectIntelResultSchema = z.object({
  query: z.string(),
  normalizedKey: z.string(),
  kind: intelKindEnum,
  found: z.boolean(),
  cached: z.boolean(),
  fetchedAt: z.string(),
  summary: z.string(),
  steam: steamIntelSchema.nullable(),
  taptap: tapTapIntelSchema.nullable(),
  appStore: appStoreIntelSchema.nullable(),
  company: companyIntelSchema.nullable(),
  sources: z.array(intelSourceRefSchema),
});

export const lookupIntelQuerySchema = z.object({
  q: z.string().trim().min(1).max(120).describe("Game, app, or company name to look up."),
  kind: intelKindEnum.optional().describe("Entity kind: auto (default), game, or company."),
  refresh: z.enum(["0", "1", "true", "false"]).optional().describe("Pass 1/true to bypass 24h cache."),
});

export const lookupProjectIntelContract = defineContract({
  method: "GET",
  path: "/api/v1/intel/lookup",
  operationId: "lookupProjectIntel",
  summary: "Look up cached or live Steam / TapTap / App Store / BOSS company intel",
  description:
    "Shared game, product and company intelligence layer used by Taplot People `/dashboard/review` and BOSS sourcing cards. Returns sourced review counts, ratings, release dates, estimated sales (SteamSpy) and BOSS company tiers with fetch timestamps; missing data is explicitly marked absent.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  parameters: { query: lookupIntelQuerySchema },
  responses: {
    200: successEnvelopeSchema(projectIntelResultSchema),
    400: errorEnvelopeSchema,
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const batchIntelRequestSchema = z.object({
  items: z
    .array(
      z.object({
        query: z.string().trim().min(1).max(120),
        kind: intelKindEnum.optional(),
        forceRefresh: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(15),
});

export const batchLookupProjectIntelContract = defineContract({
  method: "POST",
  path: "/api/v1/intel/batch",
  operationId: "batchLookupProjectIntel",
  summary: "Batch look up or pre-fetch up to 15 game/company intel entries",
  description:
    "Pre-fetches and caches Steam, TapTap, App Store and BOSS company intel for up to 15 entities in parallel. Shared between Taplot People review queue pre-warming and BOSS sourcing push cards.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  requestBody: batchIntelRequestSchema,
  responses: {
    200: successEnvelopeSchema(z.object({ results: z.array(projectIntelResultSchema) })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const syncBossCompanyIntelSchema = z.object({
  companies: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        aliases: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
        tier: z.string().trim().max(24).nullable().optional(),
        families: z.record(z.string(), z.string()).optional(),
        products: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
        scale: z.string().trim().max(80).nullable().optional(),
        notes: z.string().trim().max(600).nullable().optional(),
        sourceUrl: z.string().url().nullable().optional(),
        fetchedAt: z.string().optional(),
      }),
    )
    .min(1)
    .max(500),
});

export const syncBossCompanyIntelContract = defineContract({
  method: "PUT",
  path: "/api/v1/integrations/intel/companies",
  operationId: "syncBossCompanyIntel",
  summary: "Sync BOSS company library tiers into Taplot People intel cache",
  description:
    "Idempotently upserts BOSS company library tiers, products and notes into `project_intel_cache` so in-place company lookups in `/dashboard/review` and `/api/v1/intel/*` reflect live company tiers.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:write"], keyTypes: ["secret"] },
  requestBody: syncBossCompanyIntelSchema,
  responses: {
    200: successEnvelopeSchema(z.object({ upserted: z.number().int() })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const projectIntelContracts = [
  lookupProjectIntelContract,
  batchLookupProjectIntelContract,
  syncBossCompanyIntelContract,
];
