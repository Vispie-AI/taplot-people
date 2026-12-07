"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { recordMyReview, undoMyReview } from "@/features/candidate-status/actions";
import type { ReviewVerdict } from "@/features/candidate-status/review-mapping";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ShortDate } from "@/lib/date-hydration";

export type ReviewStatusKey =
  | "received"
  | "ai_reviewed"
  | "pushed"
  | "george_reviewed"
  | "interviewer_reviewed"
  | "scheduling"
  | "interviewed"
  | "rejected"
  | "hired"
  | "hired_left"
  | "stale"
  | "on_hold";

export type ReviewStatusEventRow = {
  id: string;
  actorKind: "human" | "ai" | "system" | string;
  actorName: string;
  toStatus: string;
  changed: boolean;
  verdict: string | null;
  reason: string | null;
  evidenceUrl: string | null;
  jobTitle: string | null;
  occurredAt: string;
};

const STATUS_STYLE: Partial<Record<ReviewStatusKey, string>> = {
  received: "bg-muted text-muted-foreground",
  ai_reviewed: "bg-sky-100 text-sky-900",
  pushed: "bg-amber-100 text-amber-900",
  george_reviewed: "bg-emerald-100 text-emerald-900",
  interviewer_reviewed: "bg-emerald-100 text-emerald-900",
  scheduling: "bg-violet-100 text-violet-900",
  interviewed: "bg-violet-100 text-violet-900",
  rejected: "bg-rose-100 text-rose-900",
  hired: "bg-emerald-200 text-emerald-950",
  hired_left: "bg-slate-200 text-slate-800",
  stale: "bg-muted text-muted-foreground",
  on_hold: "bg-orange-100 text-orange-900",
};

const KNOWN_STATUS = new Set(Object.keys(STATUS_STYLE));
const KNOWN_VERDICT = new Set(["advance", "reject", "hold"]);
const KNOWN_ACTOR = new Set(["human", "ai", "system"]);

/** Only web links become anchors; the API already refuses anything else. */
function safeHref(value: string | null): string | null {
  if (!value) return null;
  try {
    const protocol = new URL(value).protocol;
    return protocol === "https:" || protocol === "http:" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Left-column card with the person's review status (one per candidate, not per
 * application), when it changed, and who looked at them: name, kind, what they
 * did, verdict, reason and evidence link. A teammate who may add notes can
 * record their own review: advance, do not advance (still a review, not a
 * rejection) or hold for 30 days. The reason and names are text written by
 * people and agents.
 */
export function ReviewStatusCard({
  candidateId,
  status,
  changedAt,
  holdUntil,
  holdExpired,
  events,
  canRecordReview,
}: {
  candidateId: string;
  status: ReviewStatusKey;
  changedAt: string | null;
  holdUntil: string | null;
  holdExpired: boolean;
  events: ReviewStatusEventRow[];
  canRecordReview: boolean;
}) {
  const t = useTranslations("features.candidates.ReviewStatusCard");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string; undoEventId?: string; canUndoUntil?: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(verdict: ReviewVerdict) {
    setMessage(null);
    startTransition(async () => {
      const result = await recordMyReview({ candidateId, verdict, reason: reason.trim() || undefined });
      if (result.success) {
        setReason("");
        setMessage({
          ok: true,
          text:
            verdict === "advance"
              ? `${t("form.recorded")} · 5 分钟内可撤回，之后将自动安排约面`
              : t("form.recorded"),
          undoEventId: result.eventId,
          canUndoUntil: result.canUndoUntil,
        });
      } else {
        setMessage({ ok: false, text: result.error });
      }
    });
  }

  function undo() {
    if (!message?.undoEventId) return;
    startTransition(async () => {
      const result = await undoMyReview({ candidateId, eventId: message.undoEventId });
      if (result.success) {
        setMessage({ ok: true, text: "已撤回刚才的审核，不会触发约面通知。" });
      } else {
        setMessage({ ok: false, text: result.error });
      }
    });
  }

  return (
    <Card className="gap-0 py-0" data-testid="review-status-card">
      <div className="space-y-2 px-5 py-4">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-near-ink">{t("title")}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[status] ?? STATUS_STYLE.received}`}
            data-testid="review-status-badge"
          >
            {t(`statuses.${status}` as never)}
          </span>
          {changedAt ? (
            <span className="text-xs text-muted-foreground">
              {t("changedAt")} <ShortDate value={changedAt} />
            </span>
          ) : null}
          {status === "on_hold" && holdUntil ? (
            <span className="text-xs text-muted-foreground" data-testid="review-status-hold">
              {holdExpired ? t("holdEnded") : t("holdUntil")} <ShortDate value={holdUntil} />
            </span>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </div>

      {canRecordReview ? (
        <div className="space-y-2 border-t border-hairline px-5 py-4" data-testid="review-status-form">
          <h3 className="text-sm font-medium text-near-ink">{t("form.heading")}</h3>
          <Input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={300}
            placeholder={t("form.reasonPlaceholder")}
            aria-label={t("form.reasonLabel")}
            disabled={pending}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={pending} onClick={() => submit("advance")}>
              {t("form.advance")}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => submit("reject")}>
              {t("form.reject")}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => submit("hold")}>
              {t("form.hold")}
            </Button>
          </div>
          {message ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status" className={`text-xs ${message.ok ? "text-muted-foreground" : "text-destructive"}`}>
                {message.text}
              </p>
              {message.ok && message.undoEventId ? (
                <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={pending} onClick={undo}>
                  立即撤回
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="border-t border-hairline">
        <h3 className="px-5 pt-4 text-sm font-medium text-near-ink">{t("events.title")}</h3>
        {events.length === 0 ? (
          <p className="px-5 py-4 text-sm text-muted-foreground">{t("events.empty")}</p>
        ) : (
          <ul className="divide-y divide-hairline" data-testid="review-status-events">
            {events.map((event) => {
              const href = safeHref(event.evidenceUrl);
              return (
                <li key={event.id} className="space-y-1 px-5 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-near-ink">{event.actorName}</span>
                    <span className="text-xs text-muted-foreground">
                      {KNOWN_ACTOR.has(event.actorKind) ? t(`actorKinds.${event.actorKind}` as never) : event.actorKind}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {KNOWN_STATUS.has(event.toStatus) ? t(`statuses.${event.toStatus}` as never) : event.toStatus}
                      {event.changed ? "" : ` · ${t("events.recordedOnly")}`}
                    </span>
                    {event.verdict && KNOWN_VERDICT.has(event.verdict) ? (
                      <span className="rounded-full bg-card-inset px-2 py-0.5 text-xs text-near-ink">
                        {t(`verdicts.${event.verdict}` as never)}
                      </span>
                    ) : null}
                    <span className="ml-auto text-xs text-muted-foreground">
                      <ShortDate value={event.occurredAt} />
                    </span>
                  </div>
                  {event.jobTitle ? <p className="text-xs text-muted-foreground">{event.jobTitle}</p> : null}
                  {event.reason ? <p className="text-near-ink">{event.reason}</p> : null}
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-primary underline-offset-4 hover:underline"
                    >
                      {t("events.evidence")}
                    </a>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
}
