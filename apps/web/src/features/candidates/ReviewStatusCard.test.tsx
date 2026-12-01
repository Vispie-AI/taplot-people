import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import en from "../../../messages/en.json";

vi.mock("@/features/candidate-status/actions", () => ({ recordMyReview: vi.fn() }));

import { ReviewStatusCard } from "./ReviewStatusCard";

const base = {
  candidateId: "6f0a1c3e-52a4-4f5e-9d0a-0f6f6d3f7a11",
  status: "pushed" as const,
  changedAt: "2026-11-30T01:00:00.000Z",
  holdUntil: null,
  holdExpired: false,
  canRecordReview: true,
  events: [
    {
      id: "e1",
      actorKind: "ai",
      actorName: "claude-opus-5-5",
      toStatus: "ai_reviewed",
      changed: true,
      verdict: "advance",
      reason: "Shipped two interactive dramas",
      evidenceUrl: "https://people.example.test/evidence/1",
      jobTitle: "Narrative designer",
      occurredAt: "2026-11-29T01:00:00.000Z",
    },
    {
      id: "e2",
      actorKind: "human",
      actorName: "Rae Reviewer",
      toStatus: "interviewer_reviewed",
      changed: false,
      verdict: "reject",
      reason: null,
      evidenceUrl: "javascript:alert(1)",
      jobTitle: null,
      occurredAt: "2026-11-30T01:00:00.000Z",
    },
  ],
};

function render(props: Partial<Parameters<typeof ReviewStatusCard>[0]> = {}) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <ReviewStatusCard {...base} {...props} />
    </NextIntlClientProvider>,
  );
}

describe("Review status card", () => {
  it("shows the status and who looked: name, kind, step, verdict, reason, job and evidence link", () => {
    const html = render();
    expect(html).toContain("Review status");
    expect(html).toContain("Pushed to reviewer");
    expect(html).toContain("claude-opus-5-5");
    expect(html).toContain("AI");
    expect(html).toContain("AI reviewed");
    expect(html).toContain("Advance");
    expect(html).toContain("Shipped two interactive dramas");
    expect(html).toContain("Narrative designer");
    expect(html).toContain('href="https://people.example.test/evidence/1"');
    expect(html).toContain("Rae Reviewer");
    expect(html).toContain("Do not advance");
    expect(html).toContain("status unchanged");
    expect(html).not.toContain("features.candidates.ReviewStatusCard");
  });

  it("never renders a non-web evidence link", () => {
    expect(render()).not.toContain("javascript:");
  });

  it("offers the three review buttons and a reason field to someone who may record", () => {
    const html = render();
    expect(html).toContain('data-testid="review-status-form"');
    expect(html).toContain("Record my review");
    expect(html).toContain(">Advance<");
    expect(html).toContain(">Do not advance<");
    expect(html).toContain(">Hold 30 days<");
    expect(html).toContain("Reason (optional, one line)");
  });

  it("hides the form from someone who may not record a review", () => {
    const html = render({ canRecordReview: false });
    expect(html).not.toContain('data-testid="review-status-form"');
    expect(html).toContain("Review status");
  });

  it("shows the hold date, and says when the hold has ended", () => {
    const held = render({ status: "on_hold", holdUntil: "2026-12-31T00:00:00.000Z" });
    expect(held).toContain("On hold");
    expect(held).toContain("Hold until");
    expect(render({ status: "on_hold", holdUntil: "2026-11-01T00:00:00.000Z", holdExpired: true })).toContain("Hold ended");
  });

  it("labels the expired and left statuses", () => {
    expect(render({ status: "stale" })).toContain("Expired, no follow-up");
    expect(render({ status: "hired_left" })).toContain("Hired (has left)");
    expect(render({ status: "hired" })).toContain("Hired (employed)");
  });

  it("shows an empty history for a person nobody has looked at", () => {
    const html = render({ status: "received", changedAt: null, events: [] });
    expect(html).toContain("New");
    expect(html).toContain("No one has recorded a review yet.");
    expect(html).not.toContain('data-testid="review-status-events"');
  });
});
