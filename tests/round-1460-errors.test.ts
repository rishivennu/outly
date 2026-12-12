/**
 * R1460: Admin, Errors. Tagged server error logs, failed page loads and browser error screens are grouped one row per
 * bug, counted per day, searchable by the Ref an error screen shows, and can be marked fixed (they come back if
 * they happen again). Secrets and personal data are masked before anything is saved.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { cleanPath, fingerprintOf, fromArgs, lastDays, normalizeTitle, scrub, tagOf, topFrames } from "../lib/errors/core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/* ---------------- the pure parts ---------------- */

describe("R1460 scrubbing and grouping", () => {
  test("keys, tokens, JWTs, emails and card-like numbers are masked", () => {
    const s = scrub("Bearer abc.def-123 key=sk_live_ABCDEFGHIJKLMNOP token=zzz eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop mail maya@example.com card 4111 1111 1111 1111 ?code=xyz");
    expect(s).not.toMatch(/abc\.def|sk_live|zzz|eyJhbGci|maya@example|4111 1111|xyz/);
    expect(s).toContain("[redacted]");
    expect(s).toContain("[email]");
    expect(s).toContain("[number]");
    expect(scrub("x".repeat(9000)).length).toBe(4000);
  });
  test("cloud keys, basic auth and session-like query values are masked too; a huge report is cut before it is read", () => {
    const s = scrub("AKIA" + "ABCDEFGHIJKLMNOP AIza" + "b".repeat(35) + " Basic dXNlcjpwYXNz ?sig=s1&auth=a1&session=x1&sid=d1&jwt=j1&credential=c1");
    expect(s).not.toMatch(/AKIAABCD|AIzab|dXNlcjpwYXNz|s1|a1|x1|d1|j1|c1/);
    const big = "a".repeat(200_000) + "@example.com";
    const t0 = performance.now();
    expect(scrub(big).length).toBe(4000);
    expect(scrub("a".repeat(8000), 8000)).toBe("a".repeat(8000));
    expect(performance.now() - t0).toBeLessThan(200);
    expect(scrub("me " + "x".repeat(70) + "@example.com")).toContain("[email]");
  });
  test("paths lose their query and fragment; only site paths are kept", () => {
    expect(cleanPath("/posts/abc?token=1#x")).toBe("/posts/abc");
    expect(cleanPath("https://outlly.com/home?x=1")).toBe("/home");
    expect(cleanPath("javascript:alert(1)")).toBeNull();
    expect(cleanPath(null)).toBeNull();
  });
  test("a log line is ours only with a [tag] first; the tag may carry words after it", () => {
    expect(tagOf("[route]")).toBe("route");
    expect(tagOf("[social-x] publish failed")).toBe("social-x");
    expect(tagOf("Warning: React key")).toBeNull();
    expect(tagOf(new Error("x"))).toBeNull();
    expect(fromArgs(["Each child in a list should have a key"])).toBeNull();
  });
  test("the first Error is the title and stack; a METHOD /path argument is the page, not the message", () => {
    const e = new TypeError("Cannot read properties of undefined (reading 'id')");
    const x = fromArgs(["[route]", "POST /api/posts?x=1", e])!;
    expect(x).toMatchObject({ source: "route", path: "/api/posts", title: "TypeError: Cannot read properties of undefined (reading 'id')" });
    expect(x.stack).toContain("TypeError");
    const y = fromArgs(["[social-x] publish failed", "rate limited"])!;
    expect(y).toMatchObject({ source: "social-x", title: "publish failed rate limited", stack: null, path: null });
    expect(fromArgs(["[sweep]"])!.title).toBe("[sweep] logged an error");
  });
  test("ids, numbers, links and quoted values don't split one bug into many rows", () => {
    expect(normalizeTitle('Post cmxja3nzo00004hv0w2r8og0n failed after 3 tries: "quota" at https://graph.example.com/v1?x=1')).toBe("Post <id> failed after <n> tries: <q> at <url>");
    const a = fingerprintOf({ kind: "server", source: "route", title: "Timeout after 3012 ms on cmxja3nzo00004hv0w2r8og0n", stack: null });
    const b = fingerprintOf({ kind: "server", source: "route", title: "Timeout after 45 ms on cmxjb9xyz00004hv0w2r8abcd", stack: null });
    expect(a).toBe(b);
    expect(a).toHaveLength(20);
    expect(fingerprintOf({ kind: "browser", source: "route", title: "Timeout after 45 ms", stack: null })).not.toBe(a);
  });
  test("top frames are ours, without line numbers, folders or the build's numbered chunks", () => {
    const stack = [
      "TypeError: boom",
      "    at load (C:\\srv\\app\\lib\\posts.ts:10:5)",
      "    at /opt/render/project/src/.next/server/chunks/5123.js:1:900",
      "    at Object.run (/opt/render/project/src/node_modules/x/index.js:1:1)",
      "    at node:internal/process/task_queues:95:5",
      "    at page (/opt/render/project/src/.next/server/app/(studio)/home/page.js:2:40)",
    ].join("\n");
    expect(topFrames(stack)).toEqual(["load (lib/posts.ts)", "page (.next/server/app/(studio)/home/page.js)"]);
    // A message that names a module with an "@" is not a frame, so its words never split the group.
    expect(topFrames("Error: Cannot find module '@/lib/x'\n    at load (C:\\srv\\app\\lib\\posts.ts:10:5)")).toEqual(["load (lib/posts.ts)"]);
    expect(topFrames("render@https://outlly.com/app/lib/view.js:3:4")).toEqual(["lib/view.js"]);
    expect(fingerprintOf({ kind: "server", source: "route", title: "TypeError: boom", stack })).toBe(fingerprintOf({ kind: "server", source: "route", title: "TypeError: boom", stack: stack.replace("5123", "877").replace(":10:5", ":12:9") }));
  });
  test("day keys are UTC, oldest first", () => {
    expect(lastDays(3, new Date("2026-12-12T01:00:00Z"))).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
  });
});

/* ---------------- saving, the page's data, fixing ---------------- */

const jar = new Map<string, { value: string; opts: Record<string, unknown> }>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, v]) => ({ name, value: v.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

let db: typeof import("../lib/db").db;
let srv: typeof import("../lib/errors/server");
let adm: typeof import("../lib/errors/admin");
let adminAuth: typeof import("../lib/admin/auth");
let resolveRoute: typeof import("../app/api/admin/errors/[id]/route");
let reportRoute: typeof import("../app/api/errors/route");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  srv = await import("../lib/errors/server");
  adm = await import("../lib/errors/admin");
  adminAuth = await import("../lib/admin/auth");
  resolveRoute = await import("../app/api/admin/errors/[id]/route");
  reportRoute = await import("../app/api/errors/route");
}, 60_000);
afterAll(() => jar.clear());

let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const ctx = (params: Record<string, string> = {}) => ({ params }) as never;
async function signIn(role: "super" | "support" | "marketing") {
  jar.clear();
  const a = await db.adminUser.create({ data: { login: `r1460-${role}-${tag()}`, name: `Admin ${role}`, role, passwordHash: "hash" } });
  await adminAuth.createAdminSession(a);
  return a;
}
const resolve = (id: string, body: unknown) =>
  resolveRoute.POST(new NextRequest(`http://localhost/api/admin/errors/${id}`, { method: "POST", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: JSON.stringify(body) }), ctx({ id }));

describe("R1460 saving errors", () => {
  test("the same bug twice is one row with a count, a day count and its occurrences; secrets never reach the table", async () => {
    const t = tag();
    srv.recordError({ kind: "server", source: "route", title: `TypeError: cannot read 'id' of ${t} token=abc123secret`, stack: "TypeError\n    at f (lib/x.ts:1:1)", path: "/api/posts?x=1", digest: "dig" + t });
    srv.recordError({ kind: "server", source: "route", title: `TypeError: cannot read 'id' of ${t} token=abc123secret`, stack: "TypeError\n    at f (lib/x.ts:2:9)", path: "/api/posts" });
    expect((await srv.flushErrors()).groups).toBe(1);
    const g = await db.errorGroup.findFirstOrThrow({ where: { source: "route", title: { contains: "cannot read" } }, include: { days: true, hits: true }, orderBy: { firstSeen: "desc" } });
    expect(g.count).toBe(2);
    expect(g.title).not.toContain("abc123secret");
    expect(g.path).toBe("/api/posts");
    expect(g.days).toHaveLength(1);
    expect(g.days[0].count).toBe(2);
    expect(g.hits).toHaveLength(2);
    srv.recordError({ kind: "server", source: "route", title: `TypeError: cannot read 'id' of ${t} token=other`, stack: "TypeError\n    at f (lib/x.ts:3:3)" });
    await srv.flushErrors();
    expect((await db.errorGroup.findUniqueOrThrow({ where: { id: g.id } })).count).toBe(3);
  });

  test("only the newest 20 occurrences are kept per bug; a hit from an unknown user is kept without them", async () => {
    const t = tag();
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 3; j++) srv.recordError({ kind: "server", source: "keep", title: `Keep ${t}`, at: new Date(Date.now() - (8 - i) * 60_000 + j), userId: "not-a-user" });
      await srv.flushErrors();
    }
    const g = await db.errorGroup.findFirstOrThrow({ where: { source: "keep" }, orderBy: { firstSeen: "desc" } });
    expect(g.count).toBe(24);
    const hits = await db.errorHit.findMany({ where: { groupId: g.id } });
    expect(hits.length).toBeLessThanOrEqual(20);
    expect(hits.every((h) => h.userId === null)).toBe(true);
  });

  test("tagged console.error lines are captured once installed; untagged ones and the request log are not", async () => {
    const t = tag();
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(srv.installErrorCapture()).toBe(true);
      expect(srv.installErrorCapture()).toBe(false);
      console.error(`[capture-${t}]`, "GET /api/things", new RangeError("too far"));
      console.error("Warning: something from React", t);
      console.error("[request-error]", t);
    } finally {
      // leave capture installed (it wraps whatever console.error was); restore the quiet one only for this file
    }
    await srv.flushErrors();
    console.error = quiet;
    const rows = await db.errorGroup.findMany({ where: { OR: [{ source: `capture-${t}` }, { title: { contains: t } }] } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "server", source: `capture-${t}`, path: "/api/things", title: "RangeError: too far" });
  });

  test("browser reports have their own share of a batch: a flood of them never pushes out a server error", async () => {
    const t = tag();
    for (let i = 0; i < 60; i++) srv.recordError({ kind: "browser", source: "browser", title: `Flood ${t} word${"abcdefghij"[i % 10]}${"klmnopqrst"[Math.floor(i / 10) % 10]}` });
    for (let i = 0; i < 5; i++) srv.recordError({ kind: "server", source: "route", title: `Real ${t} ${"vwxyz"[i]}` });
    await srv.flushErrors();
    expect(await db.errorGroup.count({ where: { kind: "browser", title: { contains: `Flood ${t}` } } })).toBe(20);
    expect(await db.errorGroup.count({ where: { kind: "server", title: { contains: `Real ${t}` } } })).toBe(5);
  });

  test("new kinds of browser error are capped per hour in the database, for every process", async () => {
    const t = tag();
    const recent = await db.errorGroup.count({ where: { kind: "browser", firstSeen: { gt: new Date(Date.now() - 3_600_000) } } });
    const room = Math.max(0, 60 - recent);
    const fill = Array.from({ length: room }, (_, i) => ({ fingerprint: `r1460-fill-${t}-${i}`, kind: "browser", source: "browser", title: `Fill ${t} ${i}`, count: 1, firstSeen: new Date(), lastSeen: new Date() }));
    if (fill.length) await db.errorGroup.createMany({ data: fill });
    srv.recordError({ kind: "browser", source: "browser", title: `Over ${t}` });
    srv.recordError({ kind: "server", source: "route", title: `Server still ${t}` });
    await srv.flushErrors();
    expect(await db.errorGroup.count({ where: { title: `Over ${t}` } })).toBe(0);
    expect(await db.errorGroup.count({ where: { title: `Server still ${t}` } })).toBe(1);
    await db.errorGroup.deleteMany({ where: { fingerprint: { startsWith: `r1460-fill-${t}-` } } });
  });

  test("one bug that can't be saved doesn't take the rest of the batch with it; a lost race finds the row", async () => {
    const t = tag();
    const realUpdate = db.errorGroup.update;
    const realUpsert = db.errorDay.upsert;
    srv.recordError({ kind: "server", source: "route", title: `Gone ${t}` });
    await srv.flushErrors();
    let raced = 0;
    (db.errorGroup as { update: unknown }).update = (async () => {
      throw Object.assign(new Error("Record to update not found."), { code: "P2025" });
    }) as never;
    (db.errorDay as { upsert: unknown }).upsert = (async (a: never) => {
      if (!raced++) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      return (realUpsert as (x: never) => Promise<unknown>).call(db.errorDay, a);
    }) as never;
    try {
      srv.recordError({ kind: "server", source: "route", title: `Gone ${t}` });
      srv.recordError({ kind: "server", source: "route", title: `After ${t}` });
      expect((await srv.flushErrors()).groups).toBe(1);
    } finally {
      (db.errorGroup as { update: unknown }).update = realUpdate;
      (db.errorDay as { upsert: unknown }).upsert = realUpsert;
    }
    expect(raced).toBe(2);
    const after = await db.errorGroup.findFirstOrThrow({ where: { title: `After ${t}` }, include: { days: true } });
    expect(after.days[0].count).toBe(1);
  });

  test("a line logged while a batch is being saved is recorded with the next batch", () => {
    const s = src("lib/errors/server.ts");
    expect(s).not.toContain("if (st.flushing) return;");
    expect(s).toContain('x.source !== "errors"');
  });

  test("the browser report route saves a browser error, with the signed-in person if any", async () => {
    const t = tag();
    const r = await reportRoute.POST(new NextRequest("http://localhost/api/errors", { method: "POST", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ name: "ReferenceError", message: `foo${t} is not defined`, stack: "ReferenceError\n    at x (app/page.js:1:1)", path: "/home?tab=1" }) }), ctx());
    expect(r.status).toBe(200);
    await srv.flushErrors();
    const g = await db.errorGroup.findFirstOrThrow({ where: { title: { contains: `foo${t}` } } });
    expect(g).toMatchObject({ kind: "browser", source: "browser", path: "/home" });
    const bad = await reportRoute.POST(new NextRequest("http://localhost/api/errors", { method: "POST", headers: { origin: "https://evil.example", host: "localhost", "content-type": "application/json" }, body: "{}" }), ctx());
    expect(bad.status).toBe(403);
  });
});

describe("R1460 the page and Mark fixed", () => {
  test("Open lists it with 14 day bars; Ref finds it by digest; Mark fixed moves it, audit-logged; it comes back if it happens again", async () => {
    const t = tag();
    srv.recordError({ kind: "server", source: "page", title: `Render failed ${t}`, digest: `ref${t}`, path: "/home" });
    await srv.flushErrors();
    const open = await adm.adminErrors({ status: "open", q: `Render failed ${t}` });
    expect(open.rows).toHaveLength(1);
    const row = open.rows[0];
    expect(row.bars).toHaveLength(14);
    expect(row.bars[13]).toBe(1);
    expect(row.today).toBe(1);
    expect((await adm.adminErrors({ status: "all", q: `Ref ref${t}` })).rows.map((r) => r.id)).toEqual([row.id]);
    expect((await adm.adminErrors({ status: "all", kind: "browser", q: `Render failed ${t}` })).rows).toHaveLength(0);

    const a = await signIn("support");
    const res = await resolve(row.id, { resolved: true, note: "Fixed in r1460" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, changed: true });
    expect(await db.auditLog.findFirst({ where: { targetType: "error", targetId: row.id, action: "error.resolve", actor: a.login, note: "Fixed in r1460" } })).not.toBeNull();
    expect((await adm.adminErrors({ status: "open", q: `Render failed ${t}` })).rows).toHaveLength(0);
    const fixed = (await adm.adminErrors({ status: "resolved", q: `Render failed ${t}` })).rows[0];
    expect(fixed).toMatchObject({ resolvedBy: a.login, note: "Fixed in r1460", backAgain: false });

    srv.recordError({ kind: "server", source: "page", title: `Render failed ${t}`, at: new Date(Date.now() + 1000) });
    await srv.flushErrors();
    const back = (await adm.adminErrors({ status: "open", q: `Render failed ${t}` })).rows[0];
    expect(back).toMatchObject({ id: row.id, backAgain: true, resolvedAt: null, count: 2 });
    const r2 = await resolve(row.id, { resolved: false });
    expect(await r2.json()).toEqual({ ok: true, changed: false });
  });

  test("marketing admins can't mark errors; an unknown one is 404", async () => {
    await signIn("marketing");
    expect((await resolve("nope", { resolved: true })).status).toBe(403);
    await signIn("super");
    expect((await resolve("nope-not-an-error", { resolved: true })).status).toBe(404);
  });

  test("the sweep clears old occurrences, day counts and rows", async () => {
    const t = tag();
    const old = new Date(Date.now() - 100 * 86_400_000);
    const g = await db.errorGroup.create({ data: { fingerprint: `old${t}`, kind: "server", source: "old", title: "Old", count: 1, firstSeen: old, lastSeen: old } });
    await db.errorDay.create({ data: { groupId: g.id, day: "2026-01-01", count: 1 } });
    await db.errorHit.create({ data: { groupId: g.id, at: old } });
    const r = await adm.sweepErrors();
    expect(r.groups).toBeGreaterThanOrEqual(1);
    expect(await db.errorGroup.findUnique({ where: { id: g.id } })).toBeNull();
  });
});

/* ---------------- wiring ---------------- */

describe("R1460 wiring", () => {
  test("the web server and the workers capture errors; failed requests are recorded with their path", () => {
    expect(src("instrumentation-node.ts")).toContain("installErrorCapture()");
    expect(src("workers/index.ts")).toContain("installErrorCapture()");
    const ins = src("instrumentation.ts");
    expect(ins).toContain('import("./lib/errors/server")');
    expect(ins).toContain('source: "request"');
  });
  test("every error screen reports; the sweep prunes; the console links the page for support and super", () => {
    for (const f of ["app/error.tsx", "app/global-error.tsx", "app/admin/(panel)/error.tsx"]) expect(src(f)).toContain("reportError(error)");
    expect(src("app/api/cron/sweep/route.ts")).toContain("sweepErrors(");
    expect(src("components/admin/AdminShell.tsx")).toContain('{ href: "/admin/errors", label: "Errors"');
    expect(src("app/admin/(panel)/errors/page.tsx")).toContain('requireAdmin("health")');
  });
  test("the browser reporter skips server errors (digest), stale chunks, offline and View as", () => {
    const s = src("lib/client/report-error.ts");
    expect(s).toContain("error.digest) return");
    expect(s).toContain("isChunkError(error)");
    expect(s).toContain("navigator.onLine");
    expect(s).toContain('hasAttribute("data-view-as")');
  });
});
