"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  Play,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dispatchNowReview, recordMyReview, undoMyReview } from "@/features/candidate-status/actions";
import { DocxViewer } from "@/features/candidates/DocxViewer";
import { PdfViewer } from "@/features/candidates/PdfViewer";
import type {
  FastReviewCounts,
  FastReviewTab,
  ReviewStreamEvent,
  ReviewStreamItem,
} from "./data";
import { ProjectIntelPanel } from "./ProjectIntelPanel";

const QUICK_REJECT_TAGS = [
  "PC/主机重度游戏暂时不看",
  "未上线游戏无玩家数据",
  "薪资预期超预算",
  "地点不合适/不愿线下",
  "非游戏/方向偏了",
  "经历较浅/偏外包",
] as const;

const TABS: Array<{ id: FastReviewTab; label: string }> = [
  { id: "pending_top", label: "待审 · 强推/推" },
  { id: "pending_maybe", label: "可面" },
  { id: "hold_expired", label: "搁置到期" },
  { id: "pending_all", label: "全部待审" },
  { id: "reviewed", label: "已审记录" },
];

type UndoBanner = {
  candidateId: string;
  candidateName: string;
  verdict: "advance" | "reject" | "hold";
  eventId?: string;
  canUndoUntil?: string;
  reason?: string;
};

function verdictLabel(verdict: string | null | undefined): string {
  if (verdict === "advance") return "通过";
  if (verdict === "reject") return "不要";
  if (verdict === "hold") return "先放着";
  return "";
}

function screeningBadge(verdict: "strong" | "maybe" | "no" | undefined) {
  if (verdict === "strong") {
    return (
      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-100">
        推 / 强推
      </span>
    );
  }
  if (verdict === "maybe") {
    return (
      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-900/50 dark:text-amber-100">
        可面
      </span>
    );
  }
  if (verdict === "no") {
    return (
      <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
        不太推
      </span>
    );
  }
  return null;
}

function statusPill(item: ReviewStreamItem, dispatchedOverride = false) {
  if (item.status === "scheduling") {
    return <Badge className="bg-violet-100 text-violet-900 hover:bg-violet-100">约面中</Badge>;
  }
  if (item.status === "interviewed") {
    return <Badge className="bg-indigo-100 text-indigo-900 hover:bg-indigo-100">已面</Badge>;
  }
  if (item.status === "george_reviewed") {
    const v = item.lastHumanEvent?.verdict;
    if (v === "advance") {
      const dispatchNow = dispatchedOverride || item.lastHumanEvent?.action === "dispatch_now";
      return dispatchNow ? (
        <Badge className="bg-emerald-100 text-emerald-900 hover:bg-emerald-100">已触发·立即派发</Badge>
      ) : (
        <Badge className="bg-emerald-100 text-emerald-900 hover:bg-emerald-100">已通过·待派发</Badge>
      );
    }
    if (v === "reject") {
      return <Badge className="bg-rose-100 text-rose-900 hover:bg-rose-100">已否决</Badge>;
    }
    return <Badge className="bg-emerald-100 text-emerald-900 hover:bg-emerald-100">负责人看过</Badge>;
  }
  if (item.status === "on_hold") {
    return (
      <Badge className="bg-amber-100 text-amber-900 hover:bg-amber-100">
        {item.holdExpired ? "搁置已到期" : "搁置中"}
      </Badge>
    );
  }
  if (item.status === "rejected") {
    return <Badge className="bg-rose-100 text-rose-900 hover:bg-rose-100">已拒</Badge>;
  }
  if (item.status === "pushed") {
    return <Badge className="bg-sky-100 text-sky-900 hover:bg-sky-100">待审</Badge>;
  }
  return <Badge variant="outline">{item.statusLabel}</Badge>;
}

function isPdf(file: { fileName: string; fileType: string | null }): boolean {
  return (
    file.fileType === "application/pdf" ||
    file.fileName.toLowerCase().endsWith(".pdf")
  );
}

function isDocx(file: { fileName: string; fileType: string | null }): boolean {
  return (
    file.fileType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    file.fileName.toLowerCase().endsWith(".docx")
  );
}

function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function FastReviewWorkspace({
  initialTab,
  initialRole,
  initialQuery,
  initialSelectedId,
  counts,
  items,
  roles,
  selectedEvents,
  canRecordReview,
}: {
  initialTab: FastReviewTab;
  initialRole: string;
  initialQuery: string;
  initialSelectedId: string | null;
  counts: FastReviewCounts;
  items: ReviewStreamItem[];
  roles: string[];
  selectedEvents: ReviewStreamEvent[];
  canRecordReview: boolean;
}) {
  const router = useRouter();
  const [searchInput, setSearchInput] = useState(initialQuery);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const [handledIds, setHandledIds] = useState<Record<string, "advance" | "reject" | "hold">>({});
  const [dispatchedIds, setDispatchedIds] = useState<Record<string, boolean>>({});
  const [undoBanner, setUndoBanner] = useState<UndoBanner | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [holdOpen, setHoldOpen] = useState(false);
  const [holdDays, setHoldDays] = useState(30);
  const [holdReason, setHoldReason] = useState("");
  const [activeFileIndex, setActiveFileIndex] = useState(0);
  const [pending, startTransition] = useTransition();
  const syncKey = `${initialTab}:${initialSelectedId ?? ""}`;
  const [prevSyncKey, setPrevSyncKey] = useState(syncKey);

  if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey);
    setSelectedId(initialSelectedId);
    setActiveFileIndex(0);
    setRejectOpen(false);
    setHoldOpen(false);
    setErrorMsg(null);
  }

  const buildUrl = useCallback(
    (overrides: { tab?: FastReviewTab; role?: string; q?: string; candidate?: string | null }) => {
      const params = new URLSearchParams();
      const nextTab = overrides.tab ?? initialTab;
      const nextRole = overrides.role ?? initialRole;
      const nextQ = overrides.q ?? searchInput;
      const nextCandidate = overrides.candidate === undefined ? selectedId : overrides.candidate;
      if (nextTab !== "pending_top") params.set("tab", nextTab);
      if (nextRole && nextRole !== "all") params.set("role", nextRole);
      if (nextQ.trim()) params.set("q", nextQ.trim());
      if (nextCandidate) params.set("candidate", nextCandidate);
      const qs = params.toString();
      return `/dashboard/review${qs ? `?${qs}` : ""}` as Route;
    },
    [initialTab, initialRole, searchInput, selectedId],
  );

  const activeIndex = useMemo(
    () => (selectedId ? items.findIndex((i) => i.candidateId === selectedId) : -1),
    [items, selectedId],
  );
  const activeItem = activeIndex >= 0 ? items[activeIndex]! : null;
  const prevItem = activeIndex > 0 ? items[activeIndex - 1]! : null;
  const nextItem = activeIndex >= 0 && activeIndex < items.length - 1 ? items[activeIndex + 1]! : null;

  const openCandidate = useCallback(
    (candidateId: string | null) => {
      setSelectedId(candidateId);
      setActiveFileIndex(0);
      setRejectOpen(false);
      setHoldOpen(false);
      setErrorMsg(null);
      router.push(buildUrl({ candidate: candidateId }));
    },
    [buildUrl, router],
  );

  const submitVerdict = useCallback(
    (verdict: "advance" | "reject" | "hold", reason?: string, customHoldDays?: number) => {
      if (!activeItem || !canRecordReview) return;
      setErrorMsg(null);
      const target = activeItem;
      const nextAfter = items
        .slice(activeIndex + 1)
        .find((x) => !handledIds[x.candidateId]) ?? items.find((x) => x.candidateId !== target.candidateId && !handledIds[x.candidateId]) ?? null;

      startTransition(async () => {
        const result = await recordMyReview({
          candidateId: target.candidateId,
          verdict,
          reason: reason?.trim() || undefined,
          holdDays: verdict === "hold" ? (customHoldDays ?? holdDays) : undefined,
          jobTitle: target.jobTitle ?? undefined,
        });
        if (!result.success) {
          setErrorMsg(result.error);
          return;
        }
        setHandledIds((prev) => ({ ...prev, [target.candidateId]: verdict }));
        setUndoBanner({
          candidateId: target.candidateId,
          candidateName: target.name,
          verdict,
          eventId: result.eventId,
          canUndoUntil: result.canUndoUntil,
          reason: reason?.trim() || undefined,
        });
        setRejectOpen(false);
        setRejectReason("");
        setHoldOpen(false);
        setHoldReason("");
        if (nextAfter) {
          openCandidate(nextAfter.candidateId);
        } else {
          router.refresh();
        }
      });
    },
    [activeItem, canRecordReview, items, activeIndex, handledIds, holdDays, openCandidate, router],
  );

  const handleUndo = useCallback(() => {
    if (!undoBanner) return;
    const target = undoBanner;
    setErrorMsg(null);
    startTransition(async () => {
      const result = await undoMyReview({
        candidateId: target.candidateId,
        eventId: target.eventId,
      });
      if (!result.success) {
        setErrorMsg(result.error);
        return;
      }
      setHandledIds((prev) => {
        const next = { ...prev };
        delete next[target.candidateId];
        return next;
      });
      setUndoBanner(null);
      openCandidate(target.candidateId);
      router.refresh();
    });
  }, [undoBanner, openCandidate, router]);

  const handleDispatchNow = useCallback(
    (candidateId: string, candidateName: string, jobTitle?: string | null) => {
      if (!canRecordReview) return;
      setErrorMsg(null);
      startTransition(async () => {
        const result = await dispatchNowReview({
          candidateId,
          jobTitle: jobTitle ?? undefined,
        });
        if (!result.success) {
          setErrorMsg(result.error);
          return;
        }
        setDispatchedIds((prev) => ({ ...prev, [candidateId]: true }));
        setUndoBanner((prev) =>
          prev && prev.candidateId === candidateId
            ? { ...prev, reason: "已触发立即派发（2 分钟内合卡发群 @Cissi）" }
            : prev,
        );
        router.refresh();
      });
    },
    [canRecordReview, router],
  );

  // Keyboard shortcuts in split-screen mode: A advance, X reject, H hold, J next, K prev, Esc close popover.
  useEffect(() => {
    if (!activeItem || !canRecordReview) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        setRejectOpen(false);
        setHoldOpen(false);
        return;
      }
      if (isTypingElement(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "j" && nextItem) {
        e.preventDefault();
        openCandidate(nextItem.candidateId);
      } else if (k === "k" && prevItem) {
        e.preventDefault();
        openCandidate(prevItem.candidateId);
      } else if (k === "a" && !rejectOpen && !holdOpen && !pending) {
        e.preventDefault();
        submitVerdict("advance");
      } else if (k === "x" && !pending) {
        e.preventDefault();
        setHoldOpen(false);
        setRejectOpen((v) => !v);
      } else if (k === "h" && !pending) {
        e.preventDefault();
        setRejectOpen(false);
        setHoldOpen((v) => !v);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeItem, canRecordReview, nextItem, prevItem, rejectOpen, holdOpen, pending, openCandidate, submitVerdict]);

  // ───────────────────────────────── SPLIT-SCREEN REVIEW MODE ─────────────────────────────────
  if (activeItem) {
    const activeFile = activeItem.files[activeFileIndex] ?? activeItem.files[0] ?? null;

    return (
      <div className="flex h-[calc(100vh-5.5rem)] min-h-[640px] flex-col gap-3" data-testid="fast-review-split">
        {/* Top Navigation Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-2.5 shadow-xs">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-1.5"
              onClick={() => openCandidate(null)}
            >
              <ArrowLeft className="size-4" />
              返回 Shortlist 表格
            </Button>
            <span className="text-xs text-muted-foreground">|</span>
            <span className="text-xs font-medium text-foreground tabular-nums">
              第 {activeIndex + 1} / {items.length} 人
            </span>
            <Badge variant="outline" className="text-[11px]">
              {activeItem.roleCategory}
            </Badge>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!prevItem}
              onClick={() => prevItem && openCandidate(prevItem.candidateId)}
              title="上一位 (K)"
            >
              <ChevronLeft className="size-4" />
              上一位 [K]
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!nextItem}
              onClick={() => nextItem && openCandidate(nextItem.candidateId)}
              title="下一位 (J)"
            >
              下一位 [J]
              <ChevronRight className="size-4" />
            </Button>
            <Button asChild variant="ghost" size="sm" className="text-xs text-muted-foreground">
              <Link href={`/dashboard/candidates/${activeItem.candidateId}` as Route} target="_blank">
                完整档案
                <ExternalLink className="ml-1 size-3.5" />
              </Link>
            </Button>
          </div>
        </div>

        {/* 5-Min Undo Toast Bar */}
        {undoBanner ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2 text-xs text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100"
            data-testid="fast-review-undo-banner"
          >
            <div className="flex items-center gap-2 font-medium">
              <Check className="size-4 text-emerald-600" />
              <span>
                已标「{verdictLabel(undoBanner.verdict)}」：<b>{undoBanner.candidateName}</b>
                {undoBanner.reason ? `（理由：${undoBanner.reason}）` : ""}
                {undoBanner.verdict === "advance"
                  ? dispatchedIds[undoBanner.candidateId]
                    ? " · 已触发立即派发，2 分钟内合卡发面试群 @Cissi"
                    : " · 5 分钟冷静期后将自动去重、按岗位合卡推进约面"
                  : undoBanner.verdict === "reject"
                    ? " · 已永久防重推（不发拒信），理由将进入晚间口径聚类"
                    : " · 静默期免打扰，到期自动浮回待审"}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {undoBanner.verdict === "advance" && !dispatchedIds[undoBanner.candidateId] ? (
                <Button
                  type="button"
                  size="sm"
                  className="h-7 gap-1 bg-emerald-600 px-2.5 text-xs text-white hover:bg-emerald-700"
                  disabled={pending}
                  onClick={() => handleDispatchNow(undoBanner.candidateId, undoBanner.candidateName)}
                  data-testid="fast-review-dispatch-now-banner"
                >
                  <Send className="size-3" />
                  立即派发
                </Button>
              ) : null}
              {!dispatchedIds[undoBanner.candidateId] ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 border-emerald-400 bg-background px-2.5 text-xs"
                  disabled={pending}
                  onClick={handleUndo}
                  data-testid="fast-review-undo-button"
                >
                  <RotateCcw className="size-3" />
                  立即撤回
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {errorMsg ? (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">
            {errorMsg}
          </div>
        ) : null}

        {/* Split Main Content: Left AI + Intel (42%) | Right Inline PDF (58%) */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,44%)_minmax(0,56%)]">
          {/* LEFT PANE */}
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-4 shadow-xs">
            {/* Candidate Header */}
            <div className="space-y-1.5 border-b border-border pb-3">
              <div className="flex flex-wrap items-center gap-2">
                {screeningBadge(activeItem.screening?.verdict)}
                <h1 className="text-xl font-bold tracking-tight text-foreground">{activeItem.name}</h1>
                {statusPill(activeItem, Boolean(dispatchedIds[activeItem.candidateId]))}
                {canRecordReview &&
                activeItem.status === "george_reviewed" &&
                activeItem.lastHumanEvent?.verdict === "advance" &&
                activeItem.lastHumanEvent?.action !== "dispatch_now" &&
                !dispatchedIds[activeItem.candidateId] ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => handleDispatchNow(activeItem.candidateId, activeItem.name, activeItem.jobTitle)}
                    className="h-7 gap-1 border-emerald-400 text-xs text-emerald-800 hover:bg-emerald-50"
                    data-testid="fast-review-dispatch-now-header"
                  >
                    <Send className="size-3" />
                    立即派发
                  </Button>
                ) : null}
              </div>
              <p className="text-sm font-medium text-foreground/90">
                {activeItem.jobTitle ?? "未指定岗位"}
                {activeItem.location ? ` · ${activeItem.location}` : ""}
              </p>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {activeItem.bossChannelLabel ? <span>来源：{activeItem.bossChannelLabel}</span> : null}
                {activeItem.phone ? <span>电话：{activeItem.phone}</span> : null}
                {activeItem.email ? <span>邮箱：{activeItem.email}</span> : null}
              </div>
            </div>

            {/* AI Screening Summary */}
            <div className="space-y-2 rounded-xl border border-border/80 bg-muted/25 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Sparkles className="size-3.5 text-primary" />
                  <span>AI 初审结论与核心证据</span>
                </div>
                {activeItem.screening?.model ? (
                  <span className="text-[11px] text-muted-foreground">{activeItem.screening.model}</span>
                ) : null}
              </div>
              {activeItem.screening?.reason ? (
                <p className="text-sm leading-relaxed text-foreground">{activeItem.screening.reason}</p>
              ) : activeItem.summary ? (
                <p className="text-sm leading-relaxed text-foreground">{activeItem.summary}</p>
              ) : (
                <p className="text-xs text-muted-foreground">暂无 AI 初审摘要，请直接看右侧原件简历。</p>
              )}
              {activeItem.screening && activeItem.screening.criteria.length > 0 ? (
                <ul className="space-y-1 border-t border-border/60 pt-2 text-xs text-muted-foreground">
                  {activeItem.screening.criteria.map((c, idx) => (
                    <li key={`${c.label}-${idx}`}>
                      <span className="font-semibold text-foreground">{c.label}</span>：{c.result}
                      {c.quote ? ` — “${c.quote}”` : ""}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {/* In-Place Company & Game Project Intelligence */}
            <ProjectIntelPanel
              key={activeItem.candidateId}
              candidateId={activeItem.candidateId}
              entities={activeItem.entities}
              initialIntel={activeItem.initialIntel}
            />

            {/* Previous Human Review / Hold Note Warning */}
            {activeItem.lastHumanEvent ? (
              <div className="rounded-lg border border-amber-300/70 bg-amber-50/50 p-3 text-xs dark:border-amber-800/60 dark:bg-amber-950/20">
                <div className="font-semibold text-amber-950 dark:text-amber-100">
                  上次人工记录：{activeItem.lastHumanEvent.actorName} · {verdictLabel(activeItem.lastHumanEvent.verdict) || activeItem.lastHumanEvent.toStatus}
                </div>
                {activeItem.lastHumanEvent.reason ? (
                  <p className="mt-1 text-amber-900/90 dark:text-amber-200">{activeItem.lastHumanEvent.reason}</p>
                ) : null}
              </div>
            ) : null}

            {/* Collapsible Status Event History */}
            {selectedEvents.length > 0 ? (
              <details className="rounded-lg border border-border bg-muted/15 px-3 py-2 text-xs">
                <summary className="cursor-pointer font-medium text-muted-foreground">
                  展开审核与状态历史（最近 {selectedEvents.length} 条）
                </summary>
                <ul className="mt-2 space-y-1.5 divide-y divide-border/50">
                  {selectedEvents.map((ev) => (
                    <li key={ev.id} className="pt-1.5 first:pt-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-foreground">
                          {ev.actorName} · {ev.toStatus}
                          {ev.verdict ? ` (${verdictLabel(ev.verdict)})` : ""}
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {ev.occurredAt.slice(5, 16).replace("T", " ")}
                        </span>
                      </div>
                      {ev.reason ? <p className="text-muted-foreground">{ev.reason}</p> : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>

          {/* RIGHT PANE: INLINE RESUME PDF */}
          <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-3.5 py-2 text-xs">
              <div className="flex items-center gap-2 overflow-x-auto">
                <FileText className="size-3.5 shrink-0 text-primary" />
                {activeItem.files.length > 0 ? (
                  activeItem.files.map((f, idx) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setActiveFileIndex(idx)}
                      className={`max-w-[260px] truncate rounded px-2 py-0.5 transition ${
                        idx === activeFileIndex
                          ? "bg-background font-semibold text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                      title={f.fileName}
                    >
                      {f.fileName}
                    </button>
                  ))
                ) : (
                  <span className="text-muted-foreground">该候选人暂无附件简历</span>
                )}
              </div>
              {activeFile ? (
                <a
                  href={activeFile.fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
                >
                  新窗口打开原件
                  <ExternalLink className="size-3" />
                </a>
              ) : null}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto bg-muted/15 p-2">
              {activeFile && isPdf(activeFile) ? (
                <PdfViewer
                  key={activeFile.id}
                  fileUrl={activeFile.fileUrl}
                  fileName={activeFile.fileName}
                  className="h-full min-h-[520px] rounded-lg border-0"
                />
              ) : activeFile && isDocx(activeFile) ? (
                <DocxViewer
                  key={activeFile.id}
                  fileUrl={activeFile.fileUrl}
                  className="h-full min-h-[520px] rounded-lg border-0"
                />
              ) : activeFile ? (
                <div className="flex h-full min-h-[400px] flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
                  <p>该文件格式不支持内嵌预览：{activeFile.fileName}</p>
                  <Button asChild size="sm" variant="outline">
                    <a href={activeFile.fileUrl} target="_blank" rel="noopener noreferrer">
                      打开原件
                    </a>
                  </Button>
                </div>
              ) : (
                <div className="flex h-full min-h-[400px] items-center justify-center p-6 text-sm text-muted-foreground">
                  暂无可预览的简历 PDF。
                </div>
              )}
            </div>
          </div>
        </div>

        {/* BOTTOM STICKY DECISION BAR (Zero Move to Stage! Zero candidate email!) */}
        {canRecordReview ? (
          <div
            className="space-y-2.5 rounded-xl border border-border bg-card px-4 py-3 shadow-sm"
            data-testid="fast-review-decision-bar"
          >
            {/* Inline Quick Rejection Panel */}
            {rejectOpen ? (
              <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50/50 p-3 dark:border-rose-900/60 dark:bg-rose-950/20">
                <div className="flex items-center justify-between text-xs font-semibold text-rose-900 dark:text-rose-200">
                  <span>选择或输入否决理由（将自动进入晚间筛选口径聚类，绝不发拒信给候选人）</span>
                  <button type="button" onClick={() => setRejectOpen(false)} className="text-muted-foreground hover:text-foreground">
                    <X className="size-3.5" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_REJECT_TAGS.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      disabled={pending}
                      onClick={() => submitVerdict("reject", tag)}
                      className="rounded-full border border-rose-300 bg-background px-2.5 py-1 text-xs font-medium text-rose-900 transition hover:bg-rose-100 dark:border-rose-800 dark:text-rose-200"
                    >
                      {tag}
                    </button>
                  ))}
                </div>
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitVerdict("reject", rejectReason);
                  }}
                >
                  <Input
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="或输入一句原话（如：PC 重度游戏暂时不看）回车确认…"
                    className="h-8 text-xs"
                    autoFocus
                  />
                  <Button type="submit" size="sm" variant="destructive" className="h-8 shrink-0 text-xs" disabled={pending}>
                    确认不要
                  </Button>
                </form>
              </div>
            ) : null}

            {/* Inline Hold Duration Panel */}
            {holdOpen ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/50 p-2.5 text-xs dark:border-amber-900/60 dark:bg-amber-950/20">
                <span className="font-semibold text-amber-900 dark:text-amber-200">搁置天数：</span>
                {[7, 14, 30].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setHoldDays(d)}
                    className={`rounded-full border px-2.5 py-0.5 ${
                      holdDays === d
                        ? "border-amber-600 bg-amber-600 font-semibold text-white"
                        : "border-amber-300 bg-background text-amber-900"
                    }`}
                  >
                    {d} 天
                  </button>
                ))}
                <Input
                  value={holdReason}
                  onChange={(e) => setHoldReason(e.target.value)}
                  placeholder="可选备注（如：等作品集 / 项目上线再看）"
                  className="h-8 min-w-[220px] flex-1 text-xs"
                  autoFocus
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 border-amber-400 text-xs"
                  disabled={pending}
                  onClick={() => submitVerdict("hold", holdReason, holdDays)}
                >
                  确认放着
                </Button>
                <button type="button" onClick={() => setHoldOpen(false)} className="text-muted-foreground hover:text-foreground">
                  <X className="size-3.5" />
                </button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={pending}
                  onClick={() => submitVerdict("advance")}
                  className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
                  data-testid="fast-review-advance"
                >
                  <Check className="size-4" />
                  通过 · 约一面 [A]
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    setHoldOpen(false);
                    setRejectOpen((v) => !v);
                  }}
                  className="gap-1.5 border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                  data-testid="fast-review-reject"
                >
                  <X className="size-4" />
                  不要 [X]
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    setRejectOpen(false);
                    setHoldOpen((v) => !v);
                  }}
                  className="gap-1.5 border-amber-300 text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300"
                  data-testid="fast-review-hold"
                >
                  <Clock className="size-4" />
                  先放着 [H]
                </Button>
              </div>

              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <ShieldCheck className="size-3.5 text-emerald-600" />
                <span>已隐藏 Move to stage · 5 分钟可撤回 · 绝不给候选人发邮件</span>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // ───────────────────────────────── SHORTLIST TABLE VIEW (DEFAULT) ─────────────────────────────────
  return (
    <div className="space-y-4" data-testid="fast-review-shortlist">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground">
            简历待审收口台（Shortlist）
          </h1>
          <p className="text-xs text-muted-foreground">
            所有待审、已审与约面状态统一收口在此表（含无投递记录的 BOSS 简历），点击任意人进入左摘要 + 原位查证 + 右 PDF 分屏连刷。
          </p>
        </div>
        {items.length > 0 ? (
          <Button
            type="button"
            size="sm"
            className="gap-1.5"
            onClick={() => openCandidate(items[0]!.candidateId)}
            data-testid="start-split-review"
          >
            <Play className="size-3.5" />
            开始连续分屏审阅（{items.length} 人）
          </Button>
        ) : null}
      </div>

      {undoBanner ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2 text-xs text-emerald-950">
          <span>
            刚刚标「{verdictLabel(undoBanner.verdict)}」：<b>{undoBanner.candidateName}</b>
            {dispatchedIds[undoBanner.candidateId] ? " · 已触发立即派发" : ""}
          </span>
          <div className="flex items-center gap-1.5">
            {undoBanner.verdict === "advance" && !dispatchedIds[undoBanner.candidateId] ? (
              <Button
                type="button"
                size="sm"
                className="h-7 gap-1 bg-emerald-600 text-xs text-white hover:bg-emerald-700"
                disabled={pending}
                onClick={() => handleDispatchNow(undoBanner.candidateId, undoBanner.candidateName)}
                data-testid="fast-review-dispatch-now-shortlist-banner"
              >
                <Send className="size-3" />
                立即派发
              </Button>
            ) : null}
            {!dispatchedIds[undoBanner.candidateId] ? (
              <Button type="button" size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={handleUndo}>
                <RotateCcw className="size-3" />
                立即撤回
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Tabs + Role Filters + Search */}
      <div className="space-y-2.5 rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {TABS.map((t) => {
            const active = t.id === initialTab;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => router.push(buildUrl({ tab: t.id, candidate: null }))}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <span>{t.label}</span>
                <span className="rounded-full bg-background/20 px-1.5 py-0.2 text-[11px] tabular-nums">
                  {counts[t.id]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => router.push(buildUrl({ role: "all", candidate: null }))}
              className={`rounded-full border px-2.5 py-0.5 text-xs ${
                initialRole === "all"
                  ? "border-primary bg-primary/10 font-semibold text-primary"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              全部岗位
            </button>
            {roles.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => router.push(buildUrl({ role: r, candidate: null }))}
                className={`rounded-full border px-2.5 py-0.5 text-xs ${
                  initialRole === r
                    ? "border-primary bg-primary/10 font-semibold text-primary"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              router.push(buildUrl({ q: searchInput, candidate: null }));
            }}
          >
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 size-3.5 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜姓名 / 岗位 / 项目…"
                className="h-8 w-52 pl-8 text-xs"
              />
            </div>
            <Button type="submit" size="sm" variant="outline" className="h-8 text-xs">
              筛选
            </Button>
          </form>
        </div>
      </div>

      {/* Shortlist Table */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        {items.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted-foreground">
            当前筛选下没有候选人。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold text-muted-foreground">
                  <th className="px-3.5 py-2.5">候选人</th>
                  <th className="px-3 py-2.5">岗位 / 档位</th>
                  <th className="px-3 py-2.5">AI 核心亮点与可查项目</th>
                  <th className="px-3 py-2.5">状态 / 审核结论</th>
                  <th className="px-3.5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {items.map((item) => {
                  const localVerdict = handledIds[item.candidateId];
                  return (
                    <tr
                      key={item.candidateId}
                      onClick={() => openCandidate(item.candidateId)}
                      className="cursor-pointer transition hover:bg-muted/40"
                    >
                      <td className="px-3.5 py-3 align-top">
                        <div className="font-semibold text-foreground">{item.name}</div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          {item.location ?? "城市未写"}
                          {item.bossChannelLabel ? ` · ${item.bossChannelLabel}` : ""}
                        </div>
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="font-medium text-foreground">{item.jobTitle ?? "未指定岗位"}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {screeningBadge(item.screening?.verdict)}
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {item.roleCategory}
                          </span>
                        </div>
                      </td>
                      <td className="max-w-[440px] px-3 py-3 align-top">
                        <p className="line-clamp-2 text-foreground/90">
                          {item.screening?.reason ?? item.summary ?? "点击查看原件 PDF"}
                        </p>
                        {item.entities.length > 0 ? (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {item.entities.slice(0, 4).map((ent) => {
                              const cached = item.initialIntel[ent.normalizedKey];
                              const tag = cached?.steam?.positivePercent != null
                                ? `${ent.name} (Steam ${cached.steam.positivePercent}%)`
                                : cached?.company?.tier
                                  ? `${ent.name} (${cached.company.tier}档)`
                                  : ent.name;
                              return (
                                <span
                                  key={`${ent.kind}-${ent.normalizedKey}`}
                                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                                >
                                  {tag}
                                </span>
                              );
                            })}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="flex flex-wrap items-center gap-1">
                          {localVerdict ? (
                            <Badge className="bg-emerald-100 text-emerald-900">
                              {dispatchedIds[item.candidateId] ? "已触发·立即派发" : `刚标：${verdictLabel(localVerdict)}`}
                            </Badge>
                          ) : (
                            statusPill(item, Boolean(dispatchedIds[item.candidateId]))
                          )}
                        </div>
                        {item.lastHumanEvent?.reason ? (
                          <p className="mt-1 line-clamp-1 max-w-[200px] text-[11px] text-muted-foreground" title={item.lastHumanEvent.reason}>
                            {item.lastHumanEvent.actorName}：{item.lastHumanEvent.reason}
                          </p>
                        ) : item.changedAt ? (
                          <p className="mt-1 text-[10px] text-muted-foreground">
                            {item.changedAt.slice(5, 16).replace("T", " ")}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3.5 py-3 text-right align-top">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {canRecordReview &&
                          item.status === "george_reviewed" &&
                          item.lastHumanEvent?.verdict === "advance" &&
                          item.lastHumanEvent?.action !== "dispatch_now" &&
                          !dispatchedIds[item.candidateId] ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={pending}
                              className="h-7 gap-1 border-emerald-400 text-xs text-emerald-800 hover:bg-emerald-50"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDispatchNow(item.candidateId, item.name, item.jobTitle);
                              }}
                              data-testid={`shortlist-dispatch-now-${item.candidateId}`}
                            >
                              <Send className="size-3" />
                              立即派发
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              openCandidate(item.candidateId);
                            }}
                          >
                            分屏审
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
