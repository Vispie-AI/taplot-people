import { describe, expect, it } from "vitest";

import {
  getPdfDocumentOptions,
  PDFJS_CMAP_PATH,
  PDFJS_ICC_PATH,
  PDFJS_STANDARD_FONT_DATA_PATH,
  PDFJS_WASM_PATH,
  resolvePdfJsAssetUrl,
} from "./pdfjs-client";

describe("pdfjs-client", () => {
  it("resolves asset URLs against an explicit http(s) origin with trailing slashes", () => {
    const options = getPdfDocumentOptions(
      "/api/storage/file?key=resume.pdf",
      "https://people.example.invalid",
    );

    expect(options).toEqual({
      url: "/api/storage/file?key=resume.pdf",
      cMapUrl: "https://people.example.invalid/api/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl:
        "https://people.example.invalid/api/pdfjs/standard_fonts/",
      wasmUrl: "https://people.example.invalid/api/pdfjs/wasm/",
      iccUrl: "https://people.example.invalid/api/pdfjs/iccs/",
    });
  });

  it("falls back to root-relative paths when no browser origin is available", () => {
    const options = getPdfDocumentOptions("/api/storage/file?key=resume.pdf");

    expect(options).toEqual({
      url: "/api/storage/file?key=resume.pdf",
      cMapUrl: PDFJS_CMAP_PATH,
      cMapPacked: true,
      standardFontDataUrl: PDFJS_STANDARD_FONT_DATA_PATH,
      wasmUrl: PDFJS_WASM_PATH,
      iccUrl: PDFJS_ICC_PATH,
    });
    expect(options.cMapUrl.endsWith("/")).toBe(true);
    expect(options.standardFontDataUrl.endsWith("/")).toBe(true);
    expect(options.wasmUrl.endsWith("/")).toBe(true);
    expect(options.iccUrl.endsWith("/")).toBe(true);
  });

  it("ignores non-http(s) origins such as file URLs", () => {
    expect(resolvePdfJsAssetUrl(PDFJS_CMAP_PATH, "file:///tmp/app")).toBe(
      PDFJS_CMAP_PATH,
    );
    expect(resolvePdfJsAssetUrl(PDFJS_CMAP_PATH, "not a url")).toBe(
      PDFJS_CMAP_PATH,
    );
  });
});
