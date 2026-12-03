/**
 * BOSS Zhipin provenance constants and canonical channel normalization.
 *
 * Stored in `candidate_boss_provenance` (one row per candidate per workspace)
 * so every BOSS-sourced candidate carries their concrete BOSS channel/account,
 * first-contact direction (outbound greeting vs inbound vs exposure card),
 * greeting timestamp, BOSS job posting, and correlation keys — even when no
 * Harly `applications` row matched a job title at import time.
 *
 * Workspace-specific recruiter/machine aliases can be configured via the
 * optional `HARLY_BOSS_CHANNEL_PRESETS` JSON environment variable on the
 * server (an array of `BossChannelPreset` objects). When unset, channel slugs
 * and labels are derived cleanly from the incoming salutation, machine, or
 * explicit channel/label fields.
 */

export const BOSS_CONTACT_DIRECTIONS = [
  "outbound",
  "inbound",
  "exposure_card",
  "unknown",
] as const;

export type BossContactDirection = (typeof BOSS_CONTACT_DIRECTIONS)[number];

export const BOSS_INGEST_PATHS = [
  "email",
  "mac_auto",
  "mac_manual",
  "sf_mac",
  "base_sync",
  "people_cli",
  "unknown",
] as const;

export type BossIngestPath = (typeof BOSS_INGEST_PATHS)[number];

export const BOSS_CHANNEL_ANY_FILTER = "__boss_any__";
export const BOSS_CHANNEL_UNKNOWN = "boss_unknown";

export type BossChannelPreset = {
  channel: string;
  label: string;
  shortLabel?: string;
  salutations?: readonly string[];
  machines?: readonly string[];
  aliases?: readonly string[];
};

export const BOSS_CHANNEL_PRESETS: readonly BossChannelPreset[] = [] as const;

export type ResolvedBossChannel = {
  bossChannel: string;
  bossAccountLabel: string;
  recruiterSalutation: string | null;
  machine: string | null;
};

function clean(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseBossChannelPresets(
  raw: string | null | undefined,
): BossChannelPreset[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const presets: BossChannelPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const channel = clean(typeof rec.channel === "string" ? rec.channel : null);
      const label = clean(typeof rec.label === "string" ? rec.label : null);
      if (!channel || !label) continue;
      const shortLabel = clean(
        typeof rec.shortLabel === "string" ? rec.shortLabel : null,
      );
      presets.push({
        channel: channel.toLowerCase(),
        label,
        ...(shortLabel ? { shortLabel } : {}),
        salutations: cleanStringList(rec.salutations),
        machines: cleanStringList(rec.machines),
        aliases: cleanStringList(rec.aliases),
      });
    }
    return presets;
  } catch {
    return [];
  }
}

let cachedEnvRaw: string | undefined;
let cachedEnvPresets: readonly BossChannelPreset[] = [];

export function getConfiguredBossChannelPresets(): readonly BossChannelPreset[] {
  const raw =
    typeof process !== "undefined" && process.env
      ? process.env.HARLY_BOSS_CHANNEL_PRESETS
      : undefined;
  if (raw === cachedEnvRaw) return cachedEnvPresets;
  cachedEnvRaw = raw;
  cachedEnvPresets = parseBossChannelPresets(raw);
  return cachedEnvPresets;
}

function matchPreset(
  token: string | null,
  presets: readonly BossChannelPreset[],
): BossChannelPreset | null {
  if (!token || presets.length === 0) return null;
  const lower = token.toLowerCase();
  for (const preset of presets) {
    if (preset.channel === lower) return preset;
    if (preset.salutations?.some((s) => s.toLowerCase() === lower)) return preset;
    if (preset.machines?.some((m) => m.toLowerCase() === lower)) return preset;
    if (preset.aliases?.some((a) => a.toLowerCase() === lower)) return preset;
  }
  return null;
}

export function resolveBossChannel(
  input: {
    bossChannel?: string | null;
    bossAccountLabel?: string | null;
    recruiterSalutation?: string | null;
    machine?: string | null;
  },
  presets: readonly BossChannelPreset[] = getConfiguredBossChannelPresets(),
): ResolvedBossChannel {
  const rawChannel = clean(input.bossChannel);
  const rawLabel = clean(input.bossAccountLabel);
  const rawSalutation = clean(input.recruiterSalutation);
  const rawMachine = clean(input.machine);

  const preset =
    matchPreset(rawChannel, presets) ??
    matchPreset(rawSalutation, presets) ??
    matchPreset(rawMachine, presets) ??
    matchPreset(rawLabel, presets);

  if (preset) {
    return {
      bossChannel: preset.channel,
      bossAccountLabel:
        rawLabel && !/^boss$/i.test(rawLabel) ? rawLabel : preset.label,
      recruiterSalutation: rawSalutation ?? preset.salutations?.[0] ?? null,
      machine: rawMachine ?? preset.machines?.[0] ?? null,
    };
  }

  if (rawSalutation) {
    const slug = rawSalutation
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48);
    return {
      bossChannel: rawChannel ?? (slug ? `boss_${slug}` : BOSS_CHANNEL_UNKNOWN),
      bossAccountLabel:
        rawLabel ??
        (rawMachine
          ? `BOSS · ${rawSalutation} (${rawMachine})`
          : `BOSS · ${rawSalutation}`),
      recruiterSalutation: rawSalutation,
      machine: rawMachine,
    };
  }

  if (rawMachine) {
    const slug = rawMachine
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48);
    return {
      bossChannel: rawChannel ?? (slug ? `boss_${slug}` : BOSS_CHANNEL_UNKNOWN),
      bossAccountLabel: rawLabel ?? `BOSS · ${rawMachine}`,
      recruiterSalutation: null,
      machine: rawMachine,
    };
  }

  if (
    rawChannel &&
    rawChannel.toLowerCase() !== "boss" &&
    rawChannel !== BOSS_CHANNEL_UNKNOWN
  ) {
    return {
      bossChannel: rawChannel.toLowerCase(),
      bossAccountLabel: rawLabel ?? rawChannel,
      recruiterSalutation: null,
      machine: null,
    };
  }

  return {
    bossChannel: BOSS_CHANNEL_UNKNOWN,
    bossAccountLabel:
      rawLabel && !/^boss$/i.test(rawLabel) ? rawLabel : "BOSS · 未知账号",
    recruiterSalutation: null,
    machine: null,
  };
}

export function bossChannelDisplayLabel(
  channel: string,
  storedLabel?: string | null,
  presets: readonly BossChannelPreset[] = getConfiguredBossChannelPresets(),
): string {
  const cleanStored = clean(storedLabel);
  if (cleanStored && !/^boss$/i.test(cleanStored)) return cleanStored;
  const preset = matchPreset(channel, presets);
  if (preset) return preset.label;
  if (channel === BOSS_CHANNEL_UNKNOWN) return "BOSS · 未知账号";
  return channel;
}

export function bossChannelShortLabel(
  channel: string,
  storedLabel?: string | null,
  presets: readonly BossChannelPreset[] = getConfiguredBossChannelPresets(),
): string {
  const preset = matchPreset(channel, presets);
  if (preset) return preset.shortLabel ?? preset.label;
  const cleanStored = clean(storedLabel);
  if (cleanStored && !/^boss$/i.test(cleanStored)) {
    const withoutParen = cleanStored.replace(/\s*\([^)]*\)\s*$/, "").trim();
    return withoutParen || cleanStored;
  }
  if (channel === BOSS_CHANNEL_UNKNOWN) return "BOSS · 未知账号";
  return channel;
}
