import { PLATFORM_META, type Platform } from "../domain";
import type { AccountState, SyncView, VaultItem, VaultQuery } from "./core";

/*
 * R1495: what the Content Vault screen says, kept apart from the React code so the switcher's rules and every
 * sentence can be tested. No server imports.
 */

/** An account as the switcher and the sync bar see it (a subset of lib/vault/list.ts VaultAccount). */
export type PickAccount = { id: string; platform: Platform; username: string; displayName: string | null; state: AccountState; mock: boolean; importable: boolean; note: string; sync: SyncView | null };

/** The switcher's pick. null = every account (all boxes ticked). [] = none ticked yet (the list still shows all). */
export type AccountPick = string[] | null;

export const accountName = (a: Pick<PickAccount, "displayName" | "username">) => a.displayName?.trim() || a.username;
export const handleOf = (a: Pick<PickAccount, "username">) => (a.username.startsWith("@") ? a.username : `@${a.username}`);

/** Back to "every account" when every box is ticked, so the pick never lists them all one by one. */
function settle(ids: string[], all: string[]): AccountPick {
  const keep = all.filter((id) => ids.includes(id));
  return keep.length === all.length && all.length > 0 ? null : keep;
}

export function isPicked(pick: AccountPick, id: string) {
  return pick === null || pick.includes(id);
}

export function toggleAccount(pick: AccountPick, id: string, accounts: Pick<PickAccount, "id">[]): AccountPick {
  const all = accounts.map((a) => a.id);
  const base = pick ?? all;
  return settle(base.includes(id) ? base.filter((x) => x !== id) : [...base, id], all);
}

/** A platform row ticks every account on it, or unticks them all when they already are. */
export function togglePlatform(pick: AccountPick, platform: Platform, accounts: Pick<PickAccount, "id" | "platform">[]): AccountPick {
  const all = accounts.map((a) => a.id);
  const mine = accounts.filter((a) => a.platform === platform).map((a) => a.id);
  const base = pick ?? all;
  const on = mine.every((id) => base.includes(id));
  return settle(on ? base.filter((id) => !mine.includes(id)) : [...new Set([...base, ...mine])], all);
}

export const platformState = (pick: AccountPick, platform: Platform, accounts: Pick<PickAccount, "id" | "platform">[]): "all" | "some" | "none" => {
  const mine = accounts.filter((a) => a.platform === platform);
  const n = mine.filter((a) => isPicked(pick, a.id)).length;
  return n === 0 ? "none" : n === mine.length ? "all" : "some";
};

/** The ids the list is asked for: none (every account) when nothing or everything is ticked. */
export const pickParam = (pick: AccountPick): string | null => (pick && pick.length ? pick.join(",") : null);

/** A link's ?accounts= read against the accounts this person really has; anything unknown is dropped. */
export function pickFromParam(raw: string[] | null, accounts: Pick<PickAccount, "id">[]): AccountPick {
  if (!raw?.length) return null;
  const known = raw.filter((id) => accounts.some((a) => a.id === id));
  return known.length ? settle(known, accounts.map((a) => a.id)) : null;
}

/** The switcher's button: All accounts, one account's name, All <platform>, or a count. */
export function pickLabel(pick: AccountPick, accounts: PickAccount[]): string {
  if (!pick || !pick.length) return "All accounts";
  const chosen = accounts.filter((a) => pick.includes(a.id));
  if (chosen.length === 1) return accountName(chosen[0]);
  const platforms = [...new Set(chosen.map((a) => a.platform))];
  if (platforms.length === 1 && accounts.filter((a) => a.platform === platforms[0]).length === chosen.length) return `All ${PLATFORM_META[platforms[0]].name}`;
  return `${chosen.length} accounts`;
}

export const pickCount = (pick: AccountPick, accounts: Pick<PickAccount, "id">[]) => {
  const n = pick === null ? accounts.length : pick.length;
  return `${n} of ${accounts.length} selected`;
};

/** Platforms in the order their first account was connected. */
export function platformGroups<A extends Pick<PickAccount, "platform">>(accounts: A[]): { platform: Platform; accounts: A[] }[] {
  const out: { platform: Platform; accounts: A[] }[] = [];
  for (const a of accounts) {
    const g = out.find((x) => x.platform === a.platform);
    if (g) g.accounts.push(a);
    else out.push({ platform: a.platform, accounts: [a] });
  }
  return out;
}

export function stateWord(a: Pick<PickAccount, "state" | "mock">): string | null {
  if (a.mock) return "Practice";
  if (a.state === "needs_reconnect") return "Reconnect";
  if (a.state === "disconnected") return "Disconnected";
  if (a.state === "removed") return "Removed";
  return null;
}

/* ---------------- account ticker (R1502) ---------------- */

type Scoped = Pick<PickAccount, "id" | "platform">;

/** The ids a platform pill covers: every account (All, null) or one platform's. */
export const scopeIds = (scope: Platform | null, accounts: Scoped[]) => (scope ? accounts.filter((a) => a.platform === scope) : accounts).map((a) => a.id);

/** The platform pill a pick opens on (a link's ?accounts=): the one platform every picked account is on, else All. */
export function scopeOf(pick: AccountPick, accounts: Scoped[]): Platform | null {
  if (!pick || !pick.length || platformGroups(accounts).length < 2) return null;
  const on = new Set(accounts.filter((a) => pick.includes(a.id)).map((a) => a.platform));
  return on.size === 1 ? [...on][0] : null;
}

/** True when the pick is the whole of the platform pill that is on, so no profile pill is pressed. */
export function wholeScope(pick: AccountPick, scope: Platform | null, accounts: Scoped[]): boolean {
  if (!pick || !pick.length) return true;
  const ids = scopeIds(scope, accounts);
  return ids.length === pick.length && ids.every((id) => pick.includes(id));
}

/** A platform pill shows every account on that platform; All (null) shows every account. */
export const tapPlatform = (scope: Platform | null, accounts: Scoped[]): AccountPick => (scope ? settle(scopeIds(scope, accounts), accounts.map((a) => a.id)) : null);

/**
 * A profile pill. From the whole of the platform pill it shows only that account; after that each tap adds or takes
 * one away, and taking the last one away goes back to the whole platform (or every account).
 */
export function tapProfile(pick: AccountPick, scope: Platform | null, id: string, accounts: Scoped[]): AccountPick {
  const cur = wholeScope(pick, scope, accounts) ? [] : (pick ?? []);
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  return next.length ? settle(next, accounts.map((a) => a.id)) : tapPlatform(scope, accounts);
}

/** The ticker's status line: how many accounts the vault is showing now. */
export function tickerWord(pick: AccountPick, scope: Platform | null, accounts: Scoped[]): string {
  const n = scopeIds(scope, accounts).length;
  const where = scope ? `${PLATFORM_META[scope].name} ` : "";
  if (!wholeScope(pick, scope, accounts)) return `Showing ${pick?.length ?? 0} of ${n} ${where}accounts`;
  if (n === 1) return scope ? `Showing your ${where}account` : "Showing your account";
  return `Showing all ${n} ${where}accounts`;
}

/* ---------------- list query in the address bar ---------------- */

export type ListState = Pick<VaultQuery, "filter" | "sort" | "platform"> & { q: string; from: string; to: string };

/** The page's own address for this view (what a refresh or a shared link opens on). Defaults are left out. */
export function listParams(s: ListState, pick: AccountPick, offset = 0): URLSearchParams {
  const p = new URLSearchParams();
  if (s.filter !== "all") p.set("filter", s.filter);
  if (s.sort !== "newest") p.set("sort", s.sort);
  if (s.q.trim()) p.set("q", s.q.trim());
  const ids = pickParam(pick);
  if (ids) p.set("accounts", ids);
  if (s.platform) p.set("platform", s.platform);
  if (s.from) p.set("from", s.from);
  if (s.to) p.set("to", s.to);
  if (offset) p.set("offset", String(offset));
  return p;
}

/** YYYY-MM-DD of a parsed date bound (parseVaultQuery keeps "to" as the day's last millisecond). */
export const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

/* ---------------- cards ---------------- */

export const STATUS_WORD: Record<VaultItem["status"], { label: string; tone: "good" | "warn" | "bad" | "info" | "muted" }> = {
  published: { label: "Published", tone: "good" },
  partial: { label: "Partly published", tone: "warn" },
  scheduled: { label: "Scheduled", tone: "info" },
  draft: { label: "Draft", tone: "muted" },
  publishing: { label: "Publishing", tone: "info" },
  failed: { label: "Failed", tone: "bad" },
  removed: { label: "Removed from the platform", tone: "muted" },
  imported: { label: "Published elsewhere", tone: "good" },
  unused: { label: "Not used yet", tone: "muted" },
};

export const SOURCE_WORD: Record<VaultItem["source"], string> = { outlly: "Via Outlly", external: "Imported", upload: "Upload" };

export const MEDIA_WORD: Record<VaultItem["mediaType"], string> = { video: "Video", image: "Photo", carousel: "Carousel", text: "Text", document: "Document" };

export const AVAILABILITY_WORD: Record<VaultItem["availability"], string> = {
  stored: "File in Outlly",
  available: "Original can be saved",
  unavailable: "No original file",
  unknown: "File not checked yet",
};

export const DATE_WORD: Record<VaultItem["dateKind"], string> = { published: "Posted", scheduled: "Scheduled for", edited: "Edited", uploaded: "Uploaded" };

/** Views, likes and comments the platform shared. A number it didn't share is left out, never shown as 0. */
export function metricBits(i: Pick<VaultItem, "views" | "likes" | "comments">, compact: (n: number) => string): string[] {
  const out: string[] = [];
  if (i.views !== null) out.push(`${compact(i.views)} ${i.views === 1 ? "view" : "views"}`);
  if (i.likes !== null) out.push(`${compact(i.likes)} ${i.likes === 1 ? "like" : "likes"}`);
  if (i.comments !== null) out.push(`${compact(i.comments)} ${i.comments === 1 ? "comment" : "comments"}`);
  return out;
}

/** What a card says when there is no picture to show: why, in a few words. */
export function placeholderWord(i: Pick<VaultItem, "mediaType" | "source" | "thumb">): string {
  if (i.mediaType === "text") return "Words only";
  if (i.mediaType === "document") return "Document";
  if (i.source === "external") return "No cover shared";
  return "No preview";
}

/* ---------------- sync bar ---------------- */

export const syncActive = (s: SyncView | null) => !!s && (s.status === "queued" || s.status === "running");

/** One account's line in the sync bar. `time` formats an ISO time in the person's own zone. */
export function syncLine(a: PickAccount, time: (iso: string) => string): string {
  if (!a.importable) return a.note;
  if (a.state !== "connected") return `Reconnect ${handleOf(a)} in Accounts to import its posts.`;
  const s = a.sync;
  if (!s || s.status === "idle") return "Not imported yet.";
  if (s.status === "queued") return "Waiting to start...";
  if (s.status === "running") {
    const n = s.imported;
    return `Importing: ${n} ${n === 1 ? "post" : "posts"} so far${s.total ? ` of about ${s.total}` : ""}...`;
  }
  if (s.status === "cooldown") return s.message ?? `${PLATFORM_META[a.platform].name} asked Outlly to slow down. The import goes on${s.cooldownUntil ? ` after ${time(s.cooldownUntil)}` : " shortly"}.`;
  if (s.status === "failed") return s.message ?? "The import stopped. What was imported so far stays here.";
  return s.lastSuccessAt ? `Up to date. Last synced ${time(s.lastSuccessAt)}.` : "Up to date.";
}

/** Why "Sync now" didn't start an account (POST /api/content-library/sync `reason`). */
export function skipWord(reason: string, a: Pick<PickAccount, "platform" | "username" | "note">, cooldownUntil: string | null, time: (iso: string) => string): string {
  const name = PLATFORM_META[a.platform].name;
  switch (reason) {
    case "NOT_SUPPORTED":
      return a.note;
    case "PRACTICE":
      return "A practice account has no posts of its own to import.";
    case "NEEDS_RECONNECT":
      return `Reconnect ${handleOf(a)} in Accounts, then sync again.`;
    case "RUNNING":
      return `${handleOf(a)} is importing already.`;
    case "COOLDOWN":
      return `${name} asked Outlly to slow down. Sync ${handleOf(a)} again${cooldownUntil ? ` after ${time(cooldownUntil)}` : " in a few minutes"}.`;
    case "RECENT":
      return `${handleOf(a)} was synced a moment ago.`;
    default:
      return `${handleOf(a)} didn't start.`;
  }
}

/* ---------------- republish ---------------- */

/** One draft holds every account that was picked (R1492), so this only says how many it goes out on. */
export function draftWord(accounts: number) {
  return accounts === 1 ? "Draft made. Opening it in the composer..." : `Draft made for ${accounts} accounts. Opening it in the composer...`;
}
