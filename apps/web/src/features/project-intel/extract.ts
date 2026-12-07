import type { ExtractedEntity } from "./types";

const KNOWN_PRODUCTS = [
  "ReelShort",
  "DramaBox",
  "ShortMax",
  "Dreame",
  "Chapters",
  "Episode",
  "Choices",
  "Muse Dash",
  "FlexTV",
  "GoodShort",
  "MoboReels",
];

const DEFAULT_PUBLIC_STUDIOS = [
  "米哈游",
  "鹰角",
  "莉莉丝",
  "腾讯天美",
  "腾讯",
  "网易",
  "字节跳动",
  "西山居",
  "点点互动",
  "FunPlus",
];

const NOISE_TERMS = new Set([
  "简历",
  "作品集",
  "待定",
  "强推",
  "可面",
  "不太推",
  "游戏",
  "项目",
  "产品",
  "公司",
  "游戏策划",
]);

/** Canonical lookup key: strip quotes/brackets, collapse spaces, lowercase. */
export function normalizeIntelKey(raw: string): string {
  return String(raw ?? "")
    .trim()
    .replace(/^[《「『"'\s]+|[》」』"'\s]+$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function cleanDisplay(raw: string): string {
  return String(raw ?? "")
    .trim()
    .replace(/^[《「『"'\s]+|[》」』"'\s]+$/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 80);
}

/**
 * Deterministic entity extractor for candidate resumes & AI screenings.
 * Pulls clickable game/project titles (《…》, known products) and companies
 * (experience entries, known companies, studio names) for in-place lookup.
 */
export function extractCandidateEntities(input: {
  texts?: Array<string | null | undefined>;
  experienceCompanies?: Array<string | null | undefined>;
  knownCompanyNames?: string[];
  maxItems?: number;
}): ExtractedEntity[] {
  const maxItems = input.maxItems ?? 8;
  const seen = new Set<string>();
  const games: ExtractedEntity[] = [];
  const companies: ExtractedEntity[] = [];

  const push = (
    raw: string,
    kind: "game" | "company",
    source: ExtractedEntity["source"],
  ) => {
    const name = cleanDisplay(raw);
    const key = normalizeIntelKey(name);
    if (!key || key.length < 2 || key.length > 60) return;
    if (NOISE_TERMS.has(key)) return;
    if (seen.has(key)) return;
    seen.add(key);
    const target = kind === "game" ? games : companies;
    target.push({ name, normalizedKey: key, kind, source });
  };

  const combined = (input.texts ?? []).filter(Boolean).join("\n");

  // 1. Explicit book-title brackets 《…》 are almost always game/media titles.
  const bracketRe = /《([^《》\n]{2,40})》/g;
  for (const match of combined.matchAll(bracketRe)) {
    if (match[1]) push(match[1], "game", "title_bracket");
  }

  // 2. Known public apps/games mentioned in screening or resume.
  for (const prod of KNOWN_PRODUCTS) {
    const escaped = prod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, "i");
    if (re.test(combined)) push(prod, "game", "known_product");
  }

  // 3. Structured experience companies (from resume parser / profile).
  for (const comp of input.experienceCompanies ?? []) {
    if (!comp) continue;
    const trimmed = comp
      .replace(/（[^）]*）|\([^)]*\)/g, "")
      .replace(/有限(?:责任)?公司.*$/u, "")
      .trim();
    if (trimmed.length >= 2) push(trimmed, "company", "experience");
  }

  // 4. Workspace-synced company names + major public studios mentioned in text (longest first).
  const candidateCompanies = [...new Set([...(input.knownCompanyNames ?? []), ...DEFAULT_PUBLIC_STUDIOS])]
    .filter((c) => c.trim().length >= 2)
    .sort((a, b) => b.length - a.length);
  const lowerCombined = combined.toLowerCase();
  for (const comp of candidateCompanies) {
    const lowerComp = comp.toLowerCase();
    if (lowerCombined.includes(lowerComp)) {
      if ([...seen].some((k) => k.includes(lowerComp))) continue;
      push(comp, "company", "screening");
    }
  }

  // Games/projects first, then companies.
  return [...games, ...companies].slice(0, maxItems);
}
