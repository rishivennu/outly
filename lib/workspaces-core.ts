/**
 * R1373: workspaces. A workspace is one client or brand inside an owner's studio: a name and the connected accounts
 * it covers. It is stored as a brand profile with its own key (R1246), so the workspace you switch into is the same
 * one Content Intelligence already reads. Switching into a workspace narrows the whole studio to its accounts.
 * Pure rules, so they are unit-tested without a database.
 */
import type { Scope } from "./profiles-core";

/** The workspace picked in the bar at the top of the studio (a brand profile key). No cookie = every workspace. */
export const WSP_COOKIE = "ol_wsp";
export const WORKSPACE_KEY_MAX = 100;

export type WorkspaceRow = { key: string; name: string; accountIds: string[] };
/** What the browser is told about a workspace: never the account ids, only how many there are. */
export type WorkspaceView = { key: string; name: string; accounts: number };

/** A cookie or body value worth looking up at all. The lookup itself is by owner and key, so this only refuses junk. */
export const isWorkspaceKey = (k: unknown): k is string => typeof k === "string" && k.length > 0 && k.length <= WORKSPACE_KEY_MAX && !/[\u0000-\u001f\s]/.test(k);

/**
 * The accounts someone inside a workspace works on: the workspace's accounts, cut down to their own when the owner
 * limited them to some. It can only ever shrink what `base` allows; a workspace with no accounts gives [] (nothing),
 * never null (everything).
 */
export function narrowScope(base: Scope, workspaceAccounts: readonly string[]): string[] {
  const ids = [...new Set(workspaceAccounts)];
  return base === null ? ids : ids.filter((id) => base.includes(id));
}

/**
 * The workspaces a person can switch into: all of them for the owner and for a member with every account; a member
 * limited to some accounts only sees the workspaces that hold one of theirs.
 */
export function visibleWorkspaces<W extends { accountIds: readonly string[] }>(list: readonly W[], base: Scope): W[] {
  return base === null ? [...list] : list.filter((w) => w.accountIds.some((id) => base.includes(id)));
}

/** By name, case-insensitive, then by key, so the list reads the same everywhere it is shown. */
export function sortWorkspaces<W extends { key: string; name: string }>(list: readonly W[]): W[] {
  const label = (w: W) => w.name.toLowerCase();
  return [...list].sort((a, b) => (label(a) < label(b) ? -1 : label(a) > label(b) ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** The member's own scope before any workspace narrowed it. Objects built before R1373 (tests, jobs) carry only `scope`. */
export const baseScopeOf = (u: { scope: Scope; baseScope?: Scope }): Scope => (u.baseScope === undefined ? u.scope : u.baseScope);

/**
 * What a new upload records: who sent it (the person signed in, not the studio's owner) and the workspace they were
 * in at the time. No workspace picked = null = shared with every workspace.
 */
export const fileOrigin = (u: { id: string; actor?: { id: string } | null; ws?: { key: string } | null }) => ({ uploadedById: u.actor?.id ?? u.id, workspaceKey: u.ws?.key ?? null });
