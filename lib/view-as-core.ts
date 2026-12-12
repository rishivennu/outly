/**
 * R1459: Admin "View as". A support or super admin sees a creator's studio as the creator sees it, read only, for at
 * most 30 minutes. The pure half: the cookie, its signature and what may not be done while it is set. No server-only
 * imports, so middleware (edge) uses the same rules. The key-free rules are lib/view-as-words.ts (re-exported here).
 */
import { SignJWT, jwtVerify } from "jose";

import { VIEW_AS_TTL_S } from "./view-as-words";

export * from "./view-as-words";

/** Its own key (the session secret plus a purpose), so a View as cookie can never pass as a sign-in cookie or the other way. */
const key = (secret: string) => new TextEncoder().encode(`${secret}|view-as`);

export interface ViewAsClaims {
  /** The creator being viewed. */
  userId: string;
  /** The AdminUser id that started it; checked against the admin cookie on every request. */
  adminId: string;
  /** Seconds since 1970 when it ends. */
  exp: number;
}

export async function signViewAs(c: { userId: string; adminId: string }, secret: string, now = Math.floor(Date.now() / 1000)) {
  return new SignJWT({ adm: c.adminId, va: 1 })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(c.userId)
    .setIssuedAt(now)
    .setExpirationTime(now + VIEW_AS_TTL_S)
    .sign(key(secret));
}

export async function readViewAs(token: string | undefined | null, secret: string): Promise<ViewAsClaims | null> {
  if (!token || !secret) return null;
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
    if (payload.va !== 1 || typeof payload.sub !== "string" || typeof payload.adm !== "string" || typeof payload.exp !== "number") return null;
    return { userId: payload.sub, adminId: payload.adm, exp: payload.exp };
  } catch {
    return null;
  }
}
