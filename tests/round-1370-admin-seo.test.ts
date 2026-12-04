/**
 * R1370 Admin > SEO and AI search, the wiring: the seo area and nav row, robots.txt with and without blocked
 * crawlers, the API guards (401 without an admin, 403 for a role outside the area), the crawler switch and the
 * AI visibility log through their routes, and the files every route and the page must keep.
 */
import { afterAll, describe, expect, mock, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

const g = globalThis as unknown as { __r1370Admin?: import("../lib/admin/auth").AdminSession | null };
const realAuth = require("../lib/admin/auth");
mock.module("../lib/admin/auth", () => ({ ...realAuth, getAdmin: async () => (g.__r1370Admin !== undefined ? g.__r1370Admin : null) }));
const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const { db } = await import("../lib/db");
const { can, ADMIN_ROLES } = await import("../lib/admin/perms");
const { NAV, NAV_GROUPS } = await import("../components/admin/AdminShell");
const robots = (await import("../app/robots")).default;
const { robotsRules, blockedBots, CRAWLERS } = await import("../lib/seo/crawlers");
const { saveConfig, DEFAULTS } = await import("../lib/settings");
const crawlers = await import("../app/api/admin/seo/crawlers/route");
const visibility = await import("../app/api/admin/seo/visibility/route");
const visibilityOne = await import("../app/api/admin/seo/visibility/[id]/route");
const gsc = await import("../app/api/admin/seo/gsc/route");

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const as = (role: "super" | "marketing" | "finance" | "support" | null) => {
  g.__r1370Admin = role ? { id: `adm1370-${role}`, name: `T ${role}`, login: `adm1370-${role}`, role } : null;
};
const H = { "content-type": "application/json", origin: "http://localhost", host: "localhost" };
type Handler = (req: NextRequest, ctx: never) => Promise<Response>;
const call = (h: Handler, method: string, path: string, body?: unknown, params: Record<string, string> = {}) =>
  h(new NextRequest(`http://localhost${path}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) }), { params } as never);

afterAll(async () => {
  g.__r1370Admin = undefined;
  await db.aiVisibilityRun.deleteMany({});
  await db.setting.deleteMany({ where: { key: "seo" } });
  await db.auditLog.deleteMany({ where: { targetType: "seo" } });
});

describe("area and nav", () => {
  test("seo is for super admins and marketing only", () => {
    expect(ADMIN_ROLES.filter((r) => can(r, "seo"))).toEqual(["super", "marketing"]);
  });
  test("one row in Content Studio, no new group", () => {
    const rows = NAV.filter((n) => n.href === "/admin/seo");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: "SEO and AI search", area: "seo", group: "Content Studio" });
    expect(NAV_GROUPS).toEqual(["Run", "Insights", "Content Studio", "Support", "Setup", "Administration"]);
  });
  test("the settings store has an seo key that blocks nobody by default", () => {
    expect(DEFAULTS.seo).toEqual({ blockedBots: {} });
  });
});

describe("robots.txt", () => {
  test("default: today's single rule, sitemap and host", async () => {
    const r = await robots();
    expect(r.rules).toEqual([{ userAgent: "*", allow: "/", disallow: ["/api/"] }]);
    expect(r.sitemap).toBe(`${r.host}/sitemap.xml`);
  });
  test("blocked bots get their own Disallow group; Googlebot, Bingbot and unknown names never do", () => {
    expect(robotsRules(["GPTBot", "CCBot", "Googlebot", "Bingbot", "EvilBot"])).toEqual([
      { userAgent: "*", allow: "/", disallow: ["/api/"] },
      { userAgent: "GPTBot", disallow: "/" },
      { userAgent: "CCBot", disallow: "/" },
    ]);
    expect(blockedBots({ blockedBots: { Googlebot: true, GPTBot: true, ClaudeBot: false, Nope: true } })).toEqual(["GPTBot"]);
    expect(CRAWLERS.map((c) => c.id)).toEqual(["Googlebot", "Bingbot", "Google-Extended", "GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "PerplexityBot", "Perplexity-User", "Applebot-Extended", "CCBot", "Bytespider", "meta-externalagent", "Amazonbot", "DuckAssistBot"]);
  });
  test("a stored block shows up in robots.txt; an unreadable config falls back to the default", async () => {
    await saveConfig("seo", { blockedBots: { Bytespider: true } });
    expect((await robots()).rules).toEqual([{ userAgent: "*", allow: "/", disallow: ["/api/"] }, { userAgent: "Bytespider", disallow: "/" }]);
    const real = db.setting.findUnique;
    (db.setting as any).findUnique = async () => {
      throw new Error("db down");
    };
    try {
      const settings = await import("../lib/settings");
      // Drop the 15 s memory copy so the read reaches the broken database.
      (globalThis as any).__cfg?.delete("seo");
      expect(await settings.getConfig("seo").catch(() => "threw")).toBe("threw");
      expect((await robots()).rules).toEqual([{ userAgent: "*", allow: "/", disallow: ["/api/"] }]);
    } finally {
      (db.setting as any).findUnique = real;
    }
    await saveConfig("seo", { blockedBots: { Bytespider: false } });
  });
});

describe("API guards", () => {
  test("401 without an admin, 403 for finance and support", async () => {
    for (const role of [null, "finance", "support"] as const) {
      as(role);
      const want = role ? 403 : 401;
      expect((await call(crawlers.GET as Handler, "GET", "/api/admin/seo/crawlers")).status).toBe(want);
      expect((await call(crawlers.PATCH as Handler, "PATCH", "/api/admin/seo/crawlers", { bot: "GPTBot", blocked: true })).status).toBe(want);
      expect((await call(visibility.GET as Handler, "GET", "/api/admin/seo/visibility")).status).toBe(want);
      expect((await call(visibility.POST as Handler, "POST", "/api/admin/seo/visibility", {})).status).toBe(want);
      expect((await call(visibilityOne.DELETE as Handler, "DELETE", "/api/admin/seo/visibility/x", undefined, { id: "x" })).status).toBe(want);
      expect((await call(gsc.POST as Handler, "POST", "/api/admin/seo/gsc", {})).status).toBe(want);
    }
  });
  test("every seo route and the page are guarded by the seo area", () => {
    const routes: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(join(ROOT, d))) {
        const p = `${d}/${f}`;
        if (statSync(join(ROOT, p)).isDirectory()) walk(p);
        else if (f === "route.ts") routes.push(p);
      }
    };
    walk("app/api/admin/seo");
    expect(routes.length).toBeGreaterThanOrEqual(6);
    for (const r of routes) {
      const src = read(r);
      const handlers = [...src.matchAll(/export const (GET|POST|PUT|PATCH|DELETE) = /g)].length;
      expect(handlers).toBeGreaterThan(0);
      expect((src.match(/adminRoute(<[^>]*>)?\("seo"/g) ?? []).length).toBe(handlers);
    }
    const page = read("app/admin/(panel)/seo/page.tsx");
    expect(page).toContain('await requireAdmin("seo")');
    expect(page).toContain('export const dynamic = "force-dynamic"');
  });
});

describe("crawler switch", () => {
  test("marketing can block and allow a bot; locked and unknown bots are refused", async () => {
    as("marketing");
    const r = await call(crawlers.PATCH as Handler, "PATCH", "/api/admin/seo/crawlers", { bot: "GPTBot", blocked: true });
    expect(r.status).toBe(200);
    expect((await r.json()).blocked).toEqual(["GPTBot"]);
    expect((await robots()).rules).toContainEqual({ userAgent: "GPTBot", disallow: "/" });
    expect((await call(crawlers.PATCH as Handler, "PATCH", "/api/admin/seo/crawlers", { bot: "Googlebot", blocked: true })).status).toBe(400);
    expect((await call(crawlers.PATCH as Handler, "PATCH", "/api/admin/seo/crawlers", { bot: "EvilBot", blocked: true })).status).toBe(400);
    expect((await call(crawlers.PATCH as Handler, "PATCH", "/api/admin/seo/crawlers", { bot: "GPTBot", blocked: true, extra: 1 })).status).toBe(400);
    const back = await call(crawlers.PATCH as Handler, "PATCH", "/api/admin/seo/crawlers", { bot: "GPTBot", blocked: false });
    expect((await back.json()).blocked).toEqual([]);
    expect(await db.auditLog.count({ where: { targetType: "seo", action: "seo.crawler", targetId: "GPTBot" } })).toBe(2);
  });
});

describe("AI visibility log routes", () => {
  const body = { question: "What is Outlly?", engine: "perplexity", testedAt: "2026-12-04", mentioned: true, accuracy: "partly", features: ["Scheduling", "Clipper"], sources: ["https://www.outlly.com/"], missing: "No mention of X limits", note: "" };
  test("record, list, export as CSV; only a super admin removes", async () => {
    as("marketing");
    const created = await call(visibility.POST as Handler, "POST", "/api/admin/seo/visibility", body);
    expect(created.status).toBe(201);
    const { run } = await created.json();
    expect(run).toMatchObject({ engine: "perplexity", testedAt: "2026-12-04", features: ["Scheduling", "Clipper"], recordedBy: "adm1370-marketing" });
    expect((await call(visibility.POST as Handler, "POST", "/api/admin/seo/visibility", { ...body, mentioned: false })).status).toBe(400);
    const list = await (await call(visibility.GET as Handler, "GET", "/api/admin/seo/visibility")).json();
    expect(list.runs.map((r: { id: string }) => r.id)).toContain(run.id);
    const csv = await call(visibility.GET as Handler, "GET", "/api/admin/seo/visibility?format=csv");
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain("What is Outlly?,Perplexity,yes,Partly accurate,Scheduling; Clipper");
    expect((await call(visibilityOne.DELETE as Handler, "DELETE", `/api/admin/seo/visibility/${run.id}`, undefined, { id: run.id })).status).toBe(403);
    as("super");
    expect((await call(visibilityOne.DELETE as Handler, "DELETE", `/api/admin/seo/visibility/${run.id}`, undefined, { id: run.id })).status).toBe(200);
    expect((await call(visibilityOne.DELETE as Handler, "DELETE", `/api/admin/seo/visibility/${run.id}`, undefined, { id: run.id })).status).toBe(404);
    expect(await db.auditLog.count({ where: { targetType: "seo", targetId: run.id } })).toBe(2);
  });
  test("Search Console refresh without the env names says not connected", async () => {
    as("super");
    const r = await call(gsc.POST as Handler, "POST", "/api/admin/seo/gsc", {});
    expect(await r.json()).toEqual({ connected: false, error: null });
  });
});

describe("schema files", () => {
  test("AiVisibilityRun is in both Prisma schemas, identical", () => {
    const block = (f: string) => read(f).replace(/\r\n/g, "\n").match(/model AiVisibilityRun \{[\s\S]*?\n\}/)?.[0];
    expect(block("prisma/schema.prisma")).toBeDefined();
    expect(block("prisma/schema.prisma")).toBe(block("prisma/schema.template.prisma"));
  });
});
