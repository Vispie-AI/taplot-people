import type { z } from "zod";

import { upsertBossCompanyIntelBatch } from "@/features/project-intel/service";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  syncBossCompanyIntelContract,
  syncBossCompanyIntelSchema,
} from "@/server/api/contracts/project-intel";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const PUT = withApi(
  buildRouteHandler(syncBossCompanyIntelContract, async ({ body: rawBody, auth }) => {
    const body = rawBody as z.infer<typeof syncBossCompanyIntelSchema>;
    const result = await upsertBossCompanyIntelBatch(auth.workspaceId, body.companies);
    return apiOk(result);
  }),
);
