export const PDFJS_ASSET_BASE = "/api/pdfjs";
export const PDFJS_CMAP_PATH = `${PDFJS_ASSET_BASE}/cmaps/`;
export const PDFJS_STANDARD_FONT_DATA_PATH = `${PDFJS_ASSET_BASE}/standard_fonts/`;
export const PDFJS_WASM_PATH = `${PDFJS_ASSET_BASE}/wasm/`;
export const PDFJS_ICC_PATH = `${PDFJS_ASSET_BASE}/iccs/`;

/**
 * Resolve a root-relative pdf.js asset directory path against the browser's
 * origin when available. Passing full http(s) URLs with a trailing slash lets
 * pdf.js fetch CMaps, standard fonts, WASM codecs, and ICC profiles directly
 * from the Web Worker regardless of how the worker script was bundled.
 */
export function resolvePdfJsAssetUrl(assetPath: string, origin?: string): string {
  const baseOrigin =
    origin ??
    (typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
      ? window.location.origin
      : undefined);

  if (!baseOrigin) {
    return assetPath;
  }

  try {
    const resolved = new URL(assetPath, baseOrigin);
    if (resolved.protocol === "http:" || resolved.protocol === "https:") {
      return resolved.toString();
    }
  } catch {
    // Fall back to the root-relative path if origin is malformed.
  }

  return assetPath;
}

export type PdfDocumentOptions = {
  url: string;
  cMapUrl: string;
  cMapPacked: true;
  standardFontDataUrl: string;
  wasmUrl: string;
  iccUrl: string;
};

/**
 * Build `pdfjs.getDocument(...)` options with bundled CMap, standard font,
 * WASM, and ICC asset directories so non-embedded CJK CID fonts (e.g. GBK-EUC-H
 * / UniGB-UTF16-H) and PDF Standard-14 fonts render faithfully in-browser.
 */
export function getPdfDocumentOptions(
  fileUrl: string,
  origin?: string,
): PdfDocumentOptions {
  return {
    url: fileUrl,
    cMapUrl: resolvePdfJsAssetUrl(PDFJS_CMAP_PATH, origin),
    cMapPacked: true,
    standardFontDataUrl: resolvePdfJsAssetUrl(
      PDFJS_STANDARD_FONT_DATA_PATH,
      origin,
    ),
    wasmUrl: resolvePdfJsAssetUrl(PDFJS_WASM_PATH, origin),
    iccUrl: resolvePdfJsAssetUrl(PDFJS_ICC_PATH, origin),
  };
}
