import { describe, expect, it } from "vitest";

import { extractCandidateEntities, normalizeIntelKey } from "./extract";
import { parseSteamStoreReviewHtml } from "./providers";

describe("project-intel extraction & parsing", () => {
  it("normalizes keys by stripping brackets, quotes and extra whitespace", () => {
    expect(normalizeIntelKey(" 《晨昏线》 ")).toBe("晨昏线");
    expect(normalizeIntelKey("  ReelShort  ")).toBe("reelshort");
  });

  it("extracts games, known products, and synced/experience companies from screening text", () => {
    const entities = extractCandidateEntities({
      texts: [
        "Worked on ReelShort interactive projects and led system design for 《晨昏线》 at Example Studio.",
      ],
      experienceCompanies: ["Example Interactive (Shenzhen) Co., Ltd."],
      knownCompanyNames: ["Example Studio"],
    });
    const names = entities.map((e) => e.name);
    expect(names).toContain("晨昏线");
    expect(names).toContain("ReelShort");
    expect(names).toContain("Example Studio");
    expect(entities.find((e) => e.name === "晨昏线")?.kind).toBe("game");
    expect(entities.find((e) => e.name === "Example Studio")?.kind).toBe("company");
  });

  it("parses Chinese and English Steam store review tooltips accurately", () => {
    const zhHtml =
      '<div data-tooltip-html="此游戏的 427 篇用户评测中有 76% 为好评。"><span class="game_review_summary positive">多半好评</span></div>';
    expect(parseSteamStoreReviewHtml(zhHtml)).toEqual({
      reviewCount: 427,
      positivePercent: 76,
      reviewSummary: "多半好评",
      reviewTooltip: "此游戏的 427 篇用户评测中有 76% 为好评。",
    });

    const enHtml =
      '<div data-tooltip-html="84% of the 1,250 user reviews for this game are positive."><span class="game_review_summary positive">Very Positive</span></div>';
    expect(parseSteamStoreReviewHtml(enHtml)).toMatchObject({
      reviewCount: 1250,
      positivePercent: 84,
      reviewSummary: "Very Positive",
    });
  });
});
