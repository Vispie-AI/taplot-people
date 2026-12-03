import { and, eq, isNull } from "drizzle-orm";
import { ApiError } from "@harly/api";
import { candidates, db } from "@harly/db";

import { getCandidateBossProvenance } from "@/features/boss-provenance/service";
import { buildRouteHandler } from "@/server/api/contracts";
import { getCandidateBossProvenanceContract } from "@/server/api/contracts/boss-provenance";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(
    getCandidateBossProvenanceContract,
    async ({ params, auth }) => {
      const [exists] = await db
        .select({ id: candidates.id })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, auth.workspaceId),
            eq(candidates.id, params.id),
            isNull(candidates.deletedAt),
          ),
        )
        .limit(1);
      if (!exists) throw ApiError.notFound("Candidate not found.");
      const provenance = await getCandidateBossProvenance(
        auth.workspaceId,
        params.id,
      );
      return apiOk(provenance);
    },
  ),
);
