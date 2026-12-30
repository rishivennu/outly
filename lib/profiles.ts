import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { db } from "./db";
import { HttpError } from "./http";
import { getCurrentUser, type SessionUser } from "./auth";
import { WS_COOKIE } from "./team/roles";
import { isPlatform, type Platform } from "./domain";
import { isPracticeAccount } from "./social/registry";
import { inScope, pickAccount, postAccountWhere, postInScope, profileOnline, type Scope } from "./profiles-core";
import { baseScopeOf } from "./workspaces-core";
import { apiPrincipal } from "./api-principal";
import { viewingNow } from "./view-as-guard";
import { ALL_PROFILES, readPick } from "./accounts-bar-core";

/**
 * Pro Multi-Account Manager (1037). A "profile" is one connected account. The one picked on Home lives in
 * this cookie (a SocialAccount id), so it survives reloads and new tabs; it is only trusted after it is
 * checked against the accounts this person may see in this workspace.
 */
export const ACCT_COOKIE = "ol_acct";

export type ProfileView = {
  id: string;
  platform: Platform;
  username: string;
  displayName: string | null;
  avatar: string | null;
  status: string;
  online: boolean;
  mock: boolean;
  scheduled: number;
};

/** Profiles this person may work on, oldest first. One query for the accounts, one for scheduled counts. */
export const listProfiles = cache(async (ownerId: string, scope: Scope): Promise<ProfileView[]> => {
  const rows = await db.socialAccount.findMany({
    where: { userId: ownerId, status: { not: "disconnected" }, ...(scope ? { id: { in: scope } } : {}) },
    orderBy: { createdAt: "asc" },
  });
  const accts = rows.filter((a) => isPlatform(a.platform));
  if (!accts.length) return [];
  const counts = await db.postTarget.groupBy({
    by: ["socialAccountId"],
    where: { socialAccountId: { in: accts.map((a) => a.id) }, post: { status: "scheduled" } },
    _count: { _all: true },
  });
  const n = new Map(counts.map((c) => [c.socialAccountId, c._count._all]));
  return accts.map((a) => ({
    id: a.id,
    platform: a.platform as Platform,
    username: a.username,
    displayName: a.displayName,
    avatar: a.avatar,
    status: a.status,
    online: profileOnline(a),
    mock: isPracticeAccount(a),
    scheduled: n.get(a.id) ?? 0,
  }));
});

/** The picked profile, if it is still one this person may see. Null = all profiles. */
export async function activeProfile(user: Pick<SessionUser, "id" | "scope">, list?: ProfileView[]) {
  if (apiPrincipal()) return null; // R1424: an API call has no picked profile
  // R1494: while an admin views as a creator, the pick in this browser is the admin's own, not the creator's. The
  // switcher already ignores it there (app/(studio)/layout.tsx), so the numbers and lists do too: View as shows the
  // creator's whole studio. Without this, an admin viewing their own creator account saw one account's numbers
  // under "All platforms". Same signal as the View as write guard; false at once when nobody is viewing.
  if (await viewingNow()) return null;
  const id = (await cookies()).get(ACCT_COOKIE)?.value;
  if (!id) return null;
  const all = list ?? (await listProfiles(user.id, user.scope));
  return all.find((p) => p.id === id) ?? null;
}

/** Prisma filter for posts under the current profile pick and member scope. */
export async function postFilter(user: Pick<SessionUser, "id" | "scope">) {
  const list = await listProfiles(user.id, user.scope);
  const active = await activeProfile(user, list);
  // listProfiles is oldest first, so the first connected one on a platform is its default (see pickAccount).
  const isDefault = !!active && (list.find((p) => p.platform === active.platform && p.status === "connected") ?? list.find((p) => p.platform === active.platform))?.id === active.id;
  return { active, where: postAccountWhere(active?.id ?? null, user.scope, isDefault ? active!.platform : null), accountIds: active ? [active.id] : user.scope };
}

/**
 * The scope of whoever is making this request, when they act inside `ownerId`'s workspace as a member.
 * Owners, background jobs and tests get null (no restriction), and pay nothing: without the workspace
 * cookie there is no lookup at all.
 */
export async function requestScope(ownerId: string): Promise<Scope> {
  // R1424: an API call carries its key's person instead of the workspace cookie. Asked about another studio, it
  // reaches no account there ([]), never every account (null).
  const p = apiPrincipal();
  if (p) return p.id === ownerId ? baseScopeOf(p) : [];
  let ws: string | undefined;
  try {
    ws = (await cookies()).get(WS_COOKIE)?.value;
  } catch {
    return null; // not inside a request (worker, script)
  }
  if (!ws || ws !== ownerId) return null;
  const u = await getCurrentUser();
  // R1373: the member's own scope, not the workspace they are looking at. A link to a post in another workspace
  // (a notification, an email) still opens for anyone who may work on its accounts; only the lists are narrowed.
  return u && u.id === ownerId ? baseScopeOf(u) : null;
}

/** Throws the same 404 as a missing post, so a member can't probe for posts outside their accounts. */
export async function assertPostScope(ownerId: string, targets: { socialAccountId: string | null }[]) {
  const scope = await requestScope(ownerId);
  if (!postInScope(targets, scope)) throw new HttpError(404, "We couldn't find that post.");
  return scope;
}

const ownAccounts = (ownerId: string) => db.socialAccount.findMany({ where: { userId: ownerId, status: { not: "disconnected" } }, orderBy: { createdAt: "asc" } });

/**
 * Which account each destination of a saved post is tied to. Returns only the changes: a destination that
 * already has an account keeps it unless the client named another. A new one takes the active profile on its
 * platform; a member limited to some accounts always gets one of theirs (or a 403 when they have none there).
 * Owners with nothing picked stay untied, and launch uses the platform default, exactly as before 1037.
 */
export async function pinTargets(user: Pick<SessionUser, "id" | "scope"> & { baseScope?: Scope; ws?: { name: string } | null }, wants: { platform: string; accountId?: string | null }[], existing: Record<string, string | null>) {
  const active = await activeProfile(user);
  // R1373: an account named outright is checked against what the person may work on at all, so a post from another
  // workspace keeps saving; an account picked for them comes from the workspace they are in (user.scope).
  const base = baseScopeOf(user);
  const need = wants.some((w) => w.accountId || (!existing[w.platform] && (user.scope || active?.platform === w.platform)));
  if (!need) return {} as Record<string, string>;
  const all = await ownAccounts(user.id);
  const out: Record<string, string> = {};
  for (const w of wants) {
    if (w.accountId) {
      const a = all.find((x) => x.id === w.accountId && x.platform === w.platform);
      if (!a || !inScope(base, a.id)) throw new HttpError(403, "That account isn't one you can post to here.", "ROLE");
      out[w.platform] = a.id;
      continue;
    }
    if (existing[w.platform]) continue;
    if (active && active.platform === w.platform) {
      out[w.platform] = active.id;
      continue;
    }
    if (user.scope) {
      const a = pickAccount(w.platform, null, all, user.scope);
      // In a workspace with no account on that platform, the fix is the workspace, not the owner's sharing.
      if (!a && user.ws && pickAccount(w.platform, null, all, base)) throw new HttpError(403, `${user.ws.name} has no account on that platform. Switch to All workspaces, or add the account to this workspace in Settings.`, "WORKSPACE");
      if (!a) throw new HttpError(403, "You don't have access to an account on that platform here. Ask the owner to share one with you.", "ROLE");
      out[w.platform] = a.id;
    }
  }
  return out;
}

/**
 * R1492: the accounts a save names for several destinations on one platform. Each must be this person's own (the
 * studio's), on that platform, and one they may work on at all (the same check as a named account in pinTargets).
 * A disconnected one is only kept where this post already goes to it, so a save never fails because an account
 * was disconnected in another tab; launch then refuses it by name. Anything else is the same 403 as pinTargets.
 */
export async function checkNamedAccounts(user: Pick<SessionUser, "id" | "scope"> & { baseScope?: Scope }, named: { platform: string; accountId: string }[], stored: ReadonlySet<string>) {
  if (!named.length) return;
  const base = baseScopeOf(user);
  const rows = await db.socialAccount.findMany({ where: { userId: user.id, id: { in: [...new Set(named.map((n) => n.accountId))] } }, select: { id: true, platform: true, status: true } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const n of named) {
    const a = byId.get(n.accountId);
    if (!a || a.platform !== n.platform || !inScope(base, a.id) || (a.status === "disconnected" && !stored.has(a.id))) throw new HttpError(403, "That account isn't one you can post to here.", "ROLE");
  }
}

/**
 * One account per platform for the composer: the one each destination will go out on. The composer was
 * built around one account per platform, so it keeps working unchanged with several.
 */
/** 1133: every account this person can post to on one platform (the composer's account picker). */
export async function platformAccounts(user: Pick<SessionUser, "id" | "scope">, platform: string) {
  return (await ownAccounts(user.id)).filter((a) => a.platform === platform && inScope(user.scope, a.id));
}

/** 1162: every account this person may post to, on every platform, so the composer can offer a choice where there are several. */
export async function composerChoices(user: Pick<SessionUser, "id" | "scope">) {
  return (await ownAccounts(user.id)).filter((a) => inScope(user.scope, a.id));
}

export async function composerAccounts(user: Pick<SessionUser, "id" | "scope"> & { baseScope?: Scope }, pinned: Record<string, string | null> = {}) {
  const [all, active] = await Promise.all([ownAccounts(user.id), activeProfile(user)]);
  const base = baseScopeOf(user);
  const out = [];
  for (const platform of new Set(all.map((a) => a.platform))) {
    const pin = pinned[platform] ?? null;
    // R1373: a post opened from another workspace keeps the account it is tied to, as long as this person may work
    // on that account at all. Everything not tied yet comes from the workspace they are in.
    const kept = pin ? all.find((x) => x.id === pin && x.platform === platform && inScope(base, x.id)) : undefined;
    const a = kept ?? pickAccount(platform, pin, all, user.scope, active?.id ?? null);
    if (a) out.push(a);
  }
  return out;
}

/**
 * Accounts the analytics should cover. `drill` (?account=: one id, or several with commas since R1624) wins, limited to
 * the accounts this person may see; "all" is every one of those, whatever is picked on Home; then the profile picked on
 * Home; then a member's own accounts; null = the whole workspace. The answer carries the ids it covers, so a page never
 * shows numbers under a profile they are not from. Asked only for accounts this person can't see, or that are gone: none
 * ([]), never everyone's.
 */
export async function analyticsScope(user: Pick<SessionUser, "id" | "scope">, drill?: string | null): Promise<string[] | null> {
  if (drill === ALL_PROFILES) return user.scope;
  const asked = readPick(drill);
  if (asked.length) {
    const mine = new Set((await listProfiles(user.id, user.scope)).map((p) => p.id));
    return asked.filter((id) => mine.has(id));
  }
  // Something that is no account id at all is not "no choice".
  if (drill && !asked.length) return [];
  return (await postFilter(user)).accountIds;
}

/**
 * Which account a platform's live dashboard shows: the picked profile when it's on that platform, else a
 * member's first account there. Null = the platform default, as before 1037. A member with no account on the
 * platform gets "none" (an id that matches nothing), so they never see the owner's other numbers.
 */
export async function dashboardAccount(user: Pick<SessionUser, "id" | "scope">, platform: string): Promise<string | null> {
  const list = await listProfiles(user.id, user.scope);
  const active = await activeProfile(user, list);
  if (active?.platform === platform) return active.id;
  if (!user.scope) return null;
  return list.find((p) => p.platform === platform)?.id ?? "none";
}
