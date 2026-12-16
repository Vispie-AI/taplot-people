import { describe, expect, it } from "vitest";

import {
  isUnknownChannelReadableName,
  parsePostingChannelRules,
  postingTitleFromFileName,
  readableResumeFileName,
  shortRole,
} from "./readable-file-name";

// 2026-12-16 10:42 Beijing time.
const at = new Date("2026-12-16T02:42:09Z");

describe("readableResumeFileName", () => {
  it("names a BOSS resume by account, job and Beijing date", () => {
    expect(
      readableResumeFileName(
        {
          candidateName: "Test Writer",
          jobTitle: "AI 短剧编剧（海外短剧）",
          bossChannel: "boss_george",
          originalFileName: "0f0f_AI短剧编剧海外短剧_深圳_2040K某某_7年.pdf",
          receivedAt: at,
        },
        [],
      ),
    ).toMatchObject({
      fileName: "Test Writer_AI 短剧编剧_George BOSS_2026-12-16.pdf",
      known: true,
      basis: "boss_provenance",
    });
  });

  it("uses the Beijing day, not the UTC day", () => {
    const { fileName } = readableResumeFileName(
      {
        candidateName: "Late Arrival",
        headline: "素材剪辑运营",
        bossChannel: "boss_cissi",
        receivedAt: new Date("2026-12-15T17:30:00Z"),
        fileType: "application/pdf",
      },
      [],
    );
    expect(fileName).toBe(
      "Late Arrival_素材剪辑运营_Cissi BOSS_2026-12-16.pdf",
    );
  });

  it("marks headhunter records and keeps the extension", () => {
    const { fileName, channel } = readableResumeFileName(
      {
        candidateName: "Hunter Pick",
        headline: "编剧、导演",
        sourceRecordId: "wechat-headhunter:abc",
        originalFileName: "resume.DOCX",
        receivedAt: at,
      },
      [],
    );
    expect(channel).toBe("猎头");
    expect(fileName).toBe("Hunter Pick_编剧、导演_猎头_2026-12-16.docx");
  });

  it("reads the account from an import or application source", () => {
    for (const [source, channel] of [
      ["Jerry BOSS", "Jerry BOSS"],
      ["BOSS · 李元浩 (Yohan)", "Yohan BOSS"],
      ["猎头", "猎头"],
      ["LinkedIn", "LinkedIn"],
      ["public_form", "官网"],
      ["内推", "内推"],
    ]) {
      expect(
        readableResumeFileName(
          { candidateName: "A", source, receivedAt: at },
          [],
        ).channel,
      ).toBe(channel);
    }
  });

  it("uses a configured BOSS posting rule only when nothing better is known", () => {
    const rules = parsePostingChannelRules(
      JSON.stringify([
        { match: "短剧编剧海外短剧_深圳_2040K", channel: "George BOSS" },
      ]),
    );
    const facts = {
      candidateName: "Posting Match",
      originalFileName: "aa_AI_短剧编剧海外短剧_深圳_2040K某某_7年.pdf",
      receivedAt: at,
    };
    expect(readableResumeFileName(facts, rules)).toMatchObject({
      channel: "George BOSS",
      basis: "boss_posting_rule",
    });
    expect(
      readableResumeFileName({ ...facts, bossChannel: "boss_cissi" }, rules)
        .channel,
    ).toBe("Cissi BOSS");
  });

  it("writes 来源不明 instead of guessing", () => {
    for (const source of ["BOSS", "boss", "Lark", null]) {
      const named = readableResumeFileName(
        {
          candidateName: "Nobody Knows",
          source,
          bossChannel: "boss_unknown",
          receivedAt: at,
        },
        [],
      );
      expect(named.known).toBe(false);
      expect(named.fileName).toBe(
        "Nobody Knows_岗位不明_来源不明_2026-12-16.pdf",
      );
      expect(isUnknownChannelReadableName(named.fileName)).toBe(true);
    }
  });

  it("removes path separators and underscores from segments", () => {
    const { fileName } = readableResumeFileName(
      {
        candidateName: "A_B",
        jobTitle:
          "UI/UX Designer (Part-time Contractor) — AI Game Agent Product",
        bossChannel: "boss_yohan",
        receivedAt: at,
      },
      [],
    );
    expect(fileName).toBe("A B_UI-UX Designer_Yohan BOSS_2026-12-16.pdf");
  });
});

describe("postingTitleFromFileName", () => {
  it("reads the posting from BOSS attachment names", () => {
    expect(
      postingTitleFromFileName(
        "0123456789abcdef_AI_Agent_产品经理全职_北京_2040K某某_1年.pdf",
      ),
    ).toBe("AI Agent 产品经理全职");
    expect(
      postingTitleFromFileName("【素材剪辑运营_深圳 10-15K】某某 2年.pdf"),
    ).toBe("素材剪辑运营");
    expect(postingTitleFromFileName("resume.pdf")).toBeNull();
    expect(
      postingTitleFromFileName("2026-11-12-2300 某某 海外广告投放.pdf"),
    ).toBe("海外广告投放");
    expect(
      postingTitleFromFileName(
        "【UI_UX 设计师兼职招聘_深圳 20-150元_时】某某 7年.pdf",
      ),
    ).toBe("UI UX 设计师兼职招聘");
    expect(
      postingTitleFromFileName(
        "0123456789abcdef_AI_短剧编剧海外短剧_深圳_2040K某某_7年.pdf",
        ["短剧编剧（海外短剧）"],
      ),
    ).toBe("短剧编剧");
  });
});

describe("shortRole", () => {
  it("keeps the first language and drops brackets", () => {
    expect(
      shortRole("游戏 Agent 全栈工程师 / Founding Game Agent Engineer"),
    ).toBe("游戏 Agent 全栈工程师");
    expect(shortRole("BOSS 直聘 · Game Agent 全栈产品工程师")).toBe(
      "Game Agent 全栈产品工程师",
    );
    expect(shortRole("游戏策划实习生（互动短剧 / AI互动影游方向）")).toBe(
      "游戏策划实习生",
    );
    expect(shortRole("Junior / Senior Game Agent Engineer")).toBe(
      "Junior - Senior Game Agent Engineer",
    );
    expect(shortRole("PM / 产品负责人（C 端 AI）")).toBe("产品负责人");
    expect(shortRole("BOSS 直聘 ")).toBeNull();
    expect(shortRole("unknown")).toBeNull();
  });
});
