import {
  REJECT_CHIP_MAX,
  REJECT_CHIP_MIN,
  type RejectReasonChip,
  type RejectSuggestionBundle,
  type RejectSuggestionItem,
} from "./types";

export const ROLE_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  {
    label: "研发",
    pattern:
      /Agent\s*工程师|Agent Engineer|全栈|算法|Engineer|服务端|后端|自动化工程师|研发|开发|前端|ML/i,
  },
  { label: "剪辑", pattern: /剪辑|素材|Clipping|视频生成|抽卡|后期/i },
  {
    label: "投放",
    pattern: /投放|媒介|Paid User Acquisition|广告优化|买量|商业化策略/i,
  },
  { label: "短剧编导", pattern: /编导|导演|分镜|script.*director/i },
  { label: "制片", pattern: /制片|统筹|监制|producer/i },
  {
    label: "游戏策划",
    pattern: /策划|游戏设计|Game Design|独立游戏|玩法|Interactive Game|关卡|数值/i,
  },
  {
    label: "编剧",
    pattern:
      /编剧|编审|小说|剧本|网文|Narrative|Story Creator|叙事内容|Interactive Story|Storytelling|writer|story/i,
  },
];

export function classifyRoleCategory(jobTitle: string | null | undefined): string {
  const title = (jobTitle ?? "").trim();
  if (!title) return "其他";
  for (const entry of ROLE_PATTERNS) {
    if (entry.pattern.test(title)) return entry.label;
  }
  return "其他";
}

export type RoleBankEntry = {
  label: string;
  rationale: string;
};

const ROLE_FALLBACK_BANK: Record<string, RoleBankEntry[]> = {
  投放: [
    {
      label: "缺海外Meta/TikTok买量实操",
      rationale: "过往以国内渠道为主，缺少海外主流买量平台实操经验",
    },
    {
      label: "缺短剧或泛娱乐买量经验",
      rationale: "历史投放品类与短剧/轻互动内容赛道差异较大",
    },
    {
      label: "缺少放量与ROI实盘数据",
      rationale: "简历未体现日消耗体量、ROAS 或 CPA 实盘成果",
    },
    {
      label: "偏乙方代理/缺自投闭环",
      rationale: "偏执行优化或代理代投，缺少独立测素材调优闭环",
    },
    {
      label: "投放体量与年限偏浅",
      rationale: "实际操盘预算与资深程度低于当前岗位要求",
    },
    {
      label: "薪资预期或到岗地点不匹配",
      rationale: "期望薪酬或线下协作条件与岗位预算/要求不符",
    },
  ],
  编剧: [
    {
      label: "纯文学/小说向，缺短剧节奏",
      rationale: "偏纯文字/网文连载写作，缺乏短剧前3秒钩子与强情绪反转体感",
    },
    {
      label: "缺已上线爆款或有效剧本作品",
      rationale: "缺少已上线短剧数据背书或完整分集代表作",
    },
    {
      label: "偏传统长剧/学院派，节奏慢",
      rationale: "传统影视长剧思维偏重，与高频微短剧爽点节奏不匹配",
    },
    {
      label: "缺AI工具协同创作经验",
      rationale: "未体现 AI 大纲拆解、快速改稿或工业化量产能力",
    },
    {
      label: "编剧资历偏浅/偏跟组辅助",
      rationale: "多为责编或辅助润色，独立操盘全本成片经验不足",
    },
    {
      label: "薪资预期或到岗地点不匹配",
      rationale: "期望薪酬或线下坐班条件与岗位要求不匹配",
    },
  ],
  短剧编导: [
    {
      label: "缺已上线高完播短剧成片",
      rationale: "缺少经过上线数据验证的短剧导演或编导代表作",
    },
    {
      label: "缺AI生图视频工作流经验",
      rationale: "未体现 AI 分镜、生成工具与短剧制作的融合实操",
    },
    {
      label: "视听节奏与爽点把控偏弱",
      rationale: "样片钩子密度与情绪推进力未达团队标准",
    },
    {
      label: "偏传统影视TVC，网感偏弱",
      rationale: "偏传统商业拍摄，与出海竖屏短剧体感差距明显",
    },
    {
      label: "经历较浅/缺独立导片经验",
      rationale: "多为执行导演或现场助理，独立全流程控场不足",
    },
    {
      label: "薪资预期或到岗地点不匹配",
      rationale: "薪酬或线下驻组协作条件与岗位不匹配",
    },
  ],
  游戏策划: [
    {
      label: "PC/主机重度游戏暂时不看",
      rationale: "团队聚焦海外轻度/互动内容方向，暂不考虑重度端游主机背景",
    },
    {
      label: "未上线游戏无玩家数据",
      rationale: "缺少实际上线产品与留存/付费等线上数据验证",
    },
    {
      label: "偏传统重度数值，轻互动体感弱",
      rationale: "设计侧偏传统数值养成，缺少轻玩法或剧情互动抓手",
    },
    {
      label: "非游戏/方向偏了",
      rationale: "核心项目方向与岗位需要的游戏设计经验偏差较大",
    },
    {
      label: "经历较浅/偏外包或配置向",
      rationale: "偏表层配置或外包执行，独立系统设计深度不足",
    },
    {
      label: "薪资预期或地点不合适",
      rationale: "期望薪酬或线下协作条件超出岗位范围",
    },
  ],
  研发: [
    {
      label: "工程技术栈与核心需求不匹配",
      rationale: "主力语言、框架或工程方向与当前岗位需求偏差大",
    },
    {
      label: "缺AI产品化/全栈独立交付",
      rationale: "缺少从 0 到 1 交付 AI 应用或全栈产品的实证",
    },
    {
      label: "偏外包CRUD，架构深度不足",
      rationale: "以传统外包/常规业务为主，性能调优或架构设计体现不足",
    },
    {
      label: "缺C端高并发或快速迭代经验",
      rationale: "缺少面向海外 C 端产品敏捷迭代和稳定性保障经历",
    },
    {
      label: "工程资历未达岗位要求",
      rationale: "年限或复杂系统攻坚经验尚不足以匹配当前职级",
    },
    {
      label: "薪资预期或地点不合适",
      rationale: "薪酬预期或线下协作意愿与岗位条件不符",
    },
  ],
  剪辑: [
    {
      label: "缺短剧或高转化信息流网感",
      rationale: "作品节奏偏平，缺乏短剧前3秒钩子与买量转化体感",
    },
    {
      label: "缺AI生图视频工作流实操",
      rationale: "未体现 AI 视频生成/二创工具链的高效生产能力",
    },
    {
      label: "偏传统宣传片，节奏偏慢",
      rationale: "传统片源剪辑经验偏多，节奏与用户抓手不匹配",
    },
    {
      label: "代表作薄弱/缺数据反馈",
      rationale: "缺乏有播放量、点击率或跑量战绩支撑的成片",
    },
    {
      label: "经验较浅/仅偏执行套版",
      rationale: "独立二创策划与成片把控能力偏弱",
    },
    {
      label: "薪资预期或地点不合适",
      rationale: "薪酬或线下坐班要求不符合岗位条件",
    },
  ],
  制片: [
    {
      label: "缺短剧或AI内容流水线统筹",
      rationale: "缺少高频短剧或 AI 内容工业化制片调度经验",
    },
    {
      label: "偏传统线下重剧组，节奏慢",
      rationale: "重工业影视制片思维为主，难以匹配敏捷内容团队节奏",
    },
    {
      label: "缺海外本地化/外部制作资源",
      rationale: "缺少海外制片供应商管理与跨地域协同资源",
    },
    {
      label: "成本预算与排期战绩不明确",
      rationale: "简历未体现实操成本控制与交付效率量化结果",
    },
    {
      label: "资历偏浅/偏现场执行统筹",
      rationale: "多为跟组制片助理，全周期制片操盘能力不足",
    },
    {
      label: "薪资预期或地点不合适",
      rationale: "期望薪资或线下协作方式与岗位不匹配",
    },
  ],
  其他: [
    {
      label: "行业背景与核心业务偏差大",
      rationale: "过往行业赛道与短剧/游戏/AI 内容业务关联度低",
    },
    {
      label: "缺少可量化的核心业务产出",
      rationale: "简历未展现清晰业务指标或代表性交付成果",
    },
    {
      label: "岗位硬性要求或年限不达标",
      rationale: "核心经验年限或关键技能栈未满足岗位门槛",
    },
    {
      label: "过往职责偏辅助/独立性弱",
      rationale: "缺乏独立主导项目并拿到结果的证据",
    },
    {
      label: "经历较浅/频繁跳槽稳定性弱",
      rationale: "单段履历较短且缺少持续深入的成果积累",
    },
    {
      label: "薪资预期或地点不合适",
      rationale: "期望薪资或线下办公条件超出岗位匹配范围",
    },
  ],
};

const IGNORED_HISTORY_LABELS = new Set([
  "no",
  "yes",
  "pass",
  "ok",
  "reject",
  "rejected",
  "不通过",
  "淘汰",
  "否决",
  "拒绝",
  "待定",
]);

export function normalizeRejectReasonLabel(raw: string | null | undefined): string {
  if (!raw) return "";
  let cleaned = raw
    .replace(/\r\n?/g, " ")
    .replace(/^(?:AI\s*初筛[：:]\s*|原因[：:]\s*|理由[：:]\s*)/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[。；;，,！!]+$/g, "")
    .trim();

  if (!cleaned) return "";
  if (IGNORED_HISTORY_LABELS.has(cleaned.toLowerCase())) return "";
  if (cleaned.length < 2) return "";
  if (cleaned.length > 26) {
    cleaned = `${cleaned.slice(0, 25).trim()}…`;
  }
  return cleaned;
}

export function reasonDedupKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[\s/／,，。.;；:：!！?？"'`~·()（）【】[\]…-]+/g, "");
}

export type RoleRejectHistoryEntry = {
  label: string;
  count: number;
  latestAt: string;
  score: number;
};

export type HumanRejectEventInput = {
  reason: string | null;
  jobTitle: string | null;
  occurredAt: string | Date;
};

export function clusterRoleRejectHistory(
  events: HumanRejectEventInput[],
  nowMs: number = Date.now(),
): Record<string, RoleRejectHistoryEntry[]> {
  const buckets = new Map<
    string,
    Map<string, { label: string; count: number; latestMs: number; score: number }>
  >();

  for (const event of events) {
    const label = normalizeRejectReasonLabel(event.reason);
    if (!label) continue;

    const roleCategory = classifyRoleCategory(event.jobTitle);
    const dedup = reasonDedupKey(label);
    if (!dedup) continue;

    const occurredMs =
      event.occurredAt instanceof Date
        ? event.occurredAt.getTime()
        : Date.parse(event.occurredAt);
    const ts = Number.isFinite(occurredMs) ? occurredMs : 0;
    const ageDays = Math.max(0, (nowMs - ts) / 86_400_000);
    // Recency bonus ensures newly typed phrases (e.g. today's "纯 writer 不要")
    // immediately surface alongside frequent historical rejection clusters.
    const recencyWeight = 1 + 2.5 / (1 + ageDays);

    let roleMap = buckets.get(roleCategory);
    if (!roleMap) {
      roleMap = new Map();
      buckets.set(roleCategory, roleMap);
    }
    const current = roleMap.get(dedup);
    if (!current) {
      roleMap.set(dedup, { label, count: 1, latestMs: ts, score: recencyWeight });
    } else {
      current.count += 1;
      current.score += recencyWeight;
      if (ts > current.latestMs) {
        current.latestMs = ts;
        current.label = label;
      }
    }
  }

  const out: Record<string, RoleRejectHistoryEntry[]> = {};
  for (const [roleCategory, entries] of buckets.entries()) {
    out[roleCategory] = Array.from(entries.values())
      .sort((a, b) => b.score - a.score || b.latestMs - a.latestMs)
      .map((entry) => ({
        label: entry.label,
        count: entry.count,
        latestAt: entry.latestMs ? new Date(entry.latestMs).toISOString() : "",
        score: Number(entry.score.toFixed(3)),
      }));
  }
  return out;
}

export type CandidateRejectGapInput = {
  roleCategory: string;
  jobTitle?: string | null;
  jobLocation?: string | null;
  workplaceType?: string | null;
  candidateLocation?: string | null;
  headline?: string | null;
  summary?: string | null;
  aiVerdict?: string | null;
  aiReason?: string | null;
  aiCriteria?: Array<{ label: string; result: string; quote?: string }> | null;
};

type RoleSignalMatcher = {
  roles: string[] | "*";
  pattern: RegExp;
  label: string;
  rationale: string;
};

const ROLE_SIGNAL_MATCHERS: RoleSignalMatcher[] = [
  {
    roles: ["投放"],
    pattern: /无海外|仅国内|国内渠道为主|缺乏.*海外|海外.{0,6}(?:较少|不足|缺失|经验浅)/i,
    label: "仅国内买量/缺海外实操",
    rationale: "筛选信号显示候选人偏国内流量投放，海外 Meta/TikTok 实盘不足",
  },
  {
    roles: ["投放"],
    pattern: /无短剧|非短剧|未接触短剧|缺.*泛娱乐|缺.*游戏.*投放/i,
    label: "无短剧/泛娱乐买量背景",
    rationale: "投放品类与当前出海短剧或游戏业务赛道匹配度不高",
  },
  {
    roles: ["投放"],
    pattern: /缺.*数据|无.*(?:roi|roas|cpa|消耗)|数据支撑不足/i,
    label: "缺少ROI与消耗实盘数据",
    rationale: "简历及初筛均未见到量级消耗或 ROAS 实绩佐证",
  },
  {
    roles: ["投放"],
    pattern: /乙方|代理|代投|执行为主|素材执行/i,
    label: "偏乙方代理/缺自投闭环",
    rationale: "偏代投执行岗位，缺少甲方从 0 到 1 买量统筹能力",
  },
  {
    roles: ["编剧", "短剧编导"],
    pattern: /writer|纯文字|小说|网文|缺.*视听|缺.*分镜|缺.*短剧|没写过短剧/i,
    label: "纯文字/网文向，缺短剧节奏",
    rationale: "偏网文或纯文本写作背景，短剧强冲突与视听节奏把握存疑",
  },
  {
    roles: ["编剧", "短剧编导"],
    pattern: /长剧|电影|话剧|学院派|传统影视/i,
    label: "偏传统长剧，微短剧体感弱",
    rationale: "传统影视/长剧创作背景为主，需验证微短剧高频反转节奏",
  },
  {
    roles: ["编剧", "短剧编导", "剪辑"],
    pattern: /无.*ai|缺.*ai|未提.*ai|未见.*aigc/i,
    label: "缺AI工具协同制作经验",
    rationale: "未体现 AI 辅助创作/生成工作流提效实操",
  },
  {
    roles: ["编剧", "短剧编导", "剪辑"],
    pattern: /无代表作|未上线|缺.*成片|缺.*作品|点击.*一般/i,
    label: "缺已上线爆款或代表作品",
    rationale: "缺少已上线短剧/视频代表作或可核验效果数据",
  },
  {
    roles: ["游戏策划"],
    pattern: /pc|主机|端游|3a|重度/i,
    label: "PC/主机重度游戏暂时不看",
    rationale: "经历偏向 PC/主机重度项目，与当前轻交互/海外休闲内容方向不符",
  },
  {
    roles: ["游戏策划"],
    pattern: /未上线|在研|无玩家数据|无上线数据/i,
    label: "未上线游戏无玩家数据",
    rationale: "核心项目尚未上线或缺少真实玩家留存/变现数据",
  },
  {
    roles: ["游戏策划"],
    pattern: /重度数值|mmo|slg|卡牌数值|传统商业化/i,
    label: "偏传统重度数值，轻互动弱",
    rationale: "偏传统重度数值框架，缺少休闲轻交互与内容向玩法经验",
  },
  {
    roles: ["研发"],
    pattern: /外包|驻场|crud|业务拼装|架构.*不足/i,
    label: "偏业务外包，架构深度不足",
    rationale: "过往工程经历偏外包或常规业务维护，系统深度略弱",
  },
  {
    roles: ["研发"],
    pattern: /缺.*ai|无.*agent|无.*llm|大模型.*不足/i,
    label: "缺LLM/AI产品落地实操",
    rationale: "AI 应用开发或 Agent 工程化落地经验相对薄弱",
  },
  {
    roles: "*",
    pattern: /薪资|薪酬|期望.*偏高|超预算/i,
    label: "薪资预期超预算",
    rationale: "预期薪酬超出当前岗位预算区间",
  },
  {
    roles: "*",
    pattern: /经历较浅|年限不足|经验偏浅|应届|初级/i,
    label: "资历或实操年限偏浅",
    rationale: "核心业务实操年限未达到当前岗位期望深度",
  },
];

function extractCriterionGapLabel(label: string): string {
  const cleaned = normalizeRejectReasonLabel(label);
  if (!cleaned) return "";
  if (/^(缺|无|未|少|偏|非)/.test(cleaned)) {
    return cleaned;
  }
  const prefixed = `缺${cleaned}`;
  return prefixed.length <= 24 ? prefixed : normalizeRejectReasonLabel(`${cleaned}不足`);
}

function normalizeCity(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/[省市区县]/g, "")
    .trim()
    .split(/[\s,，/·-]+/)[0]
    ?.trim() ?? "";
}

export function extractCandidateGapChips(
  candidate: CandidateRejectGapInput,
): RejectReasonChip[] {
  const found: RejectReasonChip[] = [];
  const seen = new Set<string>();
  const pushChip = (chip: RejectReasonChip) => {
    const label = normalizeRejectReasonLabel(chip.label);
    const key = reasonDedupKey(label);
    if (!label || !key || seen.has(key)) return;
    seen.add(key);
    found.push({ ...chip, label });
  };

  // 1. Direct AI first-pass screening criteria flagged `no` or `part`
  const criteria = candidate.aiCriteria ?? [];
  const failedCriteria = [
    ...criteria.filter((c) => c.result === "no"),
    ...criteria.filter((c) => c.result === "part"),
  ];
  for (const item of failedCriteria.slice(0, 2)) {
    const gapLabel = extractCriterionGapLabel(item.label);
    if (gapLabel) {
      const detail = item.quote ? `：${item.quote.slice(0, 60)}` : "";
      pushChip({
        label: gapLabel,
        rationale: `AI初筛未满足「${item.label}」${detail}`,
        origin: "screening_gap",
      });
    }
  }

  // 2. Explicit onsite location mismatch check (high-priority practical constraint)
  const candCity = normalizeCity(candidate.candidateLocation);
  const jobCity = normalizeCity(candidate.jobLocation);
  if (
    candCity &&
    jobCity &&
    candidate.workplaceType === "onsite" &&
    !candCity.includes(jobCity) &&
    !jobCity.includes(candCity)
  ) {
    pushChip({
      label: `现居${candCity}，线下到岗不便`,
      rationale: `岗位要求 ${jobCity} 线下办公，候选人信息显示现居 ${candCity}`,
      origin: "screening_gap",
    });
  }

  // 3. Role-aware regex signals over AI reason + resume profile summary
  const combinedText = [
    candidate.aiReason ?? "",
    candidate.headline ?? "",
    candidate.summary ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  for (const matcher of ROLE_SIGNAL_MATCHERS) {
    if (found.length >= 4) break;
    if (
      matcher.roles !== "*" &&
      !matcher.roles.includes(candidate.roleCategory)
    ) {
      continue;
    }
    if (matcher.pattern.test(combinedText)) {
      pushChip({
        label: matcher.label,
        rationale: matcher.rationale,
        origin: "screening_gap",
      });
    }
  }

  return found.slice(0, 4);
}

export function getRoleFallbackBank(roleCategory: string): RoleBankEntry[] {
  return ROLE_FALLBACK_BANK[roleCategory] ?? ROLE_FALLBACK_BANK["其他"]!;
}

export function buildFallbackRejectSuggestions(
  candidate: CandidateRejectGapInput,
  roleHistory: Record<string, RoleRejectHistoryEntry[]>,
): RejectSuggestionBundle {
  const chips: RejectReasonChip[] = [];
  const seen = new Set<string>();

  const tryPush = (chip: RejectReasonChip) => {
    if (chips.length >= 5) return;
    const label = normalizeRejectReasonLabel(chip.label);
    const key = reasonDedupKey(label);
    if (!label || !key || seen.has(key)) return;
    seen.add(key);
    chips.push({ ...chip, label });
  };

  // Priority 1: Candidate-specific screening/profile gap signals
  for (const gap of extractCandidateGapChips(candidate)) {
    tryPush(gap);
  }

  // Priority 2: Same-role recent/clustered human rejection reasons
  const roleEntries = roleHistory[candidate.roleCategory] ?? [];
  for (const entry of roleEntries.slice(0, 3)) {
    tryPush({
      label: entry.label,
      rationale: `历史同岗位（${candidate.roleCategory}）否决高频口径（累计 ${entry.count} 次）`,
      origin: "history",
    });
  }

  // Priority 3: Role-specific curated bank (guaranteed 4-6 options, never blank, never cross-role)
  for (const bankItem of getRoleFallbackBank(candidate.roleCategory)) {
    if (chips.length >= 5) break;
    tryPush({
      label: bankItem.label,
      rationale: bankItem.rationale,
      origin: "role_default",
    });
  }

  // Final safety pad up to REJECT_CHIP_MIN if anything unexpected occurred
  if (chips.length < REJECT_CHIP_MIN) {
    for (const bankItem of ROLE_FALLBACK_BANK["其他"]!) {
      if (chips.length >= REJECT_CHIP_MIN) break;
      tryPush({
        label: bankItem.label,
        rationale: bankItem.rationale,
        origin: "role_default",
      });
    }
  }

  return {
    roleCategory: candidate.roleCategory,
    source: "role_fallback",
    model: null,
    generatedAt: null,
    chips: chips.slice(0, REJECT_CHIP_MAX),
  };
}

export type CachedRejectSuggestionRecord = {
  reasons: Array<{ label: string; rationale?: string; category?: string }>;
  model: string | null;
  generatedAt: Date | string;
  expiresAt?: Date | string;
};

export type LiveRoleRejectItem = {
  reason: string;
  occurredAt?: string | Date | null;
};

export function mergeRejectSuggestionsWithLiveHistory(input: {
  cached: CachedRejectSuggestionRecord | null | undefined;
  candidate: CandidateRejectGapInput;
  roleHistory: Record<string, RoleRejectHistoryEntry[]>;
  liveRoleRejects?: LiveRoleRejectItem[];
  now?: Date;
}): RejectSuggestionBundle {
  const nowMs = (input.now ?? new Date()).getTime();
  const fallback = buildFallbackRejectSuggestions(
    input.candidate,
    input.roleHistory,
  );

  const cached = input.cached;
  if (!cached || !Array.isArray(cached.reasons) || cached.reasons.length === 0) {
    // Still incorporate any brand-new in-session rejections at the top
    return blendLiveRejectsIntoBundle(fallback, input.liveRoleRejects ?? [], false);
  }

  const expiresMs =
    cached.expiresAt instanceof Date
      ? cached.expiresAt.getTime()
      : cached.expiresAt
        ? Date.parse(cached.expiresAt)
        : Number.POSITIVE_INFINITY;
  if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
    return blendLiveRejectsIntoBundle(fallback, input.liveRoleRejects ?? [], false);
  }

  const generatedMs =
    cached.generatedAt instanceof Date
      ? cached.generatedAt.getTime()
      : Date.parse(cached.generatedAt);
  const generatedIso =
    Number.isFinite(generatedMs) && generatedMs > 0
      ? new Date(generatedMs).toISOString()
      : null;

  const chips: RejectReasonChip[] = [];
  const seen = new Set<string>();
  const addUnique = (chip: RejectReasonChip) => {
    if (chips.length >= REJECT_CHIP_MAX) return;
    const label = normalizeRejectReasonLabel(chip.label);
    const key = reasonDedupKey(label);
    if (!label || !key || seen.has(key)) return;
    seen.add(key);
    chips.push({ ...chip, label });
  };

  for (const item of cached.reasons) {
    addUnique({
      label: item.label,
      rationale: (item.rationale ?? "").trim() || "AI 结合简历与岗位口径生成",
      origin: "ai",
    });
  }

  // Ensure minimum 4 chips even if a truncated cache entry was saved
  for (const fbChip of fallback.chips) {
    if (chips.length >= REJECT_CHIP_MIN) break;
    addUnique(fbChip);
  }

  // Only prepend human rejections that arrived AFTER this AI suggestion was generated
  const newerLiveRejects = (input.liveRoleRejects ?? []).filter((item) => {
    if (!item.occurredAt) return true;
    const ts =
      item.occurredAt instanceof Date
        ? item.occurredAt.getTime()
        : Date.parse(item.occurredAt);
    if (!Number.isFinite(ts) || !Number.isFinite(generatedMs)) return false;
    return ts > generatedMs;
  });

  const baseBundle: RejectSuggestionBundle = {
    roleCategory: input.candidate.roleCategory,
    source: "ai_cache",
    model: cached.model ?? null,
    generatedAt: generatedIso,
    chips: chips.slice(0, REJECT_CHIP_MAX),
  };

  return blendLiveRejectsIntoBundle(baseBundle, newerLiveRejects, true);
}

function blendLiveRejectsIntoBundle(
  bundle: RejectSuggestionBundle,
  liveRejects: LiveRoleRejectItem[],
  hasAiCache: boolean,
): RejectSuggestionBundle {
  if (liveRejects.length === 0) return bundle;

  const added: RejectReasonChip[] = [];
  const existingKeys = new Set(bundle.chips.map((c) => reasonDedupKey(c.label)));
  const addedKeys = new Set<string>();

  for (const item of liveRejects) {
    if (added.length >= 2) break;
    const label = normalizeRejectReasonLabel(item.reason);
    const key = reasonDedupKey(label);
    if (!label || !key || existingKeys.has(key) || addedKeys.has(key)) continue;
    addedKeys.add(key);
    added.push({
      label,
      rationale: `本轮同岗位（${bundle.roleCategory}）最新否决沉淀，自动同步`,
      origin: "history",
    });
  }

  if (added.length === 0) return bundle;

  const targetLen = Math.min(
    REJECT_CHIP_MAX,
    Math.max(REJECT_CHIP_MIN, bundle.chips.length),
  );
  const merged = [...added, ...bundle.chips].slice(0, targetLen);

  return {
    ...bundle,
    source: hasAiCache ? "ai_cache_plus_live" : bundle.source,
    chips: merged,
  };
}

export function prependSessionRejectsToBundle(
  bundle: RejectSuggestionBundle,
  sessionRejects: LiveRoleRejectItem[],
): RejectSuggestionBundle {
  return blendLiveRejectsIntoBundle(
    bundle,
    sessionRejects,
    bundle.source === "ai_cache" || bundle.source === "ai_cache_plus_live",
  );
}

export function sanitizeUpsertReasons(
  reasons: UpsertReasonInput[],
): RejectSuggestionItem[] {
  const out: RejectSuggestionItem[] = [];
  const seen = new Set<string>();
  for (const item of reasons) {
    const label = normalizeRejectReasonLabel(item.label);
    const key = reasonDedupKey(label);
    if (!label || !key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      label,
      rationale: (item.rationale ?? "").trim() || "AI 结合简历与岗位口径生成",
      origin: "ai",
    });
    if (out.length >= REJECT_CHIP_MAX) break;
  }
  return out;
}

type UpsertReasonInput = {
  label: string;
  rationale?: string;
  category?: string;
};
