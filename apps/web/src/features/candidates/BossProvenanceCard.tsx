"use client";

import { useTranslations } from "next-intl";
import { ExternalLink } from "lucide-react";

import { Card } from "@/components/ui/card";
import { InfoRow, InfoRows } from "@/components/ui/info-row";
import type { SerializedBossProvenance } from "@/features/boss-provenance/service";

const DIRECTION_STYLE: Record<SerializedBossProvenance["contactDirection"], string> = {
  outbound: "bg-emerald-100 text-emerald-900",
  inbound: "bg-sky-100 text-sky-900",
  exposure_card: "bg-amber-100 text-amber-900",
  unknown: "bg-muted text-muted-foreground",
};

function formatBeijingDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  try {
    const formatter = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    return `${formatter.format(parsed)} (UTC+8)`;
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

/**
 * Right-column card showing concrete BOSS Zhipin channel provenance:
 * which recruiter account / Mac machine brought the candidate in,
 * outbound vs inbound first contact, greeting timestamp, BOSS posting title,
 * resume receipt time, and autopilot event correlation.
 */
export function BossProvenanceCard({
  provenance,
}: {
  provenance: SerializedBossProvenance | null;
}) {
  const t = useTranslations("features.candidates.BossProvenanceCard");
  if (!provenance) return null;

  const ingestLabel = provenance.ingestPath
    ? t(`ingestPaths.${provenance.ingestPath}` as never)
    : null;
  const machineAndPath = [provenance.machine, ingestLabel]
    .filter(Boolean)
    .join(" · ");

  return (
    <Card className="gap-0 py-0" data-testid="boss-provenance-card">
      <div className="flex items-center justify-between gap-2 px-5 py-4">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-near-ink">
          {t("title")}
        </h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${DIRECTION_STYLE[provenance.contactDirection]}`}
          data-testid="boss-contact-direction"
        >
          {t(`directions.${provenance.contactDirection}`)}
        </span>
      </div>
      <div className="border-t border-hairline p-3">
        <InfoRows>
          <InfoRow
            label={t("channel")}
            value={
              <span className="font-medium text-near-ink" data-testid="boss-account-label">
                {provenance.bossAccountLabel}
              </span>
            }
          />
          {provenance.recruiterSalutation ? (
            <InfoRow
              label={t("salutation")}
              value={provenance.recruiterSalutation}
            />
          ) : null}
          {machineAndPath ? (
            <InfoRow label={t("machineAndPath")} value={machineAndPath} />
          ) : null}
          {provenance.bossPosition ? (
            <InfoRow label={t("bossPosition")} value={provenance.bossPosition} />
          ) : null}
          <InfoRow
            label={t("greetedAt")}
            empty={t("notRecorded")}
            value={
              provenance.greetedAt ? (
                <span data-testid="boss-greeted-at">
                  {formatBeijingDateTime(provenance.greetedAt)}
                </span>
              ) : null
            }
          />
          {provenance.resumeReceivedAt ? (
            <InfoRow
              label={t("resumeReceivedAt")}
              value={formatBeijingDateTime(provenance.resumeReceivedAt)}
            />
          ) : null}
          {provenance.greetEventKey ? (
            <InfoRow
              label={t("greetEventKey")}
              value={
                <span className="font-mono text-[12px] text-soft-ink">
                  {provenance.greetEventKey}
                </span>
              }
            />
          ) : null}
          {provenance.bossCandidateUrl ? (
            <InfoRow
              label={t("bossProfile")}
              value={
                <a
                  href={provenance.bossCandidateUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-near-ink underline-offset-4 hover:underline"
                >
                  <span>{provenance.bossCandidateId ?? t("openLink")}</span>
                  <ExternalLink className="size-3 shrink-0" aria-hidden />
                </a>
              }
            />
          ) : provenance.bossCandidateId ? (
            <InfoRow
              label={t("bossCandidateId")}
              value={
                <span className="font-mono text-[12px] text-soft-ink">
                  {provenance.bossCandidateId}
                </span>
              }
            />
          ) : null}
        </InfoRows>
      </div>
    </Card>
  );
}
