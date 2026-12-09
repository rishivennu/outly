/**
 * R1410 verifier fix-back for the engine: an approved step that waits keeps its approval, drive() sees a stop
 * or disable set mid-drive, and every id-taking entry point refuses another owner's ids.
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

describe("fix-back F1: approval survives a waiting result", () => {
  test("approved step returns waiting, next pass still gets ctx.approved, finishes ok, executed once", async () => {
    const o = await owner();
    const seen: (string | null)[] = [];
    let passes = 0;
    const tool = fakeTool("publish_approved_post", {
      sideEffect: "external",
      approval: "always",
      risk: "high",
      act: async (ctx) => {
        if (!ctx.approved) return { outcome: "needs_approval", message: "Approve to post.", approval: { kind: "publish", platform: "instagram", accountId: null, summary: "Post to Instagram", payload: { caption: "hello" }, risk: "medium", reason: "Publishing" } };
        seen.push(ctx.approved.approvalId);
        passes++;
        return passes === 1 ? { outcome: "waiting", message: "Publishing.", retryAfterMs: 5_000 } : { outcome: "ok", message: "Posted." };
      },
      current: async (_ctx, _i, a) => ({ kind: a.kind, accountId: a.accountId, platform: a.platform, payload: a.payload }),
    });
    const tools = () => tool;
    const { runId } = await start(o.id, plan([{ key: "p", tool: "publish_approved_post" }]));
    await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools });
    const a = (await engine.runView(o.id, runId)).approvals[0];
    const r = await engine.decideApproval(o.id, o.id, "owner", a.id, "approve", { version: a.version, tools });
    expect(r.run?.steps[0].status).toBe("waiting");
    expect((await db.agentApproval.findUnique({ where: { id: a.id } }))?.status).toBe("approved");

    await db.agentApproval.updateMany({ where: { id: a.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await db.agentStep.updateMany({ where: { runId }, data: { nextAt: new Date(Date.now() - 1000) } });
    expect((await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools })).status).toBe("completed");
    expect(seen).toEqual([a.id, a.id]);
    expect((await db.agentApproval.findUnique({ where: { id: a.id } }))?.status).toBe("executed");
    expect(await db.agentApproval.count({ where: { ownerId: o.id } })).toBe(1);
    expect(await db.agentEvent.count({ where: { ownerId: o.id, type: "action" } })).toBe(1);
  });
});

describe("fix-back F2: drive re-reads the settings each loop", () => {
  for (const [label, data] of [
    ["a disable", { enabled: false }],
    ["a stop", { stoppedAt: new Date() }],
  ] as const) {
    test(`${label} set during step a holds step b in the same drive`, async () => {
      const o = await owner();
      const order: string[] = [];
      const tools = (n: string) =>
        fakeTool(n, {
          act: async () => {
            order.push(n);
            if (n === "list_connected_accounts") await db.agentSettings.upsert({ where: { ownerId: o.id }, create: { ownerId: o.id, ...data }, update: data });
            return { outcome: "ok", message: "ok" };
          },
        });
      const { runId } = await start(o.id, plan([{ key: "a", tool: "list_connected_accounts" }, { key: "b", tool: "check_platform_capabilities", dependsOn: ["a"] }]));
      const res = await engine.advanceRun(o.id, runId, { budgetMs: 5000, tools });
      expect(res.ran).toBe(1);
      expect(order).toEqual(["list_connected_accounts"]);
      const v = await engine.runView(o.id, runId);
      expect(v.steps[0].status).toBe("done");
      expect(["pending", "ready"]).toContain(v.steps[1].status);
      expect(await db.agentEvent.count({ where: { ownerId: o.id, type: "run_held" } })).toBe(1);
    });
  }
});

describe("fix-back: cross-owner ids", () => {
  test("every id-taking entry point refuses another owner's ids with 404 and changes nothing", async () => {
    const a = await owner();
    const b = await owner();
    const calls: Calls = { runs: 0, acted: [] };
    const tools = (n: string) => (n === "publish_approved_post" ? publishTool(calls) : fakeTool(n, {}));
    const userA = { id: a.id, role: "owner", scope: null, actor: null } as unknown as import("../lib/auth").SessionUser;
    const userB = { id: b.id, role: "owner", scope: null, actor: null } as unknown as import("../lib/auth").SessionUser;
    nextPlan = plan([{ key: "p", tool: "publish_approved_post" }]);
    const sent = await engine.sendMessage(userA, null, { text: "Post it", clientKey: `k-${tag()}` }, { tools });
    const runId = sent.run!.id;
    const convId = sent.run!.conversationId!;
    const before = await engine.runView(a.id, runId);
    const ap = before.approvals[0];
    const stepId = before.steps[0].id;
    expect(ap.status).toBe("pending");
    const snapshot = async () => ({
      run: await db.agentRun.findUnique({ where: { id: runId } }),
      steps: await db.agentStep.findMany({ where: { runId }, orderBy: { id: "asc" } }),
      approvals: await db.agentApproval.findMany({ where: { runId }, orderBy: { id: "asc" } }),
      messages: await db.agentMessage.count({ where: { conversationId: convId } }),
      events: await db.agentEvent.count({ where: { ownerId: a.id } }),
    });
    const was = await snapshot();
    const notFound = { status: 404 };
    await expect(engine.runView(b.id, runId)).rejects.toMatchObject(notFound);
    await expect(engine.advanceRun(b.id, runId, { budgetMs: 2000, tools })).rejects.toMatchObject(notFound);
    await expect(engine.pauseRun(b.id, runId, b.id)).rejects.toMatchObject(notFound);
    await expect(engine.resumeRun(b.id, runId, { actorId: b.id, role: "owner" })).rejects.toMatchObject(notFound);
    await expect(engine.cancelRun(b.id, runId, b.id)).rejects.toMatchObject(notFound);
    await expect(engine.answerRun(b.id, runId, "an answer", { actorId: b.id, role: "owner", tools })).rejects.toMatchObject(notFound);
    await expect(engine.retryStep(b.id, runId, stepId, { actorId: b.id, role: "owner" })).rejects.toMatchObject(notFound);
    await expect(engine.submitClientResult(b.id, runId, stepId, { ok: true }, { tools })).rejects.toMatchObject(notFound);
    for (const d of ["approve", "reject", "request_changes", "edit"] as const) {
      await expect(engine.decideApproval(b.id, b.id, "owner", ap.id, d, { version: ap.version, changes: { caption: "evil" }, tools })).rejects.toMatchObject(notFound);
    }
    await expect(engine.conversationView(b.id, convId)).rejects.toMatchObject(notFound);
    await expect(engine.sendMessage(userB, convId, { text: "hijack", clientKey: `k-${tag()}` }, { tools })).rejects.toMatchObject(notFound);
    expect(await snapshot()).toEqual(was);
    expect(calls.acted).toEqual([]);
    expect(await db.agentRun.count({ where: { ownerId: b.id } })).toBe(0);
    expect(await db.agentMessage.count({ where: { ownerId: b.id } })).toBe(0);
  });
});

describe("fix-back 3: a plan with steps and a question asks first", () => {
  const ask = (q: string): AgentPlan => ({ ...plan([{ key: "a", tool: "list_connected_accounts" }, { key: "b", tool: "check_platform_capabilities", dependsOn: ["a"] }]), questions: [q], source: "model" });

  test("steps + a question: awaiting_info, question stored, no steps, one needs-info notification, not completed", async () => {
    const o = await owner();
    let ran = 0;
    const tools = (n: string) => fakeTool(n, { act: async () => (ran++, { outcome: "ok", message: "ok" }) });
    const { runId } = await start(o.id, ask("Which video should I use?"));
    await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools });
    const run = await db.agentRun.findUnique({ where: { id: runId } });
    expect(run?.status).toBe("awaiting_info");
    expect(run?.question).toBe("Which video should I use?");
    expect(await db.agentStep.count({ where: { runId } })).toBe(0);
    expect(ran).toBe(0);
    expect(await db.notifyEvent.count({ where: { userId: o.id, kind: "agent_needs_info" } })).toBe(1);
    expect(await db.notifyEvent.count({ where: { userId: o.id, kind: "agent_done" } })).toBe(0);
  });

  test("answering re-plans; a second question lands in awaiting_info again; a clean plan then runs", async () => {
    const o = await owner();
    const order: string[] = [];
    const tools = (n: string) => fakeTool(n, { act: async () => (order.push(n), { outcome: "ok", message: "ok" }) });
    const { runId } = await start(o.id, ask("Which video should I use?"));
    await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools });

    nextPlan = ask("Which account should it go to?");
    let v = await engine.answerRun(o.id, runId, "The beach one", { actorId: o.id, role: "owner", tools });
    expect(v.status).toBe("awaiting_info");
    expect(v.question).toBe("Which account should it go to?");
    expect(await db.agentStep.count({ where: { runId } })).toBe(0);

    nextPlan = plan([{ key: "a", tool: "list_connected_accounts" }, { key: "b", tool: "check_platform_capabilities", dependsOn: ["a"] }]);
    v = await engine.answerRun(o.id, runId, "The brand account", { actorId: o.id, role: "owner", tools });
    expect(v.question).toBeNull();
    expect((await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools })).status).toBe("completed");
    expect(order).toEqual(["list_connected_accounts", "check_platform_capabilities"]);
    const run = await db.agentRun.findUnique({ where: { id: runId } });
    expect(run?.instruction).toContain("The beach one");
    expect(run?.instruction).toContain("The brand account");
  });

  test("steps and no questions (or only blank ones) behave as before", async () => {
    const o = await owner();
    const tools = (n: string) => fakeTool(n, {});
    const { runId } = await start(o.id, { ...plan([{ key: "a", tool: "list_connected_accounts" }]), questions: ["  "] });
    expect((await engine.advanceRun(o.id, runId, { budgetMs: 3000, tools })).status).toBe("completed");
    expect((await db.agentRun.findUnique({ where: { id: runId } }))?.question).toBeNull();
  });
});
