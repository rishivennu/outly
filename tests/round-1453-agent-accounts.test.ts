/**
 * R1453: the accounts picked in the composer now reach every step of a task, not only the plan, and the analytics
 * tools follow the agent settings and the pick. Before, a task listed all of the creator's accounts while the
 * composer had one picked, and "which post did best" read an account the agent settings left out.
 * Also pins the server setting that stops Next loading every route's code at start (the memory fix).
 * Practice accounts and a fake model: nothing reaches a platform.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plainWords, type PlanAccount } from "../lib/agent/planner-core";
import { ACCOUNT_OFF, ACCOUNT_OFF_PICK, accountOffWords, agentMayUse, NO_ACCOUNT, narrowToPick } from "../lib/agent/policy-core";
import { DEFAULT_PERMISSIONS, type AgentPermissions, type AgentSettingsView, type AgentTool, type ToolCtx } from "../lib/agent/types";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

/** What the fake agent model answers, set per test; null = the model is off. */
const model: { classify: unknown; draft: unknown; plan: unknown; plans: number } = { classify: null, draft: null, plan: null, plans: 0 };
mock.module("../lib/agent/ai", () => ({
  agentModel: async (_o: string, system: string) => {
    if (system.startsWith("You are the planner")) {
      model.plans++;
      return model.plan;
    }
    return system.startsWith("You sort messages") ? model.classify : model.draft;
  },
}));

/** Every Pip read the analytics tools make, with the account scope it was given. The real read still runs. */
const pipCalls: { tool: string; scope: string[] | null }[] = [];
const pip = await import("../lib/pip/tools");
const realRunTool = pip.runTool;
mock.module("../lib/pip/tools", () => ({
  ...pip,
  runTool: async (...args: Parameters<typeof realRunTool>) => {
    pipCalls.push({ tool: String(args[0]), scope: args[1].scope ? [...args[1].scope] : null });
    return realRunTool(...args);
  },
}));

const ROOT = join(import.meta.dir, "..");
const perms = (over: Partial<AgentPermissions> = {}): AgentPermissions => ({ ...DEFAULT_PERMISSIONS, ...over });
const IG = (id: string) => ({ id, platform: "instagram" });

/* ------------------------------------------------------------------ the rule (pure) */

describe("R1453 the accounts picked for a task narrow the agent settings", () => {
  test("no pick leaves the settings exactly as they are", () => {
    const p = perms({ accounts: ["a"] });
    expect(narrowToPick(p, [])).toBe(p);
    expect(narrowToPick(p, null)).toBe(p);
    expect(narrowToPick(p, undefined)).toBe(p);
    expect(narrowToPick(p, ["", ""])).toBe(p);
  });

  test("with every account allowed, the pick is the list", () => {
    expect(narrowToPick(perms(), ["b", "a", "b"]).accounts).toEqual(["b", "a"]);
    const n = narrowToPick(perms(), ["a"]);
    expect([agentMayUse(null, n, IG("a")), agentMayUse(null, n, IG("b"))]).toEqual([true, false]);
  });

  test("a pick never adds an account the settings leave out", () => {
    expect(narrowToPick(perms({ accounts: ["a", "b"] }), ["b", "c"]).accounts).toEqual(["b"]);
    const none = narrowToPick(perms({ accounts: ["a"] }), ["c"]);
    expect(none.accounts).toEqual([NO_ACCOUNT]);
    for (const id of ["a", "c", "anything"]) expect(agentMayUse(null, none, IG(id))).toBe(false);
    // Exhaustive over small sets: the result is always inside both lists.
    const pool = ["a", "b", "c"];
    const subsets = [[], ["a"], ["b"], ["a", "b"], ["a", "b", "c"]];
    for (const settings of subsets)
      for (const pick of subsets) {
        const n = narrowToPick(perms({ accounts: settings }), pick);
        for (const id of pool) {
          const before = agentMayUse(null, perms({ accounts: settings }), IG(id));
          const after = agentMayUse(null, n, IG(id));
          if (after) expect(before && (!pick.length || pick.includes(id))).toBe(true);
          if (before && pick.includes(id)) expect(after).toBe(true);
        }
      }
  });

  test("the platforms rule and every other permission stay", () => {
    const p = perms({ platforms: ["instagram"], commentReplies: false, dmReplies: true });
    const n = narrowToPick(p, ["yt"]);
    expect(n).toEqual({ ...p, accounts: ["yt"] });
    expect(agentMayUse(null, n, { id: "yt", platform: "youtube" })).toBe(false);
  });

  test("the member's scope still comes first", () => {
    const n = narrowToPick(perms(), ["a", "b"]);
    expect(agentMayUse(["b"], n, IG("a"))).toBe(false);
    expect(agentMayUse(["b"], n, IG("b"))).toBe(true);
  });
});

describe("a question never shows account ids (R1451's rule, pinned on the shape of question that was seen)", () => {
  test("two Instagram ids become their handles", () => {
    const accounts: PlanAccount[] = [
      { id: "cm1aaaaaaaaaaaaaaaaaaaaa1", platform: "instagram", practice: false, handle: "@maya_main", caps: {} },
      { id: "cm2bbbbbbbbbbbbbbbbbbbbb2", platform: "instagram", practice: false, handle: "@maya_side", caps: {} },
    ];
    const asked = "Which Instagram account should I check for comments? (You have two connected: cm1aaaaaaaaaaaaaaaaaaaaa1 and cm2bbbbbbbbbbbbbbbbbbbbb2)";
    expect(plainWords(asked, accounts)).toBe("Which Instagram account should I check for comments? (You have two connected: Instagram @maya_main and Instagram @maya_side)");
  });
});

describe("R1453 a refusal names the pick only when there is one", () => {
  test("the two sentences", () => {
    expect([accountOffWords(), accountOffWords(false), accountOffWords(true)]).toEqual([ACCOUNT_OFF, ACCOUNT_OFF, ACCOUNT_OFF_PICK]);
    expect(ACCOUNT_OFF_PICK).toContain("accounts you picked");
    expect(ACCOUNT_OFF_PICK).not.toContain("don't include this account");
    expect(ACCOUNT_OFF).not.toContain("picked");
  });
});

describe("R1453 the server loads a route's code on its first request", () => {
  test("next.config.mjs turns Next's preloading of every route off", async () => {
    const cfg = (await import("../next.config.mjs")).default as { experimental?: Record<string, unknown> };
    expect(cfg.experimental?.preloadEntriesOnStart).toBe(false);
  });

  test("the installed Next still reads that setting when the server starts", () => {
    const server = readFileSync(join(ROOT, "node_modules/next/dist/server/next-server.js"), "utf8");
    expect(server).toContain("this.nextConfig.experimental.preloadEntriesOnStart");
    expect(readFileSync(join(ROOT, "node_modules/next/dist/server/config-schema.js"), "utf8")).toContain("preloadEntriesOnStart");
  });
});

describe("R1453 recommendations by platform", () => {
  test("general advice always stays; a platform outside the task is left out", async () => {
    const { recFits } = await import("../lib/agent/tools/analytics");
    expect(recFits({ platforms: null }, "youtube")).toBe(true);
    expect(recFits({ platforms: ["instagram"] }, null)).toBe(true);
    expect(recFits({ platforms: ["instagram"] }, "instagram")).toBe(true);
    expect(recFits({ platforms: ["instagram"] }, "youtube")).toBe(false);
    expect(recFits({ platforms: [] }, "instagram")).toBe(false);
  });
});

/* ------------------------------------------------------------------ against the test database */

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let registry: typeof import("../lib/agent/registry");
let engine: typeof import("../lib/agent/engine");
let analytics: typeof import("../lib/agent/tools/analytics");
let DEFAULT_SETTINGS: AgentSettingsView;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  registry = await import("../lib/agent/registry");
  engine = await import("../lib/agent/engine");
  analytics = await import("../lib/agent/tools/analytics");
  ({ DEFAULT_SETTINGS } = await import("../lib/agent/settings-core"));
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3600_000;
let n = 0;

const account = (userId: string, platform: string, username: string, stamp: string, status = "connected") =>
  db.socialAccount.create({ data: { userId, platform, platformUserId: `mock-${platform}-${username}-${stamp}`, username, accessToken: encrypt("tok"), status } });

/** A creator on a plan with the agent, with two Instagram practice accounts and one YouTube practice account. */
async function creator(perks = '["agent"]') {
  n++;
  const stamp = `${n}-${Date.now()}`;
  const user = await db.user.create({ data: { name: "Agent A", email: `agent-r1453-${stamp}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const p = await db.plan.create({ data: { slug: `r1453-${stamp}`, name: "Agent A", priceMinor: 100, state: "hidden", perks, agentRuns: 20, agentReplies: 0, replyLimit: 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * 24 * HOUR), autoRenew: false } });
  const main = await account(user.id, "instagram", "@maya_main", stamp);
  const side = await account(user.id, "instagram", "@maya_side", stamp);
  const yt = await account(user.id, "youtube", "@maya_tube", stamp);
  return { user, main, side, yt, stamp };
}

/** A post published through Outlly on the given practice accounts. */
async function publish(c: { user: { id: string }; stamp: string }, accts: { id: string; platform: string }[], tag: string, at: Date) {
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: "a.mp4", storageKey: `agent-r1453/${c.stamp}-${tag}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const post = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status: "published", title: `Post ${tag}` } });
  for (const a of accts)
    await db.postTarget.create({ data: { postId: post.id, platform: a.platform, socialAccountId: a.id, platformStatus: "published", platformPostId: `media-${c.stamp}-${tag}-${a.id}`, practice: true, publishedAt: at } });
  return post;
}

const saveSettings = (ownerId: string, p: Partial<AgentPermissions>) => db.agentSettings.create({ data: { ownerId, permissions: JSON.stringify(perms(p)) } });

function ctxFor(ownerId: string, p: Partial<AgentPermissions> = {}, scope: string[] | null = null, picked?: boolean) {
  return {
    picked,
    ownerId,
    actorId: ownerId,
    scope,
    tz: "UTC",
    now: new Date(),
    runId: "r1453",
    stepId: "",
    idemKey: "k",
    settings: { ...DEFAULT_SETTINGS, permissions: perms(p) },
    deps: {},
    log: async () => {},
  };
}
const tool = (name: string) => {
  const found = registry.getTool(name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
};

/** One task through the real engine, the plan from the fake model (or from keywords when it has none). */
async function task(c: { user: { id: string }; stamp: string }, instruction: string, accountIds: string[], plan: unknown, key: string) {
  model.plan = plan;
  const { runId } = await engine.createRun({ ownerId: c.user.id, actorId: c.user.id, scope: null, role: "owner", clientKey: `r1453-${key}-${c.stamp}`, instruction, mediaIds: [], accountIds });
  await engine.advanceRun(c.user.id, runId, { budgetMs: 30_000 });
  return engine.runView(c.user.id, runId);
}
const LIST_PLAN = { steps: [{ key: "list", tool: "list_connected_accounts", title: "Check connected accounts", input: {}, dependsOn: [] }], questions: [] };
const COMPARE_PLAN = { steps: [{ key: "compare", tool: "compare_content_performance", title: "Compare platforms", input: { period: "last 30 days" }, dependsOn: [] }], questions: [] };

describe("R1453 a task's steps stay inside the accounts picked for it", () => {
  test("listing accounts shows the picked one only; with no pick, every account the settings allow", async () => {
    const c = await creator();
    const picked = await task(c, "Which of my accounts can you use?", [c.main.id], LIST_PLAN, "pick");
    expect(picked.steps.map((s) => [s.tool, s.status, s.outcome])).toEqual([["list_connected_accounts", "done", "ok"]]);
    expect(picked.steps[0].message).toContain("@maya_main");
    expect(picked.steps[0].message).not.toContain("@maya_side");
    expect(picked.steps[0].message).not.toContain("@maya_tube");
    const all = await task(c, "Which of my accounts can you use?", [], LIST_PLAN, "all");
    for (const h of ["@maya_main", "@maya_side", "@maya_tube"]) expect(all.steps[0].message).toContain(h);
  }, 60_000);

  test("a pick outside the agent settings reaches nothing, and never widens them", async () => {
    const c = await creator();
    await saveSettings(c.user.id, { accounts: [c.side.id] });
    const v = await task(c, "Which of my accounts can you use?", [c.main.id], LIST_PLAN, "outside");
    expect(v.steps.map((s) => [s.tool, s.outcome])).toEqual([["list_connected_accounts", "permission_required"]]);
    expect(JSON.stringify(v)).not.toContain("@maya_main");
    expect(JSON.stringify(v)).not.toContain("@maya_side");
    // The saved settings are untouched: the narrowing lives in the task's steps only.
    const row = await db.agentSettings.findUniqueOrThrow({ where: { ownerId: c.user.id } });
    expect(JSON.parse(row.permissions).accounts).toEqual([c.side.id]);
  }, 60_000);

  test("'my last post' is the newest post on the picked account", async () => {
    const c = await creator();
    const older = await publish(c, [c.main], "older", new Date(Date.now() - 2 * HOUR));
    const newer = await publish(c, [c.side], "newer", new Date(Date.now() - HOUR));
    model.classify = { category: "thanks", risk: "low", language: "en" };
    model.draft = { text: "Thank you so much!" };
    const picked = await task(c, "Draft replies to new comments on my last post", [c.main.id], null, "reply-pick");
    expect(picked.steps.map((s) => s.tool)).toEqual(["reply_to_comments"]);
    expect((picked.steps[0].output as { postId?: string } | null)?.postId).toBe(older.id);
    const rows = await db.agentInboxItem.findMany({ where: { ownerId: c.user.id } });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.accountId === c.main.id)).toBe(true);
    const free = await task(c, "Draft replies to new comments on my last post", [], null, "reply-free");
    expect((free.steps[0].output as { postId?: string } | null)?.postId).toBe(newer.id);
    model.classify = null;
    model.draft = null;
  }, 60_000);

  test("numbers asked for in a task are read for the picked account only", async () => {
    const c = await creator();
    pipCalls.length = 0;
    const v = await task(c, "How did my posts do this month?", [c.main.id], COMPARE_PLAN, "numbers");
    expect(v.steps.map((s) => s.tool)).toEqual(["compare_content_performance"]);
    expect(pipCalls.map((x) => x.scope)).toEqual([[c.main.id]]);
  }, 60_000);

  test("an approval asked for inside a picked task runs with the same pick once approved", async () => {
    const c = await creator();
    const seen: { stage: string; accounts: string[]; picked: boolean | undefined }[] = [];
    const note = (stage: string, ctx: ToolCtx) => seen.push({ stage, accounts: [...ctx.settings.permissions.accounts], picked: ctx.picked });
    const ask = { kind: "publish", platform: "instagram", accountId: null, summary: "Post to Instagram", payload: { caption: "hello" }, risk: "medium", reason: "Publishing" };
    // The real tool's name with a body that asks first: the plan is the one the other tests use, the engine is real.
    const fake = {
      ...tool("list_connected_accounts"),
      sideEffect: "external",
      approval: "always",
      risk: "high",
      run: async (ctx: ToolCtx) => {
        note(ctx.approved ? "act" : "ask", ctx);
        return ctx.approved ? { outcome: "ok", message: "Posted." } : { outcome: "needs_approval", message: "Approve to post.", approval: ask };
      },
      current: async (ctx: ToolCtx, _i: unknown, a: { kind: string; accountId: string | null; platform: string | null; payload: unknown }) => {
        note("check", ctx);
        return { kind: a.kind, accountId: a.accountId, platform: a.platform, payload: a.payload };
      },
    } as unknown as AgentTool;
    const tools = (name: string) => (name === "list_connected_accounts" ? fake : null);
    model.plan = LIST_PLAN;
    const { runId } = await engine.createRun({ ownerId: c.user.id, actorId: c.user.id, scope: null, role: "owner", clientKey: `r1453-approve-${c.stamp}`, instruction: "Which of my accounts can you use?", mediaIds: [], accountIds: [c.main.id] });
    expect((await engine.advanceRun(c.user.id, runId, { budgetMs: 30_000, tools })).status).toBe("awaiting_approval");
    const a = (await engine.runView(c.user.id, runId)).approvals[0];
    const r = await engine.decideApproval(c.user.id, c.user.id, "owner", a.id, "approve", { version: a.version, tools });
    expect([r.approval.status, r.run?.status]).toEqual(["executed", "completed"]);
    expect(seen.map((s) => s.stage).filter((s) => s !== "check")).toEqual(["ask", "act"]);
    expect(seen.map((s) => [s.accounts, s.picked])).toEqual(seen.map(() => [[c.main.id], true]));
  }, 60_000);

  test("a refused step names the pick when the task has one, and the settings when it has none", async () => {
    // A pick with nothing published on it.
    const a = await creator();
    await publish(a, [a.side], "side-only", new Date(Date.now() - HOUR));
    const picked = await task(a, "Draft replies to new comments on my last post", [a.main.id], null, "words-pick");
    expect(picked.steps.map((s) => [s.tool, s.outcome])).toEqual([["reply_to_comments", "permission_required"]]);
    expect(picked.steps[0].message).toContain("Pick the account they are on");
    // The same gap caused by the settings alone, then a pick the settings leave out.
    const b = await creator();
    await saveSettings(b.user.id, { accounts: [b.main.id] });
    await publish(b, [b.side], "side-only", new Date(Date.now() - HOUR));
    const settingsOnly = await task(b, "Draft replies to new comments on my last post", [], null, "words-settings");
    expect(settingsOnly.steps.map((s) => [s.tool, s.outcome])).toEqual([["reply_to_comments", "permission_required"]]);
    expect(settingsOnly.steps[0].message).toContain("your agent settings leave out");
    expect(settingsOnly.steps[0].message).not.toContain("Pick");
    const numbers = await task(b, "How did my posts do this month?", [b.side.id], COMPARE_PLAN, "words-numbers");
    expect(numbers.steps.map((s) => [s.tool, s.outcome, s.message])).toEqual([["compare_content_performance", "permission_required", analytics.NO_READ_ACCOUNTS_PICK]]);
  }, 60_000);

  test("the one-message tools and a named post say the same", async () => {
    const c = await creator();
    const post = await publish(c, [c.main], "one", new Date(Date.now() - HOUR));
    model.classify = { category: "thanks", risk: "low", language: "en" };
    model.draft = { text: "Thank you so much!" };
    await task(c, "Draft replies to new comments on my last post", [], null, "words-items");
    model.classify = null;
    model.draft = null;
    const [item] = await db.agentInboxItem.findMany({ where: { ownerId: c.user.id } });
    expect(item.accountId).toBe(c.main.id);
    const other = { accounts: [c.side.id] };
    const bySettings = await tool("classify_message").run(ctxFor(c.user.id, other), { inboxItemId: item.id });
    expect([bySettings.outcome, bySettings.message]).toEqual(["permission_required", ACCOUNT_OFF]);
    const byPick = await tool("classify_message").run(ctxFor(c.user.id, other, null, true), { inboxItemId: item.id });
    expect([byPick.outcome, byPick.message]).toEqual(["permission_required", ACCOUNT_OFF_PICK]);
    const [target] = await db.postTarget.findMany({ where: { postId: post.id } });
    const named = await tool("retrieve_comments").run(ctxFor(c.user.id, other, null, true), { targetIds: [target.id] });
    expect(named.message).toBe(ACCOUNT_OFF_PICK);
    const namedBySettings = await tool("retrieve_comments").run(ctxFor(c.user.id, other), { targetIds: [target.id] });
    expect(namedBySettings.message).toBe(ACCOUNT_OFF);
  }, 60_000);
});

describe("R1453 analytics follow the agent settings", () => {
  test("which accounts a read covers", async () => {
    const c = await creator();
    const gone = await account(c.user.id, "instagram", "@maya_old", c.stamp, "disconnected");
    expect(await analytics.readScope(ctxFor(c.user.id))).toEqual({ ids: null, platforms: null, limited: false });
    expect(await analytics.readScope(ctxFor(c.user.id, {}, [c.main.id]))).toEqual({ ids: [c.main.id], platforms: null, limited: false });
    expect(await analytics.readScope(ctxFor(c.user.id, { accounts: [c.main.id] }))).toEqual({ ids: [c.main.id], platforms: ["instagram"], limited: true });
    const ig = await analytics.readScope(ctxFor(c.user.id, { platforms: ["instagram"] }));
    expect(new Set(ig.ids)).toEqual(new Set([c.main.id, c.side.id, gone.id]));
    expect(await analytics.readScope(ctxFor(c.user.id, { platforms: ["youtube"] }, [c.main.id, c.side.id]))).toEqual({ ids: [], platforms: [], limited: true });
    expect(await analytics.readScope(ctxFor(c.user.id, { accounts: [NO_ACCOUNT] }))).toEqual({ ids: [], platforms: [], limited: true });
    // A teammate's seat and a pick together: the pick inside the seat stays, a pick outside it reaches nothing.
    const seat = [c.main.id, c.side.id];
    expect(await analytics.readScope(ctxFor(c.user.id, narrowToPick(perms(), [c.main.id]), seat))).toEqual({ ids: [c.main.id], platforms: ["instagram"], limited: true });
    expect(await analytics.readScope(ctxFor(c.user.id, narrowToPick(perms(), [c.yt.id]), seat))).toEqual({ ids: [], platforms: [], limited: true });
  });

  test("compare and insights hand Pip only the allowed accounts; none allowed = no read", async () => {
    const c = await creator();
    pipCalls.length = 0;
    const compare = await tool("compare_content_performance").run(ctxFor(c.user.id, { accounts: [c.main.id] }), {});
    expect(compare.outcome).toBe("ok");
    const insights = await tool("retrieve_creator_insights").run(ctxFor(c.user.id, { accounts: [c.main.id] }), { focus: "top_posts" });
    expect(insights.outcome).toBe("ok");
    expect(pipCalls).toEqual([
      { tool: "compare_platforms", scope: [c.main.id] },
      { tool: "top_posts", scope: [c.main.id] },
    ]);
    expect(JSON.stringify([compare, insights])).not.toContain("accounts you work on");
    pipCalls.length = 0;
    const none = await tool("retrieve_creator_insights").run(ctxFor(c.user.id, { accounts: ["someone-else"] }), {});
    expect([none.outcome, none.message]).toEqual(["permission_required", analytics.NO_READ_ACCOUNTS]);
    const nonePicked = await tool("retrieve_creator_insights").run(ctxFor(c.user.id, { accounts: ["someone-else"] }, null, true), {});
    expect([nonePicked.outcome, nonePicked.message]).toEqual(["permission_required", analytics.NO_READ_ACCOUNTS_PICK]);
    expect(analytics.NO_READ_ACCOUNTS).not.toContain("picked");
    expect(pipCalls).toEqual([]);
    // A teammate whose seat has no accounts is not "the settings left none": Pip answers, as before.
    const emptySeat = await tool("compare_content_performance").run(ctxFor(c.user.id, {}, []), {});
    expect(emptySeat.outcome).toBe("ok");
    expect(pipCalls).toEqual([{ tool: "compare_platforms", scope: [] }]);
    pipCalls.length = 0;
    // No limits: the owner's reads are as before (every account).
    await tool("compare_content_performance").run(ctxFor(c.user.id), {});
    expect(pipCalls).toEqual([{ tool: "compare_platforms", scope: null }]);
  });

  test("a post's numbers leave out destinations on accounts the task may not use", async () => {
    const c = await creator();
    // One destination per platform per post: Instagram on the main account, YouTube on the other.
    const post = await publish(c, [c.main, c.yt], "both", new Date(Date.now() - HOUR));
    const both = await tool("retrieve_post_analytics").run(ctxFor(c.user.id), { postId: post.id });
    expect((both.output as { targets: unknown[] }).targets.length).toBe(2);
    const one = await tool("retrieve_post_analytics").run(ctxFor(c.user.id, { accounts: [c.main.id] }), { postId: post.id });
    expect((one.output as { targets: unknown[] }).targets.length).toBe(1);
    expect((one.output as { targets: { platform: string }[] }).targets.map((t) => t.platform)).toEqual(["instagram"]);
    const off = await tool("retrieve_post_analytics").run(ctxFor(c.user.id, { accounts: [c.side.id] }), { postId: post.id });
    expect(off.outcome).toBe("permission_required");
    expect(off.message).toContain("may not use for this task");
  });

  test("with only practice accounts connected, a narrowed read says so too", async () => {
    const c = await creator();
    for (const p of [{}, { accounts: [c.main.id] }, { platforms: ["instagram"] }])
      for (const [name, input] of [["compare_content_performance", {}], ["retrieve_creator_insights", { focus: "top_posts" }], ["retrieve_creator_insights", {}]] as const) {
        const r = await tool(name).run(ctxFor(c.user.id, p), input);
        expect([JSON.stringify(p), name, r.outcome, r.message]).toEqual([JSON.stringify(p), name, "ok", analytics.PRACTICE_ONLY]);
      }
  });

  test("recommendations: a platform outside the task is left out, and the empty answer says why", async () => {
    const c = await creator('["agent","personal-intelligence"]');
    const day = (ago: number) => new Date(Date.now() - ago * 24 * HOUR).toISOString().slice(0, 10);
    const rec = (title: string, platform: string | null) =>
      db.recommendation.create({ data: { ownerId: c.user.id, scopeKey: "", dedupeKey: `r1453-${title}`, title, platform, concept: "c", why: "w", evidence: "{}", postsAnalyzed: 5, periodFrom: day(30), periodTo: day(0), confidence: "medium", nextAction: "{}" } });
    const grow = tool("generate_growth_recommendation");
    const titles = (r: { output?: unknown }) => (r.output as { items: { title: string }[] }).items.map((i) => i.title).sort();
    const igOnly = { accounts: [c.main.id] };
    const empty = await grow.run(ctxFor(c.user.id, igOnly), {});
    expect([empty.outcome, empty.message]).toEqual(["ok", "There are no open recommendations yet. They appear once enough of your posts have numbers."]);
    await rec("Post more Shorts", "youtube");
    expect(titles(await grow.run(ctxFor(c.user.id), {}))).toEqual(["Post more Shorts"]);
    const off = await grow.run(ctxFor(c.user.id, igOnly), {});
    expect([titles(off), off.message]).toEqual([[], "Your open recommendations are for platforms the agent may not use."]);
    const offPicked = await grow.run(ctxFor(c.user.id, igOnly, null, true), {});
    expect(offPicked.message).toBe("Your open recommendations are for platforms the agent may not use for this task.");
    await rec("Post at 6 pm", null);
    await rec("Use carousels", "instagram");
    expect(titles(await grow.run(ctxFor(c.user.id, igOnly), {}))).toEqual(["Post at 6 pm", "Use carousels"]);
    expect(titles(await grow.run(ctxFor(c.user.id), {}))).toEqual(["Post at 6 pm", "Post more Shorts", "Use carousels"]);
  });
});

describe("R1453 the image limits no longer depend on which file loads first", () => {
  test("both files that use sharp set one thread and no cache", () => {
    for (const f of ["lib/support/attachments.ts", "lib/social/bluesky.ts"]) {
      const s = readFileSync(join(ROOT, f), "utf8");
      expect(`${f}: ${/\nsharp\.concurrency\(1\);\r?\nsharp\.cache\(false\);/.test(s)}`).toBe(`${f}: true`);
    }
  });
});
