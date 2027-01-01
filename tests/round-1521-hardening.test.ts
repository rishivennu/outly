/**
 * R1521 (user, 12-18): "build 1 to 4". Cloudflare TLS 1.2 + Full (strict) was a dashboard setting (no code). Here:
 * 2. the origin lock: with ORIGIN_LOCK=on the app server refuses requests that did not come through Cloudflare;
 * 3. two-step sign-in (authenticator app) for the admin console;
 * 4. the Docker image runs the app as the unprivileged `node` user, not root.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import http from "node:http";
import { NextRequest } from "next/server";
// @ts-expect-error plain ESM script, no types
import { CF_V4, CF_V6, OPEN_PATHS, cfList, decide, isLoopback, lastHop, lockMode } from "../scripts/origin-lock-core.mjs";
import { base32Decode, hotp, stepAt, totp } from "../lib/otp/core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
// Built, never written out: the public repo carries no platform hostnames.
const PLATFORM = ["outlly-test", "onrender", "com"].join(".");

/* ---------------- 2. origin lock ---------------- */

describe("R1521 origin lock rules", () => {
  const L = cfList();
  const at = (xff: string | string[] | undefined, extra: Record<string, string> = {}) => decide({ remote: "10.20.30.40", host: "www.outlly.com", path: "/", xff, ...extra }, L);
  test("the last forwarded hop must be Cloudflare: the platform's proxy appends it, a visitor can only write the ones before", () => {
    expect(at("203.0.113.9, 104.16.5.6")).toBe("ok");
    expect(at("203.0.113.9, 172.70.1.1")).toBe("ok");
    expect(at(["203.0.113.9", "::ffff:162.158.1.1"])).toBe("ok");
    expect(at("2001:db8::1, 2606:4700::6810:1")).toBe("ok");
    expect(at("104.16.5.6, 203.0.113.9")).toBe("not-cloudflare");
    expect(at("203.0.113.9")).toBe("not-cloudflare");
    expect(at(undefined)).toBe("no-hop");
    expect(at("not-an-ip")).toBe("no-hop");
  });
  test("the platform hostname is refused even through Cloudflare (someone else's Worker could front it)", () => {
    expect(at("203.0.113.9, 104.16.5.6", { host: PLATFORM })).toBe("render-host");
    expect(at("203.0.113.9, 104.16.5.6", { host: PLATFORM.toUpperCase() + ":443" })).toBe("render-host");
    expect(at("203.0.113.9, 104.16.5.6", { host: PLATFORM + "." })).toBe("render-host");
    expect(at("203.0.113.9, 104.16.5.6", { host: "outlly.com" })).toBe("ok");
  });
  test("a second X-Forwarded-For line is refused: a client could put a Cloudflare address last with it", () => {
    expect(decide({ remote: "10.0.0.1", host: "www.outlly.com", path: "/", xff: "203.0.113.9, 104.16.5.6", xffLines: 2 }, L)).toBe("multi-xff");
    expect(decide({ remote: "10.0.0.1", host: "www.outlly.com", path: "/", xff: "203.0.113.9, 104.16.5.6", xffLines: 1 }, L)).toBe("ok");
  });
  test("with an edge secret set, Cloudflare alone is not enough (another account's zone could front the origin)", () => {
    const base = { remote: "10.0.0.1", host: "www.outlly.com", path: "/", xff: "203.0.113.9, 104.16.5.6", edgeSecret: "s3cret-edge-value" };
    expect(decide({ ...base, edge: "s3cret-edge-value" }, L)).toBe("ok");
    expect(decide({ ...base, edge: "s3cret-edge-valuX" }, L)).toBe("no-edge-secret");
    expect(decide({ ...base, edge: undefined }, L)).toBe("no-edge-secret");
    expect(decide({ ...base, xff: "203.0.113.9", edge: "s3cret-edge-value" }, L)).toBe("not-cloudflare");
  });
  test("the health check is open to anyone, and so is a loopback caller no proxy forwarded", () => {
    expect(OPEN_PATHS).toEqual(["/api/health"]);
    expect(at("203.0.113.9", { path: "/api/health?deep=1", host: PLATFORM })).toBe("ok");
    expect(at("203.0.113.9", { path: "/api/healthz" })).toBe("not-cloudflare");
    expect(decide({ remote: "127.0.0.1", host: "localhost:10000", path: "/api/cron/x", xff: undefined }, L)).toBe("ok");
    expect(decide({ remote: "::ffff:127.0.0.1", host: "localhost", path: "/", xff: "" }, L)).toBe("ok");
    // forwarded to loopback by something: judged like any other request
    expect(decide({ remote: "127.0.0.1", host: "localhost", path: "/", xff: "203.0.113.9" }, L)).toBe("not-cloudflare");
  });
  test("helpers: loopback, last hop, the mode switch, a bad range is skipped", () => {
    expect(["127.0.0.1", "127.9.9.9", "::1", "::ffff:127.0.0.1", "10.0.0.1", "", undefined].map(isLoopback)).toEqual([true, true, true, true, false, false, false]);
    expect(lastHop(" 1.1.1.1 ,  2.2.2.2 ")).toBe("2.2.2.2");
    expect(lastHop(undefined)).toBe("");
    expect([undefined, "", "off", "ON", " report ", "yes", "1"].map(lockMode)).toEqual(["off", "off", "off", "on", "report", "off", "off"]);
    const l = cfList(["104.16.0.0/13", "junk", "300.1.1.1/8", "2606:4700::/32", "10.0.0.0/40"], ["2606:4700::/32", "bad/99", "2606:4700::/200"]);
    expect(l.check("104.17.0.1", "ipv4")).toBe(true);
    expect(l.check("2606:4700::1", "ipv6")).toBe(true);
    expect(CF_V4.length).toBeGreaterThan(10);
    expect(CF_V6.length).toBeGreaterThan(5);
  });
  test("it runs in front of next start, does nothing unless ORIGIN_LOCK says so, and names no host", () => {
    const start = src("scripts/render-start.sh");
    expect(start).toContain('exec node --import ./scripts/origin-lock.mjs --import ./scripts/slim-manifests.mjs node_modules/next/dist/bin/next start -p "${PORT:-10000}" -H 0.0.0.0');
    const lock = src("scripts/origin-lock.mjs");
    expect(lock).toContain('if (mode !== "off") {');
    expect(lock).toContain("http.Server.prototype.emit = function");
    for (const f of ["scripts/origin-lock.mjs", "scripts/origin-lock-core.mjs", "scripts/render-start.sh"]) expect(src(f)).not.toContain(["onrender", "com"].join("."));
  });
});

// A real node binary (a Windows .cmd shim can't be spawned without a shell); none found: these three skip.
const NODE = [Bun.which("node.exe"), Bun.which("node")].find((p) => p && !/\.(cmd|bat)$/i.test(p)) ?? null;
async function lockedServer(mode: string) {
  const child = spawn(NODE!, ["--import", "./scripts/origin-lock.mjs", "-e", 'const s=require("node:http").createServer((q,r)=>r.end("ok"));s.listen(0,"127.0.0.1",()=>console.log("PORT "+s.address().port))'], {
    env: { ...process.env, ORIGIN_LOCK: mode },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const port = await new Promise<number>((res, rej) => {
    const t = setTimeout(() => rej(new Error("no port: " + out + err)), 15_000);
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/PORT (\d+)/);
      if (m) {
        clearTimeout(t);
        res(Number(m[1]));
      }
    });
  });
  const get = (path: string, headers: Record<string, string | string[]> = {}) =>
    new Promise<{ status: number; body: string }>((res, rej) => {
      const r = http.request({ host: "127.0.0.1", port, path, headers: { host: "www.outlly.com", ...headers } }, (m) => {
        let b = "";
        m.on("data", (c) => (b += c));
        m.on("end", () => res({ status: m.statusCode ?? 0, body: b }));
      });
      r.on("error", rej);
      r.end();
    });
  const logged = async (s: string) => {
    for (let i = 0; i < 50 && !(out + err).includes(s); i++) await new Promise((r) => setTimeout(r, 100));
    return (out + err).includes(s);
  };
  return { get, log: () => out + err, logged, stop: () => child.kill() };
}

describe("R1521 origin lock in a real node server", () => {
  test.skipIf(!NODE)("on: a request that skipped Cloudflare gets 403, the rest pass", async () => {
    const s = await lockedServer("on");
    try {
      expect((await s.get("/")).status).toBe(200); // loopback, nothing forwarded: the cron scheduler
      const direct = await s.get("/", { "x-forwarded-for": "203.0.113.9" });
      expect(direct.status).toBe(403);
      expect(direct.body).toContain("Forbidden");
      expect((await s.get("/", { "x-forwarded-for": "203.0.113.9, cf-connecting-ip-is-not-checked", "cf-connecting-ip": "104.16.5.6" })).status).toBe(403);
      expect((await s.get("/", { "x-forwarded-for": "203.0.113.9, 104.16.5.6" })).status).toBe(200);
      expect((await s.get("/", { "x-forwarded-for": ["203.0.113.9", "104.16.5.6"] })).status).toBe(403);
      expect((await s.get("/", { "x-forwarded-for": "203.0.113.9, 104.16.5.6", host: PLATFORM })).status).toBe(403);
      expect((await s.get("/api/health", { "x-forwarded-for": "203.0.113.9", host: PLATFORM })).status).toBe(200);
      expect(s.log()).toContain("[origin] lock on");
    } finally {
      s.stop();
    }
  }, 30_000);
  test.skipIf(!NODE)("report: everything passes and the would-be blocks are logged", async () => {
    const s = await lockedServer("report");
    try {
      expect((await s.get("/", { "x-forwarded-for": "203.0.113.9" })).status).toBe(200);
      expect(await s.logged("would block not-cloudflare")).toBe(true);
    } finally {
      s.stop();
    }
  }, 30_000);
  test.skipIf(!NODE)("off: not installed at all", async () => {
    const s = await lockedServer("off");
    try {
      expect((await s.get("/", { "x-forwarded-for": "203.0.113.9" })).status).toBe(200);
      expect(s.log()).not.toContain("[origin]");
    } finally {
      s.stop();
    }
  }, 30_000);
});

/* ---------------- 4. Docker user ---------------- */

describe("R1521 the image runs as node, not root", () => {
  const d = src("Dockerfile");
  test("USER node comes after the build and before the start command; nothing switches back", () => {
    const user = d.indexOf("\nUSER node\n");
    expect(user).toBeGreaterThan(d.indexOf("bunx next build"));
    expect(user).toBeLessThan(d.indexOf('CMD ["sh", "scripts/render-start.sh"]'));
    expect(user).toBeLessThan(d.indexOf("HEALTHCHECK"));
    expect(d.match(/^USER /gm)).toHaveLength(1);
  });
  test("what it writes at runtime is its own, chowned in the build step (no second copy of .next in a layer)", () => {
    const run = d.slice(d.indexOf("RUN --mount=type=secret,id=build_env"), d.indexOf("\nUSER node\n"));
    expect(run).toContain("&& bunx next build \\\n  && bunx prisma version > /dev/null \\\n  && mkdir -p /app/storage \\\n  && chown -R node:node /app/.next /app/storage /app/node_modules/.prisma /app/node_modules/@prisma/engines\n");
    expect(run.split("\nRUN ").length).toBe(1);
  });
});

/* ---------------- 3. admin two-step sign-in, against the test database ---------------- */

const jar = new Map<string, { value: string; opts: Record<string, unknown> }>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

let db: typeof import("../lib/db").db;
let adminAuth: typeof import("../lib/admin/auth");
let tf: typeof import("../lib/admin/two-factor");
let loginRoute: typeof import("../app/api/admin/login/route");
let verifyRoute: typeof import("../app/api/admin/login/verify/route");
let accountRoute: typeof import("../app/api/admin/account/2fa/route");
let teamRoute: typeof import("../app/api/admin/team/[id]/route");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  adminAuth = await import("../lib/admin/auth");
  tf = await import("../lib/admin/two-factor");
  loginRoute = await import("../app/api/admin/login/route");
  verifyRoute = await import("../app/api/admin/login/verify/route");
  accountRoute = await import("../app/api/admin/account/2fa/route");
  teamRoute = await import("../app/api/admin/team/[id]/route");
}, 60_000);
afterAll(async () => {
  jar.clear();
  await db.adminUser.deleteMany({ where: { login: { startsWith: "r1521-" } } }).catch(() => {});
});

const same = { origin: "http://localhost", host: "localhost", "content-type": "application/json" };
// A fresh address per call, so the per-IP sign-in limits (6 per 15 minutes) never decide a test here.
let ipN = 1;
const post = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method: "POST", headers: { ...same, "x-forwarded-for": `198.51.100.${ipN++}` }, body: JSON.stringify(body) });
const PW = "correct horse battery 1521";
const login = async (who: string) => {
  jar.clear();
  const r = await loginRoute.POST(post("/api/admin/login", { login: who, password: PW }));
  return { status: r.status, body: await r.json() };
};
const verify = async (code: string) => {
  const r = await verifyRoute.POST(post("/api/admin/login/verify", { code }));
  return { status: r.status, body: await r.json() };
};
const account = async (body: unknown) => {
  const r = await accountRoute.POST(post("/api/admin/account/2fa", body), { params: {} } as never);
  return { status: r.status, body: await r.json() };
};
/** A code for the step after now: the step now was spent turning it on, and the window allows one ahead. */
const nextCode = (secret: string, ahead = 1) => hotp(base32Decode(secret), stepAt(Date.now()) + ahead);
const notAnyCode = (secret: string) => {
  const near = new Set([-1, 0, 1].map((d) => hotp(base32Decode(secret), stepAt(Date.now()) + d)));
  let c = 123456;
  while (near.has(String(c).padStart(6, "0"))) c++;
  return String(c).padStart(6, "0");
};

describe("R1521 admin two-step sign-in", () => {
  let id = "";
  let who = "";
  let secret = "";
  let recovery: string[] = [];
  let beforeTwoStep = ""; // a session from before two-step was on: must never come back

  test("off: a right password signs in at once, exactly as before", async () => {
    who = `r1521-${Date.now().toString(36)}`;
    id = (await db.adminUser.create({ data: { login: who, name: "Two Step", role: "super", passwordHash: await adminAuth.hashAdminPassword(PW) } })).id;
    const r = await login(who);
    expect(r).toEqual({ status: 200, body: { ok: true, role: "super" } });
    expect(jar.has(adminAuth.ADMIN_COOKIE)).toBe(true);
    expect(jar.has(tf.PENDING_COOKIE)).toBe(false);
    expect((await adminAuth.getAdmin())?.id).toBe(id);
  });

  test("turning it on: QR, a first code, ten recovery codes; this session carries on, older ones end", async () => {
    const old = jar.get(adminAuth.ADMIN_COOKIE)!.value;
    beforeTwoStep = old;
    const s = await account({ action: "setup" });
    expect(s.status).toBe(200);
    expect(s.body.uri).toStartWith("otpauth://totp/Outlly%20admin%3A");
    secret = String(s.body.secret).replace(/\s/g, "");
    const row = await db.adminUser.findUniqueOrThrow({ where: { id } });
    expect(row.totpSecret).not.toContain(secret); // stored encrypted
    expect(row.totpEnabledAt).toBeNull();
    expect((await account({ action: "enable", code: notAnyCode(secret) })).status).toBe(400);
    const on = await account({ action: "enable", code: totp(secret) });
    expect(on.status).toBe(200);
    recovery = on.body.recoveryCodes;
    expect(recovery).toHaveLength(10);
    expect((await adminAuth.getAdmin())?.id).toBe(id);
    expect(jar.get(adminAuth.ADMIN_COOKIE)!.value).not.toBe(old);
    jar.set(adminAuth.ADMIN_COOKIE, old);
    expect(await adminAuth.getAdmin()).toBeNull();
  });

  test("on: the password alone gets only the halfway cookie, which is never a session", async () => {
    const r = await login(who);
    expect(r).toEqual({ status: 200, body: { twoFactor: true } });
    expect(jar.has(adminAuth.ADMIN_COOKIE)).toBe(false);
    const pending = jar.get(tf.PENDING_COOKIE)!;
    expect(pending.opts).toMatchObject({ httpOnly: true, maxAge: 300 });
    jar.set(adminAuth.ADMIN_COOKIE, pending.value);
    expect(await adminAuth.getAdmin()).toBeNull();
    expect(await adminAuth.hasAdminCookie()).toBe(false);
    jar.delete(adminAuth.ADMIN_COOKIE);
  });

  test("a wrong code is a 400 and the halfway cookie stays; the right one signs in, once", async () => {
    const before = (await db.adminUser.findUniqueOrThrow({ where: { id } })).lastLoginAt;
    const bad = await verify(notAnyCode(secret));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("2FA_WRONG");
    expect(jar.has(tf.PENDING_COOKIE)).toBe(true);
    const pending = jar.get(tf.PENDING_COOKIE)!.value;
    const code = nextCode(secret);
    const ok = await verify(code);
    expect(ok).toEqual({ status: 200, body: { ok: true, role: "super", recoveryLeft: 10 } });
    expect(jar.has(tf.PENDING_COOKIE)).toBe(false);
    expect((await adminAuth.getAdmin())?.id).toBe(id);
    expect((await db.adminUser.findUniqueOrThrow({ where: { id } })).lastLoginAt?.getTime()).not.toBe(before?.getTime());
    // the same halfway cookie again: spent
    jar.set(tf.PENDING_COOKIE, pending);
    const again = await verify(code);
    expect(again.status).toBe(401);
    expect(again.body.code).toBe("2FA_EXPIRED");
    // a new sign-in with the same code: already used
    await login(who);
    expect((await verify(code)).status).toBe(400);
  });

  test("a recovery code works once instead of the app", async () => {
    await login(who);
    const r = await verify(recovery[0].toUpperCase());
    expect(r.status).toBe(200);
    expect(r.body.recoveryLeft).toBe(9);
    await login(who);
    expect((await verify(recovery[0])).status).toBe(400);
  });

  test("a super admin can reset someone else's (lost phone), which ends their sessions; never their own", async () => {
    const boss = await db.adminUser.create({ data: { login: `${who}-boss`, name: "Boss", role: "super", passwordHash: await adminAuth.hashAdminPassword(PW) } });
    const target = await db.adminUser.findUniqueOrThrow({ where: { id } });
    jar.clear();
    await adminAuth.createAdminSession(target);
    const targetSession = jar.get(adminAuth.ADMIN_COOKIE)!.value;
    jar.clear();
    await adminAuth.createAdminSession(boss);
    const patch = (to: string) => teamRoute.PATCH(new NextRequest(`http://localhost/api/admin/team/${to}`, { method: "PATCH", headers: same, body: JSON.stringify({ resetTwoStep: true }) }), { params: { id: to } } as never);
    expect((await patch(boss.id)).status).toBe(409);
    const r = await patch(id);
    expect(r.status).toBe(200);
    expect((await r.json()).admin.totpEnabledAt).toBeNull();
    const after = await db.adminUser.findUniqueOrThrow({ where: { id } });
    expect([after.totpSecret, after.totpEnabledAt, after.totpLastStep, after.recoveryCodes]).toEqual([null, null, null, null]);
    jar.set(adminAuth.ADMIN_COOKIE, targetSession);
    expect(await adminAuth.getAdmin()).toBeNull();
    jar.set(adminAuth.ADMIN_COOKIE, beforeTwoStep);
    expect(await adminAuth.getAdmin()).toBeNull();
    expect((await login(who)).body).toEqual({ ok: true, role: "super" });
  });

  test("turning it off needs a current code", async () => {
    const s = await account({ action: "setup" });
    const k = String(s.body.secret).replace(/\s/g, "");
    expect((await account({ action: "enable", code: totp(k) })).status).toBe(200);
    expect((await account({ action: "disable", code: notAnyCode(k) })).status).toBe(400);
    expect((await account({ action: "disable", code: nextCode(k) })).status).toBe(200);
    expect((await db.adminUser.findUniqueOrThrow({ where: { id } })).totpEnabledAt).toBeNull();
    expect((await adminAuth.getAdmin())?.id).toBe(id);
    const now = jar.get(adminAuth.ADMIN_COOKIE)!.value;
    jar.set(adminAuth.ADMIN_COOKIE, beforeTwoStep);
    expect(await adminAuth.getAdmin()).toBeNull();
    jar.set(adminAuth.ADMIN_COOKIE, now);
  });

  test("an admin who never turns it on keeps the exact old session fingerprint, so the deploy signs nobody out", async () => {
    const a = { passwordHash: "$2a$11$abcdefghijklmnopqrstuv" };
    const { createHash } = await import("node:crypto");
    expect(adminAuth.fp(a)).toBe(createHash("sha256").update(a.passwordHash).digest("base64url").slice(0, 16));
    expect(adminAuth.fp({ ...a, sessionsResetAt: null })).toBe(adminAuth.fp(a));
    expect(adminAuth.fp({ ...a, sessionsResetAt: new Date(1) })).not.toBe(adminAuth.fp(a));
  });

  test("the pieces are wired: own key for the halfway token, login hands over, the UI has the second step", () => {
    const t = src("lib/admin/two-factor.ts");
    expect(t).toContain('env.AUTH_SECRET + ":admin2fa"');
    expect(t).toContain("updateMany({ where: { id: a.id, totpLastStep: a.totpLastStep }");
    const l = src("app/api/admin/login/route.ts");
    expect(l.indexOf("beginAdminSignIn(a)")).toBeGreaterThan(l.indexOf("verifyAdminLogin("));
    expect(l).not.toContain("createAdminSession");
    const f = src("components/admin/LoginForm.tsx");
    expect(f).toContain('"/api/admin/login/verify"');
    expect(f).toContain('autoComplete="one-time-code"');
    expect(src("app/admin/(panel)/account/page.tsx")).toContain("<TwoStepCard email={a.login} admin />");
    for (const p of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const m = src(p);
      const model = m.slice(m.indexOf("model AdminUser {"), m.indexOf("}", m.indexOf("model AdminUser {")));
      for (const c of ["totpSecret    String?", "totpEnabledAt DateTime?", "totpLastStep  Int?", "recoveryCodes String?", "sessionsResetAt DateTime?"]) expect(model).toContain(c);
    }
  });
});
