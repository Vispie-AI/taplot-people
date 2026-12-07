import "server-only";

import { normalizeIntelKey } from "./extract";
import type { AppStoreIntel, SteamIntel, TapTapIntel } from "./types";

const PROVIDER_TIMEOUT_MS = 6_500;
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "application/json", ...headers },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function fetchText(url: string, headers: Record<string, string> = {}): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, ...headers },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

/** Check whether a candidate title reasonably matches the query (prevents unrelated Steam noise). */
function titleMatchesQuery(candidateTitle: string, query: string): boolean {
  const a = normalizeIntelKey(candidateTitle).replace(/[:：\-—·\s]/g, "");
  const b = normalizeIntelKey(query).replace(/[:：\-—·\s]/g, "");
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  // Compare character overlap for CJK or token overlap for Latin.
  const bTokens = normalizeIntelKey(query).split(/\s+/).filter((t) => t.length >= 2);
  if (bTokens.length > 0 && bTokens.every((t) => normalizeIntelKey(candidateTitle).includes(t))) {
    return true;
  }
  return false;
}

/** Parse official Steam Chinese or English review tooltip from store HTML. */
export function parseSteamStoreReviewHtml(html: string): {
  reviewCount: number | null;
  positivePercent: number | null;
  reviewSummary: string | null;
  reviewTooltip: string | null;
} {
  let reviewCount: number | null = null;
  let positivePercent: number | null = null;
  let reviewTooltip: string | null = null;
  let reviewSummary: string | null = null;

  const tooltipMatches = [...html.matchAll(/data-tooltip-html="([^"]+)"/g)];
  for (const m of tooltipMatches) {
    const raw = (m[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    // zh-CN: "此游戏的 427 篇用户评测中有 76% 为好评。"
    const zh = raw.match(/([\d,]+)\s*篇用户评测中有\s*(\d+)%\s*为好评/);
    if (zh) {
      reviewCount = Number(zh[1]!.replace(/,/g, ""));
      positivePercent = Number(zh[2]!);
      reviewTooltip = raw;
      break;
    }
    // en: "76% of the 427 user reviews for this game are positive."
    const en = raw.match(/(\d+)%\s+of\s+the\s+([\d,]+)\s+user\s+reviews/i);
    if (en) {
      positivePercent = Number(en[1]!);
      reviewCount = Number(en[2]!.replace(/,/g, ""));
      reviewTooltip = raw;
      break;
    }
  }

  const summaryMatch = html.match(/game_review_summary[^"]*"[^>]*>([^<]{1,40})</);
  if (summaryMatch?.[1]) {
    reviewSummary = summaryMatch[1].trim();
  }

  return { reviewCount, positivePercent, reviewSummary, reviewTooltip };
}

type SteamSearchResponse = {
  items?: Array<{ id: number; name: string; type?: string }>;
};

type SteamAppDetailsResponse = Record<
  string,
  {
    success?: boolean;
    data?: {
      name?: string;
      release_date?: { coming_soon?: boolean; date?: string };
      developers?: string[];
      publishers?: string[];
      recommendations?: { total?: number };
    };
  }
>;

type SteamSpyResponse = {
  appid?: number;
  name?: string;
  positive?: number;
  negative?: number;
  owners?: string;
  tags?: Record<string, number>;
};

export async function fetchSteamIntel(query: string): Promise<SteamIntel | null> {
  const q = query.trim();
  if (!q) return null;

  const encoded = encodeURIComponent(q);
  let search = await fetchJson<SteamSearchResponse>(
    `https://store.steampowered.com/api/storesearch/?term=${encoded}&l=schinese&cc=CN`,
  );
  if (!search?.items?.length) {
    search = await fetchJson<SteamSearchResponse>(
      `https://store.steampowered.com/api/storesearch/?term=${encoded}&l=english&cc=US`,
    );
  }
  const items = search?.items ?? [];
  const best = items.find((item) => titleMatchesQuery(item.name, q)) ?? null;
  if (!best) return null;

  const appId = best.id;
  const storeUrl = `https://store.steampowered.com/app/${appId}/`;
  const steamSpyUrl = `https://steamspy.com/app/${appId}`;
  const fetchedAt = new Date().toISOString();

  const [detailsRes, storeHtml, spyRes] = await Promise.all([
    fetchJson<SteamAppDetailsResponse>(
      `https://store.steampowered.com/api/appdetails?appids=${appId}&l=schinese`,
    ),
    fetchText(storeUrl, {
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      cookie: "birthtime=568022401; lastagecheckage=1-0-1988; wants_mature_content=1; mature_content=1",
    }),
    fetchJson<SteamSpyResponse>(`https://steamspy.com/api.php?request=appdetails&appid=${appId}`),
  ]);

  const details = detailsRes?.[String(appId)]?.data;
  const parsedHtml = storeHtml ? parseSteamStoreReviewHtml(storeHtml) : null;
  const hasSpy = Boolean(spyRes && typeof spyRes.appid === "number" && spyRes.appid === appId);
  const spyPos = hasSpy && typeof spyRes?.positive === "number" ? spyRes.positive : null;
  const spyNeg = hasSpy && typeof spyRes?.negative === "number" ? spyRes.negative : null;

  let reviewCount = parsedHtml?.reviewCount ?? details?.recommendations?.total ?? null;
  let positivePercent = parsedHtml?.positivePercent ?? null;
  if (positivePercent === null && spyPos !== null && spyNeg !== null && spyPos + spyNeg > 0) {
    positivePercent = Math.round((spyPos / (spyPos + spyNeg)) * 100);
    if (reviewCount === null) reviewCount = spyPos + spyNeg;
  }

  const tags =
    hasSpy && spyRes?.tags && typeof spyRes.tags === "object"
      ? Object.entries(spyRes.tags)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([tag]) => tag)
      : [];

  return {
    appId,
    name: details?.name || best.name,
    storeUrl,
    releaseDate: details?.release_date?.date || null,
    developers: details?.developers ?? [],
    publishers: details?.publishers ?? [],
    reviewCount,
    positivePercent,
    reviewSummary: parsedHtml?.reviewSummary ?? null,
    reviewTooltip: parsedHtml?.reviewTooltip ?? null,
    steamSpyOwners: hasSpy && spyRes?.owners ? spyRes.owners : null,
    steamSpyPositive: spyPos,
    steamSpyNegative: spyNeg,
    steamSpyUrl: hasSpy ? steamSpyUrl : null,
    tags,
    fetchedAt,
  };
}

type TapTapSearchResponse = {
  data?: {
    list?: Array<{
      app?: {
        id?: number;
        title?: string;
        developers?: Array<{ name?: string; label?: string }>;
        stat?: {
          rating?: { score?: string };
          review_count?: number;
          reserve_count?: number;
          fans_count?: number;
          play_total?: number;
          hits_total?: number;
        };
      };
    }>;
  };
};

export async function fetchTapTapIntel(query: string): Promise<TapTapIntel | null> {
  const q = query.trim();
  if (!q) return null;
  const url =
    `https://www.taptap.cn/webapiv2/search/v2/app?kw=${encodeURIComponent(q)}` +
    `&from=0&limit=3&X-UA=V%3D1%26PN%3DWebApp%26LANG%3Dzh_CN%26VN_CODE%3D102%26LOC%3DCN%26PLT%3DPC`;
  const data = await fetchJson<TapTapSearchResponse>(url);
  const apps = (data?.data?.list ?? []).map((x) => x.app).filter((a): a is NonNullable<typeof a> => Boolean(a?.id && a?.title));
  const best = apps.find((a) => titleMatchesQuery(a.title!, q)) ?? null;
  if (!best || !best.id || !best.title) return null;

  const stat = best.stat;
  const rawScore = stat?.rating?.score;
  const score = rawScore && rawScore !== "0" && rawScore !== "0.0" ? rawScore : null;
  const fetchedAt = new Date().toISOString();

  return {
    appId: best.id,
    title: best.title,
    url: `https://www.taptap.cn/app/${best.id}`,
    score,
    reviewCount: typeof stat?.review_count === "number" ? stat.review_count : null,
    reserveCount: typeof stat?.reserve_count === "number" ? stat.reserve_count : null,
    fansCount: typeof stat?.fans_count === "number" ? stat.fans_count : null,
    playTotal:
      typeof stat?.play_total === "number" && stat.play_total > 0
        ? stat.play_total
        : typeof stat?.hits_total === "number" && stat.hits_total > 0
          ? stat.hits_total
          : null,
    developers: (best.developers ?? []).map((d) => d.name).filter((n): n is string => Boolean(n)),
    fetchedAt,
  };
}

type ITunesSearchResponse = {
  results?: Array<{
    trackName?: string;
    sellerName?: string;
    averageUserRating?: number;
    userRatingCount?: number;
    releaseDate?: string;
    primaryGenreName?: string;
    trackViewUrl?: string;
  }>;
};

export async function fetchAppStoreIntel(query: string): Promise<AppStoreIntel | null> {
  const q = query.trim();
  if (!q) return null;
  const isCjk = /[\u4e00-\u9fff]/.test(q);
  const countries: Array<"us" | "cn"> = isCjk ? ["cn", "us"] : ["us", "cn"];

  for (const country of countries) {
    const data = await fetchJson<ITunesSearchResponse>(
      `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=software&country=${country}&limit=4`,
    );
    const best = (data?.results ?? []).find(
      (item) => item.trackName && titleMatchesQuery(item.trackName, q),
    );
    if (best && best.trackName && best.trackViewUrl) {
      return {
        trackName: best.trackName,
        sellerName: best.sellerName ?? null,
        url: best.trackViewUrl,
        rating:
          typeof best.averageUserRating === "number"
            ? Math.round(best.averageUserRating * 100) / 100
            : null,
        ratingCount: typeof best.userRatingCount === "number" ? best.userRatingCount : null,
        releaseDate: best.releaseDate ? best.releaseDate.slice(0, 10) : null,
        genre: best.primaryGenreName ?? null,
        country,
        fetchedAt: new Date().toISOString(),
      };
    }
  }
  return null;
}
