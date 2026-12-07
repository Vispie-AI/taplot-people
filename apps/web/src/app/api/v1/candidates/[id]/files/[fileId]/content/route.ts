import { NextResponse } from "next/server";

import { readCandidateFileContentForApi } from "@/features/candidates/files-service";
import { buildRouteHandler } from "@/server/api/contracts";
import { downloadCandidateFileContract } from "@/server/api/contracts/candidates";
import { withApi } from "@/server/api/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function contentDispositionFilename(fileName: string): string {
  const safeAscii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(fileName);
  return `attachment; filename="${safeAscii || "resume.pdf"}"; filename*=UTF-8''${encoded}`;
}

export const GET = withApi(
  buildRouteHandler(downloadCandidateFileContract, async ({ params, auth }) => {
    const { fileName, contentType, bytes } = await readCandidateFileContentForApi({
      workspaceId: auth.workspaceId,
      candidateId: params.id,
      fileId: params.fileId,
    });
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": contentType,
        "Content-Disposition": contentDispositionFilename(fileName),
        "X-Content-Type-Options": "nosniff",
      },
    });
  }),
);
