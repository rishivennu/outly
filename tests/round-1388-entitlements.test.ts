/**
 * R1388: plan checks the entitlement audit found missing. The plan's AI switch gates every AI route in chargeAi;
 * the Free plan can't be deleted, renamed or set to "every perk" (entitlements would fail open); the platform
 * dashboard and Content Intelligence never read past the plan's history.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const DAY = 86_400_000;
let db: typeof import("../lib/db").db;
let quota: typeof import("../lib/ai-quota");
let ents: typeof import("../lib/ai/entitlements");
let rules: typeof import("../lib/billing/plan-rules");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  quota = await import("../lib/ai-quota");
  ents = await import("../lib/ai/entitlements");
  rules = await import("../lib/billing/plan-rules");
  await (await import("../lib/billing/plans")).ensurePlans();
}, 60_000);
afterAll(() => jar.clear());

let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const actor = { login: "fin@outlly.test", role: "finance" };
const failure = async (p: Promise<unknown>) => p.then(() => null, (e) => e as { status?: number; code?: string });
async function person() {
  return db.user.create({ data: { name: `R ${tag()}`, email: `r1388-${tag()}@test.dev`, passwordHash: "x" } });
}
async function onPlan(data: { aiCaptions?: boolean } = {}) {
  const p = await db.plan.create({ data: { slug: `r1388-${tag()}`, name: "Quiet", priceMinor: 100, state: "hidden", aiDaily: 5, aiMonthly: 20, ...data } });
  const u = await person();
  await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  return u;
}

describe("the plan's AI switch", () => {
  test("AI off on the plan refuses with 402 before anything is counted", async () => {
    const u = await onPlan({ aiCaptions: false });
    const e = await failure(quota.chargeAi(u.id, "ai", new Date(), undefined, "content"));
    expect(e).toMatchObject({ status: 402, code: "PLAN_LIMIT" });
    expect(await db.aiUsage.count({ where: { userId: u.id } })).toBe(0);
    expect(await db.aiFeatureUsage.count({ where: { userId: u.id } })).toBe(0);
  });

  test("an admin grant still opens AI on that plan; support chat is not a plan feature", async () => {
    const u = await onPlan({ aiCaptions: false });
    expect(await failure(quota.chargeAi(u.id, "support"))).toBeNull();
    await ents.grantAi({ userId: u.id, features: ["content"], expiresAt: null }, actor, new Date());
    expect((await quota.chargeAi(u.id, "ai", new Date(), undefined, "content")).unlimited).toBe(true);
    expect(await failure(quota.chargeAi(u.id, "ai", new Date(), undefined, "rewrite"))).toMatchObject({ status: 402 });
  });

  test("AI on keeps the normal quota", async () => {
    const u = await onPlan();
    const r = await quota.chargeAi(u.id, "ai", new Date(), undefined, "content");
    expect(r).toMatchObject({ used: 1, limit: 5, unlimited: false });
  });

  test("every AI route goes through chargeAi (or the caption gate), so none can skip the switch", () => {
    const dir = "app/api/ai";
    const routes = readdirSync(dir).map((d) => join(dir, d, "route.ts")).filter(existsSync);
    expect(routes.length).toBeGreaterThan(8);
    for (const f of [...routes, "app/api/platforms/[platform]/ideas/route.ts", "app/api/analytics/review/route.ts"]) {
      const src = readFileSync(f, "utf8");
      if (f.includes(join("ai", "voice"))) continue; // voice memory on/off makes no model call
      expect([f, /chargeAi\(|assertCaptionVideo\(/.test(src)]).toEqual([f, true]);
    }
  });
});

describe("the Free floor", () => {
  test("Free can't be deleted, renamed or given every perk; its limits and perks stay editable", () => {
    const free = { slug: "free" };
    expect(rules.freeFloorBlock(free, "delete")).toMatch(/can't be deleted/);
    expect(rules.freeFloorBlock(free, { slug: "basic" })).toMatch(/slug stays/);
    expect(rules.freeFloorBlock(free, { perks: null })).toMatch(/every perk/);
    expect(rules.freeFloorBlock(free, { slug: "free", perks: [] })).toBeNull();
    expect(rules.freeFloorBlock(free, { perks: ["weekly-digest"] })).toBeNull();
    expect(rules.freeFloorBlock(free, {})).toBeNull();
    for (const c of ["delete", { slug: "x" }, { perks: null }] as const) expect(rules.freeFloorBlock({ slug: "creator" }, c)).toBeNull();
  });

  test("the admin plan route runs the rule on PATCH and DELETE before it writes", () => {
    const src = readFileSync("app/api/admin/plans/[id]/route.ts", "utf8");
    const patch = src.slice(src.indexOf("export const PATCH"), src.indexOf("export const DELETE"));
    const del = src.slice(src.indexOf("export const DELETE"));
    expect(patch.indexOf("freeFloorBlock(before, { slug: d.slug, perks: d.perks })")).toBeGreaterThan(-1);
    expect(patch.indexOf("freeFloorBlock(before")).toBeLessThan(patch.indexOf("db.plan.update"));
    expect(del.indexOf('freeFloorBlock(p, "delete")')).toBeGreaterThan(-1);
    expect(del.indexOf('freeFloorBlock(p, "delete")')).toBeLessThan(del.indexOf("db.plan.delete"));
  });
});

describe("analytics windows follow the plan's history", () => {
  test("fitWindow keeps the pick when the plan covers it, else the longest option that fits", () => {
    expect(rules.fitWindow([7, 28, 90], 90, 30)).toBe(28);
    expect(rules.fitWindow([7, 28, 90], 90, 365)).toBe(90);
    expect(rules.fitWindow([7, 28, 90], 28, 30)).toBe(28);
    expect(rules.fitWindow([7, 28], 28, 7)).toBe(7);
    expect(rules.fitWindow([7, 28, 90], 7, 30)).toBe(7);
    expect(rules.fitWindow([28, 90], 90, 7)).toBe(28);
  });

  test("the platform dashboard and Intelligence routes and pages clamp to the plan and hide longer windows", () => {
    const src = (f: string) => readFileSync(f, "utf8");
    for (const f of ["app/api/analytics/profile/route.ts", "app/api/platforms/[platform]/route.ts", "app/api/intelligence/overview/route.ts", "app/(studio)/intelligence/page.tsx"]) {
      expect(src(f)).toContain("analyticsWindow(await entitlements(user.id)");
      expect(src(f)).toContain("fitWindow(");
    }
    expect(src("app/(studio)/analytics/[platform]/page.tsx")).toContain("maxDays={maxDays}");
    expect(src("components/analytics/PlatformDashboardView.tsx")).toMatch(/all\.filter\(\(d\) => d <= cap\)/);
    expect(src("components/intelligence/IntelligenceView.tsx")).toMatch(/dayOptions\.map\(/);
  });
});
