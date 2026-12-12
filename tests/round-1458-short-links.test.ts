/**
 * R1458: tracked short links. outlly.com/l/<code> counts a tap from a person and sends them on. Made by hand on
 * Analytics, Links, or by Create's "Track links" (each https link in a caption becomes its own short link). Admins can
 * turn one off (a tap then goes to the home page), audit-logged.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { isBotAgent } from "../lib/auto-replies/core";
import { MAX_PER_SHORTEN, MAX_SHORT_LINKS, NEW_ACCOUNT_SHORT_LINKS, SHORT_CODE_RE, shortCap, findLinks, isOwnLink, linkName, makeCode, replaceLinks, shortPath, sourceLabel, trackable } from "../lib/short-links/core";
import { memberBlock } from "../lib/team/roles";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const SITE = "https://outlly.example";

/* ---------------- the pure rules ---------------- */

describe("R1458 codes and names", () => {
  test("a code is 7 lowercase letters or digits, every character equally likely (bytes 252 and up are dropped)", () => {
    for (let i = 0; i < 200; i++) expect(makeCode()).toMatch(SHORT_CODE_RE);
    const bytes = Uint8Array.from([255, 252, 0, 35, 36, 71, 251, 1, 2, 3, 4, 5, 6, 7]);
    expect(makeCode(() => bytes)).toBe("a9a99bc");
    expect(shortPath("abc1234")).toBe("/l/abc1234");
  });
  test("a link with no name of its own reads as its host and path", () => {
    expect(linkName("https://www.shop.example.com/presets/")).toBe("shop.example.com/presets");
    expect(linkName("https://x.example.org/")).toBe("x.example.org");
    expect([...linkName("https://a.example.com/" + "x".repeat(100))]).toHaveLength(60);
  });
  test("where a link was made", () => {
    const name = (p: string) => (p === "youtube" ? "YouTube" : null);
    expect(sourceLabel("create:youtube", name)).toBe("From Create, YouTube");
    expect(sourceLabel("create:zzz", name)).toBe("From Create");
    expect(sourceLabel("manual", name)).toBe("Made here");
    expect(sourceLabel(null, name)).toBe("Made here");
  });
});

describe("R1458 finding links in a caption", () => {
  test("sentence punctuation and a closing bracket that isn't the link's own stay outside the link", () => {
    const t = "Kit here (https://shop.example.com/kit). Or https://a.example.com/b?c=1, now! Wiki https://en.example.org/wiki/Foo_(bar)";
    expect(findLinks(t, SITE).map((f) => f.raw)).toEqual(["https://shop.example.com/kit", "https://a.example.com/b?c=1", "https://en.example.org/wiki/Foo_(bar)"]);
    const f = findLinks(t, SITE)[0];
    expect(t.slice(f.start, f.end)).toBe(f.raw);
  });
  test("our own short links and link-in-bio pages are never shortened again", () => {
    expect(isOwnLink(`${SITE}/l/abc1234`, SITE)).toBe(true);
    expect(isOwnLink("https://www.outlly.example/@maya", SITE)).toBe(true);
    expect(isOwnLink(`${SITE}/pricing`, SITE)).toBe(false);
    expect(isOwnLink("https://other.example.com/l/abc1234", SITE)).toBe(false);
    expect(findLinks(`a ${SITE}/l/abc1234 b ${SITE}/@maya c https://shop.example.com/x`, SITE).map((f) => f.raw)).toEqual(["https://shop.example.com/x"]);
  });
  test("trackable: usable addresses only, each once, at most 10", () => {
    const t = "https://shop.example.com/a https://shop.example.com/a http://plain.example.com/b https://localhost/x https://10.0.0.1/y";
    expect(trackable(t, SITE)).toEqual([
      { raw: "https://shop.example.com/a", url: "https://shop.example.com/a" },
      { raw: "http://plain.example.com/b", url: "https://plain.example.com/b" },
    ]);
    const many = Array.from({ length: 14 }, (_, i) => `https://s${i}.example.com/p`).join(" ");
    expect(trackable(many, SITE)).toHaveLength(MAX_PER_SHORTEN);
    expect(trackable("no links here, javascript:alert(1)", SITE)).toEqual([]);
  });
  test("replace swaps only the links that got a short link, and keeps every other character", () => {
    const t = "Shop (https://shop.example.com/kit). Free: https://free.example.com/x!";
    const out = replaceLinks(t, SITE, new Map([["https://shop.example.com/kit", `${SITE}/l/aaaaaaa`]]));
    expect(out).toBe(`Shop (${SITE}/l/aaaaaaa). Free: https://free.example.com/x!`);
  });
});

/* ---------------- routes, against the test database ---------------- */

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
const g = globalThis as unknown as { __fmtUser?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__fmtUser !== undefined ? g.__fmtUser : realGetCurrentUser()) }));

let db: typeof import("../lib/db").db;
let sl: typeof import("../lib/short-links");
let site: string;
let linksRoute: typeof import("../app/api/links/route");
let linkRoute: typeof import("../app/api/links/[id]/route");
let shortenRoute: typeof import("../app/api/links/shorten/route");
let goRoute: typeof import("../app/l/[code]/route");
let adminRoute: typeof import("../app/api/admin/short-links/[id]/route");
let adminAuth: typeof import("../lib/admin/auth");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  sl = await import("../lib/short-links");
  site = (await import("../lib/site-url")).siteUrl().replace(/\/$/, "");
  linksRoute = await import("../app/api/links/route");
  linkRoute = await import("../app/api/links/[id]/route");
  shortenRoute = await import("../app/api/links/shorten/route");
  goRoute = await import("../app/l/[code]/route");
  adminRoute = await import("../app/api/admin/short-links/[id]/route");
  adminAuth = await import("../lib/admin/auth");
}, 60_000);
afterAll(() => {
  delete g.__fmtUser;
  jar.clear();
});

let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const creator = (timezone = "UTC") => db.user.create({ data: { name: "Links Test", email: `sl-${tag()}@test.dev`, passwordHash: "x", timezone } });
type U = Awaited<ReturnType<typeof creator>>;
function as(u: U, role: "owner" | "manager" | "editor" = "owner") {
  jar.clear();
  const actor = role === "owner" ? null : { id: `member-${n}`, name: "Member", email: "member@test.dev" };
  g.__fmtUser = { ...u, role, joinedAt: u.createdAt, actor, scope: null, baseScope: null, ws: null };
}
const signedIn = { cookie: "studio_session=test" };
const headers = { ...signedIn, origin: "http://localhost", host: "localhost", "content-type": "application/json" };
const ctx = (params: Record<string, string> = {}) => ({ params }) as never;
const call = async (fn: (req: NextRequest, c: never) => Promise<Response>, method: string, path: string, body?: unknown, params?: Record<string, string>) => {
  const r = await fn(new NextRequest(`http://localhost${path}`, { method, headers: method === "GET" ? signedIn : headers, body: body === undefined ? undefined : JSON.stringify(body) }), ctx(params));
  return { status: r.status, body: await r.json() };
};
const list = () => call(linksRoute.GET, "GET", "/api/links");
const add = (url: string, label?: string) => call(linksRoute.POST, "POST", "/api/links", { url, label });
const patch = (id: string, b: unknown) => call(linkRoute.PATCH, "PATCH", `/api/links/${id}`, b, { id });
const del = (id: string) => call(linkRoute.DELETE, "DELETE", `/api/links/${id}`, undefined, { id });
const shorten = (text: string, platform: string | null) => call(shortenRoute.POST, "POST", "/api/links/shorten", { text, platform });

const HUMAN = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
const tap = async (code: string, ip: string, ua = HUMAN) => {
  const r = await goRoute.GET(new NextRequest(`http://localhost/l/${code}`, { headers: { "x-forwarded-for": ip, "user-agent": ua } }), { params: Promise.resolve({ code }) });
  return { status: r.status, to: r.headers.get("location"), robots: r.headers.get("x-robots-tag") };
};

describe("R1458 the Links tab's routes", () => {
  test("make one by hand: cleaned, named or not, newest first; a bad address or one of ours is refused", async () => {
    const u = await creator();
    as(u);
    const a = await add("shop.example.com/kit", "  Spice   kit ");
    expect(a.status).toBe(201);
    expect(a.body.links[0]).toMatchObject({ id: a.body.made, url: "https://shop.example.com/kit", label: "Spice kit", named: true, source: "manual", enabled: true, clicks: 0, last30: 0 });
    expect(a.body.links[0].short).toBe(`${site}/l/${a.body.links[0].code}`);
    const b = await add("https://news.example.com/");
    expect(b.body.links.map((l: { label: string }) => l.label)).toEqual(["news.example.com", "Spice kit"]);
    expect(b.body.links[0].named).toBe(false);
    for (const bad of ["javascript:alert(1)", "https://localhost/x", `${site}/l/${a.body.links[0].code}`]) {
      const r = await add(bad);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("URL");
    }
    expect((await list()).body.links).toHaveLength(2);
  });

  test("rename and switch off change only what was sent; remove takes the counts with it", async () => {
    const u = await creator();
    as(u);
    const id = (await add("https://shop.example.com/kit", "Kit")).body.made;
    expect((await patch(id, { enabled: false })).body.links[0]).toMatchObject({ enabled: false, label: "Kit" });
    expect((await patch(id, { label: "Diwali kit" })).body.links[0]).toMatchObject({ enabled: false, label: "Diwali kit" });
    expect((await patch(id, { label: "" })).body.links[0]).toMatchObject({ label: "shop.example.com/kit", named: false, enabled: false });
    await db.linkStatDay.create({ data: { kind: "short-tap", refId: id, userId: u.id, day: "2026-12-01", n: 3 } });
    expect((await del(id)).body.links).toEqual([]);
    expect(await db.linkStatDay.count({ where: { refId: id } })).toBe(0);
  });

  test("another studio's link is not found; editors make links but can't change or remove them", async () => {
    const [u, other] = [await creator(), await creator()];
    as(other);
    const theirs = (await add("https://other.example.com/")).body.made;
    as(u);
    expect((await patch(theirs, { enabled: false })).status).toBe(404);
    expect((await del(theirs)).status).toBe(404);
    as(u, "editor");
    const mine = await add("https://shop.example.com/");
    expect(mine.status).toBe(201);
    expect((await patch(mine.body.made, { enabled: false })).status).toBe(403);
    expect((await del(mine.body.made)).status).toBe(403);
    expect((await shorten("see https://a.example.com/x", "x")).status).toBe(200);
    as(u, "manager");
    expect((await patch(mine.body.made, { enabled: false })).status).toBe(200);
    expect(memberBlock("editor", "PATCH", "/api/links/abc")).toMatch(/Editors can't/);
    expect(memberBlock("editor", "POST", "/api/links/shorten")).toBeNull();
    expect(memberBlock("manager", "DELETE", "/api/links/abc")).toBeNull();
  });

  test(`a studio keeps up to ${MAX_SHORT_LINKS} short links`, async () => {
    const u = await creator();
    as(u);
    await db.shortLink.createMany({ data: Array.from({ length: MAX_SHORT_LINKS }, () => ({ userId: u.id, code: makeCode(), url: "https://shop.example.com/" })) });
    const r = await add("https://one-more.example.com/");
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("LIMIT");
    expect((await shorten("https://one-more.example.com/", "x")).body.code).toBe("LIMIT");
  });

  test(`a new account (under a week, or email not proven) keeps ${NEW_ACCOUNT_SHORT_LINKS}; a settled one ${MAX_SHORT_LINKS}`, async () => {
    const now = Date.now();
    expect(shortCap({ createdAt: new Date(now), emailVerifiedAt: new Date(now) }, now)).toBe(NEW_ACCOUNT_SHORT_LINKS);
    expect(shortCap({ createdAt: new Date(now - 30 * 864e5), emailVerifiedAt: null }, now)).toBe(NEW_ACCOUNT_SHORT_LINKS);
    expect(shortCap({ createdAt: new Date(now - 8 * 864e5), emailVerifiedAt: new Date(now) }, now)).toBe(MAX_SHORT_LINKS);
    const u = await creator();
    as(u);
    await db.shortLink.createMany({ data: Array.from({ length: NEW_ACCOUNT_SHORT_LINKS }, () => ({ userId: u.id, code: makeCode(), url: "https://shop.example.com/" })) });
    const r = await add("https://one-more.example.com/");
    expect(r.body).toMatchObject({ code: "LIMIT", error: expect.stringContaining("New accounts keep up to 25") });
    expect((await list()).body.max).toBe(NEW_ACCOUNT_SHORT_LINKS);
    await db.user.update({ where: { id: u.id }, data: { createdAt: new Date(now - 8 * 864e5), emailVerifiedAt: new Date() } });
    expect((await add("https://one-more.example.com/")).status).toBe(201);
    expect((await list()).body.max).toBe(MAX_SHORT_LINKS);
  });

  test("requests racing for the last places never leave the studio over its cap", async () => {
    const u = await creator();
    as(u);
    await db.shortLink.createMany({ data: Array.from({ length: NEW_ACCOUNT_SHORT_LINKS - 1 }, () => ({ userId: u.id, code: makeCode(), url: "https://shop.example.com/" })) });
    const rs = await Promise.all([add("https://a.example.com/"), add("https://b.example.com/"), shorten("https://c.example.com/ https://d.example.com/", "x")]);
    expect(rs.every((r) => r.status === 201 || r.status === 200 || r.body.code === "LIMIT")).toBe(true);
    expect(await db.shortLink.count({ where: { userId: u.id } })).toBeLessThanOrEqual(NEW_ACCOUNT_SHORT_LINKS);
  });
});

describe("R1458 Track links in Create", () => {
  test("each usable link gets its own new short link (the same link twice shares one); the rest stays as typed", async () => {
    const u = await creator();
    as(u);
    const text = "New kit https://shop.example.com/kit! Again https://shop.example.com/kit. Local https://localhost/x and ours " + `${site}/@maya`;
    const r = await shorten(text, "youtube");
    expect(r.status).toBe(200);
    expect(r.body.made).toBe(1);
    const links = await db.shortLink.findMany({ where: { userId: u.id } });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ url: "https://shop.example.com/kit", source: "create:youtube", label: null });
    const short = `${site}/l/${links[0].code}`;
    expect(r.body.text).toBe(`New kit ${short}! Again ${short}. Local https://localhost/x and ours ${site}/@maya`);
    // Running it again finds nothing new to track.
    expect((await shorten(r.body.text, "youtube")).body).toEqual({ text: r.body.text, made: 0, swaps: [] });
    // A second post with the same address gets a link of its own.
    await shorten("https://shop.example.com/kit", "made-up");
    const again = await db.shortLink.findMany({ where: { userId: u.id }, orderBy: { createdAt: "asc" } });
    expect(again).toHaveLength(2);
    expect(again[1].source).toBe("create");
  });

  test("the answer names each swap, so an editor typed into meanwhile can apply it to the newer words", async () => {
    const u = await creator();
    as(u);
    const r = await shorten("Kit https://shop.example.com/kit", "x");
    const l = await db.shortLink.findFirstOrThrow({ where: { userId: u.id } });
    expect(r.body.swaps).toEqual([{ raw: "https://shop.example.com/kit", short: `${site}/l/${l.code}` }]);
    const typedMore = "Kit https://shop.example.com/kit and more words";
    expect(replaceLinks(typedMore, site, new Map(r.body.swaps.map((s: { raw: string; short: string }) => [s.raw, s.short])))).toBe(`Kit ${site}/l/${l.code} and more words`);
    const track = src("components/create/TrackLinks.tsx");
    expect(track).toContain("onDone(latest.current === sent ? r.text : replaceLinks(latest.current,");
    expect(track).toContain("if (r.made === 0) {");
  });
});

describe("R1458 a tap on /l/<code>", () => {
  async function live() {
    const u = await creator("Asia/Kolkata");
    as(u);
    const made = await add("https://shop.example.com/kit");
    return { u, id: made.body.made as string, code: made.body.links[0].code as string };
  }

  test("sends the visitor on and counts a person once per link per 10 minutes; bots don't count; any case works", async () => {
    const { u, id, code } = await live();
    expect(await tap(code, "198.51.100.1")).toEqual({ status: 302, to: "https://shop.example.com/kit", robots: "noindex" });
    await tap(code, "198.51.100.1");
    await tap(code.toUpperCase(), "198.51.100.2");
    await tap(code, "198.51.100.3", "facebookexternalhit/1.1");
    await tap(code, "198.51.100.4", "");
    const row = await db.shortLink.findUniqueOrThrow({ where: { id } });
    expect(row.clicks).toBe(2);
    expect(row.lastTapAt).not.toBeNull();
    as(u);
    const v = (await list()).body;
    expect(v.total30).toBe(2);
    expect(v.links[0]).toMatchObject({ clicks: 2, last30: 2 });
    expect(v.chart).toHaveLength(30);
  });

  test("unknown, switched off, turned off by an admin, account on hold or a bad stored address: the home page, not counted", async () => {
    const { u, id, code } = await live();
    for (const c of ["zzzzzzz", "../../etc", "abc"]) expect((await tap(c, "198.51.100.10")).to).toBe(`${site}/`);
    as(u);
    await patch(id, { enabled: false });
    expect((await tap(code, "198.51.100.11")).to).toBe(`${site}/`);
    await patch(id, { enabled: true });
    await db.shortLink.update({ where: { id }, data: { blockedAt: new Date() } });
    expect((await tap(code, "198.51.100.12")).to).toBe(`${site}/`);
    await db.shortLink.update({ where: { id }, data: { blockedAt: null } });
    await db.user.update({ where: { id: u.id }, data: { suspendedAt: new Date() } });
    expect((await tap(code, "198.51.100.13")).to).toBe(`${site}/`);
    await db.user.update({ where: { id: u.id }, data: { suspendedAt: null } });
    await db.shortLink.update({ where: { id }, data: { url: "javascript:alert(1)" } });
    expect((await tap(code, "198.51.100.14")).to).toBe(`${site}/`);
    expect((await db.shortLink.findUniqueOrThrow({ where: { id } })).clicks).toBe(0);
  });

  test("HEAD requests, prefetches and link-preview fetchers are sent on but not counted", async () => {
    const { id, code } = await live();
    const go = (init: { method?: string; headers?: Record<string, string> }, ip: string) =>
      goRoute.GET(new NextRequest(`http://localhost/l/${code}`, { method: init.method, headers: { "x-forwarded-for": ip, "user-agent": HUMAN, ...init.headers } }), { params: Promise.resolve({ code }) });
    expect((await go({ method: "HEAD" }, "198.51.100.20")).headers.get("location")).toBe("https://shop.example.com/kit");
    await go({ headers: { "sec-purpose": "prefetch;prerender" } }, "198.51.100.21");
    await go({ headers: { purpose: "prefetch" } }, "198.51.100.22");
    const fetchers = ["Mozilla/5.0 (compatible; Cardyb/1.1; +mailto:support@bsky.app)", "http.rb/5.1.1 (Mastodon/4.3.0; +https://mastodon.example/)", "undici", "node", "Go-http-client/2.0", "okhttp/4.12.0", "axios/1.7.2", "Java/17.0.2", "Mozilla/5.0 (compatible; Embedly/0.2)", "Iframely/1.3.1"];
    let i = 30;
    for (const ua of fetchers) await tap(code, `198.51.100.${i++}`, ua);
    expect((await db.shortLink.findUniqueOrThrow({ where: { id } })).clicks).toBe(0);
    expect(isBotAgent(HUMAN)).toBe(false);
  });
});

describe("R1458 admin: short links on Link pages", () => {
  const adminReq = (id: string, body: unknown) =>
    adminRoute.POST(new NextRequest(`http://localhost/api/admin/short-links/${id}`, { method: "POST", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: JSON.stringify(body) }), ctx({ id }));
  async function signIn(role: "super" | "support" | "marketing") {
    jar.clear();
    const a = await db.adminUser.create({ data: { login: `r1458-${role}-${tag()}`, name: `Admin ${role}`, role, passwordHash: "hash" } });
    await adminAuth.createAdminSession(a);
    return a;
  }

  test("support turns a link off with a note (audit-logged), the creator sees it, and back on", async () => {
    const u = await creator();
    as(u);
    const made = await add("https://phish.example.com/login");
    const { made: id } = made.body;
    const code = made.body.links[0].code;
    const a = await signIn("support");
    const off = await adminReq(id, { off: true, note: "Fake bank login" });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ ok: true, changed: true });
    expect((await tap(code, "198.51.100.30")).to).toBe(`${site}/`);
    const log = await db.auditLog.findFirstOrThrow({ where: { targetType: "shortlink", targetId: id } });
    expect(log).toMatchObject({ actor: a.login, action: "shortlink.off", email: u.email.toLowerCase(), note: "Fake bank login" });
    expect(await (await adminReq(id, { off: true })).json()).toEqual({ ok: true, changed: false });
    const found = await sl.adminShortLinks(code);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id, blockedBy: a.login, blockedNote: "Fake bank login" });
    as(u);
    expect((await list()).body.links[0]).toMatchObject({ blocked: true, blockedNote: "Fake bank login" });
    await signIn("support");
    await adminReq(id, { off: false });
    expect((await tap(code, "198.51.100.31")).to).toBe("https://phish.example.com/login");
    expect(await db.auditLog.count({ where: { targetType: "shortlink", targetId: id, action: "shortlink.on" } })).toBe(1);
  });

  test("marketing admins can't; an unknown link is 404", async () => {
    const u = await creator();
    as(u);
    const id = (await add("https://shop.example.com/")).body.made;
    await signIn("marketing");
    expect((await adminReq(id, { off: true })).status).toBe(403);
    await signIn("super");
    expect((await adminReq("nope-not-a-link", { off: true })).status).toBe(404);
  });
});

/* ---------------- middleware: /l/<code> in waitlist mode ---------------- */

describe("R1458 middleware", () => {
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  let skew = 0;
  let mw: typeof import("../middleware").middleware;
  let noIndex: typeof import("../middleware").noIndex;
  let flags = { maintenance: false, waitlist: true, hide: [] as string[] };
  async function hit(path: string, waitlist: boolean) {
    flags = { ...flags, waitlist };
    skew += 60_000;
    Date.now = () => realNow() + skew;
    const res = await mw(new NextRequest(new URL(path, "http://localhost:3100")));
    return { status: res.status, to: res.headers.get("location"), robots: res.headers.get("x-robots-tag"), rewrite: res.headers.get("x-middleware-rewrite") };
  }
  beforeAll(async () => {
    globalThis.fetch = (async (u: string | URL | Request) => {
      if (String(u instanceof Request ? u.url : u).includes("/api/maintenance")) return new Response(JSON.stringify(flags), { headers: { "content-type": "application/json" } });
      return realFetch(u as Request);
    }) as typeof fetch;
    ({ middleware: mw, noIndex } = await import("../middleware"));
  });
  afterAll(async () => {
    await hit("/", false);
    Date.now = realNow;
    globalThis.fetch = realFetch;
  });

  test("a short link works signed out, waitlist on or off, and is never indexed", async () => {
    for (const wl of [true, false]) {
      const r = await hit("/l/abc1234", wl);
      expect(r.to).toBeNull();
      expect(r.robots).toMatch(/noindex/);
    }
    expect(noIndex("/l/abc1234")).toBe(true);
    expect(noIndex("/links")).toBe(false);
  });

  test("a short link keeps working in maintenance (the home page itself does not)", async () => {
    flags = { ...flags, maintenance: true };
    try {
      const l = await hit("/l/abc1234", false);
      expect(l.status).not.toBe(503);
      expect(l.rewrite ?? "").not.toContain("/maintenance");
      const p = await hit("/pricing", false);
      expect(p.status === 503 || (p.rewrite ?? "").includes("/maintenance")).toBe(true);
    } finally {
      flags = { ...flags, maintenance: false };
    }
  });
});

/* ---------------- wiring ---------------- */

describe("R1458 wiring", () => {
  test("Analytics has a Links tab; Create offers Track links under the caption (not where links can't be tapped)", async () => {
    expect(src("components/analytics/PlatformTabs.tsx")).toContain('{ href: "/analytics/links", label: "Links"');
    const deck = src("components/create/PlatformDeck.tsx");
    expect(deck).toContain("<TrackLinks text={d[f.body.key]} platform={pl} onDone={(t) => editBody(t)} />");
    const { NO_LINKS } = await import("../components/create/TrackLinks");
    expect([...NO_LINKS].sort()).toEqual(["instagram", "tiktok"]);
  });
  test("admin lists short links on Link pages; the feature is on the product pages and in the inventory", async () => {
    expect(src("app/admin/(panel)/link-pages/page.tsx")).toContain("adminShortLinks(q)");
    const { PRODUCT_FEATURES } = await import("../lib/marketing/product");
    expect(PRODUCT_FEATURES.some((f) => f.id === "short-links")).toBe(true);
    expect(src("docs/feature-inventory.md")).toMatch(/Tracked short links/);
  });
});
