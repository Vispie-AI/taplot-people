export type IntelKind = "auto" | "game" | "company";

export type IntelSourceRef = {
  label: string;
  url: string;
  fetchedAt: string;
};

export type SteamIntel = {
  appId: number;
  name: string;
  storeUrl: string;
  releaseDate: string | null;
  developers: string[];
  publishers: string[];
  reviewCount: number | null;
  positivePercent: number | null;
  reviewSummary: string | null;
  reviewTooltip: string | null;
  steamSpyOwners: string | null;
  steamSpyPositive: number | null;
  steamSpyNegative: number | null;
  steamSpyUrl: string | null;
  tags: string[];
  fetchedAt: string;
};

export type TapTapIntel = {
  appId: number;
  title: string;
  url: string;
  score: string | null;
  reviewCount: number | null;
  reserveCount: number | null;
  fansCount: number | null;
  playTotal: number | null;
  developers: string[];
  fetchedAt: string;
};

export type AppStoreIntel = {
  trackName: string;
  sellerName: string | null;
  url: string;
  rating: number | null;
  ratingCount: number | null;
  releaseDate: string | null;
  genre: string | null;
  country: "us" | "cn";
  fetchedAt: string;
};

export type CompanyIntel = {
  name: string;
  tier: string | null;
  families: Record<string, string>;
  products: string[];
  scale: string | null;
  notes: string | null;
  sourceLabel: string;
  sourceUrl: string | null;
  fetchedAt: string;
};

export type ProjectIntelResult = {
  query: string;
  normalizedKey: string;
  kind: IntelKind;
  found: boolean;
  cached: boolean;
  fetchedAt: string;
  summary: string;
  steam: SteamIntel | null;
  taptap: TapTapIntel | null;
  appStore: AppStoreIntel | null;
  company: CompanyIntel | null;
  sources: IntelSourceRef[];
};

export type ExtractedEntity = {
  name: string;
  normalizedKey: string;
  kind: "game" | "company";
  source: "title_bracket" | "known_product" | "experience" | "screening";
};

export type BossCompanyIntelInput = {
  name: string;
  aliases?: string[];
  tier?: string | null;
  families?: Record<string, string>;
  products?: string[];
  scale?: string | null;
  notes?: string | null;
  sourceUrl?: string | null;
  fetchedAt?: string;
};
