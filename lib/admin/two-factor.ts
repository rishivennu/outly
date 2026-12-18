import "server-only";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { db } from "../db";
import { env } from "../env";
import { decrypt, encrypt } from "../crypto";
import { HttpError } from "../http";
import { isLimited, rateLimit } from "../rate-limit";
import {
  groupKey, isCodeShape, looksLikeRecovery, newRecoveryCodes, newTotpSecret, normalizeCode, otpauthUri, parseHashes,
  recoveryDigest, spendRecovery, verifyTotp,
} from "../otp/core";
import { createAdminSession, fp } from "./auth";
import { adminEvent } from "./route";

/**
 * R1521: two-step sign-in for the admin console, the same authenticator-app scheme creators have (lib/otp). After a
 * right password an admin with it on gets a short-lived, signed "halfway" cookie instead of a session; the session is
 * only created once the 6-digit app code (or a recovery code) checks out. Turning it on or off, or a super admin
 * resetting it, ends every older session of that admin (sessionsResetAt is in the session fingerprint, ./auth).
 * The wrong-code counters live in memory: a redeploy clears them, which is also the way out for a lone super admin
 * whose counter a stolen session burned.
 */
export const PENDING_COOKIE = "outly_admin_2fa";
const PENDING_S = 5 * 60;
// Its own key: a halfway token must never pass as a session (R1520 found that exact bug in the creator flow).
const secret = new TextEncoder().encode(env.AUTH_SECRET + ":admin2fa");
const ISSUER = "Outlly admin";
/** Wrong codes per admin: 6 per 15 minutes, and 30 a day. Only someone who already has the password gets here. */
const FAILS: [number, number][] = [[6, 15 * 60_000], [30, 24 * 60 * 60_000]];
const failKeys = (id: string) => FAILS.map(([, ms], i) => [`admin-2fa:${i}:${id}`, ms] as const);

type Row = { id: string; login: string; role: string; active: boolean; passwordHash: string; sessionsResetAt: Date | null; totpSecret: string | null; totpEnabledAt: Date | null; totpLastStep: number | null; recoveryCodes: string | null };
/** Recovery codes get their own key, apart from the admin session key. */
const RC_KEY = env.AUTH_SECRET + ":admin-rc";

/** Changes whenever a code is spent or the setup changes, so a halfway cookie finishes one sign-in at most. */
const fingerprint = (a: Pick<Row, "totpEnabledAt" | "totpLastStep" | "recoveryCodes">) =>
  `${a.totpEnabledAt?.getTime() ?? 0}.${a.totpLastStep ?? 0}.${parseHashes(a.recoveryCodes).length}`;

function guard(id: string) {
  if (FAILS.some((f, i) => isLimited(failKeys(id)[i][0], f[0], f[1])))
    throw new HttpError(429, "Too many wrong codes. Wait 15 minutes and try again.", "2FA_LOCKED");
}
async function wrong(a: Pick<Row, "id" | "login">, msg: string) {
  failKeys(a.id).forEach(([k, ms], i) => rateLimit(k, FAILS[i][0], ms));
  // Somebody with this admin's password is guessing codes: worth a line in the admin feed the moment it locks.
  if (isLimited(failKeys(a.id)[0][0], FAILS[0][0], FAILS[0][1])) await adminEvent("security", `Two-step codes locked for ${a.login}`, "Six wrong codes after a right password. If that wasn't them, change their password.", "/admin/team");
  return new HttpError(400, msg, "2FA_WRONG");
}

/**
 * Checks an app code or a recovery code and records it as spent. Writes are conditional on the old value, so the
 * same code raced from two tabs only works once. Wrong codes answer 400: adminApi treats a 401 as "signed out".
 */
async function spendFactor(a: Row, input: string): Promise<"totp" | "recovery"> {
  guard(a.id);
  if (!a.totpSecret || !a.totpEnabledAt) throw new HttpError(400, "Two-step sign-in isn't on.", "2FA_OFF");
  const code = normalizeCode(input);
  if (isCodeShape(code)) {
    const step = verifyTotp(decrypt(a.totpSecret), code, Date.now(), a.totpLastStep);
    if (step != null) {
      const r = await db.adminUser.updateMany({ where: { id: a.id, totpLastStep: a.totpLastStep }, data: { totpLastStep: step } });
      if (r.count === 1) return "totp";
    }
    throw await wrong(a, "That code doesn't match. Use the newest one in your authenticator app.");
  }
  if (looksLikeRecovery(input)) {
    const left = spendRecovery(parseHashes(a.recoveryCodes), RC_KEY, input);
    if (left) {
      const r = await db.adminUser.updateMany({ where: { id: a.id, recoveryCodes: a.recoveryCodes }, data: { recoveryCodes: JSON.stringify(left) } });
      if (r.count === 1) return "recovery";
    }
    throw await wrong(a, "That recovery code doesn't match, or it was already used.");
  }
  throw new HttpError(400, "Enter the 6-digit code from your app, or one of your recovery codes.", "2FA_SHAPE");
}

const row = (id: string) => db.adminUser.findUnique({ where: { id } });

// ------------------------------------------------------------------------------------------------- sign in
/** After a right password: a session, or the halfway cookie when this admin has two-step sign-in on. */
export async function beginAdminSignIn(a: Row): Promise<{ twoFactor: boolean }> {
  const jar = await cookies();
  if (!a.totpEnabledAt) {
    jar.delete(PENDING_COOKIE);
    await createAdminSession(a);
    return { twoFactor: false };
  }
  const token = await new SignJWT({ p: "admin2fa", f: fingerprint(a), pw: fp(a) })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(a.id)
    .setIssuedAt()
    .setExpirationTime(`${PENDING_S}s`)
    .sign(secret);
  jar.set(PENDING_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: PENDING_S });
  return { twoFactor: true };
}

/** Second step: the app code or a recovery code, then the session. */
export async function completeAdminSignIn(input: string) {
  const jar = await cookies();
  const gone = () => {
    jar.delete(PENDING_COOKIE);
    return new HttpError(401, "That sign-in took too long. Start again with your password.", "2FA_EXPIRED");
  };
  const t = jar.get(PENDING_COOKIE)?.value;
  if (!t) throw gone();
  let sub = "", f = "", pw = "";
  try {
    const { payload } = await jwtVerify(t, secret, { algorithms: ["HS256"] });
    if (payload.p !== "admin2fa" || typeof payload.sub !== "string" || typeof payload.f !== "string" || typeof payload.pw !== "string") throw new Error("not a halfway token");
    ({ sub, f, pw } = payload as { sub: string; f: string; pw: string });
  } catch {
    throw gone();
  }
  const a = await row(sub);
  // The code was spent, two-step was reset, the password changed or the admin was suspended: start again.
  if (!a || !a.active || !a.totpEnabledAt || fingerprint(a) !== f || fp(a) !== pw) throw gone();
  const used = await spendFactor(a, input);
  jar.delete(PENDING_COOKIE);
  const fresh = await db.adminUser.update({ where: { id: a.id }, data: { lastLoginAt: new Date() } });
  await createAdminSession(fresh);
  return { role: fresh.role, used, recoveryLeft: parseHashes(fresh.recoveryCodes).length };
}

// ------------------------------------------------------------------------------------------------- My account
export async function adminTwoStepStatus(id: string) {
  const a = await row(id);
  return { enabled: !!a?.totpEnabledAt, enabledAt: a?.totpEnabledAt?.toISOString() ?? null, recoveryLeft: parseHashes(a?.recoveryCodes).length };
}

/** New secret for the app. Stored encrypted, not live until a first code proves the app has it. */
export async function startAdminSetup(id: string) {
  const a = await row(id);
  if (!a) throw new HttpError(404, "Admin not found.");
  if (a.totpEnabledAt) throw new HttpError(409, "Two-step sign-in is already on. Turn it off first to move it to a new phone.", "2FA_ON");
  const key = newTotpSecret();
  await db.adminUser.update({ where: { id }, data: { totpSecret: encrypt(key), totpLastStep: null } });
  return { secret: groupKey(key), uri: otpauthUri({ secret: key, account: a.login, issuer: ISSUER }) };
}

/** First code from the app turns it on and returns the recovery codes, shown this one time only. Keeps this session. */
export async function enableAdminTwoStep(id: string, code: string) {
  const a = await row(id);
  if (!a?.totpSecret) throw new HttpError(400, "Start the setup again to get a fresh QR code.", "2FA_NO_SETUP");
  if (a.totpEnabledAt) throw new HttpError(409, "Two-step sign-in is already on.", "2FA_ON");
  guard(id);
  const step = verifyTotp(decrypt(a.totpSecret), code);
  if (step == null) throw await wrong(a, "That code doesn't match. Check the time on your phone is set automatically, then try the newest code.");
  const codes = newRecoveryCodes();
  const now = new Date();
  // Conditional: two tabs turning it on at once, only one wins (the other's recovery codes would never work).
  const w = await db.adminUser.updateMany({
    where: { id, totpEnabledAt: null, totpSecret: a.totpSecret },
    data: { totpEnabledAt: now, sessionsResetAt: now, totpLastStep: step, recoveryCodes: JSON.stringify(codes.map((c) => recoveryDigest(RC_KEY, c))) },
  });
  if (w.count !== 1) throw new HttpError(409, "Two-step sign-in was just turned on somewhere else. Reload the page.", "2FA_ON");
  await createAdminSession((await row(id))!); // every other session of this admin ends; this one carries on
  await adminEvent("security", `${a.login} turned on two-step sign-in`, undefined, "/admin/team");
  return { recoveryCodes: codes };
}

/** Turning it off needs a current code: a borrowed laptop with a session isn't enough. */
export async function disableAdminTwoStep(id: string, code: string) {
  const a = await row(id);
  if (!a?.totpEnabledAt) return { ok: true };
  await spendFactor(a, code);
  const u = await db.adminUser.update({ where: { id }, data: { totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null, sessionsResetAt: new Date() } });
  await createAdminSession(u);
  await adminEvent("security", `${a.login} turned off two-step sign-in`, undefined, "/admin/team");
  return { ok: true };
}

export async function regenerateAdminRecovery(id: string, code: string) {
  const a = await row(id);
  if (!a?.totpEnabledAt) throw new HttpError(400, "Two-step sign-in isn't on.", "2FA_OFF");
  await spendFactor(a, code);
  const codes = newRecoveryCodes();
  await db.adminUser.update({ where: { id }, data: { recoveryCodes: JSON.stringify(codes.map((c) => recoveryDigest(RC_KEY, c))) } });
  return { recoveryCodes: codes };
}

/** A super admin, for someone who lost their phone and their codes. Their sessions end with it. */
export async function resetAdminTwoStep(id: string, by: string) {
  const a = await row(id);
  if (!a?.totpEnabledAt && !a?.totpSecret) return;
  await db.adminUser.update({ where: { id }, data: { totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null, sessionsResetAt: new Date() } });
  await adminEvent("security", `${by} reset two-step sign-in for ${a.login}`, "They sign in with their password alone until they turn it on again.", "/admin/team");
}
