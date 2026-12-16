/**
 * Readable resume file names: `名字_职位_渠道_入库日期.ext`.
 *
 * The stored object key stays content-addressed (sha256); only the display /
 * download name (`candidate_files.file_name`) uses this format. Pure module so
 * the import paths, the provenance refresh and the one-off backfill all share
 * the exact same rules.
 */

export const UNKNOWN_CHANNEL = "来源不明";
const UNKNOWN_ROLE = "岗位不明";
const UNKNOWN_NAME = "姓名不明";

/** Concrete BOSS account slugs (see HARLY_BOSS_CHANNEL_PRESETS) → label. */
const BOSS_CHANNEL_LABELS: Record<string, string> = {
  boss_cissi: "Cissi BOSS",
  boss_george: "George BOSS",
  boss_jerry: "Jerry BOSS",
  boss_yohan: "Yohan BOSS",
};

/** Account words that may appear in a free-text source or application source. */
const ACCOUNT_WORDS: Array<[RegExp, string]> = [
  [/cissi|陈女士/i, "Cissi BOSS"],
  [/george|桂冠|桂先生/i, "George BOSS"],
  [/jerry|苏先生/i, "Jerry BOSS"],
  [/yohan|李元浩/i, "Yohan BOSS"],
];

const OTHER_SOURCES: Array<[RegExp, string]> = [
  [/猎头|head\s*hunt/i, "猎头"],
  [/linkedin|领英/i, "LinkedIn"],
  [/内推|referr/i, "内推"],
  [/官网|website|careers?\b|career page|portal|public[_ ]form/i, "官网"],
  [/邮件|e-?mail|mailbox/i, "邮件"],
];

export type PostingChannelRule = { match: string; channel: string };

export type ResumeNameFacts = {
  candidateName: string;
  jobTitle?: string | null;
  /** Workspace job titles, to map a BOSS posting name back to its People job. */
  workspaceJobTitles?: readonly string[] | null;
  bossPosition?: string | null;
  headline?: string | null;
  bossChannel?: string | null;
  sourceRecordId?: string | null;
  /** Source given by the importing tool (e.g. `people add --source`). */
  source?: string | null;
  applicationSource?: string | null;
  /** The name the file arrived with; used for the extension and posting rules. */
  originalFileName?: string | null;
  fileType?: string | null;
  receivedAt: Date;
};

export type ResumeChannel = { channel: string; basis: string; known: boolean };

const squash = (value: string) =>
  value.toLowerCase().replace(/[^0-9a-z\u4e00-\u9fff]+/g, "");

/** Optional `HARLY_RESUME_POSTING_CHANNELS`: BOSS posting → account. */
export function parsePostingChannelRules(
  raw: string | null | undefined,
): PostingChannelRule[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const { match, channel } = item as Record<string, unknown>;
      if (typeof match !== "string" || typeof channel !== "string") return [];
      const key = squash(match);
      const label = channel.trim();
      return key && label ? [{ match: key, channel: label }] : [];
    });
  } catch {
    return [];
  }
}

export function configuredPostingChannelRules(): PostingChannelRule[] {
  return parsePostingChannelRules(
    typeof process !== "undefined"
      ? process.env.HARLY_RESUME_POSTING_CHANNELS
      : undefined,
  );
}

function accountFromText(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const [pattern, label] of ACCOUNT_WORDS) {
    if (pattern.test(text)) return label;
  }
  return null;
}

function otherFromText(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const [pattern, label] of OTHER_SOURCES) {
    if (pattern.test(text)) return label;
  }
  return null;
}

/** Decide the channel from evidence only; never guess. */
export function resolveResumeChannel(
  facts: ResumeNameFacts,
  postingRules: readonly PostingChannelRule[] = configuredPostingChannelRules(),
): ResumeChannel {
  const slug = facts.bossChannel?.trim().toLowerCase();
  if (slug && BOSS_CHANNEL_LABELS[slug]) {
    return {
      channel: BOSS_CHANNEL_LABELS[slug],
      basis: "boss_provenance",
      known: true,
    };
  }
  if (facts.sourceRecordId?.startsWith("wechat-headhunter:")) {
    return { channel: "猎头", basis: "headhunter_record", known: true };
  }
  for (const [text, basis] of [
    [facts.source, "import_source"],
    [facts.applicationSource, "application_source"],
  ] as const) {
    if (text && /猎头|head\s*hunt/i.test(text)) {
      return { channel: "猎头", basis, known: true };
    }
    const account = accountFromText(text);
    if (account) return { channel: account, basis, known: true };
  }
  const name = facts.originalFileName ? squash(facts.originalFileName) : "";
  if (name) {
    const rule = postingRules.find((r) => name.includes(r.match));
    if (rule)
      return { channel: rule.channel, basis: "boss_posting_rule", known: true };
  }
  for (const [text, basis] of [
    [facts.source, "import_source"],
    [facts.applicationSource, "application_source"],
  ] as const) {
    const other = otherFromText(text);
    if (other) return { channel: other, basis, known: true };
  }
  return { channel: UNKNOWN_CHANNEL, basis: "none", known: false };
}

/** Strip characters that are illegal or confusing in a file name segment. */
function segment(value: string): string {
  return value
    .replace(/[\\/:*?"<>|\r\n\t]+/g, "-")
    .replace(/_+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.-]+|[\s.-]+$/g, "");
}

/** `AI 短剧编剧（海外短剧）` → `AI 短剧编剧`; `游戏 Agent 全栈工程师 / Founding …` → first part. */
export function shortRole(value: string | null | undefined): string | null {
  if (!value) return null;
  let role = value
    .replace(/^\s*boss\s*直聘\s*[·•:\-—]\s*/i, "")
    .replace(/（[^）]*）|\([^)]*\)|【[^】]*】/g, " ")
    .replace(/[（(【].*$/, " ");
  // Bilingual titles `中文 / English`: keep the Chinese part; else keep all.
  const parts = role.split(/\s+\/\s+/);
  role = parts.find((part) => /[\u4e00-\u9fff]/.test(part)) ?? role;
  role = segment(role.split(/\s+[—–-]\s+/)[0]!);
  return role && !/^(unknown|boss\s*直聘)$/i.test(role) ? role : null;
}

/** BOSS attachment names start with the posting: `[hash_]{职位}_{城市}_{薪资}K{姓名}_…`. */
export function postingTitleFromFileName(
  fileName: string | null | undefined,
  workspaceJobTitles: readonly string[] = [],
): string | null {
  const match =
    fileName?.match(
      /^(?:[0-9a-f]{16}_)?【?(.+?)_[^_\s【】]+[_\s]\d+(?:-\d+)?(?:K|元)/,
    ) ??
    // `2026-11-12-2300 姓名 职位.pdf` (early BOSS mailbox exports).
    fileName?.match(/^\d{4}-\d{2}-\d{2}-\d{4}\s+\S+\s+(.+)\.[A-Za-z0-9]{1,8}$/);
  if (!match) return null;
  return postingRole(match[1]!.replace(/_/g, " "), workspaceJobTitles);
}

/** A BOSS posting name (punctuation often dropped) → the People job it names. */
export function postingRole(
  posting: string | null | undefined,
  workspaceJobTitles: readonly string[] = [],
): string | null {
  if (!posting) return null;
  const key = squash(posting.replace(/^\s*boss\s*直聘\s*[·•:\-—]\s*/i, ""));
  const job = workspaceJobTitles.find(
    (title) =>
      !title.startsWith("【作废】") &&
      [title, ...title.split(/\s+\/\s+/)].some((part) => {
        const jobKey = squash(part);
        // BOSS may prefix the posting (e.g. `AI`), so allow a long-enough suffix.
        return jobKey === key || (jobKey.length >= 6 && key.endsWith(jobKey));
      }),
  );
  return shortRole(job ?? posting);
}

function beijingDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const EXTENSION_BY_TYPE: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
};

function extensionOf(facts: ResumeNameFacts): string {
  const match = facts.originalFileName?.match(/\.([A-Za-z0-9]{1,8})$/);
  if (match) return match[1]!.toLowerCase();
  return (facts.fileType && EXTENSION_BY_TYPE[facts.fileType]) || "pdf";
}

export function readableResumeFileName(
  facts: ResumeNameFacts,
  postingRules?: readonly PostingChannelRule[],
): { fileName: string } & ResumeChannel {
  const resolved = resolveResumeChannel(facts, postingRules);
  const name = segment(facts.candidateName ?? "") || UNKNOWN_NAME;
  let role =
    shortRole(facts.jobTitle) ??
    postingRole(facts.bossPosition, facts.workspaceJobTitles ?? []) ??
    postingTitleFromFileName(
      facts.originalFileName,
      facts.workspaceJobTitles ?? [],
    ) ??
    shortRole(facts.headline) ??
    UNKNOWN_ROLE;
  const tail = `_${resolved.channel}_${beijingDate(facts.receivedAt)}.${extensionOf(facts)}`;
  const max = 200;
  if ([...name, ..."_", ...role, ...tail].length > max) {
    const room = Math.max(4, max - [...name].length - 1 - [...tail].length);
    role = [...role].slice(0, room).join("").trim();
  }
  return { fileName: `${name}_${role}${tail}`, ...resolved };
}

/** True for names this module wrote with an unknown channel (safe to refresh). */
export function isUnknownChannelReadableName(fileName: string): boolean {
  return new RegExp(
    `_${UNKNOWN_CHANNEL}_\\d{4}-\\d{2}-\\d{2}\\.[A-Za-z0-9]{1,8}$`,
  ).test(fileName);
}
