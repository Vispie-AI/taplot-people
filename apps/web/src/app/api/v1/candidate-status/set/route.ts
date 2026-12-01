import { apiKeyLabel, setCandidateStatusBatch } from "@/features/candidate-status/service";
import type { BatchItem } from "@/features/candidate-status/input";
import { extractRequestMeta } from "@/lib/audit-log";
import { buildRouteHandler } from "@/server/api/contracts";
import { batchSetCandidateStatusContract } from "@/server/api/contracts/candidate-status";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(batchSetCandidateStatusContract, async ({ body, auth, request }) => {
    const { items } = body as { items: BatchItem[] };
    const meta = extractRequestMeta(request);
    const result = await setCandidateStatusBatch({
      workspaceId: auth.workspaceId,
      items,
      allowSystemForce: true,
      recordedBy: await apiKeyLabel(auth.workspaceId, auth.keyId),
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
