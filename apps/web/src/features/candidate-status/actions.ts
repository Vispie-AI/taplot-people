"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getTranslations } from "@/i18n/server";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requireCandidatePermission } from "@/features/workspaces/permissions-server";

import {
  CandidateStatusError,
  dispatchCandidateNow,
  REVIEW_UNDO_WINDOW_MS,
  setCandidateStatus,
  undoCandidateReview,
} from "./service";
import type { ReviewStatus } from "./input";
import { REVIEW_VERDICTS, parseReviewOwnerEmails, reviewRequestFor } from "./review-mapping";

const reviewSchema = z.object({
  candidateId: z.uuid(),
  verdict: z.enum(REVIEW_VERDICTS),
  reason: z.string().trim().max(300).optional(),
  holdDays: z.number().int().min(1).max(180).optional(),
  jobTitle: z.string().trim().max(160).optional(),
});

const undoSchema = z.object({
  candidateId: z.uuid(),
  eventId: z.uuid().optional(),
});

const dispatchNowSchema = z.object({
  candidateId: z.uuid(),
  jobTitle: z.string().trim().max(160).optional(),
});

export type DispatchNowActionResult =
  | { success: true; alreadyRequested?: boolean }
  | { success: false; error: string };

export type RecordReviewResult =
  | {
      success: true;
      eventId?: string;
      status?: ReviewStatus;
      previousStatus?: ReviewStatus;
      verdict?: (typeof REVIEW_VERDICTS)[number];
      canUndoUntil?: string;
    }
  | { success: false; error: string };

export type UndoReviewActionResult =
  | { success: true; restoredStatus: ReviewStatus }
  | { success: false; error: string };

/**
 * "Record my review" on the candidate page or fast review stream: a signed-in teammate
 * records advance, do not advance or hold. Goes through `setCandidateStatus`, emits
 * `candidate_status.changed`, and returns an undo handle valid for 5 minutes.
 * Never touches pipeline stages or candidate-facing emails.
 */
export async function recordMyReview(input: {
  candidateId: string;
  verdict: (typeof REVIEW_VERDICTS)[number];
  reason?: string;
  holdDays?: number;
  jobTitle?: string;
}): Promise<RecordReviewResult> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidReview") };
  try {
    const { organization: workspace, user } = await getWorkspaceContext();
    await requireCandidatePermission("collab:write", parsed.data.candidateId);

    const now = new Date();
    const request = reviewRequestFor({
      verdict: parsed.data.verdict,
      userEmail: user.email,
      ownerEmails: parseReviewOwnerEmails(process.env.HARLY_REVIEW_OWNER_EMAILS),
      now,
      holdDays: parsed.data.holdDays,
    });
    const written = await setCandidateStatus({
      workspaceId: workspace.id,
      candidateId: parsed.data.candidateId,
      status: request.status,
      verdict: request.verdict,
      holdUntil: request.holdUntil,
      actor: { kind: "human", name: user.name?.trim() || user.email, id: user.id },
      action: "review",
      reason: parsed.data.reason || undefined,
      jobTitle: parsed.data.jobTitle || undefined,
      recordedBy: `dashboard:${user.id}`,
      audit: { actorId: user.id },
      now,
    });
    revalidatePath(`/dashboard/candidates/${parsed.data.candidateId}`);
    revalidatePath("/dashboard/review");
    return {
      success: true,
      ...(written?.event?.id ? { eventId: written.event.id } : {}),
      ...(written?.status ? { status: written.status } : {}),
      ...(written?.previousStatus ? { previousStatus: written.previousStatus } : {}),
      ...(written?.event?.id
        ? {
            verdict: parsed.data.verdict,
            canUndoUntil: new Date(now.getTime() + REVIEW_UNDO_WINDOW_MS).toISOString(),
          }
        : {}),
    };
  } catch (error) {
    if (error instanceof CandidateStatusError && error.code === "candidate_not_found") {
      return { success: false, error: t("candidateNotFound") };
    }
    console.error("Failed to record candidate review", error);
    return { success: false, error: t("unableToRecordReview") };
  }
}

/** Undo the signed-in reviewer's latest review within the 5-minute cooldown window. */
export async function undoMyReview(input: {
  candidateId: string;
  eventId?: string;
}): Promise<UndoReviewActionResult> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = undoSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidReview") };
  try {
    const { organization: workspace, user } = await getWorkspaceContext();
    await requireCandidatePermission("collab:write", parsed.data.candidateId);
    const ownerEmails = parseReviewOwnerEmails(process.env.HARLY_REVIEW_OWNER_EMAILS);
    const isOwner = ownerEmails.has(user.email.trim().toLowerCase());
    const result = await undoCandidateReview({
      workspaceId: workspace.id,
      candidateId: parsed.data.candidateId,
      eventId: parsed.data.eventId,
      actor: { name: user.name?.trim() || user.email, id: user.id, isOwner },
      audit: { actorId: user.id },
    });
    if (!result.ok) {
      const errorMap: Record<typeof result.code, string> = {
        candidate_not_found: t("candidateNotFound"),
        nothing_to_undo: "没有可撤回的审核记录。",
        undo_window_expired: "已超过 5 分钟撤回窗口。",
        already_progressed: "该候选人已进入约面或后续流程，无法撤回。",
        not_reviewer: "只能撤回自己提交的审核记录。",
      };
      return { success: false, error: errorMap[result.code] };
    }
    revalidatePath(`/dashboard/candidates/${parsed.data.candidateId}`);
    revalidatePath("/dashboard/review");
    return { success: true, restoredStatus: result.restoredStatus };
  } catch (error) {
    console.error("Failed to undo candidate review", error);
    return { success: false, error: t("unableToRecordReview") };
  }
}

/** Signal immediate interview-group dispatch for an approved candidate waiting in `george_reviewed`. */
export async function dispatchNowReview(input: {
  candidateId: string;
  jobTitle?: string;
}): Promise<DispatchNowActionResult> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = dispatchNowSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidReview") };
  try {
    const { organization: workspace, user } = await getWorkspaceContext();
    await requireCandidatePermission("collab:write", parsed.data.candidateId);
    const result = await dispatchCandidateNow({
      workspaceId: workspace.id,
      candidateId: parsed.data.candidateId,
      actor: { name: user.name?.trim() || user.email, id: user.id },
      jobTitle: parsed.data.jobTitle || undefined,
      audit: { actorId: user.id },
    });
    if (!result.ok) {
      return {
        success: false,
        error:
          result.code === "candidate_not_found"
            ? t("candidateNotFound")
            : "当前候选人不处于「已通过·待派发」状态，无需立即派发。",
      };
    }
    revalidatePath(`/dashboard/candidates/${parsed.data.candidateId}`);
    revalidatePath("/dashboard/review");
    return { success: true, alreadyRequested: result.alreadyRequested };
  } catch (error) {
    console.error("Failed to trigger immediate dispatch", error);
    return { success: false, error: t("unableToRecordReview") };
  }
}
