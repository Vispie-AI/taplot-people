import type { z } from "zod";
import { ApiError } from "@harly/api";

import { parseStatusList, parseStatusTime } from "@/features/candidate-status/input";
import { listCandidatesByStatus } from "@/features/candidate-status/service";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { buildRouteHandler } from "@/server/api/contracts";
import { listCandidateStatusContract, listCandidateStatusQuery } from "@/server/api/contracts/candidate-status";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listCandidateStatusContract, async ({ query: rawQuery, auth }) => {
    const query = rawQuery as z.infer<typeof listCandidateStatusQuery>;
    const statuses = parseStatusList(query.status);
    if (statuses === "invalid") {
      throw ApiError.badRequest("status must be a comma-separated list of known status keys.");
    }
    const times = {
      changedBefore: parseStatusTime(query.changedBefore),
      changedAfter: parseStatusTime(query.changedAfter),
      createdBefore: parseStatusTime(query.createdBefore),
      createdAfter: parseStatusTime(query.createdAfter),
    };
    for (const key of Object.keys(times) as Array<keyof typeof times>) {
      if (query[key] && !times[key]) {
        throw ApiError.badRequest(`${key} must be a YYYY-MM-DD date or an ISO time.`);
      }
    }
    const result = await listCandidatesByStatus(
      { workspaceId: auth.workspaceId, appOrigin: getHarlyPublicOrigin() },
      { statuses, ...times, limit: query.limit, offset: query.offset },
    );
    return apiOk(result);
  }),
);
