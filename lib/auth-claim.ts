import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "./db";
import { env } from "./env";
import { revokeAllSessions } from "./auth";
import { forgetAllTrusted } from "./trusted-device";
import { sbAuth, supabaseConfigured } from "./supabase/server";
import { sendEmail, templates } from "./email";

/** The account's address has been proven by its owner before (and it is still that address). */
export const emailProven = (u: { email: string; emailVerifiedAt: Date | null; emailVerifiedFor: string | null }) =>
  !!u.emailVerifiedAt && (!u.emailVerifiedFor || u.emailVerifiedFor.toLowerCase() === u.email.toLowerCase());

/**
 * R1520: someone has just proved they own this account's inbox (Google, Apple, an emailed code, WhatsApp with the
 * email code). When the address was never proven before, whoever made the account may not own it: a stranger can
 * sign up with another person's email, set a password and wait for that person to arrive with Google. The ways back
 * in that stranger could have kept (password, API keys, sessions, remembered devices) are dropped before the owner is
 * let in. Two-step sign-in stays: on its own it lets nobody in, and dropping it would let an email code skip it.
 *
 * The address is marked proven in the same guarded update, so this runs once per account even when two sign-ins
 * race, and a later sign-in never wipes again. Returns true when it dropped anything (the owner is told by email).
 */
export async function claimUnproven(userId: string): Promise<boolean> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { email: true, name: true, emailVerifiedAt: true, emailVerifiedFor: true, authId: true } });
  if (!u || emailProven(u)) return false;
  const won = await db.user.updateMany({
    where: { id: userId, emailVerifiedAt: u.emailVerifiedAt, emailVerifiedFor: u.emailVerifiedFor },
    data: { passwordHash: null, emailVerifiedAt: new Date(), emailVerifiedFor: u.email.toLowerCase() },
  });
  if (won.count !== 1) return false;
  if (env.AUTH_PROVIDER === "supabase" && supabaseConfigured() && u.authId) {
    await sbAuth.updatePassword(u.authId, randomBytes(32).toString("base64url")).catch(() => {});
  }
  await db.apiKey.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }).catch(() => {});
  await revokeAllSessions(userId);
  await forgetAllTrusted(userId).catch(() => {});
  await sendEmail({
    to: u.email,
    subject: templates.securitySubject("claimed"),
    html: templates.security({ name: u.name?.split(/\s+/)[0] || null, change: "claimed", url: `${env.APP_URL}/settings`, at: new Date() }),
    kind: "security",
  }).catch((e) => console.error("[auth] claim email failed", e));
  return true;
}
