import "server-only";
import { db } from "../db";
import { isPlatform } from "../domain";
import { entitlements } from "../billing/entitlements";
import { creditsOut } from "../social/credits";
import { dmsOn, loadKeys } from "../social/keys";
import { isPracticeAccount } from "../social/registry";
import { capabilityRow, type CapAccount, type CapEnv } from "./capabilities-core";
import type { AgentSettingsView } from "./types";
import type { AccountCapsView } from "./views";

/**
 * R1410: every account the actor may use (team scope), newest state, with what the agent may do on each.
 * Disconnected accounts are left out (their rows only keep history). Never returns tokens.
 */
export async function accountCapabilities(ownerId: string, scope: string[] | null, settings: AgentSettingsView, now: Date): Promise<AccountCapsView[]> {
  const rows = await db.socialAccount.findMany({
    where: { userId: ownerId, status: { not: "disconnected" }, ...(scope ? { id: { in: scope } } : {}) },
    orderBy: { createdAt: "asc" },
    take: 50,
    select: { id: true, platform: true, platformUserId: true, username: true, displayName: true, avatar: true, status: true, tokenExpiresAt: true, refreshToken: true },
  });
  const accts = rows.filter((a) => isPlatform(a.platform));
  if (!accts.length) return [];
  await loadKeys();
  const platforms = [...new Set(accts.map((a) => a.platform))];
  const [ent, credits] = await Promise.all([
    entitlements(ownerId).catch(() => null),
    Promise.all(platforms.map(async (p) => [p, !!(await creditsOut(p as never))] as const)).then((xs) => new Map(xs)),
  ]);
  return accts.map((a) => {
    const platform = a.platform as AccountCapsView["platform"];
    const practice = isPracticeAccount(a);
    const acct: CapAccount = {
      id: a.id,
      platform,
      status: a.status,
      tokenExpired: !!a.tokenExpiresAt && a.tokenExpiresAt.getTime() <= now.getTime() && !a.refreshToken,
      practice,
    };
    const env: CapEnv = {
      creditsOut: credits.get(a.platform) ?? false,
      dmsOn: platform === "instagram" || platform === "facebook" ? dmsOn(platform) : false,
      onPlan: !(platform === "x" && ent && ent.xPostLimit < 0),
      planName: ent?.planName ?? null,
    };
    return {
      accountId: a.id,
      platform,
      handle: a.username || null,
      displayName: a.displayName,
      avatarUrl: a.avatar,
      practice,
      status: a.status,
      caps: capabilityRow(acct, env, settings.permissions),
    };
  });
}
