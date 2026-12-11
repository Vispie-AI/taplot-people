import { NextResponse } from "next/server";
import { z } from "zod";

import { resolveRejectSuggestionsForDashboardCandidate } from "@/features/reject-suggestions/service";
import { getWorkspaceContextOrNull } from "@/features/workspaces/context";
import {
  can,
  requireCandidatePermission,
} from "@/features/workspaces/permissions-server";

export const runtime = "nodejs";

const candidateIdSchema = z.string().uuid();

export async function GET(request: Request) {
  const context = await getWorkspaceContextOrNull();
  if (!context) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const allowed = await can("candidates:view");
  if (!allowed) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(request.url);
  const candidateId = (url.searchParams.get("candidateId") ?? "").trim();
  const parsed = candidateIdSchema.safeParse(candidateId);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid candidateId" }, { status: 400 });
  }

  try {
    await requireCandidatePermission("candidates:view", parsed.data);
  } catch {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const data = await resolveRejectSuggestionsForDashboardCandidate({
    workspaceId: context.organization.id,
    candidateId: parsed.data,
  });
  if (!data) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, data });
}
