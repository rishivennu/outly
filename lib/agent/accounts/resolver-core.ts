/**
 * R1595: the one account resolver (pure). Every "which accounts" answer in the agent comes from here: the chat's
 * pick, "my Instagram", "all my connected accounts" and a typed handle (any case, @ optional, small typos). Each
 * account comes back with the state the creator can act on, never "disconnected" unless the account row says so.
 */
import type { Platform } from "../../domain";
import type { AccountLimits } from "../policy-core";
import { agentMayDo, type OnceGrant, type OpPerm } from "../operations-core";
import type { AgentPermissions } from "../types";
import type { AccountAction, AccountRef, AccountState, Resolution, ResolvedAccount } from "../contract";

export type AccountRow = { id: string; platform: string; username: string | null; displayName: string | null; status: string };

export type ResolveScope = {
  /** The agent settings' account and platform limits. */
  limits: (AccountLimits & Pick<AgentPermissions, "grants">) | null;
  /** AgentConversation.accountIds; null = the agent-permitted set. */
  pick: string[] | null;
  /** R1628: the kind of work asked for, and this task's one-time yes: an account can be open to one and not the other. */
  op?: OpPerm;
  once?: OnceGrant | null;
  /** What the agent lacks on an account for this objective (capability cells); empty = nothing. */
  missingOf?: (a: AccountRow) => string[];
};

const allowed = (a: AccountRow, s: ResolveScope) => agentMayDo(null, s.limits, a, s.op ?? "read", s.once);

export const normHandle = (s: string | null | undefined): string => (s ?? "").trim().replace(/^@+/, "").toLowerCase().replace(/\s+/g, "");

/** Damerau-Levenshtein (optimal string alignment) distance. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m || !n) return m || n;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[m]![n]!;
}

/** DECISIONS 3: at most 2 edits, at most 1 when either the typed name or the handle is under 6 characters. */
export const typoLimit = (typed: string, candidate?: string): number => (Math.min(normHandle(typed).length, candidate === undefined ? Infinity : normHandle(candidate).length) < 6 ? 1 : 2);

const handleOf = (a: AccountRow) => a.username || a.displayName || a.platform;
const namesOf = (a: AccountRow) => [normHandle(a.username), normHandle(a.displayName)].filter(Boolean);

export function stateOf(a: AccountRow, s: ResolveScope): { state: AccountState; action?: AccountAction; missing?: string[] } {
  if (a.status === "disconnected") return { state: "not_connected", action: "connect" };
  if (a.status === "needs_reconnect") return { state: "needs_reconnect", action: "reconnect" };
  if (!allowed(a, s)) return { state: "agent_denied", action: "grant_access" };
  if (s.pick?.length && !s.pick.includes(a.id)) return { state: "not_selected", action: "select_account" };
  const missing = s.missingOf?.(a) ?? [];
  if (missing.length) return { state: "missing_permission", action: "grant_access", missing };
  return { state: "ready" };
}

function view(a: AccountRow, s: ResolveScope, matchedFrom?: string): ResolvedAccount {
  const st = stateOf(a, s);
  return { id: a.id, platform: a.platform as Platform, handle: handleOf(a), state: st.state, ...(st.action ? { action: st.action } : {}), ...(st.missing ? { missing: st.missing } : {}), ...(matchedFrom ? { matchedFrom } : {}) };
}

export type HandleMatch = { kind: "exact" | "typo" | "part"; hits: AccountRow[] } | { kind: "none"; nearest: AccountRow[] };

/** A typed handle against the accounts (already narrowed to the platform when one was named). Exact wins over a typo. */
export function matchHandle(typed: string, rows: AccountRow[]): HandleMatch {
  const k = normHandle(typed);
  if (!k) return { kind: "none", nearest: [] };
  const exact = rows.filter((a) => namesOf(a).includes(k));
  if (exact.length) return { kind: "exact", hits: exact };
  // "Curious Minds Telugu" and "curiousminds.telugu" are one name: spaces, dots and dashes are how it is written, not what it is.
  const plain = (n: string) => n.replace(/[._-]+/g, "");
  const same = plain(k).length >= 4 ? rows.filter((a) => namesOf(a).some((n) => plain(n) === plain(k))) : [];
  if (same.length) return { kind: "exact", hits: same };
  const scored = rows
    .map((a) => ({ a, d: Math.min(...namesOf(a).map((n) => editDistance(k, n)), Number.MAX_SAFE_INTEGER), ok: namesOf(a).some((n) => editDistance(k, n) <= typoLimit(k, n)) }))
    .sort((x, y) => x.d - y.d);
  const close = scored.filter((x) => x.ok);
  // DECISIONS 3: one name within the limit is used (the same handle on two platforms is one name); two distinct
  // names within it, even at different distances, are a question, never a silent pick.
  if (close.length) return { kind: "typo", hits: close.map((x) => x.a) };
  // R1628: "curious minds" for curiousminds_telugu: the start of a name, long enough to mean it, with one slip allowed.
  if (k.length >= PART_MIN) {
    const begins = rows.filter((a) => namesOf(a).some((n) => n.length > k.length && (n.startsWith(k) || [0, 1, -1].some((o) => editDistance(k, n.slice(0, k.length + o)) <= 1))));
    if (begins.length) return { kind: "part", hits: begins };
  }
  return { kind: "none", nearest: scored.slice(0, 3).map((x) => x.a) };
}

const PART_MIN = 6;
const onPlatforms = (rows: AccountRow[], ps: Platform[]) => (ps.length ? rows.filter((a) => (ps as string[]).includes(a.platform)) : rows);

/**
 * `rows`: the owner's accounts inside the member's own scope (a member never learns of the others).
 * An explicit handle never broadens: only the accounts it names come back, with no restricted list.
 */
export function resolveRefs(rows: AccountRow[], refs: AccountRef[], s: ResolveScope): Resolution {
  const platforms = refs.flatMap((r) => (r.kind === "platform" ? [r.platform] : []));
  const handles = refs.filter((r): r is Extract<AccountRef, { kind: "handle" }> => r.kind === "handle");
  if (handles.length) {
    const accounts: ResolvedAccount[] = [];
    // R1628: a named account is used for this request even when the chat is set to others; the reply says so.
    const named: ResolveScope = { ...s, pick: null };
    const choices: ResolvedAccount[] = [];
    const nearest: ResolvedAccount[] = [];
    const unresolved: string[] = [];
    for (const h of handles) {
      const pool = onPlatforms(rows, h.platform ? [h.platform] : platforms);
      const m = matchHandle(h.text, pool);
      if (m.kind === "none") {
        unresolved.push(h.text);
        nearest.push(...m.nearest.filter((a) => a.status !== "disconnected").map((a) => view(a, named)));
        continue;
      }
      const distinct = new Set(m.hits.map((a) => normHandle(handleOf(a))));
      if (distinct.size > 1) {
        choices.push(...m.hits.map((a) => view(a, named)));
        continue;
      }
      for (const a of m.hits) if (!accounts.some((x) => x.id === a.id)) accounts.push(view(a, named, m.kind === "exact" ? undefined : h.text));
    }
    // An ambiguous name is asked about with its choices as buttons; a name that wasn't found is still said (N13).
    const status: Resolution["status"] = choices.length ? "ambiguous" : unresolved.length ? "unresolved" : "resolved";
    const candidates = choices.length ? choices : nearest;
    return { status, accounts: status === "resolved" ? accounts : [], ...(candidates.length ? { candidates } : {}), ...(unresolved.length ? { unresolved } : {}), refs };
  }
  const live = onPlatforms(rows, platforms).filter((a) => a.status !== "disconnected");
  if (refs.some((r) => r.kind === "all_connected")) return { status: "resolved", accounts: live.map((a) => view(a, s)), refs };
  // "attached", "selected", "this", a platform or nothing: the chat's pick, else what the agent settings allow.
  const inScope = (a: AccountRow) => (s.pick?.length ? s.pick.includes(a.id) : allowed(a, s));
  const accounts = live.filter(inScope).map((a) => view(a, s));
  const restricted = live.filter((a) => !inScope(a)).map((a) => view(a, s));
  return { status: accounts.length || !restricted.length ? "resolved" : "unresolved", accounts, ...(restricted.length ? { restricted } : {}), refs };
}

export const readyIds = (r: Resolution): string[] => r.accounts.filter((a) => a.state === "ready").map((a) => a.id);

const at = (h: string) => (/\s/.test(h) ? h : `@${h.replace(/^@+/, "")}`);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);

const DENIED = (h: string) => `${h} is connected, but the agent isn't allowed to use it yet.`;

/** One account's state in words (DECISIONS 2). Null when it is ready. */
export function stateText(a: ResolvedAccount): string | null {
  const h = at(a.handle);
  switch (a.state) {
    case "ready":
      return null;
    case "not_connected":
      return `${h} is disconnected. Connect it again to use it with the agent.`;
    case "needs_reconnect":
      return `${h} needs reconnecting before the agent can use it.`;
    case "not_selected":
      return a.action === "grant_access" ? DENIED(h) : `${h} is connected, but this chat is set to other accounts. Select it to use it here.`;
    case "agent_denied":
      return DENIED(h);
    case "missing_permission":
      return `${h} is connected, but the agent isn't allowed to ${a.missing?.length ? a.missing.join(", ").replace(/_/g, " ") : "do that"} on it yet.`;
  }
}

/** What to say before (or instead of) the answer: typo matches, accounts that can't be used, a question, or not found. */
export function resolutionText(r: Resolution): string {
  const typed = r.refs.flatMap((x) => (x.kind === "handle" ? [x.text] : []));
  if (r.status === "ambiguous") {
    const missed = r.unresolved?.length ? ` I couldn't find a connected account called ${list(r.unresolved.map(at))}.` : "";
    return `Which account did you mean: ${list((r.candidates ?? []).map((a) => `${at(a.handle)} (${a.platform})`))}?${missed}`;
  }
  if (r.status === "unresolved") {
    if (!typed.length) return "None of the accounts the agent may use are in this chat yet.";
    const near = (r.candidates ?? []).map((a) => at(a.handle));
    return `I couldn't find a connected account called ${list((r.unresolved?.length ? r.unresolved : typed).map(at))}.${near.length ? ` Closest: ${[...new Set(near)].join(", ")}.` : ""}`;
  }
  const bits: string[] = [];
  const fuzzy = r.accounts.find((a) => a.matchedFrom);
  if (fuzzy) bits.push(`Showing ${at(fuzzy.handle)} (closest match to '${fuzzy.matchedFrom}').`);
  const seen = new Set<string>();
  for (const a of r.accounts) {
    const t = stateText(a);
    if (t && !seen.has(t)) {
      seen.add(t);
      bits.push(t);
    }
  }
  return bits.join(" ");
}

/**
 * REVIEW2 S2: "reconnect my Instagram", "which accounts are connected?". Every account the message names (all of the
 * member's when it names none), disconnected ones included, each with the state and the action that fixes it.
 */
export function connectionsOf(rows: AccountRow[], refs: AccountRef[], s: ResolveScope): Resolution {
  if (refs.some((r) => r.kind === "handle")) return resolveRefs(rows, refs, s);
  const platforms = refs.flatMap((r) => (r.kind === "platform" ? [r.platform] : []));
  return { status: "resolved", accounts: onPlatforms(rows, platforms).map((a) => view(a, s)), refs };
}

export function connectionsText(r: Resolution, platforms: readonly Platform[] = []): string {
  if (r.status !== "resolved") return resolutionText(r);
  if (!r.accounts.length) return platforms.length ? `You have no ${platforms.join(" or ")} account connected yet. Connect one in Settings, Accounts.` : "You have no accounts connected yet. Connect one in Settings, Accounts.";
  const ready = r.accounts.filter((a) => a.state === "ready");
  const bits = ready.length ? [`The agent can use ${list(ready.map((a) => `${at(a.handle)} (${a.platform})`))}.`] : [];
  for (const a of r.accounts) {
    const t = stateText(a);
    if (t) bits.push(t);
  }
  if (ready.length === r.accounts.length) bits.push(ready.length === 1 ? "It is connected and needs nothing." : "They are all connected and need nothing.");
  return bits.join(" ");
}
