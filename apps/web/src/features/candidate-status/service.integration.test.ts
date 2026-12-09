import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const audit = vi.hoisted(() => ({ logAuditEvent: vi.fn().mockResolvedValue(undefined) }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit-log", () => audit);

import { eq, sql } from "drizzle-orm";

import {
  bossResumeImports,
  candidateFiles,
  candidates,
  db,
  jobs,
  organization,
  user,
} from "@harly/db";

import { upsertAiScreenings } from "@/features/ai-screenings/service";

import {
  CandidateStatusError,
  checkCandidatesBeforePush,
  dispatchCandidateNow,
  getCandidateStatus,
  listCandidatesByStatus,
  recordCandidateStatusEvent,
  setCandidateStatus,
  setCandidateStatusBatch,
} from "./service";

/**
 * Needs a migrated throwaway Postgres (same flag as the talent and screening suites):
 *   RUN_TALENT_INTEGRATION=1 DATABASE_URL=postgresql://... pnpm --filter web exec vitest run src/features/candidate-status/service.integration.test.ts
 */
const run = process.env.RUN_TALENT_INTEGRATION === "1";
const origin = "https://people.example.test";

describe.skipIf(!run)("candidate review status (database)", () => {
  const tag = randomUUID().slice(0, 8);
  const workspaceId = `ws-status-${tag}`;
  const otherWorkspaceId = `ws-status-other-${tag}`;
  const userId = `status-user-${tag}`;
  const viewer = { workspaceId, appOrigin: origin };
  const ids: Record<string, string> = {};
  const human = { kind: "human" as const, name: "Rae Reviewer", id: "ou_rae" };
  const ai = { kind: "ai" as const, name: "screen-model" };
  const system = { kind: "system" as const, name: "calendar-sync" };
  const record = (candidateId: string, status: Parameters<typeof recordCandidateStatusEvent>[0]["status"], actor: Parameters<typeof recordCandidateStatusEvent>[0]["actor"] = human, extra: Partial<Parameters<typeof recordCandidateStatusEvent>[0]> = {}) =>
    recordCandidateStatusEvent({ workspaceId, candidateId, status, actor, recordedBy: "test-key", ...extra });

  async function candidate(values: { firstName: string; lastName?: string; email?: string; phone?: string; workspace?: string }) {
    const [row] = await db
      .insert(candidates)
      .values({
        workspaceId: values.workspace ?? workspaceId,
        firstName: values.firstName,
        lastName: values.lastName ?? "",
        email: values.email ?? `${randomUUID()}@example.test`,
        phone: values.phone ?? null,
      })
      .returning({ id: candidates.id });
    return row!.id;
  }

  beforeAll(async () => {
    for (const id of [workspaceId, otherWorkspaceId]) {
      await db.insert(organization).values({ id, name: id, slug: id, createdAt: new Date() });
    }
    await db.insert(user).values({
      id: userId,
      name: "Status Test",
      email: `status-${tag}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    ids.flow = await candidate({ firstName: "Flow", lastName: "Person" });
    ids.hold = await candidate({ firstName: "Hold", lastName: "Person" });
    ids.replay = await candidate({ firstName: "Replay", lastName: "Person" });
    ids.race = await candidate({ firstName: "Race", lastName: "Person" });
    ids.other = await candidate({ firstName: "Foreign", lastName: "Person", workspace: otherWorkspaceId });
    ids.boss = await candidate({ firstName: "李嘉文 JIAWEN LI", email: `boss-${tag}@boss.invalid`, phone: "+86 138-0000-1234" });
    ids.mail = await candidate({ firstName: "Mina", lastName: "Mailer", email: `Mina.${tag}@Example.test` });
    ids.dupNew = await candidate({ firstName: "Dana", lastName: "Dupe", email: `dana-new-${tag}@example.test` });
    ids.dupOld = await candidate({ firstName: "Dana", lastName: "Dupe", email: `dana-old-${tag}@example.test` });
    ids.deleted = await candidate({ firstName: "Gone", lastName: "Person", email: `gone-${tag}@example.test` });
    ids.anon = await candidate({ firstName: "Anon", lastName: "Person", email: `anon-${tag}@example.test` });
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, ids.deleted!));
    await db.update(candidates).set({ anonymizedAt: new Date() }).where(eq(candidates.id, ids.anon!));
    const [file] = await db
      .insert(candidateFiles)
      .values({
        workspaceId,
        candidateId: ids.boss!,
        fileName: "resume.pdf",
        fileUrl: `private://test/${tag}.pdf`,
        fileSize: 10,
        fileType: "application/pdf",
        contentHash: "AB".repeat(32),
      })
      .returning({ id: candidateFiles.id });
    await db.insert(bossResumeImports).values({
      workspaceId,
      sourceRecordId: "recSTATUS1",
      contentHash: "ab".repeat(32),
      candidateId: ids.boss!,
      fileId: file!.id,
    });
    await db.insert(jobs).values({
      workspaceId,
      title: "Narrative designer",
      slug: "lark-recstatusjob",
      employmentType: "full_time",
      workplaceType: "remote",
      description: "Synthetic job",
      createdById: userId,
    });
  });

  afterAll(async () => {
    for (const id of [workspaceId, otherWorkspaceId]) {
      await db.delete(organization).where(eq(organization.id, id));
    }
    await db.delete(user).where(eq(user.id, userId));
  });

  it("starts every candidate at received with no history", async () => {
    const view = await getCandidateStatus(viewer, ids.flow!);
    expect(view).toMatchObject({
      status: "received",
      statusLabel: "新收到",
      changedAt: null,
      holdUntil: null,
      holdExpired: false,
      lastHumanEvent: null,
      reviewers: [],
      events: [],
      url: `${origin}/dashboard/candidates/${ids.flow}`,
    });
  });

  it("moves forward, records every action and never lets ai or system override a human", async () => {
    const screened = await record(ids.flow!, "ai_reviewed", ai, { action: "ai_screened", verdict: "advance" });
    expect(screened).toMatchObject({ status: "ai_reviewed", previousStatus: "received", changed: true, replayed: false });
    const pushed = await record(ids.flow!, "pushed", ai, { action: "pushed", evidenceUrl: "https://chat.example.test/card/1", jobTitle: "Narrative designer" });
    expect(pushed).toMatchObject({ status: "pushed", changed: true });
    const reviewed = await record(ids.flow!, "george_reviewed", human, { verdict: "advance", reason: "Strong portfolio" });
    expect(reviewed).toMatchObject({ status: "george_reviewed", previousStatus: "pushed", changed: true });

    const again = await record(ids.flow!, "ai_reviewed", ai);
    expect(again).toMatchObject({ status: "george_reviewed", previousStatus: "george_reviewed", changed: false });
    const lower = await record(ids.flow!, "pushed", human, { reason: "Looked again" });
    expect(lower).toMatchObject({ status: "george_reviewed", changed: false });
    const scheduling = await record(ids.flow!, "scheduling", system, { action: "interview_scheduling" });
    expect(scheduling).toMatchObject({ status: "scheduling", changed: true });

    const view = (await getCandidateStatus(viewer, ids.flow!))!;
    expect(view.status).toBe("scheduling");
    expect(view.changedAt).not.toBeNull();
    expect(view.events).toHaveLength(6);
    expect(view.events[0]).toMatchObject({ actorKind: "system", toStatus: "scheduling", changed: true });
    expect(view.events.filter((e) => !e.changed)).toHaveLength(2);
    expect(view.lastHumanEvent).toMatchObject({ actorName: "Rae Reviewer", toStatus: "pushed", changed: false, reason: "Looked again" });
    const rae = view.reviewers.find((r) => r.actorName === "Rae Reviewer")!;
    expect(rae).toMatchObject({ actorKind: "human", count: 2, lastStatus: "pushed", lastReason: "Looked again" });
    expect(view.reviewers.find((r) => r.actorName === "screen-model")).toMatchObject({ count: 3, lastStatus: "ai_reviewed" });
    const first = view.events.at(-1)!;
    expect(first).toMatchObject({ actorName: "screen-model", verdict: "advance", recordedBy: "test-key" });
  });

  it("refuses an actor kind that may not ask for the status, and writes nothing", async () => {
    const before = (await getCandidateStatus(viewer, ids.flow!))!.events.length;
    await expect(record(ids.flow!, "george_reviewed", ai)).rejects.toMatchObject({ code: "actor_not_allowed" });
    await expect(record(ids.flow!, "rejected", system)).rejects.toMatchObject({ code: "actor_not_allowed" });
    expect((await getCandidateStatus(viewer, ids.flow!))!.events).toHaveLength(before);
  });

  it("does not find a candidate of another workspace, a deleted or an anonymized one, or one outside the viewer's scope", async () => {
    for (const id of [ids.other!, ids.deleted!, ids.anon!]) {
      await expect(record(id, "pushed", ai)).rejects.toBeInstanceOf(CandidateStatusError);
      await expect(record(id, "pushed", ai)).rejects.toMatchObject({ code: "candidate_not_found" });
      expect(await getCandidateStatus(viewer, id)).toBeNull();
    }
    await expect(record(ids.flow!, "pushed", ai, { visibleCandidate: sql`false` })).rejects.toMatchObject({ code: "candidate_not_found" });
    expect(await getCandidateStatus({ ...viewer, visibleCandidate: sql`false` }, ids.flow!)).toBeNull();
    expect(await getCandidateStatus({ workspaceId: otherWorkspaceId, appOrigin: origin }, ids.flow!)).toBeNull();
  });

  it("is idempotent on eventKey and refuses a key that belongs to another candidate", async () => {
    const first = await record(ids.replay!, "pushed", ai, { eventKey: `k-${tag}` });
    expect(first).toMatchObject({ status: "pushed", changed: true, replayed: false });
    const second = await record(ids.replay!, "pushed", ai, { eventKey: `k-${tag}` });
    expect(second).toMatchObject({ status: "pushed", replayed: true, changed: true });
    expect(second.event.id).toBe(first.event.id);
    expect((await getCandidateStatus(viewer, ids.replay!))!.events).toHaveLength(1);
    await expect(record(ids.flow!, "pushed", ai, { eventKey: `k-${tag}` })).rejects.toMatchObject({ code: "event_key_conflict" });
  });

  it("serializes concurrent writers on one candidate: every event is kept and the furthest step wins", async () => {
    const steps = ["pushed", "george_reviewed", "interviewer_reviewed", "pushed", "george_reviewed", "pushed"] as const;
    await Promise.all(steps.map((status, i) => record(ids.race!, status, human, { eventKey: `race-${tag}-${i}` })));
    const view = (await getCandidateStatus(viewer, ids.race!))!;
    expect(view.events).toHaveLength(steps.length);
    expect(view.status).toBe("interviewer_reviewed");
    // Serialized by the row lock: each event saw a consistent "from" status, so a
    // move always goes forward and a recorded-only event never would have.
    const order = ["received", "pushed", "george_reviewed", "interviewer_reviewed"];
    for (const event of view.events) {
      const forward = order.indexOf(event.toStatus) > order.indexOf(event.fromStatus);
      expect(event.changed, `${event.fromStatus} -> ${event.toStatus}`).toBe(forward);
    }
    expect(view.events.filter((e) => e.changed).length).toBeGreaterThanOrEqual(1);
  });

  it("holds: default 30 days, protected from ai, expired holds read as expired and let ai start again", async () => {
    const held = await record(ids.hold!, "on_hold", human, { occurredAt: new Date("2026-12-01T00:00:00Z"), now: new Date("2026-12-01T00:00:00Z") });
    expect(held).toMatchObject({ status: "on_hold", changed: true });
    let view = (await getCandidateStatus(viewer, ids.hold!, new Date("2026-12-02T00:00:00Z")))!;
    expect(view.holdUntil).toBe("2026-12-31T00:00:00.000Z");
    expect(view.holdExpired).toBe(false);
    const blocked = await record(ids.hold!, "pushed", ai, { now: new Date("2026-12-02T00:00:00Z") });
    expect(blocked).toMatchObject({ status: "on_hold", changed: false });
    view = (await getCandidateStatus(viewer, ids.hold!, new Date("2027-01-05T00:00:00Z")))!;
    expect(view.holdExpired).toBe(true);
    const restarted = await record(ids.hold!, "pushed", ai, { now: new Date("2027-01-05T00:00:00Z") });
    expect(restarted).toMatchObject({ status: "pushed", previousStatus: "on_hold", changed: true });
    expect((await getCandidateStatus(viewer, ids.hold!))!.holdUntil).toBeNull();
    await expect(record(ids.hold!, "on_hold", human, { holdUntil: new Date("2020-01-01T00:00:00Z") })).rejects.toMatchObject({ code: "invalid_hold_until" });
    await expect(record(ids.hold!, "pushed", ai, { occurredAt: new Date(Date.now() + 3_600_000) })).rejects.toMatchObject({ code: "invalid_occurred_at" });
  });

  it("batch: writes the resolvable items, lists the rest, and audits once with counts only", async () => {
    audit.logAuditEvent.mockClear();
    const result = await setCandidateStatusBatch({
      workspaceId,
      recordedBy: "test-key",
      audit: { keyId: "key_test", actorId: userId },
      items: [
        { candidateId: ids.mail!, status: "pushed", actor: ai, reason: "secret reason text" },
        { candidateId: ids.other!, status: "pushed", actor: ai },
        { candidateId: ids.mail!, status: "george_reviewed", actor: ai },
        { candidateId: ids.mail!, status: "pushed", actor: ai, eventKey: `b-${tag}` },
        { candidateId: ids.mail!, status: "pushed", actor: ai, eventKey: `b-${tag}` },
      ],
    });
    expect(result.results.map((r) => [r.index, r.changed, r.replayed])).toEqual([
      [0, true, false],
      [3, false, false],
      [4, false, true],
    ]);
    expect(result.unresolved).toEqual([
      { index: 1, reason: "candidate_not_found" },
      { index: 2, reason: "actor_not_allowed" },
    ]);
    expect(audit.logAuditEvent).toHaveBeenCalledTimes(1);
    const call = audit.logAuditEvent.mock.calls[0]![0];
    expect(call.action).toBe("candidate.status.batch_recorded");
    expect(call.metadata.counts).toMatchObject({ items: 5, written: 3, changed: 1, replayed: 1, unresolved: 2 });
    expect(JSON.stringify(call)).not.toContain("secret reason text");
  });

  it("single write: audits once with ids and counts only", async () => {
    audit.logAuditEvent.mockClear();
    await setCandidateStatus({
      workspaceId,
      candidateId: ids.mail!,
      status: "george_reviewed",
      actor: human,
      reason: "private reasoning",
      recordedBy: "test-key",
      audit: { keyId: "key_test", actorId: userId },
    });
    expect(audit.logAuditEvent).toHaveBeenCalledTimes(1);
    const call = audit.logAuditEvent.mock.calls[0]![0];
    expect(call).toMatchObject({ action: "candidate.status.recorded", resourceId: ids.mail });
    expect(JSON.stringify(call)).not.toContain("private reasoning");
    await expect(
      setCandidateStatus({ workspaceId, candidateId: ids.mail!, status: "hired", actor: ai, recordedBy: "test-key", audit: { actorId: userId } }),
    ).rejects.toMatchObject({ code: "actor_not_allowed" });
    expect(audit.logAuditEvent).toHaveBeenCalledTimes(1);
  });

  describe("stale, hired_left and the system force door", () => {
    it("expires an untouched person, keeps a re-screen from reviving them, and lets a push or a human bring them back", async () => {
      const id = await candidate({ firstName: "Old", lastName: "Resume" });
      expect(await record(id, "stale", system, { action: "expired" })).toMatchObject({ status: "stale", previousStatus: "received", changed: true });
      expect(await record(id, "ai_reviewed", ai)).toMatchObject({ status: "stale", changed: false });
      const check = (await checkCandidatesBeforePush(viewer, [{ candidateId: id }])).results[0]!;
      expect(check).toMatchObject({ decision: "allow", reason: "stale", status: "stale" });
      expect(check.last).toMatchObject({ actorKind: "ai", status: "ai_reviewed" });
      expect(await record(id, "pushed", ai)).toMatchObject({ status: "pushed", previousStatus: "stale", changed: true });
      // a reviewed person is never expired by an agent; a human may mark anyone stale
      await record(id, "george_reviewed", human);
      expect(await record(id, "stale", system)).toMatchObject({ status: "george_reviewed", changed: false });
      expect(await record(id, "stale", human)).toMatchObject({ status: "stale", changed: true });
      expect(await record(id, "received", human)).toMatchObject({ status: "received", changed: true });
      const list = await listCandidatesByStatus(viewer, { statuses: ["stale", "hired_left"] });
      expect(Object.keys(list.byStatus)).toEqual(expect.arrayContaining(["hired_left", "stale"]));
    });

    it("closes a person as system only through the force door: reason required, nobody human decided yet", async () => {
      const id = await candidate({ firstName: "Left", lastName: "Company" });
      const door = { force: true, allowSystemForce: true };
      await expect(record(id, "hired_left", system)).rejects.toMatchObject({ code: "actor_not_allowed" });
      await expect(record(id, "hired_left", system, { force: true })).rejects.toMatchObject({ code: "actor_not_allowed" });
      await expect(record(id, "hired_left", system, door)).rejects.toMatchObject({ code: "reason_required" });
      await expect(record(id, "hired_left", ai, { ...door, reason: "Employee directory" })).rejects.toMatchObject({ code: "actor_not_allowed" });
      const closed = await record(id, "hired_left", system, { ...door, reason: "Employee directory: left 2026-02", evidenceUrl: "https://directory.example.test/e/1" });
      expect(closed).toMatchObject({ status: "hired_left", previousStatus: "received", changed: true, forced: true, replayed: false });
      expect(closed.event).toMatchObject({ actorKind: "system", toStatus: "hired_left", changed: true });
      // closed people are protected from another forced close
      expect(await record(id, "rejected", system, { ...door, reason: "Letter" })).toMatchObject({ status: "hired_left", changed: false, forced: false });
      // hired <-> hired_left are ordinary human moves
      expect(await record(id, "hired", human)).toMatchObject({ status: "hired", changed: true, forced: false });
      expect(await record(id, "hired_left", human)).toMatchObject({ status: "hired_left", changed: true });
      // a blocked person who has left may be resubmitted with new information; one still employed may not
      const newInfo = { kind: "new_resume" as const, note: "Back on the market" };
      expect((await checkCandidatesBeforePush(viewer, [{ candidateId: id, newInfo }])).results[0]).toMatchObject({ decision: "resubmit", reason: "new_info" });
      await record(id, "hired", human);
      expect((await checkCandidatesBeforePush(viewer, [{ candidateId: id, newInfo }])).results[0]).toMatchObject({ decision: "block", reason: "closed" });
    });

    it("leaves a person a human closed or put on hold, records the attempt, and still closes one a human only reviewed", async () => {
      const door = { force: true, allowSystemForce: true, reason: "Rejection letter" };
      const rejected = await candidate({ firstName: "Seen", lastName: "Rejected" });
      await record(rejected, "rejected", human);
      expect(await record(rejected, "hired", system, door)).toMatchObject({ status: "rejected", changed: false, forced: false });
      expect((await getCandidateStatus(viewer, rejected))!.events).toHaveLength(2);
      const held = await candidate({ firstName: "Seen", lastName: "Held" });
      await record(held, "on_hold", human);
      expect(await record(held, "rejected", system, door)).toMatchObject({ status: "on_hold", changed: false, forced: false });
      // a human review is an opinion, not a closure: the later fact closes the person
      for (const review of ["george_reviewed", "interviewer_reviewed"] as const) {
        const reviewed = await candidate({ firstName: "Seen", lastName: review });
        await record(reviewed, review, human);
        expect(await record(reviewed, "hired", system, { ...door, reason: "Employee record" })).toMatchObject({
          status: "hired",
          previousStatus: review,
          changed: true,
          forced: true,
        });
      }
      const replayKey = { force: true, allowSystemForce: true, reason: "Letter", eventKey: `force-${tag}` };
      const fresh = await candidate({ firstName: "Letter", lastName: "Sent" });
      const first = await record(fresh, "rejected", system, replayKey);
      const again = await record(fresh, "rejected", system, replayKey);
      expect(first).toMatchObject({ changed: true, forced: true });
      expect(again).toMatchObject({ replayed: true, forced: true });
    });

    it("batch passes the door only when asked", async () => {
      const id = await candidate({ firstName: "Batch", lastName: "Close" });
      const items = [{ candidateId: id, status: "hired" as const, actor: system, force: true, reason: "Employee record" }];
      const closed = await setCandidateStatusBatch({ workspaceId, recordedBy: "test-key", audit: {}, items, allowSystemForce: true });
      expect(closed.results[0]).toMatchObject({ changed: true, forced: true, status: "hired" });
      const other = await candidate({ firstName: "Batch", lastName: "Refused" });
      const refused = await setCandidateStatusBatch({ workspaceId, recordedBy: "test-key", audit: {}, items: [{ ...items[0]!, candidateId: other }] });
      expect(refused.unresolved).toEqual([{ index: 0, reason: "actor_not_allowed" }]);
      const noReason = await setCandidateStatusBatch({
        workspaceId, recordedBy: "test-key", audit: {}, allowSystemForce: true,
        items: [{ candidateId: other, status: "hired" as const, actor: system, force: true }],
      });
      expect(noReason.unresolved).toEqual([{ index: 0, reason: "reason_required" }]);
    });
  });

  describe("duplicate check", () => {
    const check = (items: Parameters<typeof checkCandidatesBeforePush>[1]) => checkCandidatesBeforePush(viewer, items);

    it("resolves by id, source record, file hash, email, phone and name, and counts the outcomes", async () => {
      const response = await check([
        { candidateId: ids.flow! },
        { sourceRecordId: "recSTATUS1" },
        { sha256: "ab".repeat(32).toUpperCase() },
        { email: ` MINA.${tag}@example.TEST ` },
        { phone: "(86) 138 0000 1234" },
        { name: "  李嘉文 " },
        { name: "李嘉文 jiawen li" },
        { name: "Nobody Atall", email: `${tag}@boss.invalid` },
        { candidateId: ids.other! },
      ]);
      const by = (i: number) => response.results[i]!;
      expect(by(0)).toMatchObject({ decision: "block", reason: "in_interview_process", candidateId: ids.flow, status: "scheduling" });
      // the last human event is preferred over the newer system event
      expect(by(0).last).toMatchObject({ actorKind: "human", status: "pushed" });
      expect(by(0).matches).toEqual([expect.objectContaining({ candidateId: ids.flow, matchedBy: "id" })]);
      for (const i of [1, 2, 4, 5, 6]) expect(by(i), `item ${i}`).toMatchObject({ decision: "allow", reason: "new", candidateId: ids.boss, status: "received" });
      expect(by(1).matches[0]!.matchedBy).toBe("source_record");
      expect(by(2).matches[0]!.matchedBy).toBe("sha256");
      expect(by(4).matches[0]!.matchedBy).toBe("phone");
      expect(by(5).matches[0]!.matchedBy).toBe("name");
      expect(by(3)).toMatchObject({ decision: "block", reason: "already_reviewed", candidateId: ids.mail });
      expect(by(3).matches[0]!.matchedBy).toBe("email");
      expect(by(7)).toMatchObject({ decision: "unknown", reason: "not_found", candidateId: null, matches: [] });
      expect(by(8)).toMatchObject({ decision: "unknown", reason: "not_found" });
      expect(response).toMatchObject({ allowed: 7, blocked: 2, resubmit: 0 });
    });

    it("prints the last human event, not a later ai or system one", async () => {
      const result = (await check([{ candidateId: ids.flow! }])).results[0]!;
      expect(result.last).toMatchObject({ actorName: "Rae Reviewer", actorKind: "human", reason: "Looked again" });
    });

    it("never matches by name loosely, nor a deleted, anonymized or foreign candidate", async () => {
      const response = await check([
        { name: "李嘉" },
        { name: "JIAWEN" },
        { name: "Gone Person" },
        { name: "Anon Person" },
        { name: "Foreign Person" },
        { email: `gone-${tag}@example.test` },
      ]);
      expect(response.results.map((r) => r.decision)).toEqual(Array(6).fill("unknown"));
    });

    it("blocks a new-looking person when a same-name candidate is already pushed, unless confirmed distinct", async () => {
      await record(ids.dupOld!, "pushed", ai);
      const blocked = (await check([{ email: `dana-new-${tag}@example.test`, name: "Dana Dupe" }])).results[0]!;
      expect(blocked).toMatchObject({ decision: "block", reason: "suspected_duplicate", candidateId: ids.dupNew });
      expect(blocked.matches.map((m) => [m.candidateId, m.matchedBy])).toEqual([
        [ids.dupOld, "name"],
        [ids.dupNew, "email"],
      ]);
      expect(blocked.matches[0]!.last).toMatchObject({ actorName: "screen-model" });
      const cleared = (
        await check([{ email: `dana-new-${tag}@example.test`, name: "Dana Dupe", confirmedDistinctFrom: [ids.dupOld!] }])
      ).results[0]!;
      expect(cleared).toMatchObject({ decision: "allow", reason: "new", candidateId: ids.dupNew });
      // name alone: two same-name people, the most advanced decides
      const byName = (await check([{ name: "dana dupe" }])).results[0]!;
      expect(byName).toMatchObject({ decision: "block", reason: "already_pushed", candidateId: ids.dupOld });
      expect(byName.matches).toHaveLength(2);
    });

    it("lets new information re-submit a blocked person, except one in the interview process", async () => {
      const newInfo = { kind: "new_resume" as const, note: "Updated resume" };
      const [reviewed, interview, held] = (
        await check([{ candidateId: ids.mail!, newInfo }, { candidateId: ids.flow!, newInfo }, { candidateId: ids.dupOld!, newInfo }])
      ).results;
      expect(reviewed).toMatchObject({ decision: "resubmit", reason: "new_info", last: expect.objectContaining({ actorName: "Rae Reviewer" }) });
      expect(interview).toMatchObject({ decision: "block", reason: "in_interview_process" });
      expect(held).toMatchObject({ decision: "resubmit", reason: "new_info" });
    });

    it("allows a hold that has expired", async () => {
      const held = await candidate({ firstName: "Held", lastName: "Expired" });
      await record(held, "on_hold", human, { holdUntil: new Date(Date.now() + 86_400_000) });
      expect((await check([{ candidateId: held }])).results[0]).toMatchObject({ decision: "block", reason: "on_hold", holdExpired: false });
      const later = new Date(Date.now() + 5 * 86_400_000);
      expect((await checkCandidatesBeforePush(viewer, [{ candidateId: held }], later)).results[0]).toMatchObject({
        decision: "allow",
        reason: "hold_expired",
        holdExpired: true,
      });
    });

    it("respects the viewer's role scope", async () => {
      const scoped = await checkCandidatesBeforePush({ ...viewer, visibleCandidate: sql`false` }, [{ candidateId: ids.flow! }, { name: "Flow Person" }]);
      expect(scoped.results.map((r) => r.decision)).toEqual(["unknown", "unknown"]);
    });
  });

  describe("list by status", () => {
    it("filters by status and dates, counts per status, and stays in the workspace", async () => {
      const all = await listCandidatesByStatus(viewer, { limit: 200 });
      expect(all.byStatus.scheduling).toBe(1);
      expect(all.byStatus.george_reviewed).toBeGreaterThanOrEqual(1);
      expect(all.total).toBe(Object.values(all.byStatus).reduce((a, b) => a + b, 0));
      // deleted and anonymized candidates are not listed
      expect(all.candidates.find((c) => [ids.deleted, ids.anon, ids.other].includes(c.candidateId))).toBeUndefined();

      const scheduling = await listCandidatesByStatus(viewer, { statuses: ["scheduling"] });
      expect(scheduling.candidates.map((c) => c.candidateId)).toEqual([ids.flow]);
      expect(scheduling.candidates[0]).toMatchObject({ status: "scheduling", statusLabel: "约面中", url: `${origin}/dashboard/candidates/${ids.flow}` });
      expect(scheduling.total).toBe(1);
      expect(scheduling.byStatus.received).toBeGreaterThan(0);

      const old = await listCandidatesByStatus(viewer, { changedBefore: new Date("2020-01-01T00:00:00Z") });
      expect(old.total).toBe(0);
      const recent = await listCandidatesByStatus(viewer, { statuses: ["received"], changedAfter: new Date(Date.now() - 3_600_000) });
      expect(recent.candidates.map((c) => c.candidateId)).toContain(ids.boss);
      const created = await listCandidatesByStatus(viewer, { createdBefore: new Date("2020-01-01T00:00:00Z") });
      expect(created.total).toBe(0);

      const page = await listCandidatesByStatus(viewer, { limit: 2 });
      expect(page.candidates).toHaveLength(2);
      expect(page.nextOffset).toBe(2);
      const other = await listCandidatesByStatus({ workspaceId: otherWorkspaceId, appOrigin: origin });
      expect(other.total).toBe(1);
      expect(other.candidates[0]!.candidateId).toBe(ids.other);
      expect((await listCandidatesByStatus({ ...viewer, visibleCandidate: sql`false` })).total).toBe(0);
    });
  });

  describe("AI-screening hook", () => {
    const screen = (candidateId: string, extra: Record<string, unknown> = {}) =>
      upsertAiScreenings({
        workspaceId,
        audit: { keyId: "key_test", actorId: userId },
        items: [
          {
            candidateId,
            sourceJobId: "recSTATUSJOB",
            verdict: "strong" as const,
            reason: "Shipped two dramas",
            criteria: [],
            model: "claude-opus-5-5",
            screenedAt: "2026-11-20T01:00:00Z",
            ...extra,
          },
        ],
      });

    it("records ai_reviewed for a person who was still received, as the screening model", async () => {
      const fresh = await candidate({ firstName: "Fresh", lastName: "Screen" });
      const result = await screen(fresh);
      expect(result.written).toBe(1);
      const view = (await getCandidateStatus(viewer, fresh))!;
      expect(view.status).toBe("ai_reviewed");
      expect(view.events).toHaveLength(1);
      expect(view.events[0]).toMatchObject({
        actorKind: "ai",
        actorName: "claude-opus-5-5",
        action: "ai_screened",
        verdict: "advance",
        reason: "Shipped two dramas",
        jobTitle: "Narrative designer",
        toStatus: "ai_reviewed",
        changed: true,
        recordedBy: "api",
        occurredAt: "2026-11-20T01:00:00.000Z",
      });
      // a replay of the same screen adds nothing
      await screen(fresh);
      expect((await getCandidateStatus(viewer, fresh))!.events).toHaveLength(1);
      // a re-screen at a later time is recorded but cannot move the status
      await screen(fresh, { screenedAt: "2026-11-25T01:00:00Z", verdict: "no" });
      const after = (await getCandidateStatus(viewer, fresh))!;
      expect(after.status).toBe("ai_reviewed");
      expect(after.events).toHaveLength(2);
      expect(after.events[0]).toMatchObject({ changed: false, verdict: "reject" });
    });

    it("never overrides a human status, and never fails the screening write", async () => {
      const done = await candidate({ firstName: "Done", lastName: "Screen" });
      await record(done, "george_reviewed", human);
      const result = await screen(done);
      expect(result).toMatchObject({ written: 1, skippedOlder: 0, unresolved: [] });
      const view = (await getCandidateStatus(viewer, done))!;
      expect(view.status).toBe("george_reviewed");
      expect(view.events.find((e) => e.actorKind === "ai")).toMatchObject({ changed: false, fromStatus: "george_reviewed", toStatus: "ai_reviewed" });
    });

    it("leaves a skipped older screen out of the history", async () => {
      const fresh = await candidate({ firstName: "Older", lastName: "Screen" });
      await screen(fresh, { screenedAt: "2026-11-22T01:00:00Z" });
      const older = await screen(fresh, { screenedAt: "2026-11-21T01:00:00Z" });
      expect(older.skippedOlder).toBe(1);
      expect((await getCandidateStatus(viewer, fresh))!.events).toHaveLength(1);
    });

    it("records dispatch_now idempotently for george_reviewed advance candidates", async () => {
      const target = await candidate({ firstName: "Dispatch", lastName: "Now" });
      const nonReady = await candidate({ firstName: "Still", lastName: "Pushed" });
      await record(nonReady, "pushed", ai);
      await record(target, "george_reviewed", human, { verdict: "advance", reason: "Pass to interview" });

      const denied = await dispatchCandidateNow({
        workspaceId,
        candidateId: nonReady,
        actor: { name: "Owner", id: "ou_owner" },
      });
      expect(denied).toEqual({ ok: false, code: "not_awaiting_dispatch" });

      const first = await dispatchCandidateNow({
        workspaceId,
        candidateId: target,
        actor: { name: "Owner", id: "ou_owner" },
      });
      expect(first.ok).toBe(true);
      if (first.ok) expect(first.alreadyRequested).toBe(false);

      const second = await dispatchCandidateNow({
        workspaceId,
        candidateId: target,
        actor: { name: "Owner", id: "ou_owner" },
      });
      expect(second.ok).toBe(true);
      if (second.ok) expect(second.alreadyRequested).toBe(true);

      const view = (await getCandidateStatus(viewer, target))!;
      expect(view.status).toBe("george_reviewed");
      expect(view.events[0]).toMatchObject({ action: "dispatch_now", verdict: "advance" });
    });
  });
});
