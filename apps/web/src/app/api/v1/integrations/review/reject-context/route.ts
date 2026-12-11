import { getRejectContextForIntegration } from "@/features/reject-suggestions/service";
import { buildRouteHandler } from "@/server/api/contracts";
import { getRejectContextContract } from "@/server/api/contracts/reject-suggestions";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getRejectContextContract, async ({ query, auth }) => {
    const q = query as {
      limit?: number;
      includeOnHold?: "true" | "false";
      includeText?: "stale" | "all" | "none";
    };
    const result = await getRejectContextForIntegration({
      workspaceId: auth.workspaceId,
      limit: q.limit,
      includeOnHold: q.includeOnHold !== "false",
      includeText: q.includeText ?? "stale",
    });
    return apiOk(result);
  }),
);
