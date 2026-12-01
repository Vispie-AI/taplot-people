import { isHoldExpired } from "./rules";
import type { ReviewStatus } from "./input";

/**
 * The pre-push duplicate check (SPEC section 4) as pure functions: given what
 * is stored about the person (or people) an item resolves to, may the caller
 * push them to a human reviewer? The database lookups are in service.ts.
 */

export type PushDecision = "allow" | "block" | "resubmit" | "unknown";
export type PushReason =
  | "new"
  | "hold_expired"
  | "stale"
  | "already_pushed"
  | "already_reviewed"
  | "in_interview_process"
  | "closed"
  | "on_hold"
  | "suspected_duplicate"
  | "new_info"
  | "not_found";

export type MatchedBy = "id" | "sha256" | "email" | "phone" | "source_record" | "name";

/** Strongest identifier first: when a person matches several ways, the first one is reported. */
const MATCH_PRECEDENCE: MatchedBy[] = ["id", "source_record", "sha256", "email", "phone", "name"];

export type CheckSubject = {
  candidateId: string;
  status: ReviewStatus;
  holdUntil: Date | null;
};

export type CheckMatch<T extends CheckSubject = CheckSubject> = T & { matchedBy: MatchedBy };

export type NewInfo = { kind: string; note: string };

/** What a status means for a push, ignoring new information. */
export function baseDecision(
  status: ReviewStatus,
  holdUntil: Date | null,
  now: Date,
): { decision: "allow" | "block"; reason: PushReason } {
  switch (status) {
    case "received":
    case "ai_reviewed":
      return { decision: "allow", reason: "new" };
    case "pushed":
      return { decision: "block", reason: "already_pushed" };
    case "george_reviewed":
    case "interviewer_reviewed":
      return { decision: "block", reason: "already_reviewed" };
    case "scheduling":
    case "interviewed":
      return { decision: "block", reason: "in_interview_process" };
    case "rejected":
    case "hired":
    case "hired_left":
      return { decision: "block", reason: "closed" };
    case "stale":
      // Expired without follow-up: nobody has looked at this person, so they may be pushed.
      return { decision: "allow", reason: "stale" };
    case "on_hold":
      return isHoldExpired(status, holdUntil, now)
        ? { decision: "allow", reason: "hold_expired" }
        : { decision: "block", reason: "on_hold" };
  }
}

/**
 * Statuses that stay blocked even when the caller has new information. `hired`
 * never resubmits; `hired_left` (who has left) behaves like `rejected` and may.
 */
const NEW_INFO_CANNOT_REOPEN: ReadonlySet<ReviewStatus> = new Set(["scheduling", "interviewed", "hired"]);

export function hasNewInfo(newInfo: NewInfo | undefined): boolean {
  return Boolean(newInfo && newInfo.note.trim().length > 0);
}

/** Decision for one known person: the status, plus `newInfo` for a blocked person. */
export function decidePush(input: {
  status: ReviewStatus;
  holdUntil: Date | null;
  now: Date;
  newInfo?: NewInfo;
}): { decision: "allow" | "block" | "resubmit"; reason: PushReason } {
  const base = baseDecision(input.status, input.holdUntil, input.now);
  if (base.decision === "allow") return base;
  if (hasNewInfo(input.newInfo) && !NEW_INFO_CANNOT_REOPEN.has(input.status)) {
    return { decision: "resubmit", reason: "new_info" };
  }
  return base;
}

/** How far along a person is, to choose the most advanced of several matches. */
function advancement(subject: CheckSubject, now: Date): number {
  switch (subject.status) {
    case "received":
      return 0;
    case "ai_reviewed":
      return 1;
    case "pushed":
      return 2;
    case "george_reviewed":
      return 3;
    case "interviewer_reviewed":
      return 4;
    case "scheduling":
      return 5;
    case "interviewed":
      return 6;
    case "on_hold":
      return isHoldExpired("on_hold", subject.holdUntil, now) ? 1 : 7;
    case "stale":
      return 1;
    case "rejected":
      return 8;
    case "hired":
    case "hired_left":
      return 9;
  }
}

/** One entry per candidate, keeping the strongest way it matched. */
export function mergeMatches<T extends CheckSubject>(matches: CheckMatch<T>[]): CheckMatch<T>[] {
  const byId = new Map<string, CheckMatch<T>>();
  for (const match of matches) {
    const kept = byId.get(match.candidateId);
    if (!kept || MATCH_PRECEDENCE.indexOf(match.matchedBy) < MATCH_PRECEDENCE.indexOf(kept.matchedBy)) {
      byId.set(match.candidateId, match);
    }
  }
  return [...byId.values()];
}

export function mostAdvanced<T extends CheckSubject>(matches: CheckMatch<T>[], now: Date): CheckMatch<T> | null {
  let best: CheckMatch<T> | null = null;
  for (const match of matches) {
    if (!best || advancement(match, now) > advancement(best, now)) best = match;
  }
  return best;
}

export type CheckOutcome<T extends CheckSubject> = {
  decision: PushDecision;
  reason: PushReason;
  /** The person the answer is about; null when nobody matched. */
  primary: CheckMatch<T> | null;
  /** Everyone considered: all identifier matches, plus the name matches that block. */
  matches: CheckMatch<T>[];
};

/**
 * `strong`: people found by candidateId, source record, file hash, email or
 * phone (several ways to the same person count once). `byName`: exact name
 * matches. A name alone is only a suspicion, except when nothing else matched.
 */
export function decideCheckItem<T extends CheckSubject>(input: {
  now: Date;
  newInfo?: NewInfo;
  confirmedDistinctFrom?: readonly string[];
  strong: CheckMatch<T>[];
  byName: CheckMatch<T>[];
}): CheckOutcome<T> {
  const { now, newInfo } = input;
  const strong = mergeMatches(input.strong);
  const byName = mergeMatches(input.byName);

  if (strong.length === 0 && byName.length === 0) {
    return { decision: "unknown", reason: "not_found", primary: null, matches: [] };
  }

  const resolved = strong.length > 0 ? strong : byName;
  const primary = mostAdvanced(resolved, now)!;
  const verdict = decidePush({ status: primary.status, holdUntil: primary.holdUntil, now, newInfo });
  if (verdict.decision !== "allow" || strong.length === 0) {
    return { ...verdict, primary, matches: resolved };
  }

  // The identifiers point at someone who may be pushed. Another person with the
  // same name who may not be pushed makes this a suspected duplicate, unless the
  // caller has confirmed they are different people.
  const strongIds = new Set(strong.map((match) => match.candidateId));
  const confirmed = new Set(input.confirmedDistinctFrom ?? []);
  const suspects = byName.filter(
    (match) =>
      !strongIds.has(match.candidateId) &&
      !confirmed.has(match.candidateId) &&
      baseDecision(match.status, match.holdUntil, now).decision === "block",
  );
  if (suspects.length > 0) {
    return {
      decision: "block",
      reason: "suspected_duplicate",
      primary,
      matches: [...suspects, ...strong],
    };
  }
  return { ...verdict, primary, matches: strong };
}

/**
 * Exact name keys of a stored person, for matching a queried name: the full
 * name in either order, and the leading CJK run of the first name (BOSS puts
 * the whole display name in `firstName`, sometimes with a romanised suffix).
 * The same rule is written in SQL in service.ts; the integration test pins both.
 */
const CJK_RUN = /^[\u3400-\u4dbf\u4e00-\u9fff]+/u;

export function normalizeName(value: string): string {
  return value.replace(/[\s\u3000]+/gu, "").toLowerCase();
}

export function personNameKeys(firstName: string, lastName: string): string[] {
  const first = firstName.trim();
  const keys = new Set([
    normalizeName(`${firstName}${lastName}`),
    normalizeName(`${lastName}${firstName}`),
  ]);
  const run = CJK_RUN.exec(first)?.[0];
  if (run) keys.add(normalizeName(run));
  keys.delete("");
  return [...keys];
}

export function nameMatches(query: string, firstName: string, lastName: string): boolean {
  const key = normalizeName(query);
  return key.length > 0 && personNameKeys(firstName, lastName).includes(key);
}
