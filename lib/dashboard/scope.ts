import "server-only";
import { db } from "../db";
import type { SessionUser } from "../auth";
import { analyticsScope } from "../profiles";
import { inScope } from "../profiles-core";
import { entitlements } from "../billing/entitlements";
import { analyticsWindow } from "../billing/plan-rules";
import { narrowAccounts, type HomePick, type ScopeAccount } from "./home-pick-core";
import { PULSE_RANGES, type PulseRange } from "./pulse-core";

/** This person's accounts as the Home bar may offer them: a scoped member sees only theirs (R1606). */
export async function scopeAccounts(user: Pick<SessionUser, "id" | "scope">): Promise<ScopeAccount[]> {
  const rows = await db.socialAccount.findMany({ where: { userId: user.id }, select: { id: true, platform: true, status: true } });
  return rows.filter((a) => inScope(user.scope, a.id));
}

/** The longest range the plan allows, at most `want` (1096: Free reads 30 days, so 90 falls back to 30). */
export const rangeFor = (want: PulseRange, maxDays: number): PulseRange => (want <= maxDays ? want : ([...PULSE_RANGES].reverse().find((r) => r <= maxDays) ?? 7));

/**
 * R1606: the first paint of a remembered Home view: its range within the plan, its profiles within the scope.
 * Profiles no longer allowed fall back to the whole platform (the client drops a platform that is gone).
 */
export async function homeStart(user: Pick<SessionUser, "id" | "scope">, saved: HomePick, base: string[] | null): Promise<{ days: PulseRange; ids: string[] | null; pick: { platform: HomePick["platform"]; accounts: string[] } }> {
  const [ent, accts] = await Promise.all([entitlements(user.id), saved.accounts.length ? scopeAccounts(user) : Promise.resolve([])]);
  const days = rangeFor(saved.range, analyticsWindow(ent, saved.range).maxDays);
  const narrowed = saved.accounts.length ? narrowAccounts(saved.accounts, accts, base) : null;
  const ids = narrowed && accts.find((a) => a.id === narrowed[0])?.platform === saved.platform ? narrowed : null;
  return { days, ids: ids ?? base, pick: { platform: saved.platform, accounts: ids ?? [] } };
}

/**
 * R1606: the Analytics Home's account ids. Without a request (or with nothing usable in it) the analytics scope, as
 * before; with one, only the requested profiles that scope allows. `narrowed` says the request was honoured.
 */
export async function dashboardScope(user: Pick<SessionUser, "id" | "scope">, requested: readonly string[] | null): Promise<{ ids: string[] | null; narrowed: boolean }> {
  const base = await analyticsScope(user);
  if (!requested?.length) return { ids: base, narrowed: false };
  const ids = narrowAccounts(requested, await scopeAccounts(user), base);
  return ids ? { ids, narrowed: true } : { ids: base, narrowed: false };
}
