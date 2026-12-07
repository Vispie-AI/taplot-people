import type { z } from "zod";

import { lookupProjectIntel } from "@/features/project-intel/service";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  lookupIntelQuerySchema,
  lookupProjectIntelContract,
} from "@/server/api/contracts/project-intel";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(lookupProjectIntelContract, async ({ query: rawQuery, auth }) => {
    const query = rawQuery as z.infer<typeof lookupIntelQuerySchema>;
    const forceRefresh = query.refresh === "1" || query.refresh === "true";
    const result = await lookupProjectIntel(auth.workspaceId, {
      query: query.q,
      kind: query.kind ?? "auto",
      forceRefresh,
    });
    return apiOk(result);
  }),
);
