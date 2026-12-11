import { describe, expect, it } from "vitest";

import {
  buildFallbackRejectSuggestions,
  classifyRoleCategory,
  clusterRoleRejectHistory,
  mergeRejectSuggestionsWithLiveHistory,
  normalizeRejectReasonLabel,
  prependSessionRejectsToBundle,
  sanitizeUpsertReasons,
} from "./rules";

describe("classifyRoleCategory", () => {
  it("maps hiring job titles into distinct review role clusters", () => {
    expect(classifyRoleCategory("海外投放经理（短剧/游戏）")).toBe("投放");
    expect(classifyRoleCategory("短剧编导/分镜")).toBe("短剧编导");
    expect(classifyRoleCategory("英语互动故事编剧")).toBe("编剧");
    expect(classifyRoleCategory("游戏主策划（轻度休闲）")).toBe("游戏策划");
    expect(classifyRoleCategory("全栈 AI 工程师")).toBe("研发");
    expect(classifyRoleCategory("未命名岗位")).toBe("其他");
  });
});

describe("buildFallbackRejectSuggestions", () => {
  it("never falls back to empty or cross-role game designer chips on UA or Writer", () => {
    const emptyHistory = {};

    const ua = buildFallbackRejectSuggestions(
      { roleCategory: "投放", jobTitle: "海外增长投放" },
      emptyHistory,
    );
    const writer = buildFallbackRejectSuggestions(
      { roleCategory: "编剧", jobTitle: "互动叙事编剧" },
      emptyHistory,
    );
    const designer = buildFallbackRejectSuggestions(
      { roleCategory: "游戏策划", jobTitle: "游戏策划" },
      emptyHistory,
    );

    for (const bundle of [ua, writer, designer]) {
      expect(bundle.source).toBe("role_fallback");
      expect(bundle.chips.length).toBeGreaterThanOrEqual(4);
      expect(bundle.chips.length).toBeLessThanOrEqual(6);
    }

    const uaLabels = ua.chips.map((c) => c.label);
    const writerLabels = writer.chips.map((c) => c.label);
    const designerLabels = designer.chips.map((c) => c.label);

    expect(uaLabels).not.toContain("PC/主机重度游戏暂时不看");
    expect(writerLabels).not.toContain("PC/主机重度游戏暂时不看");
    expect(designerLabels).toContain("PC/主机重度游戏暂时不看");
    expect(uaLabels).not.toEqual(writerLabels);
  });

  it("tailors chips to individual candidate AI screening gaps and location mismatch", () => {
    const candA = buildFallbackRejectSuggestions(
      {
        roleCategory: "投放",
        jobTitle: "海外投放",
        jobLocation: "北京",
        workplaceType: "onsite",
        candidateLocation: "广州",
        aiReason: "仅国内巨量千川投放经验，无海外Meta/TikTok实操，且未见ROAS消耗数据",
        aiCriteria: [
          { label: "海外买量渠道实盘", result: "no", quote: "仅国内渠道" },
        ],
      },
      {},
    );
    const candB = buildFallbackRejectSuggestions(
      {
        roleCategory: "投放",
        jobTitle: "海外投放",
        jobLocation: "北京",
        workplaceType: "onsite",
        candidateLocation: "北京",
        aiReason: "主要是乙方代投执行向，经历较浅",
        aiCriteria: [],
      },
      {},
    );

    expect(candA.chips[0]?.origin).toBe("screening_gap");
    expect(candA.chips.some((c) => c.label.includes("现居广州"))).toBe(true);
    expect(candB.chips.some((c) => c.label.includes("乙方代理"))).toBe(true);
    expect(candA.chips.map((c) => c.label)).not.toEqual(
      candB.chips.map((c) => c.label),
    );
  });
});

describe("clusterRoleRejectHistory & mergeRejectSuggestionsWithLiveHistory", () => {
  it("clusters recent rejections strictly per role without cross-role leakage", () => {
    const now = Date.parse("2026-12-11T10:00:00Z");
    const history = clusterRoleRejectHistory(
      [
        {
          reason: "纯 writer 不要",
          jobTitle: "英语编剧",
          occurredAt: "2026-12-11T09:50:00Z",
        },
        {
          reason: "无海外Meta实操",
          jobTitle: "海外投放专员",
          occurredAt: "2026-12-10T09:00:00Z",
        },
      ],
      now,
    );

    expect(history["编剧"]?.[0]?.label).toBe("纯 writer 不要");
    expect(history["投放"]?.map((e) => e.label)).not.toContain("纯 writer 不要");
  });

  it("prepends post-cache same-role rejections to cached AI chips within 4-6 bounds", () => {
    const cachedAt = "2026-12-11T08:00:00Z";
    const merged = mergeRejectSuggestionsWithLiveHistory({
      cached: {
        model: "gemini-4-hydrogen",
        generatedAt: cachedAt,
        expiresAt: "2026-12-25T08:00:00Z",
        reasons: [
          { label: "偏传统长剧写法，缺短剧前3秒钩子", rationale: "长剧背景占主" },
          { label: "缺已上线竖屏短剧作品集", rationale: "未附有效成片" },
          { label: "未体现AI辅助量产能力", rationale: "无AIGC工作流描述" },
          { label: "偏网文对话风格，视听感弱", rationale: "剧本样张偏文字" },
          { label: "薪资期望高于当前预算", rationale: "预期超出预算上限" },
          { label: "驻京线下到岗沟通存疑", rationale: "现居异地" },
        ],
      },
      candidate: { roleCategory: "编剧", jobTitle: "短剧剧本编剧" },
      roleHistory: {},
      liveRoleRejects: [
        { reason: "纯 writer 不要", occurredAt: "2026-12-11T09:15:00Z" },
        { reason: "旧理由早于缓存", occurredAt: "2026-12-11T07:00:00Z" },
      ],
      now: new Date("2026-12-11T09:30:00Z"),
    });

    expect(merged.source).toBe("ai_cache_plus_live");
    expect(merged.chips).toHaveLength(6);
    expect(merged.chips[0]?.label).toBe("纯 writer 不要");
    expect(merged.chips[0]?.origin).toBe("history");
    expect(merged.chips.map((c) => c.label)).not.toContain("旧理由早于缓存");
  });

  it("falls back cleanly when cached suggestions are expired", () => {
    const expired = mergeRejectSuggestionsWithLiveHistory({
      cached: {
        model: "gemini-4-hydrogen",
        generatedAt: "2026-12-01T00:00:00Z",
        expiresAt: "2026-12-10T00:00:00Z",
        reasons: [
          { label: "过期理由A", rationale: "" },
          { label: "过期理由B", rationale: "" },
          { label: "过期理由C", rationale: "" },
          { label: "过期理由D", rationale: "" },
        ],
      },
      candidate: { roleCategory: "投放", jobTitle: "海外投放" },
      roleHistory: {},
      now: new Date("2026-12-11T09:30:00Z"),
    });

    expect(expired.source).toBe("role_fallback");
    expect(expired.chips.length).toBeGreaterThanOrEqual(4);
    expect(expired.chips.map((c) => c.label)).not.toContain("过期理由A");
  });
});

describe("normalizeRejectReasonLabel & sanitizeUpsertReasons", () => {
  it("normalizes punctuation, strips AI prefix, and deduplicates", () => {
    expect(normalizeRejectReasonLabel("AI 初筛： 纯 writer 不要。 ")).toBe("纯 writer 不要");
    expect(normalizeRejectReasonLabel("no")).toBe("");
    const cleaned = sanitizeUpsertReasons([
      { label: "纯 writer 不要", rationale: "非视听短剧" },
      { label: "纯 writer 不要！", rationale: "重复项应去重" },
      { label: "缺Meta实操", rationale: "国内渠道为主" },
    ]);
    expect(cleaned).toHaveLength(2);
  });
});

describe("prependSessionRejectsToBundle", () => {
  it("surfaces immediate in-session rejection into next same-role candidate with ai_cache_plus_live", () => {
    const updated = prependSessionRejectsToBundle(
      {
        roleCategory: "投放",
        source: "ai_cache",
        model: "gemini-4-hydrogen",
        generatedAt: "2026-12-11T08:00:00Z",
        chips: [
          { label: "缺海外Meta实操", rationale: "国内为主", origin: "ai" },
          { label: "缺短剧买量经历", rationale: "电商背景", origin: "ai" },
          { label: "缺少放量ROI数据", rationale: "无数据", origin: "ai" },
          { label: "资历偏浅", rationale: "1年经验", origin: "ai" },
        ],
      },
      [{ reason: "代理执行为主，缺甲方案例", occurredAt: "2026-12-11T09:00:00Z" }],
    );

    expect(updated.source).toBe("ai_cache_plus_live");
    expect(updated.chips[0]?.label).toBe("代理执行为主，缺甲方案例");
    expect(updated.chips[0]?.origin).toBe("history");
    expect(updated.chips).toHaveLength(4);
  });
});
