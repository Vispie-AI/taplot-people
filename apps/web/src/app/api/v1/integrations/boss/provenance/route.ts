import { ZodError } from "zod";
import { ApiError } from "@harly/api";

import { bossProvenanceBatchRequestSchema } from "@/features/boss-provenance/input";
import { upsertBossProvenanceBatch } from "@/features/boss-provenance/service";
import { extractRequestMeta } from "@/lib/audit-log";
import { buildRouteHandler } from "@/server/api/contracts";
import { putBossProvenanceContract } from "@/server/api/contracts/boss-provenance";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const PUT = withApi(
  buildRouteHandler(putBossProvenanceContract, async ({ body, auth, request }) => {
    let parsed;
    try {
      parsed = bossProvenanceBatchRequestSchema.parse(body);
    } catch (error) {
      if (error instanceof ZodError) {
        throw ApiError.unprocessable("Validation failed.", error.issues);
      }
      throw error;
    }
    const meta = extractRequestMeta(request);
    const result = await upsertBossProvenanceBatch({
      workspaceId: auth.workspaceId,
      items: parsed.items,
      audit: {
        keyId: auth.keyId,
        actorId: auth.createdById,
        ipAddress: meta.ipAddress ?? undefined,
        userAgent: meta.userAgent,
      },
    });
    return apiOk(result);
  }),
);
