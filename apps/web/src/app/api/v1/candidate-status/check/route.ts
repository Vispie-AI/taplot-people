import { checkCandidatesBeforePush } from "@/features/candidate-status/service";
import type { CheckRequest } from "@/features/candidate-status/input";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { buildRouteHandler } from "@/server/api/contracts";
import { checkCandidateStatusContract } from "@/server/api/contracts/candidate-status";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(checkCandidateStatusContract, async ({ body, auth }) => {
    const { items } = body as CheckRequest;
    const result = await checkCandidatesBeforePush(
      { workspaceId: auth.workspaceId, appOrigin: getHarlyPublicOrigin() },
      items,
    );
    return apiOk(result);
  }),
);
