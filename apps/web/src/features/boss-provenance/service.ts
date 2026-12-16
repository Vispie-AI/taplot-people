import "server-only";

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  applications,
  bossResumeImports,
  candidateBossProvenance,
  candidateFiles,
  candidates,
  db,
  type CandidateBossProvenance,
} from "@harly/db";
import {
  BOSS_CHANNEL_UNKNOWN,
  resolveBossChannel,
  type BossContactDirection,
  type BossIngestPath,
} from "@harly/db/boss-provenance";

import { logAuditEvent } from "@/lib/audit-log";
import { refreshUnknownResumeFileNames } from "@/features/candidates/readable-file-name-service";
import type {
  BossProvenancePayload,
  BossProvenanceUpsertItem,
} from "./input";

export type SerializedBossProvenance = {
  id: string;
  candidateId: string;
  bossChannel: string;
  bossAccountLabel: string;
  recruiterSalutation: string | null;
  machine: string | null;
  ingestPath: BossIngestPath | null;
  contactDirection: BossContactDirection;
  greetedAt: string | null;
  greetEventKey: string | null;
  bossPosition: string | null;
  bossCandidateId: string | null;
  bossCandidateUrl: string | null;
  resumeReceivedAt: string | null;
  sourceRecordId: string | null;
  sourceEmailMessageId: string | null;
  rawMetadata: Record<string, unknown>;
  updatedAt: string;
};

type DbLike = Pick<typeof db, "select" | "insert" | "update">;

const DIRECTION_RANK: Record<BossContactDirection, number> = {
  unknown: 0,
  exposure_card: 1,
  inbound: 2,
  outbound: 3,
};

function parseDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function earliestDate(a: Date | null, b: Date | null): Date | null {
  if (a && b) return a.getTime() <= b.getTime() ? a : b;
  return a ?? b ?? null;
}

function pickString(incoming: string | null | undefined, existing: string | null | undefined): string | null {
  const cleanIncoming = typeof incoming === "string" ? incoming.trim() : "";
  if (cleanIncoming) return cleanIncoming;
  const cleanExisting = typeof existing === "string" ? existing.trim() : "";
  return cleanExisting || null;
}

function isGenericBossSource(value: string | null | undefined): boolean {
  if (!value) return true;
  const normalized = value.trim().toLowerCase();
  return normalized === "" || normalized === "boss" || normalized === "boss直聘";
}

export function serializeBossProvenance(
  row: CandidateBossProvenance,
): SerializedBossProvenance {
  return {
    id: row.id,
    candidateId: row.candidateId,
    bossChannel: row.bossChannel,
    bossAccountLabel: row.bossAccountLabel,
    recruiterSalutation: row.recruiterSalutation ?? null,
    machine: row.machine ?? null,
    ingestPath: (row.ingestPath as BossIngestPath | null) ?? null,
    contactDirection: (row.contactDirection as BossContactDirection) ?? "unknown",
    greetedAt: row.greetedAt ? row.greetedAt.toISOString() : null,
    greetEventKey: row.greetEventKey ?? null,
    bossPosition: row.bossPosition ?? null,
    bossCandidateId: row.bossCandidateId ?? null,
    bossCandidateUrl: row.bossCandidateUrl ?? null,
    resumeReceivedAt: row.resumeReceivedAt ? row.resumeReceivedAt.toISOString() : null,
    sourceRecordId: row.sourceRecordId ?? null,
    sourceEmailMessageId: row.sourceEmailMessageId ?? null,
    rawMetadata:
      row.rawMetadata && typeof row.rawMetadata === "object"
        ? (row.rawMetadata as Record<string, unknown>)
        : {},
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Merge incoming BOSS provenance into `candidate_boss_provenance` for a
 * candidate without wiping previously discovered richer fields (e.g., an
 * unknown channel never overwrites a known recruiter channel; earlier greeting
 * timestamps are preserved). Also upgrades generic `boss` / `BOSS` application
 * source strings to the concrete BOSS account label.
 */
export async function upsertCandidateBossProvenance(
  tx: DbLike,
  workspaceId: string,
  candidateId: string,
  input: BossProvenancePayload,
): Promise<SerializedBossProvenance> {
  const [existing] = await tx
    .select()
    .from(candidateBossProvenance)
    .where(
      and(
        eq(candidateBossProvenance.workspaceId, workspaceId),
        eq(candidateBossProvenance.candidateId, candidateId),
      ),
    )
    .limit(1);

  const incomingChannel = resolveBossChannel({
    bossChannel: input.bossChannel,
    bossAccountLabel: input.bossAccountLabel,
    recruiterSalutation: input.recruiterSalutation,
    machine: input.machine,
  });

  const keepExistingChannel =
    Boolean(existing) &&
    existing!.bossChannel !== BOSS_CHANNEL_UNKNOWN &&
    incomingChannel.bossChannel === BOSS_CHANNEL_UNKNOWN;

  const mergedChannel = keepExistingChannel
    ? existing!.bossChannel
    : incomingChannel.bossChannel;
  const mergedLabel = keepExistingChannel
    ? existing!.bossAccountLabel
    : incomingChannel.bossAccountLabel;
  const mergedSalutation = keepExistingChannel
    ? pickString(existing!.recruiterSalutation, incomingChannel.recruiterSalutation)
    : pickString(incomingChannel.recruiterSalutation, existing?.recruiterSalutation);
  const mergedMachine = keepExistingChannel
    ? pickString(existing!.machine, incomingChannel.machine)
    : pickString(incomingChannel.machine, existing?.machine);

  const incomingDir: BossContactDirection = input.contactDirection ?? "unknown";
  const existingDir: BossContactDirection =
    (existing?.contactDirection as BossContactDirection | undefined) ?? "unknown";
  const mergedDirection: BossContactDirection =
    DIRECTION_RANK[incomingDir] >= DIRECTION_RANK[existingDir] && incomingDir !== "unknown"
      ? incomingDir
      : existingDir !== "unknown"
        ? existingDir
        : incomingDir;

  const incomingGreetedAt = parseDate(input.greetedAt);
  const mergedGreetedAt = earliestDate(existing?.greetedAt ?? null, incomingGreetedAt);
  const incomingReceivedAt = parseDate(input.resumeReceivedAt);
  const mergedReceivedAt = earliestDate(existing?.resumeReceivedAt ?? null, incomingReceivedAt);

  const mergedIngestPath =
    input.ingestPath && input.ingestPath !== "unknown"
      ? input.ingestPath
      : (existing?.ingestPath ?? input.ingestPath ?? null);

  const mergedRawMetadata: Record<string, unknown> = {
    ...(existing?.rawMetadata && typeof existing.rawMetadata === "object"
      ? existing.rawMetadata
      : {}),
    ...(input.rawMetadata ?? {}),
  };

  const values = {
    workspaceId,
    candidateId,
    bossChannel: mergedChannel,
    bossAccountLabel: mergedLabel,
    recruiterSalutation: mergedSalutation,
    machine: mergedMachine,
    ingestPath: mergedIngestPath,
    contactDirection: mergedDirection,
    greetedAt: mergedGreetedAt,
    greetEventKey: pickString(input.greetEventKey, existing?.greetEventKey),
    bossPosition: pickString(input.bossPosition, existing?.bossPosition),
    bossCandidateId: pickString(input.bossCandidateId, existing?.bossCandidateId),
    bossCandidateUrl: pickString(input.bossCandidateUrl, existing?.bossCandidateUrl),
    resumeReceivedAt: mergedReceivedAt,
    sourceRecordId: pickString(input.sourceRecordId, existing?.sourceRecordId),
    sourceEmailMessageId: pickString(
      input.sourceEmailMessageId,
      existing?.sourceEmailMessageId,
    ),
    rawMetadata: mergedRawMetadata,
  };

  const [saved] = await tx
    .insert(candidateBossProvenance)
    .values(values)
    .onConflictDoUpdate({
      target: [
        candidateBossProvenance.workspaceId,
        candidateBossProvenance.candidateId,
      ],
      set: {
        bossChannel: values.bossChannel,
        bossAccountLabel: values.bossAccountLabel,
        recruiterSalutation: values.recruiterSalutation,
        machine: values.machine,
        ingestPath: values.ingestPath,
        contactDirection: values.contactDirection,
        greetedAt: values.greetedAt,
        greetEventKey: values.greetEventKey,
        bossPosition: values.bossPosition,
        bossCandidateId: values.bossCandidateId,
        bossCandidateUrl: values.bossCandidateUrl,
        resumeReceivedAt: values.resumeReceivedAt,
        sourceRecordId: values.sourceRecordId,
        sourceEmailMessageId: values.sourceEmailMessageId,
        rawMetadata: values.rawMetadata,
        updatedAt: new Date(),
      },
    })
    .returning();

  // Upgrade any generic "boss"/"BOSS" application source on this candidate so
  // legacy views and exports reflect the concrete BOSS account channel too.
  if (mergedChannel !== BOSS_CHANNEL_UNKNOWN && mergedLabel) {
    const candidateApps = await tx
      .select({ id: applications.id, source: applications.source })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.candidateId, candidateId),
        ),
      );
    const genericIds = candidateApps
      .filter((app) => isGenericBossSource(app.source))
      .map((app) => app.id);
    if (genericIds.length > 0) {
      await tx
        .update(applications)
        .set({ source: mergedLabel })
        .where(
          and(
            eq(applications.workspaceId, workspaceId),
            inArray(applications.id, genericIds),
          ),
        );
    }
  }

  return serializeBossProvenance(saved!);
}

export async function getCandidateBossProvenance(
  workspaceId: string,
  candidateId: string,
): Promise<SerializedBossProvenance | null> {
  const [row] = await db
    .select()
    .from(candidateBossProvenance)
    .where(
      and(
        eq(candidateBossProvenance.workspaceId, workspaceId),
        eq(candidateBossProvenance.candidateId, candidateId),
      ),
    )
    .limit(1);
  return row ? serializeBossProvenance(row) : null;
}

export async function listBossProvenanceForCandidates(
  workspaceId: string,
  candidateIds: string[],
): Promise<Map<string, SerializedBossProvenance>> {
  const map = new Map<string, SerializedBossProvenance>();
  if (candidateIds.length === 0) return map;
  const rows = await db
    .select()
    .from(candidateBossProvenance)
    .where(
      and(
        eq(candidateBossProvenance.workspaceId, workspaceId),
        inArray(candidateBossProvenance.candidateId, candidateIds),
      ),
    );
  for (const row of rows) {
    map.set(row.candidateId, serializeBossProvenance(row));
  }
  return map;
}

async function resolveCandidateIdForItem(
  tx: DbLike,
  workspaceId: string,
  item: BossProvenanceUpsertItem,
): Promise<{ candidateId: string | null; reason?: "candidate_not_found" | "source_record_unknown" | "sha256_unknown" }> {
  const active = and(
    eq(candidates.workspaceId, workspaceId),
    isNull(candidates.deletedAt),
  );
  if (item.candidateId) {
    const [found] = await tx
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(active, eq(candidates.id, item.candidateId)))
      .limit(1);
    return found
      ? { candidateId: found.id }
      : { candidateId: null, reason: "candidate_not_found" };
  }
  if (item.sourceRecordId) {
    const [imported] = await tx
      .select({ candidateId: bossResumeImports.candidateId })
      .from(bossResumeImports)
      .innerJoin(candidates, and(active, eq(candidates.id, bossResumeImports.candidateId)))
      .where(
        and(
          eq(bossResumeImports.workspaceId, workspaceId),
          eq(bossResumeImports.sourceRecordId, item.sourceRecordId),
        ),
      )
      .limit(1);
    if (imported) return { candidateId: imported.candidateId };
    if (!item.sha256) return { candidateId: null, reason: "source_record_unknown" };
  }
  if (item.sha256) {
    const [byFile] = await tx
      .select({ candidateId: candidateFiles.candidateId })
      .from(candidateFiles)
      .innerJoin(candidates, and(active, eq(candidates.id, candidateFiles.candidateId)))
      .where(
        and(
          eq(candidateFiles.workspaceId, workspaceId),
          or(
            sql`lower(${candidateFiles.contentHash}) = ${item.sha256}`,
            eq(candidateFiles.contentHash, item.sha256),
          ),
        ),
      )
      .limit(1);
    if (byFile) return { candidateId: byFile.candidateId };
    return { candidateId: null, reason: "sha256_unknown" };
  }
  return { candidateId: null, reason: "candidate_not_found" };
}

export async function upsertBossProvenanceBatch(params: {
  workspaceId: string;
  items: BossProvenanceUpsertItem[];
  audit?: {
    keyId?: string;
    actorId?: string | null;
    ipAddress?: string;
    userAgent?: string;
  };
}) {
  const unresolved: Array<{
    index: number;
    reason: "candidate_not_found" | "source_record_unknown" | "sha256_unknown";
  }> = [];
  const written: SerializedBossProvenance[] = [];

  await db.transaction(async (tx) => {
    for (let index = 0; index < params.items.length; index++) {
      const item = params.items[index]!;
      const resolved = await resolveCandidateIdForItem(tx, params.workspaceId, item);
      if (!resolved.candidateId) {
        unresolved.push({
          index,
          reason: resolved.reason ?? "candidate_not_found",
        });
        continue;
      }
      const payload: BossProvenancePayload = {
        bossChannel: item.bossChannel,
        bossAccountLabel: item.bossAccountLabel,
        recruiterSalutation: item.recruiterSalutation,
        machine: item.machine,
        ingestPath: item.ingestPath,
        contactDirection: item.contactDirection,
        greetedAt: item.greetedAt,
        greetEventKey: item.greetEventKey,
        bossPosition: item.bossPosition,
        bossCandidateId: item.bossCandidateId,
        bossCandidateUrl: item.bossCandidateUrl,
        resumeReceivedAt: item.resumeReceivedAt,
        sourceRecordId: item.sourceRecordId,
        sourceEmailMessageId: item.sourceEmailMessageId,
        rawMetadata: item.rawMetadata,
      };
      const saved = await upsertCandidateBossProvenance(
        tx,
        params.workspaceId,
        resolved.candidateId,
        payload,
      );
      // A resume stored before its channel was known gets its name fixed now.
      await refreshUnknownResumeFileNames(
        tx,
        params.workspaceId,
        resolved.candidateId,
      );
      written.push(saved);
    }
  });

  if (params.audit) {
    await logAuditEvent({
      workspaceId: params.workspaceId,
      actorId: params.audit.actorId ?? undefined,
      action: "boss_provenance.upserted",
      resourceType: "candidate_boss_provenance",
      resourceId: params.workspaceId,
      metadata: {
        requested: params.items.length,
        written: written.length,
        unresolved: unresolved.length,
        apiKeyId: params.audit.keyId ?? null,
      },
      ipAddress: params.audit.ipAddress,
      userAgent: params.audit.userAgent,
    });
  }

  return {
    written: written.length,
    unresolved,
    items: written,
  };
}
