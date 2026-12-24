/**
 * R1457: the link-in-bio page. A creator's public page at /@handle (name, picture, bio, profile icons and their own
 * buttons), edited at /link-in-bio by the studio owner. Taps go through /api/bio/go/<id> and views through
 * /api/bio/view, counted for people only. Admins can turn a page off (it answers 404), audit-logged.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as realAuth from "../lib/auth";
import { BIO_THEMES, MAX_BIO_LINKS, bioRoute, cleanBioUrl, cleanLabel, lastDays, pageHandle, reorder, series, tapHref, themeOf } from "../lib/bio/core";
import { BioView } from "../components/bio/BioView";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/* ---------------- the pure rules ---------------- */

describe("R1457 the /@handle address", () => {
  test("/@name is served by app/bio/[handle]; /@Name and a trailing slash go to the one lowercase address", () => {
    expect(bioRoute("/@maya")).toEqual({ kind: "rewrite", to: "/bio/maya" });
    expect(bioRoute("/@maya.k_2")).toEqual({ kind: "rewrite", to: "/bio/maya.k_2" });
    expect(bioRoute("/@Maya")).toEqual({ kind: "redirect", to: "/@maya" });
    expect(bioRoute("/@maya/")).toEqual({ kind: "redirect", to: "/@maya" });
    expect(bioRoute("/%40maya")).toBeNull();
    expect(bioRoute("/bio/maya")).toEqual({ kind: "redirect", to: "/@maya" });
    expect(bioRoute("/bio/Maya/")).toEqual({ kind: "redirect", to: "/@maya" });
  });
  test("anything that can't be a handle is not ours", () => {
    for (const p of ["/@ab", "/@" + "a".repeat(31), "/@ma..ya", "/@.maya", "/@maya.", "/@admin", "/@settings", "/@%E0%A4", "/@maya/links", "/@", "/bio", "/bio/", "/bio/ab", "/home", "/link-in-bio"])
      expect(bioRoute(p)).toBeNull();
    expect(pageHandle("maya")).toBe(true);
    expect(pageHandle("outlly")).toBe(false);
  });
});

describe("R1457 what a creator types", () => {
  test("button names: one line, spaces folded, at most 60 characters (an emoji is one)", () => {
    expect(cleanLabel("  My\tshop \n now  ")).toBe("My shop now");
    expect(cleanLabel("\u0000\u0007")).toBe("");
    expect(cleanLabel("🎬".repeat(70))).toBe("🎬".repeat(60));
  });
  test("addresses: https only, public hosts, no passwords, nothing back into our own /api", () => {
    expect(cleanBioUrl("shop.example.com/x")).toBe("https://shop.example.com/x");
    expect(cleanBioUrl("http://example.com")).toBe("https://example.com/");
    expect(cleanBioUrl("  https://youtube.com/@maya?si=1  ")).toBe("https://youtube.com/@maya?si=1");
    for (const bad of ["", "javascript:alert(1)", "data:text/html,hi", "ftp://example.com", "mailto:a@b.co", "https://user:pw@example.com", "https://localhost/x", "https://10.0.0.1/", "https://[::1]/", "https://intranet", "https://box.local/x", "https://x.internal", "https://example.com" + "/a".repeat(260)])
      expect(cleanBioUrl(bad)).toBeNull();
    expect(cleanBioUrl("https://outlly.com/api/bio/go/abc1234567", "https://outlly.com")).toBeNull();
    expect(cleanBioUrl("https://www.outlly.com/api/go/abc1234567", "https://outlly.com")).toBeNull();
    expect(cleanBioUrl("https://outlly.com/@maya", "https://outlly.com")).toBe("https://outlly.com/@maya");
  });
  test("order: ids in the order given, unknown and repeated ids dropped, the rest keep their place below", () => {
    const cur = [{ id: "a", position: 0 }, { id: "b", position: 1 }, { id: "c", position: 2 }, { id: "d", position: 3 }];
    expect(reorder(cur, ["c", "x", "a", "c"])).toEqual([{ id: "c", position: 0 }, { id: "a", position: 1 }, { id: "b", position: 2 }, { id: "d", position: 3 }]);
    expect(reorder(cur, [])).toEqual(cur);
  });
  test("charts: the last days in the creator's zone, oldest first, with gaps as 0", () => {
    const now = new Date("2026-12-11T20:00:00Z"); // already the 12th in India
    expect(lastDays(3, "Asia/Kolkata", now)).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
    expect(lastDays(2, "Nowhere/Fake", now)).toEqual(["2026-12-10", "2026-12-11"]);
    const s = series([{ day: "2026-12-10", n: 2 }, { day: "2026-12-12", n: 3 }, { day: "2026-12-12", n: 1 }, { day: "2026-11-01", n: 9 }], ["2026-12-10", "2026-12-11", "2026-12-12"]);
    expect(s).toEqual({ days: [{ day: "2026-12-10", n: 2 }, { day: "2026-12-11", n: 0 }, { day: "2026-12-12", n: 4 }], total: 6 });
  });
});

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe("R1457 themes", () => {
  test("every theme reads at 4.5:1: text and small text on the page, button text on the button", () => {
    for (const t of BIO_THEMES) {
      expect(contrast(t.fg, t.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.muted, t.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.btnFg, t.btn)).toBeGreaterThanOrEqual(4.5);
    }
    expect(themeOf("nope").id).toBe("paper");
    expect(new Set(BIO_THEMES.map((t) => t.id)).size).toBe(BIO_THEMES.length);
  });
});

describe("R1457 the page itself", () => {
  const data = { handle: "maya", name: "Maya K", bio: "Films & food", niche: "Food", avatar: null, seed: "m@x.dev", banner: null, theme: "ink", socials: [{ platform: "youtube", url: "https://youtube.com/@maya", label: "@maya" }], links: [{ id: "l1aaaaaaaaaa", label: "My shop <b>", href: tapHref("l1aaaaaaaaaa") }] };
  test("buttons go through the tap counter; profile icons are rel=me; text is escaped", () => {
    const html = renderToStaticMarkup(createElement(BioView, { data }));
    expect(html).toContain('href="/api/bio/go/l1aaaaaaaaaa"');
    expect(html).toContain('rel="me noopener"');
    expect(html).toContain("My shop &lt;b&gt;");
    expect(html).toContain('data-bio-theme="ink"');
    expect(html).toContain("@maya");
  });
  test("in the editor's preview nothing is a link, so trying a button never counts", () => {
    const html = renderToStaticMarkup(createElement(BioView, { data, preview: true }));
    expect(html).not.toContain("<a ");
    expect(html).toContain("My shop &lt;b&gt;");
    const empty = renderToStaticMarkup(createElement(BioView, { data: { ...data, links: [] }, preview: true }));
    expect(empty).toContain("Your buttons show here.");
  });
  test("the page sits outside the studio, is canonical at /@handle and asks the visitor's browser for a view", () => {
    const page = src("app/bio/[handle]/page.tsx");
    expect(page).toContain("publicBio");
    expect(page).toContain("notFound()");
    expect(page).toContain("BioBeacon");
    expect(src("middleware.ts")).toContain('"/link-in-bio"');
    expect(src("components/shell/nav-items.ts")).toContain('"/link-in-bio"');
    expect(src("components/admin/AdminShell.tsx")).toContain('href: "/admin/link-pages"');
  });
});

/* ---------------- the routes, against the test database ---------------- */

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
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
let bio: typeof import("../lib/bio");
let site: string;
let settingsRoute: typeof import("../app/api/settings/bio/route");
let linksRoute: typeof import("../app/api/settings/bio/links/route");
let linkRoute: typeof import("../app/api/settings/bio/links/[id]/route");
let orderRoute: typeof import("../app/api/settings/bio/links/order/route");
let viewRoute: typeof import("../app/api/bio/view/route");
let goRoute: typeof import("../app/api/bio/go/[id]/route");
let adminRoute: typeof import("../app/api/admin/link-pages/[userId]/route");
let adminAuth: typeof import("../lib/admin/auth");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  bio = await import("../lib/bio");
  site = (await import("../lib/site-url")).siteUrl().replace(/\/$/, "");
  settingsRoute = await import("../app/api/settings/bio/route");
  linksRoute = await import("../app/api/settings/bio/links/route");
  linkRoute = await import("../app/api/settings/bio/links/[id]/route");
  orderRoute = await import("../app/api/settings/bio/links/order/route");
  viewRoute = await import("../app/api/bio/view/route");
  goRoute = await import("../app/api/bio/go/[id]/route");
  adminRoute = await import("../app/api/admin/link-pages/[userId]/route");
  adminAuth = await import("../lib/admin/auth");
}, 60_000);
afterAll(() => {
  delete g.__fmtUser;
  jar.clear();
});

let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
async function creator(handle: string | null = `bio${tag()}`, timezone = "UTC") {
  return db.user.create({ data: { name: "Bio Test", email: `bio-${tag()}@test.dev`, passwordHash: "x", timezone, handle } });
}
type U = Awaited<ReturnType<typeof creator>>;
function as(u: U, member = false) {
  jar.clear();
  const actor = member ? { id: `member-${n}`, name: "Member", email: "member@test.dev" } : null;
  g.__fmtUser = { ...u, role: member ? "manager" : "owner", joinedAt: u.createdAt, actor, scope: null, baseScope: null, ws: null };
}
const signedIn = { cookie: "studio_session=test" };
const headers = { ...signedIn, origin: "http://localhost", host: "localhost", "content-type": "application/json" };
const ctx = (params: Record<string, string> = {}) => ({ params }) as never;
const call = async (fn: (req: NextRequest, c: never) => Promise<Response>, method: string, path: string, body?: unknown, params?: Record<string, string>) => {
  const r = await fn(new NextRequest(`http://localhost${path}`, { method, headers: method === "GET" ? signedIn : headers, body: body === undefined ? undefined : JSON.stringify(body) }), ctx(params));
  return { status: r.status, body: await r.json() };
};
const getState = () => call(settingsRoute.GET, "GET", "/api/settings/bio");
const patchPage = (b: unknown) => call(settingsRoute.PATCH, "PATCH", "/api/settings/bio", b);
const addLink = (label: string, url: string) => call(linksRoute.POST, "POST", "/api/settings/bio/links", { label, url });
const patchLink = (id: string, b: unknown) => call(linkRoute.PATCH, "PATCH", `/api/settings/bio/links/${id}`, b, { id });
const delLink = (id: string) => call(linkRoute.DELETE, "DELETE", `/api/settings/bio/links/${id}`, undefined, { id });
const order = (ids: string[]) => call(orderRoute.POST, "POST", "/api/settings/bio/links/order", { ids });

const HUMAN = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
const view = async (handle: string, ip: string, ua = HUMAN) => {
  const r = await viewRoute.POST(new NextRequest("http://localhost/api/bio/view", { method: "POST", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json", "x-forwarded-for": ip, "user-agent": ua }, body: JSON.stringify({ handle }) }), ctx());
  return { status: r.status, body: await r.json() };
};
const tap = async (id: string, ip: string, ua = HUMAN) => {
  const r = await goRoute.GET(new NextRequest(`http://localhost/api/bio/go/${id}`, { headers: { "x-forwarded-for": ip, "user-agent": ua } }), { params: Promise.resolve({ id }) });
  return { status: r.status, to: r.headers.get("location") };
};

describe("R1457 the editor's routes", () => {
  test("a new creator starts with nothing written: unpublished, Paper, profile icons on, no buttons", async () => {
    const u = await creator();
    as(u);
    const s = await getState();
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ handle: u.handle, published: false, blocked: false, theme: "paper", showSocial: true, views: 0, links: [] });
    expect(s.body.url).toBe(`${site}/@${u.handle}`);
    expect(s.body.chart.views).toHaveLength(30);
    expect(await db.bioPage.count({ where: { userId: u.id } })).toBe(0);
  });

  test("publishing needs a handle; without one the editor is told to pick it first", async () => {
    const u = await creator(null);
    as(u);
    const r = await patchPage({ published: true });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: "NO_HANDLE", error: "Pick a handle first. It becomes your page's address." });
    expect((await getState()).body.url).toBeNull();
  });

  test("publish, then change only the theme: the page stays published (a partial change keeps the rest)", async () => {
    const u = await creator();
    as(u);
    const on = await patchPage({ published: true });
    expect(on.status).toBe(200);
    expect(on.body.published).toBe(true);
    const first = (await db.bioPage.findUniqueOrThrow({ where: { userId: u.id } })).publishedAt!;
    const t = await patchPage({ theme: "lime" });
    expect(t.body).toMatchObject({ published: true, theme: "lime", showSocial: true });
    // Publishing again keeps the first date.
    await patchPage({ published: true });
    expect((await db.bioPage.findUniqueOrThrow({ where: { userId: u.id } })).publishedAt!.getTime()).toBe(first.getTime());
    expect((await patchPage({ theme: "neon" })).status).toBe(400);
    const off = await patchPage({ published: false, showSocial: false });
    expect(off.body).toMatchObject({ published: false, theme: "lime", showSocial: false });
  });

  test("buttons: added at the bottom, cleaned, edited, switched off, reordered and removed", async () => {
    const u = await creator();
    as(u);
    const a = await addLink("  Shop  ", "shop.example.com");
    expect(a.status).toBe(201);
    expect(a.body.links).toEqual([{ id: expect.any(String), label: "Shop", url: "https://shop.example.com/", enabled: true, clicks: 0 }]);
    const b = await addLink("Newsletter", "https://news.example.com/join");
    const c = await addLink("Latest video", "https://youtube.com/watch?v=abc");
    const ids = c.body.links.map((l: { id: string }) => l.id);
    expect(c.body.links.map((l: { label: string }) => l.label)).toEqual(["Shop", "Newsletter", "Latest video"]);
    expect(b.status).toBe(201);

    expect((await addLink("", "https://example.com")).status).toBe(400);
    expect((await addLink("Bad", "javascript:alert(1)")).status).toBe(400);
    expect((await addLink("Loop", `${site}/api/bio/go/${ids[0]}`)).status).toBe(400);

    const e = await patchLink(ids[1], { label: "Weekly letter", enabled: false });
    expect(e.status).toBe(200);
    expect(e.body.links[1]).toMatchObject({ label: "Weekly letter", url: "https://news.example.com/join", enabled: false });
    // A hidden button stays in the editor, off the preview.
    expect(e.body.preview.links.map((l: { label: string }) => l.label)).toEqual(["Shop", "Latest video"]);
    expect((await patchLink(ids[1], { url: "ftp://x.com" })).status).toBe(400);

    const o = await order([ids[2], ids[0]]);
    expect(o.body.links.map((l: { id: string }) => l.id)).toEqual([ids[2], ids[0], ids[1]]);

    await db.linkStatDay.create({ data: { userId: u.id, kind: "bio-tap", refId: ids[0], day: "2026-12-01", n: 3 } });
    const d = await delLink(ids[0]);
    expect(d.body.links.map((l: { id: string }) => l.id)).toEqual([ids[2], ids[1]]);
    expect(await db.linkStatDay.count({ where: { refId: ids[0] } })).toBe(0);
    expect((await delLink(ids[0])).status).toBe(404);
  });

  test(`a page holds up to ${MAX_BIO_LINKS} buttons`, async () => {
    const u = await creator();
    as(u);
    await addLink("First", "https://example.com/0");
    await db.bioLink.createMany({ data: Array.from({ length: MAX_BIO_LINKS - 1 }, (_, i) => ({ userId: u.id, label: `L${i}`, url: `https://example.com/${i + 1}`, position: i + 1 })) });
    const r = await addLink("One more", "https://example.com/x");
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain(`up to ${MAX_BIO_LINKS} buttons`);
  });

  test("another creator's button is not found; a team member can't change the page", async () => {
    const owner = await creator();
    as(owner);
    const id = (await addLink("Mine", "https://example.com")).body.links[0].id;
    const other = await creator();
    as(other);
    expect((await patchLink(id, { label: "Taken" })).status).toBe(404);
    expect((await delLink(id)).status).toBe(404);
    expect((await order([id])).status).toBe(200);
    expect((await db.bioLink.findUniqueOrThrow({ where: { id } })).position).toBe(0);
    as(owner, true);
    for (const r of [await patchPage({ published: true }), await addLink("x", "https://example.com"), await patchLink(id, { label: "x" }), await delLink(id), await order([id])]) expect(r.status).toBe(403);
    expect((await db.bioLink.findUniqueOrThrow({ where: { id } })).label).toBe("Mine");
  });

  test("members never reach /api/settings, and the page is owner-only in the nav", () => {
    expect(src("lib/team/roles.ts")).toContain("/api/settings");
    const nav = src("components/shell/nav-items.ts");
    expect(nav.indexOf('"/link-in-bio"')).toBeGreaterThan(nav.indexOf("workspaceItems"));
  });
});

describe("R1457 the public page, views and taps", () => {
  async function live() {
    const u = await creator();
    as(u);
    await patchPage({ published: true });
    const s = await addLink("Shop", "https://shop.example.com/");
    const ids = [s.body.links[0].id, (await addLink("Hidden", "https://hidden.example.com/")).body.links[1].id];
    await patchLink(ids[1], { enabled: false });
    return { u, ids };
  }

  test("a published page shows its enabled buttons, each through the tap counter", async () => {
    const { u, ids } = await live();
    const v = await bio.publicBio(u.handle!);
    expect(v).toMatchObject({ handle: u.handle, name: "Bio Test", theme: "paper" });
    expect(v!.links).toEqual([{ id: ids[0], label: "Shop", href: `/api/bio/go/${ids[0]}` }]);
    expect(JSON.stringify(v)).not.toContain("hidden.example.com");
  });

  test("404 when unpublished, turned off by an admin, or the account is on hold", async () => {
    const { u } = await live();
    as(u);
    await patchPage({ published: false });
    expect(await bio.publicBio(u.handle!)).toBeNull();
    await patchPage({ published: true });
    await db.bioPage.update({ where: { userId: u.id }, data: { blockedAt: new Date() } });
    expect(await bio.publicBio(u.handle!)).toBeNull();
    await db.bioPage.update({ where: { userId: u.id }, data: { blockedAt: null } });
    await db.user.update({ where: { id: u.id }, data: { suspendedAt: new Date() } });
    expect(await bio.publicBio(u.handle!)).toBeNull();
    expect(await bio.publicBio("nobody-here")).toBeNull();
  });

  test("a view counts once per visitor per 30 minutes; bots and link previews don't count", async () => {
    const { u } = await live();
    expect((await view(u.handle!, "203.0.113.5")).body).toEqual({ ok: true, counted: true });
    expect((await view(u.handle!.toUpperCase(), "203.0.113.5")).body.counted).toBe(false);
    expect((await view(u.handle!, "203.0.113.6")).body.counted).toBe(true);
    expect((await view(u.handle!, "203.0.113.7", "facebookexternalhit/1.1")).body.counted).toBe(false);
    expect((await view(u.handle!, "203.0.113.8", "Googlebot/2.1")).body.counted).toBe(false);
    expect((await view("nobody-here", "203.0.113.9")).body.counted).toBe(false);
    expect((await db.bioPage.findUniqueOrThrow({ where: { userId: u.id } })).views).toBe(2);
    const days = await db.linkStatDay.findMany({ where: { kind: "bio-view", refId: u.id } });
    expect(days.map((d) => d.n)).toEqual([2]);
    as(u);
    expect((await getState()).body.chart.viewTotal).toBe(2);
  });

  test("a tap sends the visitor on and counts once per button per visitor per 10 minutes", async () => {
    const { u, ids } = await live();
    expect(await tap(ids[0], "198.51.100.1")).toEqual({ status: 302, to: "https://shop.example.com/" });
    expect(await tap(ids[0], "198.51.100.1")).toEqual({ status: 302, to: "https://shop.example.com/" });
    await tap(ids[0], "198.51.100.2");
    await tap(ids[0], "198.51.100.3", "Slackbot-LinkExpanding 1.0");
    expect((await db.bioLink.findUniqueOrThrow({ where: { id: ids[0] } })).clicks).toBe(2);
    expect((await db.linkStatDay.findMany({ where: { kind: "bio-tap", refId: ids[0] } })).map((d) => d.n)).toEqual([2]);
    // A hidden button goes to the page, an unknown or made-up one to the home page.
    expect((await tap(ids[1], "198.51.100.4")).to).toBe(`${site}/@${u.handle}`);
    expect((await tap("zzzzzzzzzzzzzzzz", "198.51.100.5")).to).toBe(`${site}/`);
    expect((await tap("../../etc", "198.51.100.6")).status).toBe(302);
    as(u);
    const s = await getState();
    expect(s.body.chart.tapTotal).toBe(2);
    expect(s.body.links[0].clicks).toBe(2);
  });

  test("a page that is not live stops sending visitors to its buttons", async () => {
    const { u, ids } = await live();
    await db.bioPage.update({ where: { userId: u.id }, data: { blockedAt: new Date() } });
    expect((await tap(ids[0], "198.51.100.7")).to).toBe(`${site}/`);
    expect((await db.bioLink.findUniqueOrThrow({ where: { id: ids[0] } })).clicks).toBe(0);
  });

  test("review: an account on hold counts no views; a stored address is checked again before the redirect", async () => {
    const { u, ids } = await live();
    await db.user.update({ where: { id: u.id }, data: { suspendedAt: new Date() } });
    expect((await view(u.handle!, "203.0.113.20")).body.counted).toBe(false);
    await db.user.update({ where: { id: u.id }, data: { suspendedAt: null } });
    await db.bioLink.update({ where: { id: ids[0] }, data: { url: "javascript:alert(1)" } });
    expect(await tap(ids[0], "198.51.100.20")).toEqual({ status: 302, to: `${site}/@${u.handle}` });
    expect((await db.bioLink.findUniqueOrThrow({ where: { id: ids[0] } })).clicks).toBe(0);
  });

  test("review: two adds at once can't pass the limit (the later one steps back)", () => {
    const r = readFileSync("app/api/settings/bio/links/route.ts", "utf8");
    expect(r).toContain('orderBy: [{ position: "asc" }, { id: "asc" }], take: MAX_BIO_LINKS');
    expect(r).toContain("if (!kept.some((k) => k.id === made.id))");
  });

  test("the page is the creator's: no Pip, cookie banner or Outlly extras, and its own status bar colour", async () => {
    const { isBioPage, isAppPath } = await import("../lib/client/routes");
    expect(["/@maya", "/bio/maya"].every(isBioPage)).toBe(true);
    expect(["/", "/link-in-bio", "/home", "/blog/@x", null].some(isBioPage)).toBe(false);
    expect(isAppPath("/link-in-bio")).toBe(true);
    const rc = readFileSync("components/shared/RootClient.tsx", "utf8");
    expect(rc).toContain("{!bio && <LazyChat />}");
    expect(rc).toContain("{!bio && <CookieBanner />}");
    const { themeScript } = await import("../lib/theme/script");
    // R1576: charAt(1), not indexOf('/@'): Google read the quoted "/@" in this inline script as a link (GSC 404 /@).
    expect(themeScript).toContain("var own=function(){return location.pathname.charAt(1)==='@'}");
    expect(themeScript).toContain("var tc=function(){if(own())return;");
    // After hydration the status bar sync reads the page's own colour too.
    expect(src("lib/theme/statusbar.ts")).toContain("welcomeColor() ?? pageColor() ?? statusBarColor(");
    expect(src("app/bio/[handle]/page.tsx")).toContain("data-status-color={themeOf(data.theme).bg}");
    expect(readFileSync("components/bio/BioView.tsx", "utf8")).toContain('rel="nofollow ugc noopener"');
  });
});

describe("R1457 admin: Link pages", () => {
  const adminReq = (userId: string, body: unknown) =>
    adminRoute.POST(new NextRequest(`http://localhost/api/admin/link-pages/${userId}`, { method: "POST", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: JSON.stringify(body) }), ctx({ userId }));
  async function signIn(role: "super" | "support" | "marketing") {
    jar.clear();
    const a = await db.adminUser.create({ data: { login: `r1457-${role}-${tag()}`, name: `Admin ${role}`, role, passwordHash: "hash" } });
    await adminAuth.createAdminSession(a);
    return a;
  }

  test("support turns a page off with a note (audit-logged), the creator sees it, and back on", async () => {
    const u = await creator();
    as(u);
    await patchPage({ published: true });
    const a = await signIn("support");
    const off = await adminReq(u.id, { off: true, note: "Phishing button" });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ ok: true, changed: true });
    expect(await bio.publicBio(u.handle!)).toBeNull();
    const log = await db.auditLog.findFirstOrThrow({ where: { targetType: "bio", targetId: u.id } });
    expect(log).toMatchObject({ actor: a.login, action: "bio.off", email: u.email.toLowerCase(), note: "Phishing button" });
    expect(await (await adminReq(u.id, { off: true })).json()).toEqual({ ok: true, changed: false });
    const list = await bio.adminLinkPages(u.handle!);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ userId: u.id, blockedBy: a.login, blockedNote: "Phishing button" });

    as(u);
    expect((await getState()).body).toMatchObject({ blocked: true, blockedNote: "Phishing button", published: true });

    await signIn("support");
    await adminReq(u.id, { off: false });
    expect(await bio.publicBio(u.handle!)).not.toBeNull();
    expect(await db.auditLog.count({ where: { targetType: "bio", targetId: u.id, action: "bio.on" } })).toBe(1);
  });

  test("marketing admins can't; an unknown page is 404", async () => {
    const u = await creator();
    as(u);
    await patchPage({ published: true });
    await signIn("marketing");
    expect((await adminReq(u.id, { off: true })).status).toBe(403);
    await signIn("super");
    expect((await adminReq("nope-not-a-user", { off: true })).status).toBe(404);
  });
});

/* ---------------- middleware: /@handle in waitlist mode ---------------- */

describe("R1457 middleware", () => {
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  let skew = 0;
  let mw: typeof import("../middleware").middleware;
  let flags = { maintenance: false, waitlist: true, hide: [] as string[] };
  async function hit(path: string, waitlist: boolean) {
    flags = { ...flags, waitlist };
    skew += 60_000;
    Date.now = () => realNow() + skew;
    const res = await mw(new NextRequest(new URL(path, "http://localhost:3100")));
    return { status: res.status, to: res.headers.get("location"), rewrite: res.headers.get("x-middleware-rewrite") };
  }
  beforeAll(async () => {
    globalThis.fetch = (async (u: string | URL | Request) => {
      if (String(u instanceof Request ? u.url : u).includes("/api/maintenance")) return new Response(JSON.stringify(flags), { headers: { "content-type": "application/json" } });
      return realFetch(u as Request);
    }) as typeof fetch;
    ({ middleware: mw } = await import("../middleware"));
  });
  afterAll(async () => {
    await hit("/", false);
    Date.now = realNow;
    globalThis.fetch = realFetch;
  });

  test("/@handle is open signed out, waitlist on or off", async () => {
    for (const wl of [true, false]) {
      const r = await hit("/@maya", wl);
      expect(r.to).toBeNull();
      expect(r.rewrite).toMatch(/\/bio\/maya$/);
    }
    const q = await hit("/@maya?utm_source=ig", true);
    expect(q.rewrite).toMatch(/\/bio\/maya\?utm_source=ig$/);
  });
  test("/@Maya and /bio/maya go to /@maya for good", async () => {
    for (const p of ["/@Maya", "/bio/maya", "/@maya/"]) {
      const r = await hit(p, true);
      expect(r.status).toBe(308);
      expect(new URL(r.to!).pathname).toBe("/@maya");
    }
  });
  test("not a handle: the normal rules (waitlist), and the editor needs a session", async () => {
    expect(new URL((await hit("/@ab", true)).to!).pathname).toBe("/waitlist");
    expect(new URL((await hit("/link-in-bio", false)).to!).pathname).toBe("/login");
  });
});
