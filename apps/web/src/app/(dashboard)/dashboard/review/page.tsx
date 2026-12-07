import { loadFastReviewStream, type FastReviewTab } from "@/features/review-stream/data";
import { FastReviewWorkspace } from "@/features/review-stream/FastReviewWorkspace";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

const VALID_TABS = new Set<FastReviewTab>([
  "pending_top",
  "pending_maybe",
  "hold_expired",
  "pending_all",
  "reviewed",
]);

function first(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? "") : (val ?? "");
}

export default async function FastReviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePagePermission("candidates:view");
  const [canWrite, { organization }, raw] = await Promise.all([
    can("collab:write"),
    getWorkspaceContext(),
    searchParams,
  ]);

  const rawTab = first(raw.tab) as FastReviewTab;
  const tab: FastReviewTab = VALID_TABS.has(rawTab) ? rawTab : "pending_top";
  const role = first(raw.role) || "all";
  const q = first(raw.q);
  const selectedId = first(raw.candidate) || null;

  const stream = await loadFastReviewStream({
    workspaceId: organization.id,
    tab,
    role,
    q,
    selectedCandidateId: selectedId,
  });

  return (
    <FastReviewWorkspace
      initialTab={stream.tab}
      initialRole={role}
      initialQuery={q}
      initialSelectedId={selectedId}
      counts={stream.counts}
      items={stream.items}
      roles={stream.roles}
      selectedEvents={stream.selectedEvents}
      canRecordReview={canWrite}
    />
  );
}
