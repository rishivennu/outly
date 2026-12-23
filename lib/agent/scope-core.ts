/**
 * R1574: a chat's account scope and the quick automation mode, with no database and no React in them (the API, the
 * engine, the control bar and the tests share these). The scope of a chat narrows what the agent settings allow for
 * that chat; it never grants. null (or an empty pick) = every account the agent may use.
 */
import { PLATFORM_META, PLATFORMS, type Platform } from "../domain";
import { bareHandle, fmtHandle } from "../handle";
import { agentMayUse, NO_ACCOUNT, type AccountLimits } from "./policy-core";
import type { Autonomy, ReplyMode } from "./types";
import type { AccountCapsView } from "./views";

export const MAX_SCOPE = 50;

const nameOf = (p: string) => (PLATFORM_META as Record<string, { name: string } | undefined>)[p]?.name ?? p;

/* ------------------------------------------------------------------ stored scope */

/** AgentConversation.accountIds to a list. Unreadable, empty or not a list of ids: null (all). */
export function parseScope(raw: string | null | undefined): string[] | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return null;
    const ids = [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 64))].slice(0, MAX_SCOPE);
    return ids.length ? ids : null;
  } catch {
    return null;
  }
}

/** A pick to store: no pick = null (all). */
export const storeScope = (ids: readonly string[] | null | undefined): string | null => {
  const clean = [...new Set((ids ?? []).filter((x) => typeof x === "string" && x.length > 0))].slice(0, MAX_SCOPE);
  return clean.length ? JSON.stringify(clean) : null;
};

/**
 * The stored pick kept to the accounts that still exist for this person. A pick that had ids and lost them all keeps
 * only NO_ACCOUNT, so a removed account never turns a narrow chat into "every account".
 */
export function liveScope(stored: string[] | null, owned: ReadonlySet<string>): string[] | null {
  if (!stored) return null;
  const kept = stored.filter((id) => owned.has(id));
  return kept.length ? kept : [NO_ACCOUNT];
}

/* ------------------------------------------------------------------ "switch to my YouTube account" */

export type ScopeAccount = { id: string; platform: string; handle: string | null; displayName: string | null };

export type ScopeSwitch =
  | { kind: "all" }
  | { kind: "set"; ids: string[] }
  /** More than one account fits: the agent asks which, and the scope stays as it is. */
  | { kind: "ask"; text: string }
  /** It names something no account is: said in plain words, the scope stays as it is. */
  | { kind: "missing"; text: string };

const PLATFORM_WORDS: Record<string, Platform> = {
  instagram: "instagram", insta: "instagram", ig: "instagram",
  youtube: "youtube", "you tube": "youtube", yt: "youtube",
  facebook: "facebook", fb: "facebook",
  linkedin: "linkedin", "linked in": "linkedin",
  x: "x", twitter: "x",
  tiktok: "tiktok", "tik tok": "tiktok",
  threads: "threads",
  bluesky: "bluesky",
  telegram: "telegram",
};

const LEAD = /^(?:(?:ok|okay|please|pls|now|and|then|hey|alright|right),?\s+)+/;
const TAIL = /\s+(?:please|now|instead|from now on|for now|for this chat|in this chat|going forward|only|as well|too|also)$/;
const SET = /^(?:switch(?: over| back)? to|change (?:the )?(?:scope|accounts?) to|set (?:the )?(?:scope|accounts?) to|use only|only use|just use|use|work on|work with|focus on|stick to|scope (?:this |it )?to|limit (?:this |it )?to|only|just)\s+(.+)$/;
const ADD = /^(?:also )?(?:include|add)\s+(.+)$/;
const DROP = /^(?:remove|drop|exclude|leave out|stop using)\s+(.+)$/;
const ALL = /^(?:(?:all|every)(?: of)?(?: (?:my|the|our))?(?: (?:connected|outlly|authori[sz]ed))?(?: (?:accounts?|platforms?|channels?|profiles?|them))?|everything|every platform|every account)$/;
const NOUN = /\s+(accounts?|channels?|profiles?|pages?|handles?)$/;

type Item = { ids: string[] } | { ask: string } | { missing: string } | null;

/** The shape of a scope message ("use ...", "only ...", "include ...", "remove ..."), before any account is looked up. */
export function scopeVerb(text: string): { mode: "set" | "add" | "drop"; target: string } | null {
  let s = text.toLowerCase().replace(/[\s.!]+$/, "").replace(/\s+/g, " ").trim();
  if (!s || s.length > 120 || /[\n?]/.test(s)) return null;
  s = s.replace(LEAD, "");
  for (let i = 0; i < 3 && TAIL.test(s); i++) s = s.replace(TAIL, "");
  const add = s.match(ADD);
  const drop = add ? null : s.match(DROP);
  const set = add || drop ? null : s.match(SET);
  const m = add ?? drop ?? set;
  if (!m) return null;
  return { mode: add ? "add" : drop ? "drop" : "set", target: m[1]!.trim() };
}

function listNames(xs: ScopeAccount[], max = 4): string {
  const names = xs.map((a) => `${fmtHandle(a.handle) || a.displayName || nameOf(a.platform)} on ${nameOf(a.platform)}`);
  if (names.length <= max) return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0] ?? "";
  return `${names.slice(0, max).join(", ")} or one of ${names.length - max} more`;
}

function resolveItem(raw: string, accounts: ScopeAccount[]): Item {
  let s = raw.trim().replace(/^(?:my|the|our|both|both of my)\s+/, "");
  const noun = s.match(NOUN);
  const singular = !!noun && !noun[1]!.endsWith("s");
  if (noun) s = s.slice(0, noun.index).trim();
  const at = s.match(/@([\w.-]+)/);
  let handle = at ? at[1]!.toLowerCase() : null;
  let rest = (at ? s.replace(at[0], " ") : s).replace(/\bon\b/g, " ").replace(/\s+/g, " ").trim();
  let platform: Platform | null = rest ? PLATFORM_WORDS[rest] ?? null : null;
  if (rest && !platform) {
    // "instagram bizwithrishi" or a bare handle without the "@".
    const words = rest.split(" ");
    const p = PLATFORM_WORDS[words[0]!];
    if (!handle && p && words.length === 2) (platform = p), (handle = words[1]!), (rest = "");
    else if (!handle && words.length === 1) (handle = rest), (rest = "");
    else return null;
  }
  if (!handle && !platform) return null;
  const pool = platform ? accounts.filter((a) => a.platform === platform) : accounts;
  if (handle) {
    const h = handle.replace(/^@+/, "");
    const hit = pool.filter((a) => bareHandle(a.handle).toLowerCase() === h || (a.displayName ?? "").trim().toLowerCase() === h);
    // A bare word that is no account's name was not a scope at all ("use emojis").
    if (!hit.length) return at || platform ? { missing: `I couldn't find @${h}${platform ? ` on ${nameOf(platform)}` : ""} among your accounts.` } : null;
    if (hit.length > 1) return { ask: `More than one account is called @${h}. Which one: ${listNames(hit)}?` };
    return { ids: [hit[0]!.id] };
  }
  if (!pool.length) return { missing: `You have no ${nameOf(platform!)} account connected.` };
  if (singular && pool.length > 1) return { ask: `You have ${pool.length} ${nameOf(platform!)} accounts. Which one: ${listNames(pool)}?` };
  return { ids: pool.map((a) => a.id) };
}

/**
 * A message that only changes which accounts this chat works on: "switch to my YouTube account", "only @handle",
 * "use all accounts", "work on Instagram and YouTube", "include Facebook as well", "remove X". Anything else (an
 * instruction that also asks for work, a word that is no account) is null and goes to the agent as before. `current`
 * is the chat's scope now (null = all), for "include" and "remove".
 */
export function scopeSwitch(text: string, accounts: ScopeAccount[], current: string[] | null): ScopeSwitch | null {
  const v = scopeVerb(text);
  if (!v) return null;
  const { mode, target } = v;
  if (ALL.test(target)) return mode === "drop" ? null : { kind: "all" };
  const parts = target.split(/\s*(?:,|\band\b|&|\+|\bplus\b)\s*/).filter(Boolean);
  if (!parts.length || parts.length > 8) return null;
  const ids: string[] = [];
  for (const p of parts) {
    const r = resolveItem(p, accounts);
    if (!r) return null;
    if ("ask" in r) return { kind: "ask", text: r.ask };
    if ("missing" in r) return { kind: "missing", text: r.missing };
    ids.push(...r.ids);
  }
  const order = (xs: Set<string>) => accounts.map((a) => a.id).filter((id) => xs.has(id));
  if (mode === "set") return { kind: "set", ids: order(new Set(ids)) };
  if (mode === "add") return current ? { kind: "set", ids: order(new Set([...current, ...ids])) } : { kind: "all" };
  const base = current ?? accounts.map((a) => a.id);
  const left = order(new Set(base.filter((id) => !ids.includes(id))));
  return left.length ? { kind: "set", ids: left } : { kind: "missing", text: "That would leave no accounts in this chat. Pick at least one, or say \"use all accounts\"." };
}

/** The one line the agent answers a scope switch with, and what it says about accounts it may not act on. */
export function scopeReply(sw: ScopeSwitch, accounts: ScopeAccount[], limits: AccountLimits | null, scope: readonly string[] | null = null): string {
  if (sw.kind === "ask" || sw.kind === "missing") return sw.text;
  if (sw.kind === "all") return "Working on: all accounts the agent may use. The next messages in this chat use them.";
  const chosen = accounts.filter((a) => sw.ids.includes(a.id));
  const name = (a: ScopeAccount) => `${fmtHandle(a.handle) || a.displayName || nameOf(a.platform)} on ${nameOf(a.platform)}`;
  const shown = chosen.slice(0, 4).map(name);
  const list = chosen.length > 4 ? `${shown.join(", ")} and ${chosen.length - 4} more` : shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : shown[0] ?? "";
  const off = chosen.filter((a) => !agentMayUse(scope, limits, { id: a.id, platform: a.platform }));
  const warn = off.length ? ` The agent isn't allowed to act on ${off.length === 1 ? name(off[0]!) : `${off.length} of them`} yet. Allow it in Settings, Permissions.` : "";
  return `Working on: ${list}. The next messages in this chat use ${chosen.length === 1 ? "it" : "them"}.${warn}`;
}

/* ------------------------------------------------------------------ the control bar */

type BarAccount = Pick<AccountCapsView, "accountId" | "platform" | "handle" | "displayName" | "status" | "caps">;

const shortName = (a: Pick<BarAccount, "handle" | "displayName" | "platform">) => fmtHandle(a.handle) || a.displayName || nameOf(a.platform);

/** What the account pill says: "All accounts", "@name", "Instagram · 3 accounts", "3 of 8 accounts". */
export function scopeText(accounts: BarAccount[], picked: readonly string[]): { text: string; long: string } {
  const chosen = accounts.filter((a) => picked.includes(a.accountId));
  if (!chosen.length) return { text: "All accounts", long: "All accounts the agent may use" };
  if (chosen.length === 1) return { text: shortName(chosen[0]!), long: `${shortName(chosen[0]!)} on ${nameOf(chosen[0]!.platform)}` };
  const platforms = [...new Set(chosen.map((a) => a.platform))];
  if (platforms.length === 1) {
    const t = `${nameOf(platforms[0]!)} · ${chosen.length} accounts`;
    return { text: t, long: t };
  }
  const t = `${chosen.length} of ${accounts.length} accounts`;
  return { text: t, long: `${t}: ${platforms.map(nameOf).join(", ")}` };
}

/** The platforms the pick sits on (none picked: none, which reads as All platforms). */
export const platformsOf = (accounts: Pick<BarAccount, "accountId" | "platform">[], picked: readonly string[]): Platform[] => {
  const on = new Set(accounts.filter((a) => picked.includes(a.accountId)).map((a) => a.platform));
  return PLATFORMS.filter((p) => on.has(p));
};

/**
 * Choosing platforms in the platform pill. Per platform chosen: the accounts already picked on it, or every account on
 * it when none is. A platform left out loses its accounts. No platform = All platforms = no pick.
 */
export function pickPlatforms(accounts: Pick<BarAccount, "accountId" | "platform">[], picked: readonly string[], platforms: readonly string[]): string[] {
  return platforms.flatMap((p) => {
    const on = accounts.filter((a) => a.platform === p).map((a) => a.accountId);
    const kept = on.filter((id) => picked.includes(id));
    return kept.length ? kept : on;
  });
}

export type AccountState = { key: "ready" | "reconnect" | "not_allowed" | "missing_scope"; label: string; fix: string | null };

/**
 * One account's badge. Connection first (a reconnect fixes everything else), then whether the agent settings let it
 * act there, then a platform permission it still lacks.
 */
export function accountState(a: BarAccount, limits: AccountLimits | null): AccountState {
  const cells = Object.values(a.caps ?? {});
  if (a.status === "needs_reconnect" || a.status === "disconnected" || cells.some((c) => c.state === "reconnect")) return { key: "reconnect", label: "Needs reconnect", fix: "Reconnect it in Accounts." };
  if (!agentMayUse(null, limits, { id: a.accountId, platform: a.platform })) return { key: "not_allowed", label: "Agent not allowed", fix: "Allow it in Settings, Permissions." };
  const gap = cells.find((c) => c.state === "permission_required");
  if (gap) return { key: "missing_scope", label: "Missing access", fix: gap.reason };
  return { key: "ready", label: "Connected", fix: null };
}

/** The accounts in this chat's scope (none picked: all of them) that need something before the agent can act. */
export function scopeIssues<A extends BarAccount>(accounts: A[], picked: readonly string[], limits: AccountLimits | null): { a: A; state: AccountState }[] {
  const inScope = picked.length ? accounts.filter((a) => picked.includes(a.accountId)) : accounts;
  return inScope.map((a) => ({ a, state: accountState(a, limits) })).filter((x) => x.state.key !== "ready");
}

/* ------------------------------------------------------------------ the mode pill */

export const AGENT_MODES = ["suggest", "approval", "autopilot"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

export const MODE_LINE: Record<AgentMode, { label: string; line: string }> = {
  suggest: { label: "Suggest", line: "Prepares suggestions and drafts. Nothing changes until you do it." },
  approval: { label: "Approval", line: "Prepares each change and waits for your yes." },
  autopilot: { label: "Autopilot", line: "Runs small, reversible changes and simple replies within your rules and limits. The rest still asks." },
};

/** The one mode the pill shows, from replyMode (autonomy is the detail under it in Settings). */
export const modeOf = (s: { replyMode: ReplyMode }): AgentMode => s.replyMode;

/** What picking a mode saves. Only these two fields: the on, paused and off control stays the header's. */
export function modePatch(mode: AgentMode): { replyMode: ReplyMode; autonomy: Autonomy } {
  if (mode === "autopilot") return { replyMode: "autopilot", autonomy: "auto_reversible" };
  return { replyMode: mode, autonomy: "ask" };
}

/** Why a mode can't be picked now, or null. */
export function modeBlock(mode: AgentMode, o: { canDecide: boolean; autopilot?: boolean }): string | null {
  if (!o.canDecide) return "Only the owner or a manager can change the mode.";
  if (mode === "autopilot" && o.autopilot === false) return "Autopilot is switched off by Outlly for now.";
  return null;
}

/* ------------------------------------------------------------------ Settings, Permissions */

/** "All accounts, including ones I connect later" or "Only these". ["none"] is "Only these" with none ticked. */
export const allowedChoice = (accounts: readonly string[]): { all: boolean; ids: string[] } =>
  accounts.length ? { all: false, ids: accounts.filter((x) => x !== NO_ACCOUNT) } : { all: true, ids: [] };

/** The list to save. "Only these" with none ticked is the explicit none, never [] (which means all). */
export const allowedValue = (all: boolean, ids: readonly string[]): string[] => (all ? [] : ids.length ? [...new Set(ids)] : [NO_ACCOUNT]);

/* ------------------------------------------------------------------ the composer line */

/** The composer's compact scope summary: "All accounts · Approval mode", "3 accounts · Suggest mode". */
export function scopeLine(picked: readonly string[], mode: AgentMode): string {
  const n = new Set(picked).size;
  return `${n === 0 ? "All accounts" : n === 1 ? "1 account" : `${n} accounts`} · ${MODE_LINE[mode].label} mode`;
}

/** Tick or untick a whole group (a platform, the visible search results): all of them on, or all of them off. */
export function toggleIds(picked: readonly string[], ids: readonly string[]): string[] {
  const all = ids.length > 0 && ids.every((x) => picked.includes(x));
  return all ? picked.filter((x) => !ids.includes(x)) : [...new Set([...picked, ...ids])];
}
