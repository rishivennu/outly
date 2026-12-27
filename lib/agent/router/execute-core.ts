/**
 * R1595: what a routed turn does with its resolution, what it says about a scheduled retrieval, and the outcome it
 * records. Pure, so the wording and the counts are tested without a database.
 */
import type { ContentType, Objective, OutcomeStatus, OutcomeSummary, Resolution, ResolvedAccount, RouteOut, ScheduledPage, TaskState } from "../contract";
import type { DiagnosticsCard, ScheduledCard, TaskCards } from "@/components/agent/task-card-core";
import { looksOperational, type Entities } from "../intent-core";
import { emptyOf } from "../outcome/empty-core";
import { resolutionText } from "../accounts/resolver-core";
import type { TaskStatus } from "../task-core";

const CID = /^[A-Za-z0-9_-]{8,64}$/;

export function newCorrelationId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "");
}
export const isCid = (s: unknown): s is string => typeof s === "string" && CID.test(s);

const handlesIn = (r: Resolution) => r.refs.some((x) => x.kind === "handle");

/**
 * Named accounts against what the agent may use (DECISIONS 2, 3). `hold`: nothing runs, the reply says why and its
 * chips carry the fix. Otherwise the entities name the real handles (a typo is replaced by what it matched), and
 * `note` says what was matched or left out.
 */
export function applyResolution(e: Entities, r: Resolution): { e: Entities; hold: { text: string; accounts: ResolvedAccount[] } | null; note: string } {
  if (!handlesIn(r)) return { e, hold: null, note: "" };
  if (r.status !== "resolved") return { e, hold: { text: resolutionText(r), accounts: r.candidates ?? [] }, note: "" };
  const ready = r.accounts.filter((a) => a.state === "ready");
  if (!ready.length) return { e, hold: { text: resolutionText(r) || "The agent can't use that account yet.", accounts: r.accounts }, note: "" };
  return { e: { ...e, accountNames: [...new Set(ready.map((a) => a.handle.replace(/^@+/, "")))] }, hold: null, note: resolutionText(r) };
}

export function contentTypeOf(e: Pick<Entities, "format">): ContentType | undefined {
  return e.format === "video" ? "video" : undefined;
}


/** The card for a scheduled retrieval. A named account never broadens: its card lists no other account. */
export function scheduledCard(page: ScheduledPage, r: Resolution): ScheduledCard {
  const named = handlesIn(r);
  return { rows: page.rows, total: page.total, nextCursor: page.nextCursor, restricted: named ? [] : page.restricted, unlinked: named ? 0 : page.unlinked, title: "Scheduled posts" };
}

/** The outcome of a turn, from the step it took. */
export function outcomeOf(
  objective: Objective,
  s: { status: TaskStatus; inspected?: number; changed?: number; blocked?: number; failed?: number; cannot?: number; operationId?: string | null; resolution?: Resolution | null },
  now: Date,
): OutcomeSummary {
  const inspected = s.inspected ?? 0;
  const blocked = s.blocked ?? 0;
  const failed = s.failed ?? 0;
  const changed = s.changed ?? 0;
  const cannot = s.cannot ?? 0;
  const empty = s.status === "completed" || s.status === "needs_permission" ? emptyOf({ objective, inspected, counts: { blocked, failed, changed, cannot_analyze: cannot }, resolution: s.resolution ?? null }) : null;
  const status: OutcomeStatus =
    s.status === "awaiting_approval"
      ? "waiting_approval"
      : s.status === "failed"
        ? "failed"
        : s.status === "needs_permission" || s.status === "awaiting_clarification"
          ? "blocked"
          : s.status === "partial" || s.status === "needs_attention"
            ? "partial"
            : empty
              ? "empty"
              : "done";
  return { objective, status, empty, inspected, changed, preserved: 0, blocked, failed, operationId: s.operationId ?? null, at: now.toISOString() };
}

export function diagnostics(state: TaskState, r: Resolution | null, counts: Record<string, number>, route: RouteOut | null, cid: string): DiagnosticsCard {
  return {
    objective: state.objective,
    accounts: r?.accounts ?? [],
    filters: { platforms: state.platforms, contentType: state.contentType ?? null, statuses: state.statuses, range: state.range ?? null },
    counts,
    correlationId: cid,
    route: route ? { kind: route.kind, source: route.source, confidence: route.confidence } : null,
  };
}

export const cardsFor = (x: { scheduled?: ScheduledCard | null; resolution?: Resolution | null; diagnostics?: DiagnosticsCard | null }): TaskCards => ({
  ...(x.scheduled ? { scheduled: x.scheduled } : {}),
  ...(x.resolution ? { resolution: x.resolution } : {}),
  ...(x.diagnostics ? { diagnostics: x.diagnostics } : {}),
});

/** Wording about posts that already exist. Making something new ("create a reel about…") is the planner's. */
const EXISTING_WORDS = /\b(?:scheduled|existing|upcoming|already|calendar|captions?|hashtags?|descriptions?|titles?|my (?:posts|reels|videos|shorts|drafts)|(?:the|these|those|them|all) (?:posts|reels|videos|shorts|drafts))\b/i;
const MAKE_NEW = /\b(?:create|make|film|record|shoot)\s+(?:a|an|me|some|new)\b|\bnew\s+(?:posts?|reels?|videos?|shorts?)\b|\bplan\s+(?:my|our|the|some)?\s*(?:content|posts|week|month|calendar)\b/i;
const EDIT = /\b(?:fix|edit|change|update|move|reschedule|remove|delete|add|replace|rewrite|attach|spread)\b/i;

/**
 * DECISIONS 5 / REVIEW2 S1: when the model can't help (off, used up, no answer, a bad shape), a message about existing
 * posts is still never handed to the content planner: it is answered honestly instead.
 */
export function unreadAboutPosts(text: string): boolean {
  return ((looksOperational(text) && EDIT.test(text)) || EXISTING_WORDS.test(text)) && !MAKE_NEW.test(text);
}
