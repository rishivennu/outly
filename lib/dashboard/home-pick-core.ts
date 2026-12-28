/**
 * R1606: the Analytics Home's remembered view (date range + platform / profiles), per browser and workspace, in one
 * cookie so the server paints the picked view first (no flash of "all"). Anything odd reads as no pick.
 * Tested in tests/round-1606-home-core.test.ts.
 */
import { isPlatform, type Platform } from "../domain";
import { isPulseRange, type PulseRange } from "./pulse-core";

export const HOME_PICK_COOKIE = "outly-home-pick";
export const HOME_PICK_MAX_IDS = 40;
export type HomePick = { range: PulseRange; platform: Platform | null; accounts: string[] };
export const HOME_NO_PICK: HomePick = { range: 7, platform: null, accounts: [] };

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function serializePick(owner: string, p: HomePick): string {
  return ["v1", owner, String(p.range), p.platform ?? "-", p.accounts.slice(0, HOME_PICK_MAX_IDS).join("~")].join(".");
}

/** The pick saved for `owner`, or null (another workspace, an old format, a tampered value). */
export function parsePick(raw: string | null | undefined, owner: string): HomePick | null {
  if (!raw || raw.length > 4096) return null;
  let v = raw;
  try { v = decodeURIComponent(raw); } catch { return null; }
  const [ver, who, r, pl, ids = "", ...rest] = v.split(".");
  if (ver !== "v1" || who !== owner || rest.length) return null;
  const range = Number(r);
  if (!isPulseRange(range)) return null;
  const platform = pl === "-" ? null : isPlatform(pl) ? pl : undefined;
  if (platform === undefined) return null;
  const accounts = ids ? ids.split("~") : [];
  if (accounts.length > HOME_PICK_MAX_IDS || accounts.some((a) => !ID.test(a))) return null;
  if (!platform && accounts.length) return null;
  return { range, platform, accounts: [...new Set(accounts)] };
}

export type ScopeAccount = { id: string; platform: string; status: string };

/**
 * The profiles a request may narrow to: only this person's live accounts (already scope-filtered), inside the
 * analytics scope when there is one, all on one platform. Null = nothing usable, so the caller keeps its base scope
 * and a request can never widen what someone may see.
 */
export function narrowAccounts(requested: readonly string[], allowed: readonly ScopeAccount[], base: readonly string[] | null): string[] | null {
  const ok = new Map(allowed.filter((a) => a.status !== "disconnected" && (!base || base.includes(a.id))).map((a) => [a.id, a.platform]));
  const ids = [...new Set(requested)].filter((id) => ok.has(id)).slice(0, HOME_PICK_MAX_IDS);
  if (!ids.length) return null;
  const plats = new Set(ids.map((id) => ok.get(id)));
  return plats.size === 1 ? ids.sort() : null;
}

/** The ids query value for /api/dashboard?accounts=, sorted so one pick is one cache entry. */
export const accountsParam = (ids: readonly string[]) => [...ids].sort().join(",");
