import { readFile } from "node:fs/promises";
import path from "node:path";

import { resolvePdfJsAsset } from "@/lib/pdfjs-assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serve the official pdf.js browser build and its bundled runtime assets
 * (CMaps for CJK CID fonts, standard PDF fonts, WASM codecs, and ICC profiles)
 * unchanged.
 *
 * Importing `pdfjs-dist` through Turbopack rewrites `import.meta.url` to
 * `file:///`, which Firefox refuses to load from localhost.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ asset: string[] }> },
) {
  const { asset } = await params;
  const spec = resolvePdfJsAsset(asset);
  if (!spec) {
    return new Response("Not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const pdfjsRoot = path.resolve(process.cwd(), "node_modules", "pdfjs-dist");
  const filePath = path.resolve(pdfjsRoot, ...spec.relativePath);
  if (!filePath.startsWith(`${pdfjsRoot}${path.sep}`)) {
    return new Response("Not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  try {
    const body = await readFile(filePath);
    return new Response(body, {
      headers: {
        "Content-Type": spec.contentType,
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return new Response("Not found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    throw err;
  }
}
