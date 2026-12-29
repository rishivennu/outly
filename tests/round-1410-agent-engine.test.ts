/**
 * R1410 Outlly Agent engine: runs, steps and their claims, approvals bound to one exact action, the emergency stop,
 * access gates, usage counting, editor blocks and the wiring (notifications, cron sweep, export, retention).
 * Tools and the planner are fakes so nothing reaches a platform or a model.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { AgentPlan, AgentTool, ToolCtx, ToolResult } from "../lib/agent/types";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

let nextPlan: AgentPlan | null = null;
mock.module("../lib/agent/planner", () => ({ planRun: async () => nextPlan }));

const DAY = 86_400_000;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let access: typeof import("../lib/agent/access");
let usage: typeof import("../lib/agent/usage");
let config: typeof import("../lib/agent/config");
let roles: typeof import("../lib/team/roles");
let notifyCore: typeof import("../lib/notify-core");
let core: typeof import("../lib/agent/engine-core");
let prune: typeof import("../lib/retention/prune");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  engine = await import("../lib/agent/engine");
  access = await import("../lib/agent/access");
  usage = await import("../lib/agent/usage");
  config = await import("../lib/agent/config");
  roles = await import("../lib/team/roles");
  notifyCore = await import("../lib/notify-core");
  core = await import("../lib/agent/engine-core");
  prune = await import("../lib/retention/prune");
});
afterAll(async () => {
  await db.$disconnect();
});

/** A one-hour window that starts `ahead` hours from now (UTC, the default timezone of a test owner). */
const hh = (ahead: number) => `${String((new Date().getUTCHours() + ahead) % 24).padStart(2, "0")}:00`;
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function owner(opts: { perk?: boolean; runs?: number } = {}) {
  const t = tag();
  const u = await db.user.create({ data: { name: `A${t}`, email: `r1410e-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const perks = opts.perk === false ? "[]" : '["agent"]';
  const p = await db.plan.create({ data: { slug: `r1410e-${t}`, name: "Agent test", priceMinor: 100, state: "hidden", perks, agentRuns: opts.runs ?? 10, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const acct = await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `ig-${t}`, username: "brand", accessToken: "x", status: "connected" } });
  return { id: u.id, acct };
}

type Calls = { runs: number; acted: unknown[] };

function fakeTool(name: string, over: Partial<AgentTool> & { act?: (ctx: ToolCtx) => Promise<ToolResult> }): AgentTool {
  return {
    name: name as AgentTool["name"],
    category: "workflow",
    title: name,
    description: name,
    input: z.object({}).passthrough() as unknown as z.ZodType<unknown>,
    risk: "none",
    sideEffect: "none",
    approval: "never",
    timeoutMs: 5000,
    maxAttempts: 2,
    idempotent: true,
    cancellable: true,
    available: async () => ({ ok: true }),
    run: async (ctx) => (over.act ? over.act(ctx) : { outcome: "ok", message: "Done." }),
    ...over,
  } as AgentTool;
}

const plan = (steps: { key: string; tool: string; dependsOn?: string[] }[]): AgentPlan => ({
  intent: { goal: "test", platforms: ["instagram"], when: null, monitor: false, autoReplySimple: false, escalate: [] },
  steps: steps.map((s) => ({ key: s.key, tool: s.tool as never, title: `Step ${s.key}`, input: {}, dependsOn: s.dependsOn ?? [] })),
  questions: [],
  source: "keywords",
});

async function start(ownerId: string, p: AgentPlan, clientKey = tag()) {
  nextPlan = p;
  return engine.createRun({ ownerId, actorId: ownerId, scope: null, role: "owner", clientKey, instruction: "Do the thing", mediaIds: [], accountIds: [] });
}

describe("runs and steps", () => {
  test("plans, runs steps in order, completes; the same clientKey never makes a second run", async () => {
    const o = await owner();
    const order: string[] = [];
    const tools = (n: string) => fakeTool(n, { act: async (ctx) => (order.push(n), { outcome: "ok", message: `${n} done`, output: { deps: Object.keys(ctx.deps) } }) });
    const key = tag();
    const { runId, created } = await start(o.id, plan([{ key: "a", tool: "list_connected_accounts" }, { key: "b", tool: "check_platform_capabilities", dependsOn: ["a"] }]), key);
    expect(created).toBe(true);
    const again = await start(o.id, plan([]), key);
    expect(again).toEqual({ runId, created: false });
    const res = await engine.advanceRun(o.id, runId, { budgetMs: 5000, tools });
    expect(res).toEqual({ ran: 2, status: "completed" });
    expect(order).toEqual(["list_connected_accounts", "check_platform_capabilities"]);
    const view = await engine.runView(o.id, runId);
    expect(view.steps.map((s) => s.status)).toEqual(["done", "done"]);
    expect(view.steps[1].output).toEqual({ deps: ["a"] });
    expect(await usage.countRuns(o.id)).toBe(1);
    const queued = await db.notifyEvent.findMany({ where: { userId: o.id }, select: { kind: true, idemKey: true } });
    expect(queued).toEqual([{ kind: "agent_done", idemKey: `agent:${runId}:-:agent_done` }]);
  });

  test("two advanceRun calls at the same time run a step once", async () => {
    const o = await owner();
    let count = 0;
    const tools = (n: string) => fakeTool(n, { act: async () => (count++, await new Promise((r) => setTimeout(r, 150)), { outcome: "ok", message: "ok" }) });
    const { runId } = await start(o.id, plan([{ key: "a", tool: "list_connected_accounts" }]));
    const [x, y] = await Promise.all([engine.advanceRun(o.id, runId, { budgetMs: 3000, tools }), engine.advanceRun(o.id, runId, { budgetMs: 3000, tools })]);
    expect(count).toBe(1);
    expect(x.ran + y.ran).toBe(1);
  });

  test("a failed step skips its dependants; retry reopens them", async () => {
    const o = await owner();
    let fail = true;
    const tools = (n: string) => fakeTool(n, { maxAttempts: 1, act: async () => (n === "list_connected_accounts" && fail ? { outcome: "failed", message: "nope" } : { outcome: "ok", message: "ok" }) });
    const { runId } = await start(o.id, plan([{ key: "a", tool: "list_connected_accounts" }, { key: "b", tool: "check_platform_capabilities", dependsOn: ["a"] }]));
    // Nothing was done (one failed, the other never ran), so the run is failed, not "partly done".
    expect((await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools })).status).toBe("failed");
    let v = await engine.runView(o.id, runId);
    expect(v.steps.map((s) => s.status)).toEqual(["failed", "skipped"]);
    fail = false;
    await engine.retryStep(o.id, runId, v.steps[0].id);
    expect((await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools })).status).toBe("completed");
    v = await engine.runView(o.id, runId);
    expect(v.steps.map((s) => s.status)).toEqual(["done", "done"]);
  });

  test("a blocked tool (not_supported) is final and says why; an unknown tool is blocked", async () => {
    const o = await owner();
    const tools = (n: string) => (n === "generate_thumbnail" ? fakeTool(n, { act: async () => ({ outcome: "not_supported", message: "Outlly has no image generation." }) }) : null);
    const { runId } = await start(o.id, plan([{ key: "a", tool: "generate_thumbnail" }, { key: "b", tool: "generate_hook" }]));
    await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools });
    const v = await engine.runView(o.id, runId);
    expect(v.steps.map((s) => [s.status, s.outcome])).toEqual([["blocked", "not_supported"], ["blocked", "not_supported"]]);
    expect(v.status).toBe("failed");
    expect(v.steps[0].message).toContain("image generation");
  });
});

function publishTool(calls: Calls, opts: { current?: (p: unknown) => unknown } = {}) {
  return fakeTool("publish_approved_post", {
    sideEffect: "external",
    approval: "always",
    risk: "high",
    act: async (ctx) => {
      calls.runs++;
      if (!ctx.approved) return { outcome: "needs_approval", message: "Approve to post.", approval: { kind: "publish", platform: "instagram", accountId: null, summary: "Post to Instagram", payload: { caption: "hello" }, risk: "medium", reason: "Publishing" } };
      calls.acted.push(ctx.approved.payload);
      return { outcome: "ok", message: "Posted." };
    },
    current: async (_ctx, _i, a) => ({ kind: a.kind, accountId: a.accountId, platform: a.platform, payload: opts.current ? opts.current(a.payload) : a.payload }),
    edit: async (_ctx, _i, _a, changes) => ({
      outcome: "needs_approval",
      message: "Edited.",
      approval: { kind: "publish", platform: "instagram", accountId: null, summary: "Post to Instagram", payload: { caption: String((changes as { caption?: unknown })?.caption ?? "") }, risk: "medium", reason: "Publishing" },
    }),
  });
}

describe("approvals", () => {
  test("approve executes exactly the approved payload, once; stale version refuses", async () => {
    const o = await owner();
    const calls: Calls = { runs: 0, acted: [] };
    const tools = (n: string) => (n === "publish_approved_post" ? publishTool(calls) : fakeTool(n, {}));
    const { runId } = await start(o.id, plan([{ key: "p", tool: "publish_approved_post" }]));
    expect((await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools })).status).toBe("awaiting_approval");
    expect(calls.acted).toEqual([]);
    const v = await engine.runView(o.id, runId);
    const a = v.approvals[0];
    expect(a.status).toBe("pending");
    await expect(engine.decideApproval(o.id, o.id, "owner", a.id, "approve", { version: a.version + 1, tools })).rejects.toMatchObject({ status: 409, code: "APPROVAL_CHANGED" });
    await expect(engine.decideApproval(o.id, o.id, "editor", a.id, "approve", { version: a.version, tools })).rejects.toMatchObject({ status: 403 });
    const r = await engine.decideApproval(o.id, o.id, "owner", a.id, "approve", { version: a.version, tools });
    expect(calls.acted).toEqual([{ caption: "hello" }]);
    expect(r.approval.status).toBe("executed");
    expect(r.run?.status).toBe("completed");
    await expect(engine.decideApproval(o.id, o.id, "owner", a.id, "approve", { version: a.version, tools })).rejects.toMatchObject({ status: 409 });
    expect(calls.acted.length).toBe(1);
    expect(await db.agentEvent.count({ where: { ownerId: o.id, type: "action" } })).toBe(1);
  });

  test("a payload that changed after the request refuses and sends nothing", async () => {
    const o = await owner();
    const calls: Calls = { runs: 0, acted: [] };
    const tools = (n: string) => publishTool(calls, { current: () => ({ caption: "changed behind your back" }) });
    const { runId } = await start(o.id, plan([{ key: "p", tool: "publish_approved_post" }]));
    await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools });
    const a = (await engine.runView(o.id, runId)).approvals[0];
    await expect(engine.decideApproval(o.id, o.id, "owner", a.id, "approve", { version: a.version, tools })).rejects.toMatchObject({ status: 409, code: "APPROVAL_CHANGED" });
    expect(calls.acted).toEqual([]);
  });

  test("reject skips the step and its dependants; edit supersedes and approves the new version", async () => {
    const o = await owner();
    const calls: Calls = { runs: 0, acted: [] };
    const tools = (n: string) => (n === "publish_approved_post" ? publishTool(calls) : fakeTool(n, {}));
    const { runId } = await start(o.id, plan([{ key: "p", tool: "publish_approved_post" }, { key: "s", tool: "get_post_status", dependsOn: ["p"] }]));
    await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools });
    const a = (await engine.runView(o.id, runId)).approvals[0];
    const r = await engine.decideApproval(o.id, o.id, "owner", a.id, "reject", { version: a.version, tools });
    expect(r.approval.status).toBe("rejected");
    expect(r.run?.steps.map((s) => s.status)).toEqual(["skipped", "skipped"]);
    // Turned down with nothing else done: the run is cancelled, never "completed".
    expect(r.run?.status).toBe("cancelled");
    expect(calls.acted).toEqual([]);

    const second = await start(o.id, plan([{ key: "p", tool: "publish_approved_post" }]));
    await engine.advanceRun(o.id, second.runId, { budgetMs: 3000, tools });
    const b = (await engine.runView(o.id, second.runId)).approvals[0];
    const e = await engine.decideApproval(o.id, o.id, "owner", b.id, "edit", { version: b.version, changes: { caption: "edited" }, tools });
    expect(e.approval.version).toBe(2);
    expect(e.approval.status).toBe("executed");
    expect((await db.agentApproval.findUnique({ where: { id: b.id } }))?.status).toBe("superseded");
    expect(calls.acted).toEqual([{ caption: "edited" }]);
  });

  test("outside operating hours an approved external step waits, and does not act", async () => {
    const o = await owner();
    const calls: Calls = { runs: 0, acted: [] };
    const tools = () => publishTool(calls);
    const { runId } = await start(o.id, plan([{ key: "p", tool: "publish_approved_post" }]));
    await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools });
    await db.agentSettings.upsert({ where: { ownerId: o.id }, create: { ownerId: o.id, hours: JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], start: hh(3), end: hh(4) }) }, update: { hours: JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], start: hh(3), end: hh(4) }) } });
    const a = (await engine.runView(o.id, runId)).approvals[0];
    const r = await engine.decideApproval(o.id, o.id, "owner", a.id, "approve", { version: a.version, tools });
    expect(calls.acted).toEqual([]);
    expect(r.run?.steps[0].status).toBe("waiting");
  });
});

describe("emergency stop and access", () => {
  test("stop pauses runs, cancels waiting steps, nothing runs after; reactivate keeps runs paused", async () => {
    const o = await owner();
    let count = 0;
    const tools = (n: string) => fakeTool(n, { act: async () => (count++, { outcome: "waiting", message: "Watching.", retryAfterMs: 1000 }) });
    const { runId } = await start(o.id, plan([{ key: "a", tool: "monitor_comments" }, { key: "b", tool: "generate_hook" }]));
    await engine.advanceRun(o.id, runId, { budgetMs: 300, tools });
    const before = count;
    const res = await engine.emergencyStop(o.id, o.id, { reason: "test", tools });
    expect(res.runsPaused).toBe(1);
    expect(res.stepsCancelled).toBeGreaterThanOrEqual(1);
    expect(await db.agentEvent.count({ where: { ownerId: o.id, type: "agent_stopped" } })).toBe(1);
    await db.agentRun.update({ where: { id: runId }, data: { status: "queued" } });
    const after = await engine.advanceRun(o.id, runId, { budgetMs: 2000, tools });
    expect(after.ran).toBe(0);
    expect(count).toBe(before);
    await expect(access.assertAgentAccess(o.id, "owner")).rejects.toMatchObject({ status: 423, code: "AGENT_STOPPED" });
    await expect(start(o.id, plan([{ key: "a", tool: "generate_hook" }]))).rejects.toMatchObject({ status: 423 });
    const s = await engine.reactivate(o.id, o.id);
    expect(s.stoppedAt).toBeNull();
  });

  test("gates: not on plan, runs used up, suspended, admin switch off", async () => {
    const none = await owner({ perk: false });
    await expect(access.assertAgentAccess(none.id, "owner")).rejects.toMatchObject({ status: 402, code: "AGENT_NOT_ON_PLAN", extra: { upgrade: "/billing" } });
    expect((await access.agentAccess(none.id, "owner")).code).toBe("not_on_plan");

    const one = await owner({ runs: 1 });
    await start(one.id, plan([{ key: "a", tool: "generate_hook" }]));
    await expect(start(one.id, plan([{ key: "a", tool: "generate_hook" }]))).rejects.toMatchObject({ status: 402, code: "AGENT_RUNS_USED_UP" });
    expect((await access.agentAccess(one.id, "owner")).code).toBe("runs_used_up");

    const sus = await owner();
    await db.user.update({ where: { id: sus.id }, data: { suspendedAt: new Date() } });
    await expect(access.assertAgentAccess(sus.id, "owner")).rejects.toMatchObject({ status: 403, code: "ACCOUNT_SUSPENDED" });
    expect((await access.agentGate(sus.id)).ok).toBe(false);

    const off = await owner();
    await config.saveAgentConfig({ enabled: false });
    try {
      await expect(access.assertAgentAccess(off.id, "owner")).rejects.toMatchObject({ status: 503, code: "AGENT_OFF" });
      expect(await engine.sweepAgents(new Date())).toMatchObject({ off: true });
    } finally {
      await config.saveAgentConfig({ enabled: true });
    }
  });

  test("sweepAgents advances a due run", async () => {
    const o = await owner();
    let count = 0;
    const tools = (n: string) => fakeTool(n, { act: async () => (count++, { outcome: "ok", message: "ok" }) });
    const { runId } = await start(o.id, plan([{ key: "a", tool: "generate_hook" }]));
    await db.agentRun.updateMany({ where: { nextAt: { not: null }, id: { not: runId } }, data: { nextAt: null } });
    const r = await engine.sweepAgents(new Date(Date.now() + 1000), { tools });
    expect(r.runs).toBeGreaterThanOrEqual(1);
    expect(count).toBe(1);
    expect((await engine.runView(o.id, runId)).status).toBe("completed");
  });
});

describe("chat turn", () => {
  test("sendMessage stores both messages and replies only with what the steps say", async () => {
    const o = await owner();
    const user = { id: o.id, role: "owner", scope: null, actor: null } as unknown as import("../lib/auth").SessionUser;
    nextPlan = plan([{ key: "a", tool: "generate_hook" }]);
    const r = await engine.sendMessage(user, null, { text: "Write a hook", clientKey: `k-${tag()}` }, { tools: (n) => fakeTool(n, {}) });
    expect(r.message.role).toBe("user");
    expect(r.reply?.text).toContain("Done: Step a.");
    expect(r.run?.status).toBe("completed");
    const conv = await engine.conversationView(o.id, r.run!.conversationId!);
    expect(conv.messages.map((m) => m.role)).toEqual(["user", "agent"]);
  });
});

describe("step links", () => {
  test("the post a step made and the plans page become links; other sites never do", () => {
    expect(engine.linksOf({ postId: "p1", link: "/create?post=p1" })).toEqual([{ label: "Open post", href: "/create?post=p1" }]);
    expect(engine.linksOf({ feature: "posts", upgrade: "/billing" })).toEqual([{ label: "See plans", href: "/billing" }]);
    expect(engine.linksOf({ links: [{ label: "Inbox", href: "/agent" }], link: "https://example.com/x", upgrade: "//example.com" })).toEqual([{ label: "Inbox", href: "/agent" }]);
    expect(engine.linksOf({ link: "/\\example.com", upgrade: "billing" })).toEqual([]);
    expect(engine.linksOf(null)).toEqual([]);
    expect(engine.linksOf(["/billing"])).toEqual([]);
    expect(engine.linksOf({ link: 7, upgrade: {} })).toEqual([]);
  });
});

describe("pure rules and wiring", () => {
  test("pickStep skips leased and future steps; approvalNeeded follows settings", () => {
    const now = new Date();
    const later = new Date(now.getTime() + 60_000);
    const steps = [
      { id: "1", idx: 0, status: "ready" as const, outcome: null, nextAt: later, leaseUntil: null },
      { id: "2", idx: 1, status: "ready" as const, outcome: null, nextAt: null, leaseUntil: later },
      { id: "3", idx: 2, status: "waiting" as const, outcome: "needs_client", nextAt: null, leaseUntil: null },
      { id: "4", idx: 3, status: "ready" as const, outcome: null, nextAt: null, leaseUntil: null },
    ];
    expect(core.pickStep(steps, now)?.id).toBe("4");
    const s = { permissions: { drafts: true } as never, replyMode: "suggest" as const };
    expect(core.approvalNeeded({ approval: "always", sideEffect: "external" }, s)).toBe(true);
    expect(core.approvalNeeded({ approval: "settings", sideEffect: "internal" }, s)).toBe(false);
    expect(core.approvalNeeded({ approval: "settings", sideEffect: "external" }, s)).toBe(true);
  });

  test("editors cannot decide, change settings, reactivate, send or write knowledge; everyone can stop", () => {
    const b = roles.memberBlock;
    for (const p of ["/api/agent/approvals/x1/approve", "/api/agent/approvals/x1/reject", "/api/agent/approvals/x1/edit", "/api/agent/approvals/x1/request-changes", "/api/agent/settings", "/api/agent/reactivate", "/api/agent/inbox/i1/send", "/api/agent/knowledge", "/api/agent/knowledge/k1"])
      expect(b("editor", "POST", p)).toBeTruthy();
    expect(b("editor", "GET", "/api/agent/settings")).toBeNull();
    expect(b("editor", "POST", "/api/agent/emergency-stop")).toBeNull();
    expect(b("editor", "POST", "/api/agent/runs/r1/advance")).toBeNull();
    expect(b("manager", "POST", "/api/agent/approvals/x1/approve")).toBeNull();
  });

  test("agent notification events are registered with a 10-minute category", () => {
    for (const k of ["agent_approval", "agent_done", "agent_failed", "agent_escalation", "agent_stopped", "agent_needs_info"]) {
      expect(notifyCore.EVENTS as readonly string[]).toContain(k);
      expect(notifyCore.EVENT_INFO[k as keyof typeof notifyCore.EVENT_INFO]).toBeTruthy();
      expect(notifyCore.KIND_EVENT[k]).toBe(k as never);
    }
    expect(notifyCore.CATEGORIES.some((c) => c.id === "agent")).toBe(true);
    expect(notifyCore.COOLDOWN_MIN.agent).toBe(10);
  });

  test("cron sweep calls the agent sweep once, skipped when shed, never fatal", () => {
    const src = readFileSync("app/api/cron/sweep/route.ts", "utf8");
    expect(src).toMatch(/const agents = shed \? null : await import\("@\/lib\/agent\/engine"\)\.then\(\(m\) => m\.sweepAgents\(now\)\)\.catch\(/);
    expect(src.match(/sweepAgents/g)?.length).toBe(1);
    expect(src).toMatch(/webhooks, threadParts, vaultImports, agents, repeats[ ,]/); // R1446 added threadParts, R1447 repeats (R1604: queue follows)
  });

  test("retention prunes old agent rows and keeps open ones", async () => {
    const o = await owner();
    const old = new Date(Date.now() - 200 * DAY);
    await db.agentEvent.create({ data: { ownerId: o.id, type: "x", summary: "old", createdAt: old } });
    await db.agentEvent.create({ data: { ownerId: o.id, type: "x", summary: "new" } });
    const r = await prune.pruneAgent(new Date());
    expect(r.events).toBeGreaterThanOrEqual(1);
    expect(await db.agentEvent.count({ where: { ownerId: o.id, type: "x" } })).toBe(1);
  });
});
