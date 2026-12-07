import type { z } from "zod";

import { batchLookupProjectIntel } from "@/features/project-intel/service";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  batchIntelRequestSchema,
  batchLookupProjectIntelContract,
} from "@/server/api/contracts/project-intel";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(batchLookupProjectIntelContract, async ({ body: rawBody, auth }) => {
    const body = rawBody as z.infer<typeof batchIntelRequestSchema>;
    const results = await batchLookupProjectIntel(auth.workspaceId, body.items);
    return apiOk({ results });
  }),
);
