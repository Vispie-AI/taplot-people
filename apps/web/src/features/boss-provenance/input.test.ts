import { describe, expect, it } from "vitest";
import {
  BOSS_CHANNEL_UNKNOWN,
  bossChannelShortLabel,
  parseBossChannelPresets,
  resolveBossChannel,
  type BossChannelPreset,
} from "@harly/db/boss-provenance";

import {
  bossProvenanceBatchRequestSchema,
  bossProvenancePayloadSchema,
} from "./input";

const SYNTHETIC_PRESETS: readonly BossChannelPreset[] = [
  {
    channel: "boss_recruiter_a",
    label: "BOSS · 王女士 (mac-alpha)",
    shortLabel: "BOSS · 王女士",
    salutations: ["王女士"],
    machines: ["mac-alpha"],
    aliases: ["boss_recruiter_a", "alpha"],
  },
  {
    channel: "boss_recruiter_b",
    label: "BOSS · 张先生 (mac-beta)",
    shortLabel: "BOSS · 张先生",
    salutations: ["张先生", "张总"],
    machines: ["mac-beta"],
    aliases: ["boss_recruiter_b", "beta"],
  },
];

describe("BOSS channel resolution", () => {
  it("resolves configured recruiter salutations and machines to canonical channels", () => {
    expect(
      resolveBossChannel({ recruiterSalutation: "王女士" }, SYNTHETIC_PRESETS),
    ).toEqual({
      bossChannel: "boss_recruiter_a",
      bossAccountLabel: "BOSS · 王女士 (mac-alpha)",
      recruiterSalutation: "王女士",
      machine: "mac-alpha",
    });
    expect(
      resolveBossChannel({ recruiterSalutation: "张总" }, SYNTHETIC_PRESETS)
        .bossChannel,
    ).toBe("boss_recruiter_b");
    expect(
      resolveBossChannel({ machine: "mac-beta" }, SYNTHETIC_PRESETS),
    ).toEqual({
      bossChannel: "boss_recruiter_b",
      bossAccountLabel: "BOSS · 张先生 (mac-beta)",
      recruiterSalutation: "张先生",
      machine: "mac-beta",
    });
  });

  it("parses JSON presets safely and strips parenthesized suffixes for short labels", () => {
    const parsed = parseBossChannelPresets(
      JSON.stringify([
        {
          channel: "BOSS_OPS",
          label: "BOSS · Recruiter Ops (runner-01)",
          salutations: ["测试招聘官"],
          machines: ["runner-01"],
        },
      ]),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.channel).toBe("boss_ops");
    expect(parseBossChannelPresets("not-json")).toEqual([]);
    expect(
      bossChannelShortLabel("boss_ops", "BOSS · Recruiter Ops (runner-01)", []),
    ).toBe("BOSS · Recruiter Ops");
  });

  it("supports arbitrary future recruiter salutations and falls back to boss_unknown", () => {
    const custom = resolveBossChannel({ recruiterSalutation: "测试招聘官" }, []);
    expect(custom.bossChannel).toBe("boss_测试招聘官");
    expect(custom.bossAccountLabel).toBe("BOSS · 测试招聘官");

    const unknown = resolveBossChannel({ bossChannel: "boss" }, []);
    expect(unknown.bossChannel).toBe(BOSS_CHANNEL_UNKNOWN);
  });
});

describe("BOSS provenance schemas", () => {
  it("validates payload fields and normalizes timestamps", () => {
    const parsed = bossProvenancePayloadSchema.parse({
      recruiterSalutation: "  王女士  ",
      contactDirection: "outbound",
      greetedAt: "2026-12-01T14:20:00+08:00",
      bossPosition: "Synthetic Role | Shenzhen 15-30K",
      bossCandidateUrl: "https://www.zhipin.com/web/geek/chat?id=synthetic",
    });
    expect(parsed.recruiterSalutation).toBe("王女士");
    expect(parsed.greetedAt).toBe("2026-12-01T06:20:00.000Z");
  });

  it("rejects non-http URLs and items without any candidate locator", () => {
    expect(() =>
      bossProvenancePayloadSchema.parse({
        bossCandidateUrl: "javascript:alert(1)",
      }),
    ).toThrow();
    expect(() =>
      bossProvenanceBatchRequestSchema.parse({
        items: [{ bossChannel: "boss_recruiter_a" }],
      }),
    ).toThrow();
  });
});
