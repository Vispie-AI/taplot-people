import path from "node:path";

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

const BUILD_FILES = new Set(["pdf.min.mjs", "pdf.worker.min.mjs"]);

export type PdfJsAssetSpec = {
  relativePath: readonly string[];
  contentType: string;
};

const SUBDIR_CONTENT_TYPES: Record<string, Record<string, string>> = {
  cmaps: {
    ".bcmap": "application/octet-stream",
  },
  standard_fonts: {
    ".pfb": "application/octet-stream",
    ".ttf": "font/ttf",
  },
  wasm: {
    ".wasm": "application/wasm",
    ".js": "text/javascript; charset=utf-8",
  },
  iccs: {
    ".icc": "application/vnd.iccprofile",
  },
};

export function resolvePdfJsAsset(
  segments: readonly string[],
): PdfJsAssetSpec | null {
  if (segments.length === 0 || segments.length > 2) {
    return null;
  }

  for (const segment of segments) {
    if (!SAFE_SEGMENT.test(segment) || segment.includes("..")) {
      return null;
    }
  }

  if (segments.length === 1) {
    const [file] = segments;
    if (!file || !BUILD_FILES.has(file)) {
      return null;
    }
    return {
      relativePath: ["build", file],
      contentType: "text/javascript; charset=utf-8",
    };
  }

  const [dir, file] = segments;
  if (!dir || !file) {
    return null;
  }
  const allowedExts = SUBDIR_CONTENT_TYPES[dir];
  if (!allowedExts) {
    return null;
  }
  const ext = path.extname(file).toLowerCase();
  const contentType = allowedExts[ext];
  if (!contentType) {
    return null;
  }

  return {
    relativePath: [dir, file],
    contentType,
  };
}
