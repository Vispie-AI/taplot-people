"use client";

import { useEffect, useState } from "react";
import { Building2, ExternalLink, Gamepad2, Loader2, RefreshCw, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { normalizeIntelKey } from "@/features/project-intel/extract";
import type { ExtractedEntity, IntelKind, ProjectIntelResult } from "@/features/project-intel/types";

function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso.slice(0, 16);
  }
}

function tierBadgeClass(tier: string | null): string {
  const t = (tier ?? "").toUpperCase();
  if (t.startsWith("A") || t === "S") return "bg-emerald-100 text-emerald-900 border-emerald-300";
  if (t.startsWith("B")) return "bg-sky-100 text-sky-900 border-sky-300";
  if (t.startsWith("C") || t.includes("拒")) return "bg-rose-100 text-rose-900 border-rose-300";
  return "bg-muted text-muted-foreground border-border";
}

function IntelResultCard({
  intel,
  loading,
  onRefresh,
}: {
  intel: ProjectIntelResult;
  loading: boolean;
  onRefresh: () => void;
}) {
  return (
    <div
      className="space-y-2.5 rounded-lg border border-border bg-card p-3 text-xs shadow-xs"
      data-testid="project-intel-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <span>{intel.query}</span>
          {intel.cached ? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
              已缓存
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span>抓取：{formatTimeShort(intel.fetchedAt)}</span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            title="强制重新抓取"
          >
            <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </div>

      {!intel.found ? (
        <p className="text-muted-foreground" data-testid="project-intel-not-found">
          查不到公开数据（Steam / TapTap / App Store / BOSS 公司库均未命中，未做猜测）。
        </p>
      ) : null}

      {/* BOSS Company Library Block */}
      {intel.company ? (
        <div className="space-y-1 rounded-md border border-border/70 bg-muted/30 p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Building2 className="size-3.5 text-primary" />
            <span className="font-semibold text-foreground">{intel.company.name}</span>
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${tierBadgeClass(intel.company.tier)}`}>
              {intel.company.tier ? `${intel.company.tier} 档` : "未定档"}
            </span>
            <span className="ml-auto text-[10px] text-muted-foreground">{intel.company.sourceLabel}</span>
          </div>
          {intel.company.products.length > 0 ? (
            <p className="text-muted-foreground">
              代表产品：<span className="text-foreground">{intel.company.products.join("、")}</span>
            </p>
          ) : null}
          {intel.company.scale ? (
            <p className="text-muted-foreground">规模：{intel.company.scale}</p>
          ) : null}
          {intel.company.notes ? (
            <p className="text-muted-foreground">{intel.company.notes}</p>
          ) : null}
        </div>
      ) : null}

      {/* Steam + SteamSpy Block */}
      {intel.steam ? (
        <div className="space-y-1.5 rounded-md border border-emerald-200/80 bg-emerald-50/40 p-2.5 dark:border-emerald-900/60 dark:bg-emerald-950/20" data-testid="steam-intel-block">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              <Gamepad2 className="size-3.5 text-emerald-600" />
              <span>Steam · {intel.steam.name}</span>
              {intel.steam.reviewSummary ? (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-100">
                  {intel.steam.reviewSummary}
                </span>
              ) : null}
            </div>
            <a
              href={intel.steam.storeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline"
            >
              Steam 原页
              <ExternalLink className="size-3" />
            </a>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="rounded bg-background/80 px-2 py-1.5">
              <div className="text-[10px] text-muted-foreground">评测数</div>
              <div className="text-sm font-bold text-foreground tabular-nums">
                {intel.steam.reviewCount !== null ? `${intel.steam.reviewCount.toLocaleString()} 篇` : "查不到"}
              </div>
            </div>
            <div className="rounded bg-background/80 px-2 py-1.5">
              <div className="text-[10px] text-muted-foreground">好评率</div>
              <div className="text-sm font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {intel.steam.positivePercent !== null ? `${intel.steam.positivePercent}%` : "查不到"}
              </div>
            </div>
            <div className="rounded bg-background/80 px-2 py-1.5 col-span-2 sm:col-span-1">
              <div className="text-[10px] text-muted-foreground">预估销量 (SteamSpy)</div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                {intel.steam.steamSpyOwners ?? "查不到"}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
            <span>上线：{intel.steam.releaseDate ?? "查不到"}</span>
            {intel.steam.developers.length > 0 ? (
              <span>开发：{intel.steam.developers.join(" / ")}</span>
            ) : null}
            {intel.steam.publishers.length > 0 ? (
              <span>发行：{intel.steam.publishers.join(" / ")}</span>
            ) : null}
          </div>
          {intel.steam.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {intel.steam.tags.map((tag) => (
                <span key={tag} className="rounded bg-background/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {tag}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* TapTap Block */}
      {intel.taptap ? (
        <div className="space-y-1 rounded-md border border-sky-200/80 bg-sky-50/40 p-2.5 dark:border-sky-900/60 dark:bg-sky-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">TapTap · {intel.taptap.title}</span>
            <a
              href={intel.taptap.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline"
            >
              TapTap 原页
              <ExternalLink className="size-3" />
            </a>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>评分：<b className="text-foreground">{intel.taptap.score ? `${intel.taptap.score}/10` : "查不到"}</b></span>
            <span>评测：<b className="text-foreground">{intel.taptap.reviewCount !== null ? `${intel.taptap.reviewCount.toLocaleString()} 条` : "查不到"}</b></span>
            {intel.taptap.fansCount !== null ? (
              <span>关注：<b className="text-foreground">{intel.taptap.fansCount.toLocaleString()}</b></span>
            ) : null}
            {intel.taptap.reserveCount !== null && intel.taptap.reserveCount > 0 ? (
              <span>预约：<b className="text-foreground">{intel.taptap.reserveCount.toLocaleString()}</b></span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* App Store Block */}
      {intel.appStore ? (
        <div className="space-y-1 rounded-md border border-violet-200/80 bg-violet-50/40 p-2.5 dark:border-violet-900/60 dark:bg-violet-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              App Store ({intel.appStore.country.toUpperCase()}) · {intel.appStore.trackName}
            </span>
            <a
              href={intel.appStore.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline"
            >
              商店页
              <ExternalLink className="size-3" />
            </a>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>评分：<b className="text-foreground">{intel.appStore.rating !== null ? `${intel.appStore.rating}★` : "查不到"}</b></span>
            <span>评分数：<b className="text-foreground">{intel.appStore.ratingCount !== null ? intel.appStore.ratingCount.toLocaleString() : "查不到"}</b></span>
            <span>上线：{intel.appStore.releaseDate ?? "查不到"}</span>
            {intel.appStore.sellerName ? <span>开发商：{intel.appStore.sellerName}</span> : null}
          </div>
        </div>
      ) : null}

      {/* Sources footer */}
      {intel.sources.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-1.5 text-[10px] text-muted-foreground">
          <span>来源：</span>
          {intel.sources.map((src) => (
            <a
              key={`${src.label}-${src.url}`}
              href={src.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-primary hover:underline"
            >
              {src.label}
              <ExternalLink className="size-2.5" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * In-place company & game project intelligence panel.
 * Displays pre-fetched cache immediately, lets reviewers click any game/company chip
 * to expand sourced Steam / TapTap / App Store / Company Library intel right
 * inside the page, and includes a free-text in-place search box.
 */
export function ProjectIntelPanel({
  candidateId,
  entities,
  initialIntel,
}: {
  candidateId: string;
  entities: ExtractedEntity[];
  initialIntel: Record<string, ProjectIntelResult>;
}) {
  const [intelByKey, setIntelByKey] = useState<Record<string, ProjectIntelResult>>(initialIntel);
  const [activeKey, setActiveKey] = useState<string | null>(
    () => entities[0]?.normalizedKey ?? null,
  );
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [customQuery, setCustomQuery] = useState("");
  const [prefetching, setPrefetching] = useState(
    () => entities.some((e) => !initialIntel[e.normalizedKey]),
  );

  // Auto-prefetch uncached top entities for this candidate (panel is keyed by candidateId).
  useEffect(() => {
    const missing = entities
      .filter((e) => !initialIntel[e.normalizedKey])
      .slice(0, 3);
    if (missing.length === 0) return;

    let cancelled = false;
    fetch("/api/review/intel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: missing.map((e) => ({ query: e.name, kind: e.kind })),
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { ok?: boolean; results?: ProjectIntelResult[] } | null) => {
        if (cancelled || !json?.results) return;
        setIntelByKey((prev) => {
          const next = { ...prev };
          for (const res of json.results!) {
            if (res?.normalizedKey) next[res.normalizedKey] = res;
          }
          return next;
        });
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setPrefetching(false);
      });

    return () => {
      cancelled = true;
    };
  }, [candidateId, entities, initialIntel]);

  async function runLookup(query: string, kind: IntelKind = "auto", forceRefresh = false) {
    const clean = query.trim();
    const key = normalizeIntelKey(clean);
    if (!key) return;
    setActiveKey(key);
    if (!forceRefresh && intelByKey[key]) return;
    setLoadingKey(key);
    try {
      const params = new URLSearchParams({ q: clean, kind });
      if (forceRefresh) params.set("refresh", "1");
      const res = await fetch(`/api/review/intel?${params.toString()}`);
      if (!res.ok) return;
      const json = (await res.json()) as { ok?: boolean; data?: ProjectIntelResult };
      if (json.ok && json.data) {
        setIntelByKey((prev) => ({ ...prev, [json.data!.normalizedKey || key]: json.data! }));
      }
    } finally {
      setLoadingKey((cur) => (cur === key ? null : cur));
    }
  }

  const activeIntel = activeKey ? intelByKey[activeKey] ?? null : null;

  return (
    <div
      className="space-y-2.5 rounded-xl border border-border bg-muted/20 p-3.5"
      data-testid="project-intel-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Search className="size-3.5 text-primary" />
          <span>公司 / 游戏项目原位查证（Steam · TapTap · App Store · BOSS 公司库）</span>
        </div>
        {prefetching ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            预抓取中…
          </span>
        ) : null}
      </div>

      {/* Clickable entity chips */}
      {entities.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-testid="project-intel-chips">
          {entities.map((ent) => {
            const cached = intelByKey[ent.normalizedKey];
            const isActive = activeKey === ent.normalizedKey;
            const badge = cached?.steam?.positivePercent != null
              ? `Steam ${cached.steam.positivePercent}%`
              : cached?.company?.tier
                ? `${cached.company.tier}档`
                : cached?.appStore?.rating != null
                  ? `${cached.appStore.rating}★`
                  : cached?.taptap?.score
                    ? `Tap ${cached.taptap.score}`
                    : null;
            return (
              <button
                key={`${ent.kind}-${ent.normalizedKey}`}
                type="button"
                onClick={() => void runLookup(ent.name, ent.kind)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition ${
                  isActive
                    ? "border-primary bg-primary/10 font-semibold text-primary"
                    : "border-border bg-card text-foreground hover:border-primary/50 hover:bg-muted/50"
                }`}
              >
                {ent.kind === "game" ? (
                  <Gamepad2 className="size-3 shrink-0" />
                ) : (
                  <Building2 className="size-3 shrink-0" />
                )}
                <span>{ent.name}</span>
                {badge ? (
                  <span className="rounded bg-emerald-100 px-1 py-0.2 text-[10px] font-semibold text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-100">
                    {badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">简历摘要未提取到游戏或公司名，可直接在下方搜索。</p>
      )}

      {/* In-place free-text search */}
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void runLookup(customQuery, "auto", false);
        }}
      >
        <Input
          value={customQuery}
          onChange={(e) => setCustomQuery(e.target.value)}
          placeholder="原位搜任意公司或游戏（如 晨昏线 / ReelShort）…"
          className="h-8 text-xs"
          data-testid="project-intel-search-input"
        />
        <Button type="submit" size="sm" variant="outline" className="h-8 shrink-0 px-3 text-xs">
          查证
        </Button>
      </form>

      {/* Active result card */}
      {loadingKey && loadingKey === activeKey && !activeIntel ? (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          <span>正在实时查证 Steam / TapTap / App Store / BOSS 公司库…</span>
        </div>
      ) : null}

      {activeIntel ? (
        <IntelResultCard
          intel={activeIntel}
          loading={loadingKey === activeIntel.normalizedKey}
          onRefresh={() => void runLookup(activeIntel.query, activeIntel.kind, true)}
        />
      ) : null}
    </div>
  );
}
