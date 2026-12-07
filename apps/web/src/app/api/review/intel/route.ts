import { NextResponse } from "next/server";
import { z } from "zod";

import {
  batchLookupProjectIntel,
  lookupProjectIntel,
} from "@/features/project-intel/service";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can } from "@/features/workspaces/permissions-server";

export const runtime = "nodejs";

const kindSchema = z.enum(["auto", "game", "company"]).default("auto");

const batchBodySchema = z.object({
  items: z
    .array(
      z.object({
        query: z.string().trim().min(1).max(120),
        kind: kindSchema.optional(),
        forceRefresh: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(12),
});

export async function GET(request: Request) {
  try {
    const allowed = await can("candidates:view");
    if (!allowed) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const { organization } = await getWorkspaceContext();
    const { searchParams } = new URL(request.url);
    const q = (searchParams.get("q") ?? "").trim();
    if (!q) return NextResponse.json({ error: "Missing q" }, { status: 400 });
    const kindParsed = kindSchema.safeParse(searchParams.get("kind") ?? "auto");
    const kind = kindParsed.success ? kindParsed.data : "auto";
    const refresh = searchParams.get("refresh") === "1" || searchParams.get("refresh") === "true";

    const data = await lookupProjectIntel(organization.id, {
      query: q,
      kind,
      forceRefresh: refresh,
    });
    return NextResponse.json({ ok: true, data });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function POST(request: Request) {
  try {
    const allowed = await can("candidates:view");
    if (!allowed) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const { organization } = await getWorkspaceContext();
    const raw = await request.json().catch(() => null);
    const parsed = batchBodySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }
    const results = await batchLookupProjectIntel(organization.id, parsed.data.items);
    return NextResponse.json({ ok: true, results });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
