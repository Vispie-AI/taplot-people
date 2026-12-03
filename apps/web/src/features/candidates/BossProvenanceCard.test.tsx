import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import en from "../../../messages/en.json";
import { BossProvenanceCard } from "./BossProvenanceCard";

function render(
  provenance: Parameters<typeof BossProvenanceCard>[0]["provenance"],
) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <BossProvenanceCard provenance={provenance} />
    </NextIntlClientProvider>,
  );
}

describe("BOSS provenance card", () => {
  it("shows BOSS channel, direction, Beijing greeting time, posting and event key", () => {
    const html = render({
      id: "10000000-0000-4000-8000-000000000001",
      candidateId: "20000000-0000-4000-8000-000000000002",
      bossChannel: "boss_recruiter_a",
      bossAccountLabel: "BOSS · 王女士 (mac-alpha)",
      recruiterSalutation: "王女士",
      machine: "mac-alpha",
      ingestPath: "mac_auto",
      contactDirection: "outbound",
      greetedAt: "2026-12-01T06:20:00.000Z",
      greetEventKey: "evt-synthetic-001",
      bossPosition: "Synthetic Designer | Shenzhen 15-30K",
      bossCandidateId: "boss-cand-123",
      bossCandidateUrl: "https://www.zhipin.com/web/geek/chat?id=synthetic",
      resumeReceivedAt: "2026-12-01T08:05:00.000Z",
      sourceRecordId: "rec-synthetic",
      sourceEmailMessageId: null,
      rawMetadata: {},
      updatedAt: "2026-12-01T08:06:00.000Z",
    });
    expect(html).toContain("BOSS provenance");
    expect(html).toContain("BOSS · 王女士 (mac-alpha)");
    expect(html).toContain("Outbound greeting");
    expect(html).toContain("2026-12-01 14:20 (UTC+8)");
    expect(html).toContain("Synthetic Designer | Shenzhen 15-30K");
    expect(html).toContain("evt-synthetic-001");
    expect(html).not.toContain("features.candidates.BossProvenanceCard");
  });

  it("renders nothing when provenance is null", () => {
    expect(render(null)).toBe("");
  });
});
