import { ZodError } from "zod";
import { ApiError } from "@harly/api";

import { upsertRejectSuggestionsBatch } from "@/features/reject-suggestions/service";
import { upsertRejectSuggestionsRequestSchema } from "@/features/reject-suggestions/types";
import { extractRequestMeta } from "@/lib/audit-log";
import { buildRouteHandler } from "@/server/api/contracts";
import { upsertRejectSuggestionsContract } from "@/server/api/contracts/reject-suggestions";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const PUT = withApi(
  buildRouteHandler(
    upsertRejectSuggestionsContract,
    async ({ body, auth, request }) => {
      let parsed;
      try {
        parsed = upsertRejectSuggestionsRequestSchema.parse(body);
      } catch (error) {
        if (error instanceof ZodError) {
          throw ApiError.unprocessable("Validation failed.", error.issues);
        }
        throw error;
      }

      const meta = extractRequestMeta(request);
      const result = await upsertRejectSuggestionsBatch({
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
    },
  ),
);
