import "server-only";
import { cookies } from "next/headers";
import { db } from "./db";
import { env } from "./env";
import { HttpError } from "./http";
import { VIEW_AS_COOKIE, VIEW_AS_TTL_S, canViewAs, readViewAs, signViewAs, type ViewAsClaims } from "./view-as-core";

/**
 * R1459: Admin "View as", the server half. Started from Admin, Users (a reason is required and kept in the audit log),
 * ended by the banner in the studio or by itself after 30 minutes. lib/auth.ts asks viewAsClaims() first: a valid
 * cookie whose admin is still signed in, active and allowed makes this request that creator's, read only.
 */

export interface ViewAs {
  adminId: string;
  adminName: string;
  adminLogin: string;
  exp: number;
}

/** The cookie's claims, if it is valid AND the same admin is still signed in here with a role that may view. */
export async function viewAsClaims(): Promise<(ViewAsClaims & { admin: { name: string; login: string } }) | null> {
  const jar = await cookies();
  const token = jar.get(VIEW_AS_COOKIE)?.value;
  if (!token) return null;
  const c = await readViewAs(token, env.AUTH_SECRET);
  if (!c) return null;
  // Loaded on demand: lib/admin/auth is only needed while viewing, and lib/auth must not pull it in for everyone.
  const { getAdmin } = await import("./admin/auth");
  const a = await getAdmin();
  if (!a || a.id !== c.adminId || !canViewAs(a.role)) return null;
  return { ...c, admin: { name: a.name, login: a.login } };
}

/** Admin, Users: start viewing as this creator. */
export async function startViewAs(admin: { id: string; login: string; name: string; role: string }, userId: string, reason: string) {
  if (!canViewAs(admin.role)) throw new HttpError(403, "Only support and super admins can view as a creator.", "FORBIDDEN");
  const u = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true } });
  if (!u) throw new HttpError(404, "That account is gone.", "NOT_FOUND");
  const token = await signViewAs({ userId: u.id, adminId: admin.id }, env.AUTH_SECRET);
  // Strict: no other site's link or form carries it. A minute past the end, so the studio still sees the expired
  // cookie and sends the admin back to the console instead of showing whatever account this browser is signed in to.
  (await cookies()).set(VIEW_AS_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/", maxAge: VIEW_AS_TTL_S + 60 });
  await db.auditLog
    .create({ data: { actor: admin.login.slice(0, 120), actorRole: admin.role, action: "user.viewas", targetType: "user", targetId: u.id, email: u.email.toLowerCase(), note: `${reason.slice(0, 460)} (admin ${admin.id})` } })
    .catch((e) => console.error("[audit]", e));
  return u;
}

/**
 * The banner's Stop viewing (or Admin): the cookie goes. Says whose account it was, for the way back. `audit` false
 * for the GET (the studio clearing a cookie that no longer holds), which any page could otherwise make write a row.
 */
export async function endViewAs(admin: { login: string; role: string } | null, audit = true) {
  const jar = await cookies();
  const c = await readViewAs(jar.get(VIEW_AS_COOKIE)?.value, env.AUTH_SECRET);
  jar.delete(VIEW_AS_COOKIE);
  if (!c) return null;
  const u = await db.user.findUnique({ where: { id: c.userId }, select: { id: true, email: true } });
  if (u && admin && audit)
    await db.auditLog
      .create({ data: { actor: admin.login.slice(0, 120), actorRole: admin.role, action: "user.viewas.end", targetType: "user", targetId: u.id, email: u.email.toLowerCase(), note: "" } })
      .catch((e) => console.error("[audit]", e));
  return u;
}
