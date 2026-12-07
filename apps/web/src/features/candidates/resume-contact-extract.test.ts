import { describe, expect, it } from "vitest";
import { extractResumeContactDetails } from "./resume-contact-extract";

describe("extractResumeContactDetails", () => {
  it("extracts Chinese mobile number and email from a resume header", () => {
    const text = `
朱梦婕
女 | 24岁 | 手机：138-1234-5678 | 邮箱：zhumengjie@qq.com
工作经历
2023.06-2026.06 某公司 素材剪辑
`;
    expect(extractResumeContactDetails(text)).toEqual({
      email: "zhumengjie@qq.com",
      phone: "138-1234-5678",
    });
  });

  it("ignores date ranges that look like digit sequences", () => {
    const text = `
李思琦
期望城市：深圳
2021.09-2025.06 某某大学
2024-06-01 实习
`;
    expect(extractResumeContactDetails(text)).toEqual({});
  });

  it("extracts +86 mobile and international numbers", () => {
    expect(
      extractResumeContactDetails("联系 +86 18611112222 / foo.bar@gmail.com"),
    ).toEqual({
      email: "foo.bar@gmail.com",
      phone: "+86 18611112222",
    });

    expect(
      extractResumeContactDetails("Phone: +1 (415) 555-0199\nEmail: hi@example.dev"),
    ).toEqual({
      email: "hi@example.dev",
      phone: "+1 (415) 555-0199",
    });
  });

  it("skips @boss.invalid placeholder emails", () => {
    expect(
      extractResumeContactDetails(
        "deadbeef@boss.invalid\nreal_person@163.com\n15900001111",
      ),
    ).toEqual({
      email: "real_person@163.com",
      phone: "15900001111",
    });
  });
});
