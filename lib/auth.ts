import "server-only";
import { cookies, headers } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { cache } from "react";
import { db } from "./db";
import { env } from "./env";

import { SESSION_COOKIE } from "./session-cookie";
import { TEAM_ROLES, WS_COOKIE, type WorkspaceRole } from "./team/roles";
import { parseScope, type Scope } from "./profiles-core";
import { WSP_COOKIE, narrowScope } from "./workspaces-core";
import { deviceLabel, ipPlace, placeLabel } from "./geo";
import { NATIVE_CLIENT_HEADER, parseNativeClient } from "./native-client";
import { apiPrincipal } from "./api-principal";
import { VIEW_AS_COOKIE } from "./view-as-core";
import { markViewing } from "./view-as-guard";
import type { ViewAs } from "./view-as";
export { SESSION_COOKIE };
const secret = new TextEncoder().encode(env.AUTH_SECRET);
const MAX_AGE = 60 * 60 * 24 * 14; // 14 days
const SHORT_AGE = 60 * 60 * 24; // a sign-in that chose "Don't remember this device"
/** A browser signed in from an app start link (security 1086): only long enough to finish one connect. */
const HANDOFF_AGE = 15 * 60;

export async function hashPassword(pw: string) {
  return bcrypt.hash(pw, 11);
}
export async function verifyPassword(pw: string, hash: string) {
  return bcrypt.compare(pw, hash);
}

/**
 * Sign in. The JWT carries the user's `tokenVersion` as `v`, so "sign out everywhere" (or a password
 * change) can invalidate every existing cookie by bumping one integer — no session table needed.
 */
/** Max sessions kept per person; the least recently used beyond this are signed out. */
const MAX_SESSIONS = 30;

/**
 * Opens (or, for a renewal, extends) the Active sessions row this cookie will carry as `sid` (1080).
 * Best effort: if it can't be written the sign-in still works, as a cookie without `sid`.
 */
async function openSessionRow(userId: string, ageS: number, sid?: string): Promise<string | undefined> {
  const expiresAt = new Date(Date.now() + ageS * 1000);
  try {
    if (sid) {
      const r = await db.userSession.updateMany({ where: { id: sid, userId }, data: { expiresAt, lastSeenAt: new Date() } });
      if (r.count) return sid;
    }
    let h: Headers | null = null;
    try {
      h = (await headers()) as unknown as Headers;
    } catch {
      /* outside a request (tests, scripts) */
    }
    const native = parseNativeClient(h?.get(NATIVE_CLIENT_HEADER));
    const label = native ? `Outlly app on ${native.platform === "ios" ? "iPhone or iPad" : "Android"}` : deviceLabel(h?.get("user-agent"));
    const place = h ? placeLabel(ipPlace((n) => h!.get(n))) : null;
    const row = await db.userSession.create({ data: { userId, label, place, app: !!native, expiresAt }, select: { id: true } });
    // Housekeeping on the way in: drop expired rows and anything past the cap.
    await db.userSession.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } });
    const extra = await db.userSession.findMany({ where: { userId }, orderBy: { lastSeenAt: "desc" }, skip: MAX_SESSIONS, select: { id: true } });
    if (extra.length) await db.userSession.deleteMany({ where: { id: { in: extra.map((x) => x.id) } } });
    return row.id;
  } catch (e) {
    console.error("[sessions] couldn't record the session", (e as Error).message);
    return undefined;
  }
}

export async function createSession(userId: string, { persist = true, sid, handoff = false, silent = false }: { persist?: boolean; sid?: string; handoff?: boolean; silent?: boolean } = {}) {
  const v = (await db.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } }))?.tokenVersion ?? 0;
  // A hand-off session (1086) is never remembered and lives 15 minutes: see /api/app/start.
  const age = handoff ? HANDOFF_AGE : persist ? MAX_AGE : SHORT_AGE;
  const keep = persist && !handoff;
  const id = await openSessionRow(userId, age, sid);
  // "Don't remember this device" (1053): a browser-session cookie (gone when the browser closes) whose token
  // also stops working after a day, for browsers that restore session cookies on restart.
  const claims: Record<string, unknown> = { sub: userId, v, ...(id ? { sid: id } : {}), ...(keep ? {} : { rm: 0 }), ...(handoff ? { ho: 1 } : {}) };
  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${age}s`)
    .sign(secret);
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    ...(keep ? { maxAge: MAX_AGE } : {}),
  });
  // R1308: one "login" event per fresh sign-in. Re-issues and renewals carry a sid, hand-offs finish elsewhere, signup writes "signup".
  if (!sid && !handoff && !silent) void import("./analytics/activity").then((m) => m.track("login", userId, undefined, { key: id ?? null })).catch(() => {});
  // R1623: a kind of device this person never used says so in the bell and on their phone. After the answer, never fatal.
  if (!sid && !handoff && !silent && id) void import("./notify-moments").then((m) => m.newDevice(userId, id)).catch(() => {});
}

export async function destroySession() {
  (await cookies()).delete(SESSION_COOKIE);
  (await cookies()).delete("outlly_in"); // readable signed-in hint kept by middleware
}

/** Cookie contents, signature-checked only. Tokens issued before `v` existed read as v=0; before 1080, sid=null. */
async function readSessionClaims(): Promise<{ id: string; v: number; iat: number; rm: boolean; sid: string | null; ho: boolean } | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ["HS256"] });
    if (typeof payload.sub !== "string") return null;
    // R1520: a session never carries a purpose claim (`p`); a token that does (the 2FA halfway one) is not a session.
    if (payload.p !== undefined) return null;
    return { id: payload.sub, v: typeof payload.v === "number" ? payload.v : 0, iat: payload.iat ?? 0, rm: payload.rm !== 0, sid: typeof payload.sid === "string" ? payload.sid : null, ho: payload.ho === 1 };
  } catch {
    return null;
  }
}

/** Signed-in user id, revocation included (one cheap query). Null once the token version is stale. */
export async function readSessionUserId(): Promise<string | null> {
  const claims = await readSessionClaims();
  if (!claims) return null;
  const u = await db.user.findUnique({ where: { id: claims.id }, select: { tokenVersion: true, ...sessionCheck(claims.sid) } });
  return u && u.tokenVersion === claims.v && sessionAlive(u, claims.sid) ? claims.id : null;
}

/** Same query, one more relation: the cookie's own Active sessions row, when it has one (1080). */
const sessionCheck = (sid: string | null) => (sid ? { sessions: { where: { id: sid }, select: { id: true } } } : {});
/** Signed out from another device: its row is gone. Cookies without `sid` (pre-1080) pass. */
const sessionAlive = (u: object, sid: string | null) => !sid || ((u as { sessions?: unknown[] }).sessions?.length ?? 0) > 0;

/** True when this browser was signed in by an app start link (1086), not by the person signing in here. */
export async function isHandoffSession(): Promise<boolean> {
  return (await readSessionClaims())?.ho ?? false;
}

/** The Active sessions row id this browser's cookie carries, or null (signed out, or a pre-1080 cookie). */
export async function currentSessionId(): Promise<string | null> {
  return (await readSessionClaims())?.sid ?? null;
}

/** Sign-out here (1080): the row goes too, so it leaves Active sessions on every other device at once. */
export async function endSession() {
  const sid = await currentSessionId();
  if (sid) await db.userSession.deleteMany({ where: { id: sid } }).catch(() => {});
  await destroySession();
}

/** Re-issue this browser's cookie on the current token version, keeping its row and its remember choice. */
export async function reissueSession(userId: string) {
  const claims = await readSessionClaims();
  await createSession(userId, { persist: claims?.rm !== false, sid: claims?.sid ?? undefined, handoff: claims?.ho ?? false });
}

const RENEW_AFTER = 60 * 60 * 24 * 3;
export const sessionNeedsRenewal = (iat: number, now = Math.floor(Date.now() / 1000)) => now - iat > RENEW_AFTER;

/**
 * The app keeps people signed in while they keep using it: past 3 days old, its session is re-issued for
 * another 14. Only the app asks for this; on the web a session still ends after 14 days.
 */
export async function renewSession() {
  const claims = await readSessionClaims();
  if (!claims || !sessionNeedsRenewal(claims.iat)) return false;
  if ((await readSessionUserId()) !== claims.id) return false;
  if (!claims.rm || claims.ho) return false; // a "don't remember" or hand-off sign-in is never stretched
  await createSession(claims.id, { sid: claims.sid ?? undefined });
  return true;
}

/** Invalidate every session this person has anywhere. Call after logout-everywhere or a password change. */
export async function revokeAllSessions(userId: string) {
  await db.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
  await db.userSession.deleteMany({ where: { userId } }).catch(() => {}); // 1080: and the list empties
}

// uiPrefs (R1291): the person's own UI picks ride along on the same read, so the layout never pays a second query.
const USER_SELECT = { id: true, name: true, email: true, avatar: true, timezone: true, createdAt: true, uiPrefs: true } as const;

/**
 * Current user, cached per request. Never returns secrets.
 * Inside a team workspace (cookie ol_ws + an active seat) this IS the workspace owner, so every existing query
 * scoped by user.id just works; `actor` is the real person signed in and `role` what they may do.
 */
const cookieUser = cache(async () => {
  // R1459: an admin viewing as a creator (Admin, Users) is that creator here, read only: no workspace, no member role.
  // Only while the same admin is still signed in and allowed (lib/view-as.ts); a stale cookie is ignored here and
  // every write is refused while it is set (middleware, lib/http route()).
  if ((await cookies()).get(VIEW_AS_COOKIE)?.value) {
    const va = await (await import("./view-as")).viewAsClaims();
    if (va) {
      markViewing(va.exp);
      const t = await db.user.findUnique({ where: { id: va.userId }, select: USER_SELECT });
      if (t) return inWorkspace({ ...t, joinedAt: t.createdAt, actor: null as Actor | null, role: "owner" as WorkspaceRole, scope: null as Scope, viewAs: { adminId: va.adminId, adminName: va.admin.name, adminLogin: va.admin.login, exp: va.exp } as ViewAs | null }, undefined);
    }
  }
  const claims = await readSessionClaims();
  if (!claims) return null;
  const id = claims.id;
  const found = await db.user.findUnique({ where: { id }, select: { ...USER_SELECT, tokenVersion: true, ...sessionCheck(claims.sid) } });
  // Revoked elsewhere ("sign out everywhere", password change): the cookie verifies but is one version behind.
  // Or signed out from Active sessions on another device (1080): its row is gone.
  if (!found || found.tokenVersion !== claims.v || !sessionAlive(found, claims.sid)) return null;
  const { tokenVersion: _v, sessions: _s, ...me } = found as typeof found & { sessions?: unknown };
  const jar = await cookies();
  const ws = jar.get(WS_COOKIE)?.value;
  const picked = jar.get(WSP_COOKIE)?.value;
  if (ws && ws !== id) {
    const seat = await db.teamMember.findFirst({ where: { ownerId: ws, userId: id, status: "active" }, select: { role: true, accountIds: true, owner: { select: USER_SELECT } } });
    if (seat && (TEAM_ROLES as readonly string[]).includes(seat.role))
      // uiPrefs stay the real person's (R1291): the dock is their pick, not the workspace owner's.
      return inWorkspace({ ...seat.owner, uiPrefs: me.uiPrefs, joinedAt: me.createdAt, actor: { id: me.id, name: me.name, email: me.email } as Actor | null, role: seat.role as WorkspaceRole, scope: parseScope(seat.accountIds), viewAs: null as ViewAs | null }, picked);
  }
  // scope (1037): the accounts this person may work on in this workspace; null = all of them (always for the owner)
  return inWorkspace({ ...me, joinedAt: me.createdAt, actor: null as Actor | null, role: "owner" as WorkspaceRole, scope: null as Scope, viewAs: null as ViewAs | null }, picked);
});

/** R1424: an /api/v1 request acts as its API key's person (lib/api-principal.ts) and never reads a cookie. */
export const getCurrentUser = async (): Promise<SessionUser | null> => apiPrincipal() ?? cookieUser();

/**
 * R1424: the user an API key acts as. `ownerId` is the studio the key was made in: the person's own, or one where they
 * hold an active seat, which gives them exactly that seat's role and accounts. Null when the seat has ended.
 */
export async function apiKeyUser(userId: string, ownerId: string): Promise<SessionUser | null> {
  const me = await db.user.findUnique({ where: { id: userId }, select: USER_SELECT });
  if (!me) return null;
  if (ownerId === userId) return inWorkspace({ ...me, joinedAt: me.createdAt, actor: null as Actor | null, role: "owner" as WorkspaceRole, scope: null as Scope, viewAs: null as ViewAs | null }, undefined);
  const seat = await db.teamMember.findFirst({ where: { ownerId, userId, status: "active" }, select: { role: true, accountIds: true, owner: { select: USER_SELECT } } });
  if (!seat || !(TEAM_ROLES as readonly string[]).includes(seat.role)) return null;
  return inWorkspace({ ...seat.owner, uiPrefs: me.uiPrefs, joinedAt: me.createdAt, actor: { id: me.id, name: me.name, email: me.email } as Actor | null, role: seat.role as WorkspaceRole, scope: parseScope(seat.accountIds), viewAs: null as ViewAs | null }, undefined);
}

/**
 * R1373: the workspace picked in the studio's top bar (cookie ol_wsp, one client or brand of this owner). Inside one,
 * `scope` is that workspace's accounts (cut down to a limited member's own), so every page that already honours
 * `scope` shows only that workspace. `baseScope` is what the person may work on with no workspace picked, and `ws`
 * names the one they are in. No cookie costs nothing; a pick that is gone, forged or no longer on the plan is ignored.
 */
async function inWorkspace<U extends { id: string; scope: Scope }>(u: U, picked: string | undefined) {
  let w: { key: string; name: string; accountIds: string[] } | null = null;
  if (picked) {
    try {
      // Loaded on demand: the plan check behind it imports this module (through lib/http), and most requests never need it.
      w = await (await import("./workspaces")).resolveWorkspace(u.id, picked);
    } catch (e) {
      console.error("[workspaces] couldn't read the picked workspace", (e as Error).message);
    }
  }
  // A member limited to some accounts only enters a workspace that holds one of them (the list they pick from says
  // the same). A cookie naming any other is ignored, so it can't be used to browse another client's files.
  if (w && u.scope !== null && !w.accountIds.some((id) => u.scope!.includes(id))) w = null;
  return { ...u, baseScope: u.scope, scope: (w ? narrowScope(u.scope, w.accountIds) : u.scope) as Scope, ws: w ? { key: w.key, name: w.name } : null };
}

export type Actor = { id: string; name: string; email: string };
/** The person actually signed in, whichever workspace they're in. */
export const realUserId = (u: { id: string; actor: Actor | null }) => u.actor?.id ?? u.id;

export type SessionUser = NonNullable<Awaited<ReturnType<typeof cookieUser>>>;
