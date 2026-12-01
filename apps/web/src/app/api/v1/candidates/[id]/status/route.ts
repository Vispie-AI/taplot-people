import { ApiError } from "@harly/api";

import { apiKeyLabel, getCandidateStatus, setCandidateStatus } from "@/features/candidate-status/service";
import type { SetStatusBody } from "@/features/candidate-status/input";
import { extractRequestMeta } from "@/lib/audit-log";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { buildRouteHandler } from "@/server/api/contracts";
import { getCandidateStatusContract, setCandidateStatusContract } from "@/server/api/contracts/candidate-status";
import { candidateStatusApiError } from "@/server/api/candidate-status-errors";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getCandidateStatusContract, async ({ params, auth }) => {
    const view = await getCandidateStatus(
      { workspaceId: auth.workspaceId, appOrigin: getHarlyPublicOrigin() },
      params.id,
    );
    if (!view) throw ApiError.notFound("Candidate not found.");
    return apiOk(view);
  }),
);

export const POST = withApi(
  buildRouteHandler(setCandidateStatusContract, async ({ params, body: rawBody, auth, request }) => {
    const body = rawBody as SetStatusBody;
    const meta = extractRequestMeta(request);
    try {
      const result = await setCandidateStatus({
        workspaceId: auth.workspaceId,
        candidateId: params.id,
        status: body.status,
        actor: body.actor,
        action: body.action,
        verdict: body.verdict,
        reason: body.reason,
        evidenceUrl: body.evidenceUrl,
        jobTitle: body.jobTitle,
        occurredAt: body.occurredAt ? new Date(body.occurredAt) : undefined,
        eventKey: body.eventKey,
        holdUntil: body.holdUntil ? new Date(body.holdUntil) : undefined,
        force: body.force,
        // The REST API offers the narrow system `force` door (history clean-up).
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
    } catch (error) {
      return candidateStatusApiError(error);
    }
  }),
);
