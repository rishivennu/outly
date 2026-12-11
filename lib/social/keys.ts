import "server-only";
import { env } from "../env";
import { isCredentialPlatform, type CredentialPlatform } from "../domain";
import { db } from "../db";
import { getConfig, type CredentialSwitches, type KeyedPlatform, type PlatformKeys } from "../settings";

/**
 * Platform app keys. The admin console (Admin > Social platforms) is the source of truth; env vars are a
 * fallback so existing deploys keep working. Publishers read keys synchronously, so we keep a snapshot
 * that every API request, page and job refreshes through `loadKeys()` (15 s config cache underneath).
 */
const g = globalThis as unknown as { __pkeys?: Partial<PlatformKeys> & CredentialSwitches; __superOwners?: Map<string, { at: number; v: boolean }> };

/** R1401: `linkedin_pages` is the second LinkedIn app (Community Management API) that posts as company pages. */
export type KeyName = KeyedPlatform | "linkedin_pages";

const ENV = (): Partial<Record<KeyName, { clientId: string; clientSecret: string }>> => ({
  instagram: { clientId: env.INSTAGRAM_CLIENT_ID, clientSecret: env.INSTAGRAM_CLIENT_SECRET },
  youtube: { clientId: env.YOUTUBE_CLIENT_ID, clientSecret: env.YOUTUBE_CLIENT_SECRET },
  x: { clientId: env.X_CLIENT_ID, clientSecret: env.X_CLIENT_SECRET },
  facebook: { clientId: env.FACEBOOK_CLIENT_ID, clientSecret: env.FACEBOOK_CLIENT_SECRET },
  threads: { clientId: env.THREADS_CLIENT_ID, clientSecret: env.THREADS_CLIENT_SECRET },
  linkedin: { clientId: env.LINKEDIN_CLIENT_ID, clientSecret: env.LINKEDIN_CLIENT_SECRET },
  linkedin_pages: { clientId: env.LINKEDIN_PAGES_CLIENT_ID, clientSecret: env.LINKEDIN_PAGES_CLIENT_SECRET },
  tiktok: { clientId: env.TIKTOK_CLIENT_ID, clientSecret: env.TIKTOK_CLIENT_SECRET },
});

export async function loadKeys() {
  try {
    g.__pkeys = await getConfig("platforms");
  } catch {
    /* DB unreachable: keep the last snapshot */
  }
  return g.__pkeys;
}

/** Admin-saved keys win field by field; env fills whatever the admin left empty. */
export function creds(p: KeyName): { clientId: string; clientSecret: string } {
  const a = (g.__pkeys as Partial<Record<KeyName, { clientId?: string; clientSecret?: string }>> | undefined)?.[p];
  const e = ENV()[p];
  return { clientId: a?.clientId || e?.clientId || "", clientSecret: a?.clientSecret || e?.clientSecret || "" };
}

/** R1401: company pages switch on by themselves once the pages app has both keys. */
export function linkedinPagesReady(): boolean {
  const c = creds("linkedin_pages");
  return !!c.clientId && !!c.clientSecret;
}

/**
 * Direct messages (1031f). On unless the admin switched them off in Admin > Social platforms, which is how
 * an app goes live with publishing and comments while Meta is still reviewing the messaging permissions:
 * asking for a permission the app isn't approved for blocks the whole login for the public.
 */
export function dmsOn(p: "instagram" | "facebook"): boolean {
  return g.__pkeys?.[p]?.dms !== false;
}

/**
 * Instagram insights (R1199). OFF unless the admin switched it on in Admin > Social platforms, the opposite of
 * dmsOn: Meta has not approved instagram_business_manage_insights yet, and asking for it would block the login
 * for the public. While it is off only a super admin connecting their own app-role account is asked
 * (app/api/accounts/[platform]/connect), which is what the App Review screencast needs.
 */
export function insightsOn(): boolean {
  return g.__pkeys?.instagram?.insights === true;
}

/**
 * R1426/R1427: Bluesky and Telegram. OFF unless an admin switched the platform on in Admin > Social platforms
 * (same snapshot as insightsOn). While off, only a super admin can connect it, on their own studio.
 */
export function credentialPlatformOn(p: CredentialPlatform): boolean {
  return g.__pkeys?.[p]?.on === true;
}

/**
 * R1455 keyword auto-replies. OFF unless an admin switched them on in Admin > Social platforms > Instagram. While off,
 * only a studio owned by a super admin can use them (lib/auto-replies/access.ts), so they can be tried for real first.
 */
export function autoRepliesOn(): boolean {
  return g.__pkeys?.instagram?.autoReplies === true;
}

/** The settings cache's own window (lib/settings.ts getConfig), so a super admin removed in the console stops counting as soon as a switch change would. */
const SUPER_OWNER_TTL_MS = 15_000;

/**
 * A studio belongs to a super admin when an active super admin's console login is that studio's proven email. The
 * admin session is a separate cookie, and the worker has none, so this is the one link that holds for a post
 * published at 3 am too.
 */
export async function ownerIsSuperAdmin(userId: string): Promise<boolean> {
  const memo = (g.__superOwners ??= new Map());
  const hit = memo.get(userId);
  if (hit && Date.now() - hit.at < SUPER_OWNER_TTL_MS) return hit.v;
  const u = await db.user.findUnique({ where: { id: userId }, select: { email: true, emailVerifiedAt: true, emailVerifiedFor: true } });
  const email = u?.email.trim().toLowerCase() ?? "";
  const proven = !!u?.emailVerifiedAt && (u.emailVerifiedFor ?? "").trim().toLowerCase() === email;
  const v = !!email && proven && !!(await db.adminUser.findFirst({ where: { login: email, role: "super", active: true }, select: { id: true } }));
  memo.set(userId, { at: Date.now(), v });
  return v;
}

/**
 * R1426/R1427: may this owner's posts and accounts use `p` right now? Any other platform: yes. Bluesky and
 * Telegram: when switched on, or when the owner is a super admin (so it can be tried for real while dark).
 * Reads the snapshot loadKeys() refreshes.
 */
export async function credentialPlatformUsable(p: string, ownerUserId: string | null | undefined): Promise<boolean> {
  if (!isCredentialPlatform(p) || credentialPlatformOn(p)) return true;
  return !!ownerUserId && (await ownerIsSuperAdmin(ownerUserId));
}

/** Test hook: replace the snapshot without a database. */
export function __setKeys(k: (Partial<PlatformKeys> & CredentialSwitches) | undefined) {
  g.__pkeys = k;
  g.__superOwners?.clear();
}

/**
 * Instagram Login has its own app ID (Instagram > API setup with Instagram login). Pasting the Meta App ID
 * instead makes instagram.com answer "Invalid platform app". When both match, that's what happened.
 */
export function instagramIdLooksLikeMetaAppId(): boolean {
  const ig = creds("instagram").clientId.trim();
  return !!ig && ig === creds("facebook").clientId.trim();
}
