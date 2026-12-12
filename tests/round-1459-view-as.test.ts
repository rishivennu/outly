/**
 * R1459: Admin "View as". A support or super admin opens a creator's studio as that creator sees it, read only, for
 * 30 minutes. A reason is required and kept in the audit log; every write is refused while it is on.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { VIEW_AS_COOKIE, VIEW_AS_TTL_S, VIEW_AS_WORDS, canViewAs, minutesLeft, readViewAs, signViewAs, viewAsBlock } from "../lib/view-as-core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/* ---------------- the pure rules ---------------- */

describe("R1459 the View as cookie", () => {
  const S = "test-secret-for-view-as-0123456789";
  test("signs and reads back who is viewed and by whom, for 30 minutes", async () => {
    const now = Math.floor(Date.now() / 1000);
    const t = await signViewAs({ userId: "u1", adminId: "a1" }, S, now);
    expect(await readViewAs(t, S)).toEqual({ userId: "u1", adminId: "a1", exp: now + VIEW_AS_TTL_S });
    expect(VIEW_AS_TTL_S).toBe(1800);
  });
  test("a wrong secret, an expired cookie, junk or nothing reads as no View as", async () => {
    const t = await signViewAs({ userId: "u1", adminId: "a1" }, S);
    expect(await readViewAs(t, "another-secret-entirely-0123456789")).toBeNull();
    const old = await signViewAs({ userId: "u1", adminId: "a1" }, S, Math.floor(Date.now() / 1000) - VIEW_AS_TTL_S - 5);
    expect(await readViewAs(old, S)).toBeNull();
    expect(await readViewAs("x.y.z", S)).toBeNull();
    expect(await readViewAs(undefined, S)).toBeNull();
    expect(await readViewAs(t, "")).toBeNull();
  });
  test("a creator sign-in token signed with the session secret itself is not a View as cookie", async () => {
    const { SignJWT } = await import("jose");
    const plain = await new SignJWT({ adm: "a1", va: 1 }).setProtectedHeader({ alg: "HS256" }).setSubject("u1").setExpirationTime("10m").sign(new TextEncoder().encode(S));
    expect(await readViewAs(plain, S)).toBeNull();
  });
  test("only support and super admins may view", () => {
    expect(["super", "support", "finance", "marketing", "", null].map(canViewAs)).toEqual([true, true, false, false, false, false]);
  });
  test("minutes left round up and never go below 0", () => {
    const now = 1_000_000_000_000;
    expect(minutesLeft(now / 1000 + 61, now)).toBe(2);
    expect(minutesLeft(now / 1000 + 1800, now)).toBe(30);
    expect(minutesLeft(now / 1000 - 5, now)).toBe(0);
  });
});

describe("R1459 what is refused while viewing", () => {
  test("every API write except the admin console's", () => {
    for (const [m, p] of [["POST", "/api/posts"], ["PATCH", "/api/links/x"], ["DELETE", "/api/accounts/x"], ["PUT", "/api/settings"], ["post", "/api/messages/x/reply"]]) expect(viewAsBlock(m, p)).toBe(VIEW_AS_WORDS);
    expect(viewAsBlock("POST", "/api/admin/view-as/end")).toBeNull();
    expect(viewAsBlock("POST", "/api/admin/users/x")).toBeNull();
    expect(viewAsBlock("POST", "/api/administrator")).toBe(VIEW_AS_WORDS);
  });
  test("reads that act or hand over data: connect, callback, sign-in, export, public API, clip downloads", () => {
    for (const p of ["/api/accounts/instagram/connect", "/api/accounts/youtube/callback", "/api/auth/logout", "/api/auth", "/api/v1/posts", "/api/settings/export", "/api/clipper/clips/c1/download"]) expect(viewAsBlock("GET", p)).toBe(VIEW_AS_WORDS);
  });
  test("invoices, credit notes, the device list and sessions are not handed over", () => {
    for (const p of ["/api/pip/file", "/api/pip/file/x", "/api/billing/invoices/OUT-1", "/api/billing/credit-notes/CN-1", "/api/me/sessions", "/api/me/devices"]) expect(viewAsBlock("GET", p)).toBe(VIEW_AS_WORDS);
    expect(viewAsBlock("GET", "/api/billing")).toBeNull();
  });
  test("plain reads and pages are fine", () => {
    for (const p of ["/api/posts", "/api/links", "/api/media/m1", "/api/accounts", "/api/settings", "/home", "/calendar"]) expect(viewAsBlock("GET", p)).toBeNull();
    expect(viewAsBlock("HEAD", "/api/posts")).toBeNull();
  });
});

/* ---------------- against the test database ---------------- */

const jar = new Map<string, { value: string; opts: Record<string, unknown> }>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
let reqHeaders = new Headers();
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => reqHeaders }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

let db: typeof import("../lib/db").db;
let auth: typeof import("../lib/auth");
let adminAuth: typeof import("../lib/admin/auth");
let startRoute: typeof import("../app/api/admin/view-as/route");
let endRoute: typeof import("../app/api/admin/view-as/end/route");
let linksRoute: typeof import("../app/api/links/route");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  auth = await import("../lib/auth");
  adminAuth = await import("../lib/admin/auth");
  startRoute = await import("../app/api/admin/view-as/route");
  endRoute = await import("../app/api/admin/view-as/end/route");
  linksRoute = await import("../app/api/links/route");
}, 60_000);
afterAll(() => jar.clear());

let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const creator = () => db.user.create({ data: { name: "Maya Viewed", email: `va-${tag()}@test.dev`, passwordHash: "x" } });
async function signIn(role: "super" | "support" | "finance" | "marketing") {
  jar.clear();
  const a = await db.adminUser.create({ data: { login: `r1459-${role}-${tag()}`, name: `Admin ${role}`, role, passwordHash: `hash-${tag()}` } });
  await adminAuth.createAdminSession(a);
  return a;
}
const same = { origin: "http://localhost", host: "localhost", "content-type": "application/json" };
const ctx = { params: {} } as never;
const start = async (body: unknown) => {
  const r = await startRoute.POST(new NextRequest("http://localhost/api/admin/view-as", { method: "POST", headers: same, body: JSON.stringify(body) }), ctx);
  return { status: r.status, body: await r.json() };
};
const end = async () => {
  const r = await endRoute.POST(new NextRequest("http://localhost/api/admin/view-as/end", { method: "POST", headers: same, body: "{}" }));
  return { status: r.status, body: await r.json() };
};

describe("R1459 starting and ending", () => {
  test("support starts it with a reason: the cookie is set (30 min, http only), audit-logged, and the studio is that creator's", async () => {
    const u = await creator();
    const a = await signIn("support");
    const r = await start({ userId: u.id, reason: "Ticket 77: calendar empty" });
    expect(r).toEqual({ status: 200, body: { to: "/home" } });
    const c = jar.get(VIEW_AS_COOKIE)!;
    expect(c.opts).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/", maxAge: VIEW_AS_TTL_S + 60 });
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "user.viewas", targetId: u.id } });
    expect(log).toMatchObject({ actor: a.login, actorRole: "support", email: u.email.toLowerCase(), note: `Ticket 77: calendar empty (admin ${a.id})` });
    const me = await auth.getCurrentUser();
    expect(me).toMatchObject({ id: u.id, email: u.email, role: "owner", actor: null });
    expect(me!.viewAs).toMatchObject({ adminId: a.id, adminName: a.name, adminLogin: a.login });
  });

  test("ending removes the cookie, logs it and points back at that person in Admin, Users", async () => {
    const u = await creator();
    const a = await signIn("super");
    await start({ userId: u.id, reason: "Checking a report" });
    const r = await end();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, to: `/admin/users?q=${encodeURIComponent(u.email)}` });
    expect(jar.has(VIEW_AS_COOKIE)).toBe(false);
    expect(await db.auditLog.count({ where: { action: "user.viewas.end", targetId: u.id, actor: a.login } })).toBe(1);
    expect(await auth.getCurrentUser()).toBeNull();
  });

  test("the form POST (no JSON) is a 303 back to Admin, Users; a cross-site POST is refused", async () => {
    const u = await creator();
    await signIn("super");
    await start({ userId: u.id, reason: "Checking a report" });
    const bad = await endRoute.POST(new NextRequest("http://localhost/api/admin/view-as/end", { method: "POST", headers: { origin: "https://evil.example.com", host: "localhost" } }));
    expect(bad.status).toBe(403);
    expect(jar.has(VIEW_AS_COOKIE)).toBe(true);
    const r = await endRoute.POST(new NextRequest("http://localhost/api/admin/view-as/end", { method: "POST", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/x-www-form-urlencoded" } }));
    expect(r.status).toBe(303);
    expect(new URL(r.headers.get("location")!).pathname).toBe("/admin/users");
    expect(jar.has(VIEW_AS_COOKIE)).toBe(false);
  });

  test("the GET (a cookie that no longer holds) clears it without an audit row; from another site it changes nothing", async () => {
    const u = await creator();
    await signIn("super");
    await start({ userId: u.id, reason: "Checking a report" });
    const cross = await endRoute.GET(new NextRequest("http://localhost/api/admin/view-as/end", { headers: { "sec-fetch-site": "cross-site" } }));
    expect(cross.status).toBe(303);
    expect(jar.has(VIEW_AS_COOKIE)).toBe(true);
    const r = await endRoute.GET(new NextRequest("http://localhost/api/admin/view-as/end", { headers: { "sec-fetch-site": "same-origin" } }));
    expect(r.status).toBe(303);
    expect(jar.has(VIEW_AS_COOKIE)).toBe(false);
    expect(await db.auditLog.count({ where: { action: "user.viewas.end", targetId: u.id } })).toBe(0);
  });

  test("refused on the admin subdomain (the cookie could never reach the studio)", async () => {
    const u = await creator();
    await signIn("super");
    const r = await startRoute.POST(new NextRequest("http://admin.outlly.com/api/admin/view-as", { method: "POST", headers: { origin: "http://admin.outlly.com", host: "admin.outlly.com", "content-type": "application/json" }, body: JSON.stringify({ userId: u.id, reason: "Ticket 5" }) }), ctx);
    expect(r.status).toBe(409);
    expect(jar.has(VIEW_AS_COOKIE)).toBe(false);
  });

  test("finance and marketing can't; a reason is required; an unknown account is 404", async () => {
    const u = await creator();
    await signIn("finance");
    expect((await start({ userId: u.id, reason: "Looking at billing" })).status).toBe(403);
    await signIn("marketing");
    expect((await start({ userId: u.id, reason: "Looking" })).status).toBe(403);
    await signIn("support");
    expect((await start({ userId: u.id, reason: "  ab  " })).status).toBe(400);
    expect((await start({ userId: u.id })).status).toBe(400);
    expect((await start({ userId: "no-such-user", reason: "Ticket 9" })).status).toBe(404);
    expect(jar.has(VIEW_AS_COOKIE)).toBe(false);
    expect(await db.auditLog.count({ where: { action: "user.viewas", targetId: u.id } })).toBe(0);
  });
});

describe("R1459 the cookie only works for the admin who started it", () => {
  test("signed out of Admin, another admin, a deactivated admin, or one moved to finance: nobody is signed in", async () => {
    const u = await creator();
    const a = await signIn("support");
    await start({ userId: u.id, reason: "Ticket 12" });
    const va = jar.get(VIEW_AS_COOKIE)!;
    expect((await auth.getCurrentUser())?.id).toBe(u.id);

    jar.delete(adminAuth.ADMIN_COOKIE);
    expect(await auth.getCurrentUser()).toBeNull();

    await signIn("super");
    jar.set(VIEW_AS_COOKIE, va);
    expect(await auth.getCurrentUser()).toBeNull();

    jar.clear();
    await adminAuth.createAdminSession(await db.adminUser.findUniqueOrThrow({ where: { id: a.id } }));
    jar.set(VIEW_AS_COOKIE, va);
    expect((await auth.getCurrentUser())?.id).toBe(u.id);
    await db.adminUser.update({ where: { id: a.id }, data: { role: "finance" } });
    expect(await auth.getCurrentUser()).toBeNull();
    await db.adminUser.update({ where: { id: a.id }, data: { role: "support", active: false } });
    expect(await auth.getCurrentUser()).toBeNull();
  });
});

describe("R1459 read only, in the API", () => {
  test("route(): reads answer as the creator, writes are 403 VIEW_AS", async () => {
    const u = await creator();
    await signIn("support");
    await start({ userId: u.id, reason: "Ticket 31" });
    const get = await linksRoute.GET(new NextRequest("http://localhost/api/links", { headers: { cookie: "x=1" } }), ctx);
    expect(get.status).toBe(200);
    const post = await linksRoute.POST(new NextRequest("http://localhost/api/links", { method: "POST", headers: same, body: JSON.stringify({ url: "https://shop.example.com/a" }) }), ctx);
    expect(post.status).toBe(403);
    expect(await post.json()).toEqual({ error: VIEW_AS_WORDS, code: "VIEW_AS" });
    expect(await db.shortLink.count({ where: { userId: u.id, url: "https://shop.example.com/a" } })).toBe(0);
  });
});

describe("R1459 read only, at the database (reads that would change something on the way)", () => {
  test("a marked request can't write any table but the audit trail and the error log; reads still work", async () => {
    const u = await creator();
    const { markViewing, ViewAsWriteError } = await import("../lib/view-as-guard");
    markViewing(Math.floor(Date.now() / 1000) + 600);
    reqHeaders = new Headers({ "x-view-as": "1" });
    try {
      await expect(Promise.resolve(db.user.update({ where: { id: u.id }, data: { name: "Changed" } }))).rejects.toBeInstanceOf(ViewAsWriteError);
      await expect(Promise.resolve(db.user.updateMany({ where: { id: u.id }, data: { name: "Changed" } }))).rejects.toBeInstanceOf(ViewAsWriteError);
      await expect(Promise.resolve(db.shortLink.create({ data: { userId: u.id, code: "zz59abc", url: "https://shop.example.com/" } }))).rejects.toBeInstanceOf(ViewAsWriteError);
      await expect(Promise.resolve(db.$transaction(async (tx) => tx.user.update({ where: { id: u.id }, data: { name: "In a transaction" } })))).rejects.toBeInstanceOf(ViewAsWriteError);
      await expect(Promise.resolve(db.$executeRawUnsafe("UPDATE \"User\" SET name = 'raw' WHERE id = ?", u.id))).rejects.toBeInstanceOf(ViewAsWriteError);
      expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).name).toBe("Maya Viewed");
      await db.auditLog.create({ data: { actor: "t", actorRole: "support", action: "test.viewas", targetType: "user", targetId: u.id, email: u.email, note: "" } });
    } finally {
      reqHeaders = new Headers();
    }
    await db.user.update({ where: { id: u.id }, data: { name: "Unmarked request" } });
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).name).toBe("Unmarked request");
  });

  test("route() answers a refused write as a calm 403, not a 500", async () => {
    const u = await creator();
    await signIn("support");
    await start({ userId: u.id, reason: "Ticket 40" });
    reqHeaders = new Headers({ "x-view-as": "1" });
    try {
      const { route, json } = await import("../lib/http");
      const h = route(async (_req, { user }) => json(await db.user.update({ where: { id: user.id }, data: { name: "x" } })));
      const r = await h(new NextRequest("http://localhost/api/whatever"), ctx);
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: VIEW_AS_WORDS, code: "VIEW_AS" });
    } finally {
      reqHeaders = new Headers();
    }
  });

  test("a token is never refreshed and activity is never recorded while viewing", () => {
    const acct = src("lib/live/account.ts");
    expect(acct).toMatch(/async function refreshNow[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*if \(await viewingNow\(\)\) return stale;/);
    const act = src("lib/analytics/activity.ts");
    expect(act).toContain("const viewing = viewingNow();");
    expect(act).toContain("if (await viewing) return;");
    expect(src("lib/db.ts")).toContain("installViewAsGuard(db);");
    // Prisma 6 drops $use: the guard would silently stop guarding
    expect(typeof (db as unknown as { $use?: unknown }).$use).toBe("function");
  });

  test("review 2: a fresh process is guarded from its first View as request, even one nobody is signed in to", async () => {
    const u = await creator();
    (globalThis as unknown as { __outllyViewAsUntil?: number }).__outllyViewAsUntil = undefined;
    reqHeaders = new Headers({ "x-view-as": "1" });
    try {
      const { route, json } = await import("../lib/http");
      const h = route(async () => json(await db.user.update({ where: { id: u.id }, data: { name: "cold" } })), { auth: false });
      const r = await h(new NextRequest("http://localhost/api/whatever", { headers: { "x-view-as": "1" } }), ctx);
      expect(r.status).toBe(403);
    } finally {
      reqHeaders = new Headers();
    }
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).name).not.toBe("cold");
  });

  test("review 2: reads that write on the way skip the write instead of failing; after() work is not queued", () => {
    expect(src("lib/messages/service.ts")).toContain("if (!before && t.unread && !(await viewingNow())) await db.dmThread.update(");
    expect(src("lib/support/live.ts")).toContain("if (s && open && !(await viewingNow())) {");
    const ideas = src("app/api/platforms/[platform]/ideas/route.ts");
    expect(ideas.indexOf("if (user.viewAs) return json({ suggestions: [] });")).toBeGreaterThan(0);
    expect(ideas.indexOf("if (user.viewAs) return json({ suggestions: [] });")).toBeLessThan(ideas.indexOf("await chargeAi("));
    expect(src("app/api/app/bootstrap/route.ts")).toContain("if (native && installId && !user.viewAs) {");
    const bill = src("app/(studio)/billing/page.tsx");
    expect(bill).toContain("if (!user.viewAs) await expireSubscriptions(user.id);");
    expect(bill).toContain("if (user.viewAs) notice = null;\n  else if (searchParams.checkout === \"return\"");
  });
});

/* ---------------- middleware ---------------- */

describe("R1459 middleware", () => {
  const realFetch = globalThis.fetch;
  let mw: typeof import("../middleware").middleware;
  let config: typeof import("../middleware").config;
  let secret = "";
  beforeAll(async () => {
    globalThis.fetch = (async (u: string | URL | Request) => {
      if (String(u instanceof Request ? u.url : u).includes("/api/maintenance")) return new Response(JSON.stringify({ maintenance: false, waitlist: false, hide: [] }), { headers: { "content-type": "application/json" } });
      return realFetch(u as Request);
    }) as typeof fetch;
    ({ middleware: mw, config } = await import("../middleware"));
    secret = process.env.AUTH_SECRET ?? "";
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });
  const req = (path: string, method: string, cookie?: string) => new NextRequest(new URL(path, "http://localhost:3100"), { method, headers: cookie ? { cookie } : {} });

  test("the API runs the middleware only when the View as cookie is set", () => {
    const m = config.matcher as unknown[];
    expect(m).toContainEqual({ source: "/api/:path*", has: [{ type: "cookie", key: VIEW_AS_COOKIE }] });
    expect(typeof m[0]).toBe("string");
    expect((m[1] as { has: { type: string }[] }).has[0].type).toBe("host");
  });

  test("with the cookie: API writes are 403 (even a forged one), admin writes and plain reads pass", async () => {
    const forged = `${VIEW_AS_COOKIE}=forged`;
    const w = await mw(req("/api/posts", "POST", forged));
    expect(w.status).toBe(403);
    expect(await w.json()).toEqual({ error: VIEW_AS_WORDS, code: "VIEW_AS" });
    expect((await mw(req("/api/settings/export", "GET", forged))).status).toBe(403);
    const a = await mw(req("/api/admin/view-as/end", "POST", forged));
    expect(a.status).toBe(200);
    expect(a.headers.get("x-middleware-next")).toBe("1");
    expect(a.headers.get("x-middleware-request-x-view-as")).toBeNull();
    const g = await mw(req("/api/posts", "GET", forged));
    expect(g.headers.get("x-middleware-next")).toBe("1");
    expect(g.headers.get("x-middleware-request-x-view-as")).toBe("1");
  });

  test("the cookie does not open what the cdn, media and webhooks hosts close", async () => {
    const r = await mw(new NextRequest(new URL("https://cdn.outlly.com/api/files"), { headers: { host: "cdn.outlly.com", cookie: `${VIEW_AS_COOKIE}=junk` } }));
    expect(r.status).toBe(404);
  });

  test("studio pages are marked for the database guard; the admin console never is", async () => {
    const good = await signViewAs({ userId: "u1", adminId: "a1" }, secret);
    const page = await mw(req("/home", "GET", `${VIEW_AS_COOKIE}=${good}`));
    expect(page.headers.get("x-middleware-request-x-view-as")).toBe("1");
    const fake = await mw(new NextRequest(new URL("/home", "http://localhost:3100"), { headers: { "x-view-as": "1" } }));
    expect(fake.headers.get("x-middleware-request-x-view-as")).toBeNull();
  });

  test("a valid cookie opens the studio pages without a sign-in cookie; a forged one does not", async () => {
    const good = await signViewAs({ userId: "u1", adminId: "a1" }, secret);
    const ok = await mw(req("/home", "GET", `${VIEW_AS_COOKIE}=${good}`));
    expect(ok.headers.get("location") ?? "").not.toContain("/login");
    const no = await mw(req("/home", "GET", `${VIEW_AS_COOKIE}=forged`));
    expect(no.headers.get("location") ?? "").toContain("/login");
  });
});

/* ---------------- the studio and the console ---------------- */

describe("R1459 wiring", () => {
  test("the studio shows the banner, skips the activity stamp and the welcome extras, and clears a stale cookie", () => {
    const s = src("app/(studio)/layout.tsx");
    expect(s).toContain('if (viewCookie && !user?.viewAs) redirect("/api/admin/view-as/end")');
    expect(s).toContain("<ViewAsBanner");
    expect(s).toMatch(/if \(!viewing\)[^\n]*touchAll|!viewing && [^\n]*touchAll|viewing \? [^\n]*touchAll/);
    for (const c of ["<PushBridge", "<PwaWelcome", "<Tour", "<WhatsNew", "<PostHogIdentify"]) {
      const at = s.indexOf(c);
      expect(at).toBeGreaterThan(-1);
      expect(s.slice(Math.max(0, at - 400), at)).toContain("viewing");
    }
    // the browser check found Home's offer sheet opening over the banner (a modal hides the banner from screen readers)
    expect(src("app/(studio)/home/page.tsx")).toContain("if (user.viewAs) return null;");
  });
  test("in the browser, a change is refused before anything is sent (only the way out still goes)", async () => {
    const g = globalThis as unknown as { document?: unknown; fetch: typeof fetch };
    const realFetch = g.fetch;
    const hadDoc = "document" in g;
    let sent = 0;
    g.fetch = (async () => (sent++, new Response("{}", { headers: { "content-type": "application/json" } }))) as unknown as typeof fetch;
    g.document = { documentElement: { hasAttribute: (n: string) => n === "data-view-as" } };
    try {
      const { api, ApiError } = await import("../lib/client/api");
      const e = await api("/api/posts", { method: "POST", json: {} }).catch((x) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect(e).toMatchObject({ status: 403, code: "VIEW_AS", message: VIEW_AS_WORDS });
      expect(sent).toBe(0);
      await api("/api/posts");
      await api("/api/admin/view-as/end", { method: "POST", json: {} });
      expect(sent).toBe(2);
      // only the way out: any other admin call from the studio is refused too
      expect(await api("/api/admin/users/x", { method: "POST", json: {} }).catch((x) => x)).toBeInstanceOf(ApiError);
      expect(sent).toBe(2);
    } finally {
      g.fetch = realFetch;
      if (!hadDoc) delete g.document;
    }
  });
  test("the banner says it is read only and stops with a same-site form POST", () => {
    const b = src("components/shell/ViewAsBanner.tsx");
    expect(b).toContain('action="/api/admin/view-as/end"');
    expect(b).toContain('method="post"');
    expect(b).toContain("Read only");
    expect(b).toContain('html.setAttribute("data-view-as", "")');
    expect(b).toContain("form.current?.requestSubmit()");
    expect(b).not.toContain("view-as-core");
    expect(src("app/globals.css")).toContain("html[data-view-as] .mtop { top: var(--va-h, 0px); padding-top: 0; }");
  });
  test("Admin, Users offers View as only to support and super admins, with a required reason", () => {
    const p = src("app/admin/(panel)/users/page.tsx");
    expect(p).toContain("canViewAs(admin.role)");
    expect(p).toContain("{viewAs && <ViewAsButton");
    const btn = src("components/admin/users/ViewAsButton.tsx");
    expect(btn).toContain("VIEW_AS_REASON_MIN");
    expect(btn).toContain('"/api/admin/view-as"');
    expect(btn).not.toContain("view-as-core");
    expect(p).toContain("!adminHost({ ADMIN_HOST: process.env.ADMIN_HOST");
  });

  test("the help centre opens while viewing: the FAQ's one-time fixes (writes) wait for a normal request", () => {
    const f = src("lib/support/faq.ts");
    expect(f).toContain("if (await viewingNow()) return readFaq(opts);");
    const list = f.slice(f.indexOf("export async function listFaq"), f.indexOf("async function readFaq"));
    expect(list.indexOf("await viewingNow()")).toBeLessThan(list.indexOf("await ensureFaq()"));
    expect(f.slice(f.indexOf("async function readFaq"))).not.toMatch(/ensureFaq\(\)|\.(create|update|upsert|delete)(Many)?\(/);
  });
});
