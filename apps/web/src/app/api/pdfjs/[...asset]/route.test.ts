import { describe, expect, it } from "vitest";

import { resolvePdfJsAsset } from "@/lib/pdfjs-assets";

import { GET } from "./route";

async function requestAsset(segments: string[]) {
  return GET(new Request("http://localhost/api/pdfjs"), {
    params: Promise.resolve({ asset: segments }),
  });
}

describe("/api/pdfjs/[...asset] route", () => {
  it("resolves allowlisted build, CMap, standard font, WASM, and ICC assets", () => {
    expect(resolvePdfJsAsset(["pdf.worker.min.mjs"])).toEqual({
      relativePath: ["build", "pdf.worker.min.mjs"],
      contentType: "text/javascript; charset=utf-8",
    });
    expect(resolvePdfJsAsset(["cmaps", "GBK-EUC-H.bcmap"])).toEqual({
      relativePath: ["cmaps", "GBK-EUC-H.bcmap"],
      contentType: "application/octet-stream",
    });
    expect(
      resolvePdfJsAsset(["standard_fonts", "LiberationSans-Regular.ttf"]),
    ).toEqual({
      relativePath: ["standard_fonts", "LiberationSans-Regular.ttf"],
      contentType: "font/ttf",
    });
    expect(resolvePdfJsAsset(["standard_fonts", "FoxitSymbol.pfb"])).toEqual({
      relativePath: ["standard_fonts", "FoxitSymbol.pfb"],
      contentType: "application/octet-stream",
    });
    expect(resolvePdfJsAsset(["wasm", "qcms_bg.wasm"])).toEqual({
      relativePath: ["wasm", "qcms_bg.wasm"],
      contentType: "application/wasm",
    });
    expect(
      resolvePdfJsAsset(["iccs", "CGATS001Compat-v2-micro.icc"]),
    ).toEqual({
      relativePath: ["iccs", "CGATS001Compat-v2-micro.icc"],
      contentType: "application/vnd.iccprofile",
    });
  });

  it("rejects path traversal, unknown directories, and disallowed extensions", () => {
    expect(resolvePdfJsAsset([])).toBeNull();
    expect(resolvePdfJsAsset(["..", "package.json"])).toBeNull();
    expect(resolvePdfJsAsset(["cmaps", "../package.json"])).toBeNull();
    expect(resolvePdfJsAsset(["cmaps", "LICENSE"])).toBeNull();
    expect(resolvePdfJsAsset(["standard_fonts", "LICENSE_FOXIT"])).toBeNull();
    expect(resolvePdfJsAsset(["build", "pdf.mjs"])).toBeNull();
    expect(resolvePdfJsAsset(["legacy", "build", "pdf.mjs"])).toBeNull();
    expect(resolvePdfJsAsset(["cmaps", "sub", "GBK-EUC-H.bcmap"])).toBeNull();
  });

  it("serves real bundled CMap, standard font, WASM, ICC, and worker files", async () => {
    const cases: Array<[string[], string]> = [
      [["pdf.worker.min.mjs"], "text/javascript; charset=utf-8"],
      [["cmaps", "GBK-EUC-H.bcmap"], "application/octet-stream"],
      [["cmaps", "UniGB-UTF16-H.bcmap"], "application/octet-stream"],
      [["standard_fonts", "FoxitSymbol.pfb"], "application/octet-stream"],
      [["standard_fonts", "LiberationSans-Regular.ttf"], "font/ttf"],
      [["wasm", "qcms_bg.wasm"], "application/wasm"],
      [["iccs", "CGATS001Compat-v2-micro.icc"], "application/vnd.iccprofile"],
    ];

    for (const [segments, expectedType] of cases) {
      const response = await requestAsset(segments);
      expect(response.status, segments.join("/")).toBe(200);
      expect(response.headers.get("content-type")).toBe(expectedType);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(0);
    }
  });

  it("returns 404 for missing or disallowed assets", async () => {
    const missing = await requestAsset(["cmaps", "DoesNotExist.bcmap"]);
    expect(missing.status).toBe(404);

    const traversal = await requestAsset(["cmaps", "..%2Fpackage.json"]);
    expect(traversal.status).toBe(404);
  });
});
