import "server-only";

import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { db, projectIntelCache } from "@harly/db";

import { normalizeIntelKey } from "./extract";
import {
  fetchAppStoreIntel,
  fetchSteamIntel,
  fetchTapTapIntel,
} from "./providers";
import type {
  AppStoreIntel,
  BossCompanyIntelInput,
  CompanyIntel,
  IntelKind,
  IntelSourceRef,
  ProjectIntelResult,
  SteamIntel,
  TapTapIntel,
} from "./types";

const FOUND_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const MISS_TTL_MS = 2 * 60 * 60 * 1000; // 2h
const COMPANY_SYNC_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7d

function buildSummary(parts: {
  steam: SteamIntel | null;
  taptap: TapTapIntel | null;
  appStore: AppStoreIntel | null;
  company: CompanyIntel | null;
}): string {
  const lines: string[] = [];
  if (parts.company) {
    const tierPart = parts.company.tier ? `${parts.company.tier} 档` : "未定档";
    const prodPart = parts.company.products.length ? ` · 产品：${parts.company.products.slice(0, 3).join("/")}` : "";
    lines.push(`公司：${parts.company.name}（${tierPart}${prodPart}）`);
  }
  if (parts.steam) {
    const rev =
      parts.steam.reviewCount !== null
        ? `${parts.steam.reviewCount.toLocaleString()} 篇评测${parts.steam.positivePercent !== null ? ` · ${parts.steam.positivePercent}% 好评` : ""}`
        : "评测数查不到";
    const owners = parts.steam.steamSpyOwners ? ` · 预估销量 ${parts.steam.steamSpyOwners}` : "";
    lines.push(`Steam：${rev}${owners}`);
  }
  if (parts.taptap) {
    const score = parts.taptap.score ? `${parts.taptap.score} 分` : "暂无评分";
    const rev = parts.taptap.reviewCount !== null ? ` · ${parts.taptap.reviewCount.toLocaleString()} 评` : "";
    const fans = parts.taptap.fansCount !== null ? ` · 关注 ${parts.taptap.fansCount.toLocaleString()}` : "";
    lines.push(`TapTap：${score}${rev}${fans}`);
  }
  if (parts.appStore) {
    const rating = parts.appStore.rating !== null ? `${parts.appStore.rating}★` : "暂无评分";
    const cnt = parts.appStore.ratingCount !== null ? `（${parts.appStore.ratingCount.toLocaleString()} 评分）` : "";
    lines.push(`App Store：${rating}${cnt}`);
  }
  return lines.length > 0 ? lines.join(" ｜ ") : "查不到公开数据（Steam / TapTap / App Store / BOSS 公司库均未命中）";
}

function collectSources(parts: {
  steam: SteamIntel | null;
  taptap: TapTapIntel | null;
  appStore: AppStoreIntel | null;
  company: CompanyIntel | null;
}): IntelSourceRef[] {
  const sources: IntelSourceRef[] = [];
  if (parts.steam) {
    sources.push({ label: "Steam 商店", url: parts.steam.storeUrl, fetchedAt: parts.steam.fetchedAt });
    if (parts.steam.steamSpyUrl && parts.steam.steamSpyOwners) {
      sources.push({ label: "SteamSpy", url: parts.steam.steamSpyUrl, fetchedAt: parts.steam.fetchedAt });
    }
  }
  if (parts.taptap) {
    sources.push({ label: "TapTap", url: parts.taptap.url, fetchedAt: parts.taptap.fetchedAt });
  }
  if (parts.appStore) {
    sources.push({
      label: parts.appStore.country === "cn" ? "App Store (CN)" : "App Store (US)",
      url: parts.appStore.url,
      fetchedAt: parts.appStore.fetchedAt,
    });
  }
  if (parts.company?.sourceUrl) {
    sources.push({
      label: parts.company.sourceLabel,
      url: parts.company.sourceUrl,
      fetchedAt: parts.company.fetchedAt,
    });
  }
  return sources;
}

function hydrateCachedRow(
  row: typeof projectIntelCache.$inferSelect,
  requestedQuery: string,
): ProjectIntelResult {
  const payload = (row.payload ?? {}) as Partial<ProjectIntelResult>;
  const steam = (payload.steam as SteamIntel | null) ?? null;
  const taptap = (payload.taptap as TapTapIntel | null) ?? null;
  const appStore = (payload.appStore as AppStoreIntel | null) ?? null;
  const company = (payload.company as CompanyIntel | null) ?? null;
  const found = Boolean(steam || taptap || appStore || company);
  return {
    query: requestedQuery || row.displayName,
    normalizedKey: row.normalizedKey,
    kind: (row.kind as IntelKind) || "auto",
    found,
    cached: true,
    fetchedAt: row.fetchedAt.toISOString(),
    summary: typeof payload.summary === "string" ? payload.summary : buildSummary({ steam, taptap, appStore, company }),
    steam,
    taptap,
    appStore,
    company,
    sources: Array.isArray(payload.sources) ? (payload.sources as IntelSourceRef[]) : collectSources({ steam, taptap, appStore, company }),
  };
}

async function lookupCachedCompany(
  workspaceId: string,
  normalizedKey: string,
): Promise<CompanyIntel | null> {
  const now = new Date();
  const [exact] = await db
    .select()
    .from(projectIntelCache)
    .where(
      and(
        eq(projectIntelCache.workspaceId, workspaceId),
        eq(projectIntelCache.kind, "company"),
        eq(projectIntelCache.normalizedKey, normalizedKey),
        gt(projectIntelCache.expiresAt, now),
      ),
    )
    .limit(1);
  if (exact?.payload?.company) {
    return exact.payload.company as CompanyIntel;
  }
  return null;
}

/** Return active workspace-synced company display names for entity extraction. */
export async function listSyncedCompanyNames(workspaceId: string): Promise<string[]> {
  const now = new Date();
  const rows = await db
    .select({ displayName: projectIntelCache.displayName })
    .from(projectIntelCache)
    .where(
      and(
        eq(projectIntelCache.workspaceId, workspaceId),
        eq(projectIntelCache.kind, "company"),
        gt(projectIntelCache.expiresAt, now),
      ),
    )
    .limit(500);
  return [...new Set(rows.map((r) => r.displayName.trim()).filter((n) => n.length >= 2))];
}

/**
 * Shared company / game project intelligence lookup with Postgres caching.
 * Reused by Taplot People `/dashboard/review` and `/api/v1/intel/*` (BOSS 搜打推卡).
 */
export async function lookupProjectIntel(
  workspaceId: string,
  input: { query: string; kind?: IntelKind; forceRefresh?: boolean },
): Promise<ProjectIntelResult> {
  const query = input.query.trim().slice(0, 120);
  const kind: IntelKind = input.kind ?? "auto";
  const normalizedKey = normalizeIntelKey(query);
  const now = new Date();

  if (!normalizedKey) {
    return {
      query,
      normalizedKey: "",
      kind,
      found: false,
      cached: false,
      fetchedAt: now.toISOString(),
      summary: "请输入要查询的公司或游戏项目名称。",
      steam: null,
      taptap: null,
      appStore: null,
      company: null,
      sources: [],
    };
  }

  if (!input.forceRefresh) {
    const [cached] = await db
      .select()
      .from(projectIntelCache)
      .where(
        and(
          eq(projectIntelCache.workspaceId, workspaceId),
          eq(projectIntelCache.normalizedKey, normalizedKey),
          eq(projectIntelCache.kind, kind),
          gt(projectIntelCache.expiresAt, now),
        ),
      )
      .limit(1);
    if (cached) {
      return hydrateCachedRow(cached, query);
    }
  }

  const shouldSearchGames = kind === "game" || kind === "auto";
  const shouldSearchCompany = kind === "company" || kind === "auto";

  const [companyRes, steamRes, taptapRes, appStoreRes] = await Promise.all([
    shouldSearchCompany ? lookupCachedCompany(workspaceId, normalizedKey) : Promise.resolve(null),
    shouldSearchGames ? fetchSteamIntel(query) : Promise.resolve(null),
    shouldSearchGames ? fetchTapTapIntel(query) : Promise.resolve(null),
    shouldSearchGames ? fetchAppStoreIntel(query) : Promise.resolve(null),
  ]);

  const found = Boolean(companyRes || steamRes || taptapRes || appStoreRes);
  const fetchedAt = now.toISOString();
  const summary = buildSummary({
    steam: steamRes,
    taptap: taptapRes,
    appStore: appStoreRes,
    company: companyRes,
  });
  const sources = collectSources({
    steam: steamRes,
    taptap: taptapRes,
    appStore: appStoreRes,
    company: companyRes,
  });

  const result: ProjectIntelResult = {
    query,
    normalizedKey,
    kind,
    found,
    cached: false,
    fetchedAt,
    summary,
    steam: steamRes,
    taptap: taptapRes,
    appStore: appStoreRes,
    company: companyRes,
    sources,
  };

  // Never overwrite synced BOSS company records with a miss when querying kind="company".
  if (!(kind === "company" && !companyRes)) {
    const ttl = found ? FOUND_TTL_MS : MISS_TTL_MS;
    const expiresAt = new Date(now.getTime() + ttl);
    const sourceTags = [
      steamRes ? "steam" : null,
      taptapRes ? "taptap" : null,
      appStoreRes ? "app_store" : null,
      companyRes ? "company" : null,
    ].filter(Boolean);
    try {
      await db
        .insert(projectIntelCache)
        .values({
          workspaceId,
          normalizedKey,
          kind,
          displayName: query,
          payload: {
            summary: result.summary,
            steam: result.steam,
            taptap: result.taptap,
            appStore: result.appStore,
            company: result.company,
            sources: result.sources,
          },
          sourceKind: sourceTags.join("+") || "not_found",
          fetchedAt: now,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: [
            projectIntelCache.workspaceId,
            projectIntelCache.normalizedKey,
            projectIntelCache.kind,
          ],
          set: {
            displayName: query,
            payload: {
              summary: result.summary,
              steam: result.steam,
              taptap: result.taptap,
              appStore: result.appStore,
              company: result.company,
              sources: result.sources,
            },
            sourceKind: sourceTags.join("+") || "not_found",
            fetchedAt: now,
            expiresAt,
            updatedAt: now,
          },
        });
    } catch {
      // Cache write failure never blocks returning live intel.
    }
  }

  return result;
}

/** Batch lookup (capped concurrency 4) for pre-fetching review queues or BOSS cards. */
export async function batchLookupProjectIntel(
  workspaceId: string,
  items: Array<{ query: string; kind?: IntelKind; forceRefresh?: boolean }>,
): Promise<ProjectIntelResult[]> {
  const bounded = items.slice(0, 15);
  const results: ProjectIntelResult[] = new Array(bounded.length);
  const concurrency = 4;
  let cursor = 0;

  async function worker() {
    while (cursor < bounded.length) {
      const idx = cursor++;
      const item = bounded[idx]!;
      results[idx] = await lookupProjectIntel(workspaceId, item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, bounded.length) }, () => worker()));
  return results;
}

/** Fast DB-only read of already-cached intel for a candidate's extracted entities (SSR). */
export async function getCachedIntelForKeys(
  workspaceId: string,
  normalizedKeys: string[],
): Promise<Record<string, ProjectIntelResult>> {
  const uniq = [...new Set(normalizedKeys.filter(Boolean))].slice(0, 20);
  if (uniq.length === 0) return {};
  const now = new Date();
  const rows = await db
    .select()
    .from(projectIntelCache)
    .where(
      and(
        eq(projectIntelCache.workspaceId, workspaceId),
        inArray(projectIntelCache.normalizedKey, uniq),
        gt(projectIntelCache.expiresAt, now),
      ),
    );
  const out: Record<string, ProjectIntelResult> = {};
  for (const row of rows) {
    // Prefer "game"/"auto" enriched result over company-only if both exist, or merge company into it.
    const hydrated = hydrateCachedRow(row, row.displayName);
    const prev = out[row.normalizedKey];
    if (!prev) {
      out[row.normalizedKey] = hydrated;
    } else {
      const merged = {
        steam: prev.steam ?? hydrated.steam,
        taptap: prev.taptap ?? hydrated.taptap,
        appStore: prev.appStore ?? hydrated.appStore,
        company: prev.company ?? hydrated.company,
      };
      out[row.normalizedKey] = {
        ...prev,
        ...merged,
        found: Boolean(merged.steam || merged.taptap || merged.appStore || merged.company),
        summary: buildSummary(merged),
        sources: collectSources(merged),
      };
    }
  }
  return out;
}

/** Sync external company intelligence records into `project_intel_cache`. */
export async function upsertBossCompanyIntelBatch(
  workspaceId: string,
  companies: BossCompanyIntelInput[],
): Promise<{ upserted: number }> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + COMPANY_SYNC_TTL_MS);
  let upserted = 0;

  for (const item of companies.slice(0, 500)) {
    const keys = new Set<string>([
      normalizeIntelKey(item.name),
      ...(item.aliases ?? []).map(normalizeIntelKey),
    ]);
    keys.delete("");
    const companyObj: CompanyIntel = {
      name: item.name.trim(),
      tier: item.tier ?? null,
      families: item.families ?? {},
      products: (item.products ?? []).filter(Boolean),
      scale: item.scale ?? null,
      notes: item.notes ?? null,
      sourceLabel: "BOSS 公司库",
      sourceUrl: item.sourceUrl ?? null,
      fetchedAt: item.fetchedAt ?? now.toISOString(),
    };
    const summary = buildSummary({ steam: null, taptap: null, appStore: null, company: companyObj });
    const sources = collectSources({ steam: null, taptap: null, appStore: null, company: companyObj });

    for (const key of keys) {
      await db
        .insert(projectIntelCache)
        .values({
          workspaceId,
          normalizedKey: key,
          kind: "company",
          displayName: item.name.trim(),
          payload: { summary, company: companyObj, steam: null, taptap: null, appStore: null, sources },
          sourceKind: "boss_company_library",
          fetchedAt: now,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: [
            projectIntelCache.workspaceId,
            projectIntelCache.normalizedKey,
            projectIntelCache.kind,
          ],
          set: {
            displayName: item.name.trim(),
            payload: sql`jsonb_set(coalesce(${projectIntelCache.payload}, '{}'::jsonb), '{company}', ${JSON.stringify(companyObj)}::jsonb, true) || ${JSON.stringify({ summary, sources })}::jsonb`,
            sourceKind: "boss_company_library",
            fetchedAt: now,
            expiresAt,
            updatedAt: now,
          },
        });
      upserted++;
    }
  }
  return { upserted };
}
