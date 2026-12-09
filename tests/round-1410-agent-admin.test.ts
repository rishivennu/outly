/**
 * R1410 Outlly Agent, admin side: who may see Admin > Agent and who may flip its switch, the page data never carries
 * message, reply or comment text, the global switch saves and reads back (audited), and the two plan columns
 * (agentRuns, agentReplies; 0 = off) round-trip through the admin schema, the plans route and entitlements.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";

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

const DAY = 86_400_000;
let db: typeof import("../lib/db").db;
let adminAuth: typeof import("../lib/admin/auth");
let route: typeof import("../app/api/admin/agent/route");
let planRoute: typeof import("../app/api/admin/plans/[id]/route");
let config: typeof import("../lib/agent/config");
let billing: typeof import("../lib/billing/entitlements");
let plans: typeof import("../lib/billing/plans");
let perms: typeof import("../lib/admin/perms");
let core: typeof import("../lib/agent/admin-core");
let schemas: typeof import("../lib/admin/schemas");
let patch: typeof import("../lib/patch-body");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  adminAuth = await import("../lib/admin/auth");
  route = await import("../app/api/admin/agent/route");
  planRoute = await import("../app/api/admin/plans/[id]/route");
  config = await import("../lib/agent/config");
  billing = await import("../lib/billing/entitlements");
  plans = await import("../lib/billing/plans");
  perms = await import("../lib/admin/perms");
  core = await import("../lib/agent/admin-core");
  schemas = await import("../lib/admin/schemas");
  patch = await import("../lib/patch-body");
}, 60_000);
afterAll(() => jar.clear());

let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const req = (method: string, path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
async function signIn(role: "super" | "finance" | "support" | "marketing") {
  jar.clear();
  const a = await db.adminUser.create({ data: { login: `r1410-${role}-${tag()}`, name: `Admin ${role}`, role, passwordHash: "hash" } });
  await adminAuth.createAdminSession(a);
  return a;
}
const ctx = { params: {} } as never;

describe("perms", () => {
  test("super and support see Admin > Agent; finance and marketing do not", () => {
    expect(perms.can("super", "agent")).toBe(true);
    expect(perms.can("support", "agent")).toBe(true);
    expect(perms.can("finance", "agent")).toBe(false);
    expect(perms.can("marketing", "agent")).toBe(false);
    expect(perms.can(null, "agent")).toBe(false);
  });
  test("only a super admin may change the switch", () => {
    expect(perms.canChangeAgent("super")).toBe(true);
    for (const r of ["support", "finance", "marketing", null, undefined] as const) expect(perms.canChangeAgent(r)).toBe(false);
  });
  test("the sidebar lists the page under Run, for the agent area", () => {
    expect(readFileSync("components/admin/AdminShell.tsx", "utf8")).toContain('{ href: "/admin/agent", label: "Agent", icon: Bot, area: "agent", group: "Run" }');
  });
});

describe("admin-core", () => {
  test("windows parse with a 7 day default", () => {
    expect(core.parseWindow("24h")).toBe("24h");
    expect(core.parseWindow("30d")).toBe("30d");
    expect(core.parseWindow("1y")).toBe("7d");
    expect(core.parseWindow(null)).toBe("7d");
    const now = new Date("2026-12-09T00:00:00Z");
    expect(core.windowStart("24h", now).toISOString()).toBe("2026-12-08T00:00:00.000Z");
  });
  test("reasons lose links, emails, handles, quoted text and ids, and are clipped", () => {
    const r = core.clipReason('Instagram said "buy now at my shop" to @someone, see https://example.test/x, mail a@b.test, id 17841400000000123');
    expect(r).not.toContain("buy now");
    expect(r).not.toContain("@someone");
    expect(r).not.toContain("example.test");
    expect(r).not.toContain("a@b.test");
    expect(r).not.toContain("17841400000000123");
    expect(core.clipReason("x".repeat(500)).length).toBeLessThanOrEqual(core.REASON_MAX);
    expect(core.clipReason(null)).toBe("No reason recorded");
  });
  test("reasons that differ only by an id are counted together", () => {
    const g = core.groupReasons([{ error: "Post 123456 not found", count: 2 }, { error: "Post 999999 not found", count: 3 }, { error: "Rate limited", count: 1 }]);
    expect(g[0]).toEqual({ reason: "Post <n> not found", count: 5 });
    expect(g[1]).toEqual({ reason: "Rate limited", count: 1 });
  });
  test("platforms come from a step input and nothing else does", () => {
    expect(core.platformsOfInput(JSON.stringify({ platform: "instagram", caption: "secret" }))).toEqual(["instagram"]);
    expect(core.platformsOfInput(JSON.stringify({ platforms: ["youtube", "x", "Not A Platform"] }))).toEqual(["youtube", "x"]);
    expect(core.platformsOfInput("not json")).toEqual([]);
  });
  test("a config patch changes only the keys it names; the change list never carries the note", () => {
    const cur = config.AgentConfig.parse({});
    const next = core.mergeConfig(cur, { enabled: false, note: "private reason" });
    expect(next).toEqual({ ...cur, enabled: false, note: "private reason" });
    const ch = core.configChanges(cur, next);
    expect(ch).toEqual(["agent turned off", "note changed"]);
    expect(ch.join(" ")).not.toContain("private reason");
  });
});

describe("admin API", () => {
  test("no admin session: 401", async () => {
    jar.clear();
    expect((await route.GET(req("GET", "/api/admin/agent"), ctx)).status).toBe(401);
    expect((await route.PATCH(req("PATCH", "/api/admin/agent", { enabled: false }), ctx)).status).toBe(401);
  });

  test("finance and marketing cannot open it (403)", async () => {
    await signIn("finance");
    expect((await route.GET(req("GET", "/api/admin/agent"), ctx)).status).toBe(403);
    await signIn("marketing");
    expect((await route.GET(req("GET", "/api/admin/agent"), ctx)).status).toBe(403);
  });

  test("support reads it but cannot turn the agent off (403, nothing saved)", async () => {
    await signIn("support");
    const g = await route.GET(req("GET", "/api/admin/agent?window=24h"), ctx);
    expect(g.status).toBe(200);
    expect(g.headers.get("cache-control")).toBe("no-store");
    const body = await g.json();
    expect(body.canChange).toBe(false);
    expect(body.overview.window).toBe("24h");
    const p = await route.PATCH(req("PATCH", "/api/admin/agent", { enabled: false }), ctx);
    expect(p.status).toBe(403);
    expect((await config.agentConfig()).enabled).toBe(true);
  });

  test("the page data never carries message, reply, comment, caption or instruction text", async () => {
    const u = await db.user.create({ data: { name: "Agent owner", email: `r1410-owner-${tag()}@test.dev`, passwordHash: "x" } });
    const now = new Date();
    await db.agentSettings.create({ data: { ownerId: u.id, enabled: true } });
    const conv = await db.agentConversation.create({ data: { ownerId: u.id, title: "TITLE-SECRET" } });
    await db.agentMessage.create({ data: { conversationId: conv.id, ownerId: u.id, role: "user", text: "MESSAGE-SECRET" } });
    const run = await db.agentRun.create({ data: { ownerId: u.id, conversationId: conv.id, instruction: "INSTRUCTION-SECRET", status: "failed", aiCalls: 3, question: "QUESTION-SECRET" } });
    await db.agentRun.create({ data: { ownerId: u.id, instruction: "INSTRUCTION-SECRET-2", status: "completed" } });
    await db.agentStep.create({ data: { runId: run.id, ownerId: u.id, idx: 0, key: "s1", tool: "send_approved_reply", title: "Reply", status: "failed", outcome: "failed", input: JSON.stringify({ platform: "instagram", text: "INPUT-SECRET" }), output: JSON.stringify({ text: "OUTPUT-SECRET" }), message: "STEPMSG-SECRET", error: 'Platform refused "ERROR-QUOTE-SECRET"', idemKey: `r1410:${tag()}` } });
    await db.agentInboxItem.create({ data: { ownerId: u.id, accountId: "acc1", platform: "instagram", kind: "comment", itemId: `c-${tag()}`, status: "failed", draft: "DRAFT-SECRET", replyText: "REPLYTEXT-SECRET" } });
    await db.agentInboxItem.create({ data: { ownerId: u.id, accountId: "acc1", platform: "instagram", kind: "comment", itemId: `c-${tag()}`, status: "replied", repliedAt: now, replyText: "SENT-SECRET" } });
    await db.agentApproval.create({ data: { ownerId: u.id, runId: run.id, kind: "comment_reply", summary: "SUMMARY-SECRET", payload: JSON.stringify({ text: "PAYLOAD-SECRET" }), actionHash: "h", status: "pending" } });
    await db.agentApproval.create({ data: { ownerId: u.id, kind: "escalation", summary: "ESCALATION-SECRET", payload: "{}", actionHash: "h2", status: "pending", risk: "high" } });
    await db.agentEvent.create({ data: { ownerId: u.id, type: "agent_stopped", summary: "EVENT-SECRET" } });
    await db.featureUse.create({ data: { userId: u.id, feature: "agent_reply", period: "2026-12", ref: `i-${tag()}` } });
    await db.costEvent.create({ data: { day: now.toISOString().slice(0, 10), provider: "gemini", category: "ai", feature: "agent", userId: u.id, amountMinor: 12.5, inrMinor: 12.5, note: "NOTE-SECRET" } });

    (await import("../lib/cache")).invalidate("agent:admin:overview:");
    await signIn("support");
    const r = await route.GET(req("GET", "/api/admin/agent?window=7d"), ctx);
    expect(r.status).toBe(200);
    const raw = await r.text();
    expect(raw).not.toMatch(/SECRET/);
    expect(raw).not.toContain(u.email);
    const { overview: o } = JSON.parse(raw);
    expect(o.runs.total).toBeGreaterThanOrEqual(2);
    expect(o.failures.some((f: { reason: string }) => f.reason.includes("Platform refused"))).toBe(true);
    expect(o.approvals.pending).toBeGreaterThanOrEqual(2);
    expect(o.replies.automatic).toBeGreaterThanOrEqual(1);
    expect(o.replies.escalations).toBeGreaterThanOrEqual(1);
    expect(o.stops.stopEvents).toBeGreaterThanOrEqual(1);
    expect(o.platformErrors.find((p: { key: string }) => p.key === "instagram")?.count).toBeGreaterThanOrEqual(2);
    expect(o.ai.calls).toBeGreaterThanOrEqual(3);
    expect(o.ai.costInrMinor).toBeGreaterThanOrEqual(12.5);
    const top = o.topOwners.find((t: { id: string }) => t.id === u.id);
    expect(top.runs).toBe(2);
    expect(top.failed).toBe(1);
    expect(top.email).not.toBe(u.email); // masked for support

    await signIn("super");
    const s = await (await route.GET(req("GET", "/api/admin/agent"), ctx)).json();
    expect(s.overview.topOwners.find((t: { id: string }) => t.id === u.id).email).toBe(u.email);
    expect(JSON.stringify(s)).not.toMatch(/SECRET/);
  });

  test("super turns the agent off, it reads back, is audited, and turns on again", async () => {
    const a = await signIn("super");
    const bad = await route.PATCH(req("PATCH", "/api/admin/agent", { maxRunsPerTick: 99 }), ctx);
    expect(bad.status).toBe(400);
    const off = await route.PATCH(req("PATCH", "/api/admin/agent", { enabled: false, note: "incident" }), ctx);
    expect(off.status).toBe(200);
    const ob = await off.json();
    expect(ob.config.enabled).toBe(false);
    expect(ob.config.maxRunsPerTick).toBe(2); // untouched keys keep their value
    expect(ob.changedBy).toBe(a.login);
    expect((await config.agentConfig()).enabled).toBe(false);
    const g = await (await route.GET(req("GET", "/api/admin/agent"), ctx)).json();
    expect(g.config.enabled).toBe(false);
    expect(g.canChange).toBe(true);
    const log = await db.auditLog.findFirst({ where: { targetType: "config", targetId: "agent" }, orderBy: { createdAt: "desc" } });
    expect(log).toMatchObject({ actor: a.login, actorRole: "super", action: "agent.config" });
    expect(await db.adminEvent.count({ where: { kind: "agent_config" } })).toBeGreaterThanOrEqual(1);
    const lim = await route.PATCH(req("PATCH", "/api/admin/agent", { maxStepsPerRun: 12 }), ctx);
    expect((await lim.json()).config).toMatchObject({ enabled: false, maxStepsPerRun: 12, note: "incident" });
    const on = await route.PATCH(req("PATCH", "/api/admin/agent", { enabled: true }), ctx);
    expect((await on.json()).config.enabled).toBe(true);
    expect((await config.agentConfig()).enabled).toBe(true);
    const same = await route.PATCH(req("PATCH", "/api/admin/agent", { enabled: true }), ctx);
    expect((await same.json()).changed).toEqual([]);
  });
});

describe("overview load (verifier F4)", () => {
  test("admin.ts never sends more than 4 queries at once", () => {
    const src = readFileSync("lib/agent/admin.ts", "utf8");
    const blocks = src.split("Promise.all([").slice(1).map((b) => b.slice(0, b.indexOf("])")));
    expect(blocks.length).toBeGreaterThanOrEqual(6);
    for (const b of blocks) expect(b.split("\n").filter((l) => /^\s*(db\.|agentConfig\(\))/.test(l)).length).toBeLessThanOrEqual(4);
    expect(src).not.toMatch(/Promise\.all\(\s*\[[^\]]*(?:db\.[^\n]*\n[^\]]*){5,}\]/);
  });

  test("the overview is cached 30 s per window and role; the switch is read fresh", async () => {
    const admin = await import("../lib/agent/admin");
    const cache = await import("../lib/cache");
    expect(admin.overviewCacheKey("24h", "support")).toBe("agent:admin:overview:24h:support");
    expect(admin.OVERVIEW_TTL_MS).toBe(30_000);
    cache.invalidate("agent:admin:overview:");
    const a = await admin.agentAdminOverview("30d", "support");
    const u = await db.user.create({ data: { name: "Cache owner", email: `r1410-cache-${tag()}@test.dev`, passwordHash: "x" } });
    await db.agentRun.create({ data: { ownerId: u.id, instruction: "x", status: "completed" } });
    expect((await admin.agentAdminOverview("30d", "support")).runs.total).toBe(a.runs.total);
    expect((await admin.agentAdminOverview("30d", "super")).runs.total).toBe(a.runs.total + 1);
    cache.invalidate("agent:admin:overview:");
    expect((await admin.agentAdminOverview("30d", "support")).runs.total).toBe(a.runs.total + 1);
    expect(readFileSync("lib/agent/admin.ts", "utf8")).not.toMatch(/cached\([^)]*agentAdminConfig|AGENT_CONFIG_KEY/);
  });
});

describe("plan columns agentRuns / agentReplies", () => {
  test("the admin schema takes them, refuses negatives, and a PATCH keeps only what was sent", () => {
    const base = { name: "Agent plan", priceMinor: 100, currency: "INR", interval: "month", features: [], state: "hidden", highlight: false, sortOrder: 9 };
    const d = schemas.PlanInput.parse({ ...base, agentRuns: 40, agentReplies: 0 });
    expect(d.agentRuns).toBe(40);
    expect(d.agentReplies).toBe(0);
    expect(schemas.PlanInput.parse(base).agentRuns).toBeUndefined(); // optional: an older editor never resets it
    expect(() => schemas.PlanInput.parse({ ...base, agentRuns: -1 })).toThrow();
    expect(() => schemas.PlanInput.parse({ ...base, agentReplies: 1.5 })).toThrow();
    expect(patch.parsePatch(schemas.PlanInput, { agentReplies: 5 })).toEqual({ agentReplies: 5 });
  });

  test("a new plan has both at 0 (off) and nothing seeded turns them on", async () => {
    const p = await db.plan.create({ data: { slug: `r1410-${tag()}`, name: "Plain", priceMinor: 100, state: "hidden" } });
    expect(p.agentRuns).toBe(0);
    expect(p.agentReplies).toBe(0);
    expect(plans.toPublic(p)).toMatchObject({ agentRuns: 0, agentReplies: 0 });
    const src = readFileSync("lib/billing/plans.ts", "utf8");
    expect(src).not.toMatch(/agentRuns:\s*[1-9]/);
    expect(src).not.toMatch(/agentReplies:\s*[1-9]/);
  });

  test("set through the admin plans route, then read by entitlements", async () => {
    const p = await db.plan.create({ data: { slug: `r1410-${tag()}`, name: "Agent", priceMinor: 100, state: "hidden" } });
    const u = await db.user.create({ data: { name: `E ${tag()}`, email: `r1410-ent-${tag()}@test.dev`, passwordHash: "x" } });
    await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
    expect(await billing.entitlements(u.id)).toMatchObject({ agentRuns: 0, agentReplies: 0 });

    await signIn("finance");
    const r = await planRoute.PATCH(req("PATCH", `/api/admin/plans/${p.id}`, { agentRuns: 25, agentReplies: 100 }), { params: { id: p.id } } as never);
    expect(r.status).toBe(200);
    const row = await db.plan.findUniqueOrThrow({ where: { id: p.id } });
    expect(row).toMatchObject({ agentRuns: 25, agentReplies: 100, name: "Agent", priceMinor: 100 });
    expect(await billing.entitlements(u.id)).toMatchObject({ agentRuns: 25, agentReplies: 100 });

    await planRoute.PATCH(req("PATCH", `/api/admin/plans/${p.id}`, { agentReplies: 0 }), { params: { id: p.id } } as never);
    expect(await billing.entitlements(u.id)).toMatchObject({ agentRuns: 25, agentReplies: 0 });
  });

  test("the pricing editor shows both fields with plain labels inside a noValidate form", () => {
    const s = readFileSync("components/admin/PricingEditor.tsx", "utf8");
    expect(s).toContain("Agent workflows a month (0 = off)");
    expect(s).toContain("Agent automatic replies a month (0 = off)");
    expect(s).toContain("<form noValidate");
    expect(s).toContain("agentRuns: d.agentRuns,");
    expect(s).toContain("agentReplies: d.agentReplies,");
  });
});
