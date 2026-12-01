"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getTranslations } from "@/i18n/server";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requireCandidatePermission } from "@/features/workspaces/permissions-server";

import { CandidateStatusError, setCandidateStatus } from "./service";
import { REVIEW_VERDICTS, parseReviewOwnerEmails, reviewRequestFor } from "./review-mapping";

const reviewSchema = z.object({
  candidateId: z.uuid(),
  verdict: z.enum(REVIEW_VERDICTS),
  reason: z.string().trim().max(300).optional(),
});

export type RecordReviewResult = { success: true } | { success: false; error: string };

/**
 * "Record my review" on the candidate page: a signed-in teammate records that
 * they looked at this person (advance, do not advance or hold). Same permission
 * and role scope as adding a note; the status itself changes only through
 * `setCandidateStatus`, so the transition rules and the history are the same as
 * for the API. "Do not advance" is a review, not a rejection.
 */
export async function recordMyReview(input: {
  candidateId: string;
  verdict: (typeof REVIEW_VERDICTS)[number];
  reason?: string;
}): Promise<RecordReviewResult> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidReview") };
  try {
    const { organization: workspace, user } = await getWorkspaceContext();
    await requireCandidatePermission("collab:write", parsed.data.candidateId);

    const request = reviewRequestFor({
      verdict: parsed.data.verdict,
      userEmail: user.email,
      ownerEmails: parseReviewOwnerEmails(process.env.HARLY_REVIEW_OWNER_EMAILS),
      now: new Date(),
    });
    await setCandidateStatus({
      workspaceId: workspace.id,
      candidateId: parsed.data.candidateId,
      status: request.status,
      verdict: request.verdict,
      holdUntil: request.holdUntil,
      actor: { kind: "human", name: user.name?.trim() || user.email, id: user.id },
      action: "review",
      reason: parsed.data.reason || undefined,
      recordedBy: `dashboard:${user.id}`,
      audit: { actorId: user.id },
    });
    revalidatePath(`/dashboard/candidates/${parsed.data.candidateId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof CandidateStatusError && error.code === "candidate_not_found") {
      return { success: false, error: t("candidateNotFound") };
    }
    console.error("Failed to record candidate review", error);
    return { success: false, error: t("unableToRecordReview") };
  }
}
