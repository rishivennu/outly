/**
 * R1568 Outlly Agent 2.0: the autonomy level, what the agent remembers, and tokens and cost on a task.
 * Each case goes through the engine (engine.sendMessage) against the test database. No model is called: the one
 * model read in this file is scripted, and it books its tokens in the cost ledger the way the real client does.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const planner = { calls: [] as string[] };
mock.module("../lib/agent/planner", () => ({
  planRun: async (p: { instruction?: string }) => {
    planner.calls.push(p?.instruction ?? "");
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["Which video do you mean?"], source: "keywords" };
  },
}));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let settings: typeof import("../lib/agent/settings");
let usage: typeof import("../lib/agent/usage");
let encrypt: (s: string) => string;

// The scripted model. Each call books tokens in the cost ledger under feature "agent", as lib/ai/llm.ts does.
const model = { calls: [] as string[], script: [] as { has: string; out: unknown; tokens?: [number, number] }[] };
const book = (ownerId: string, unit: "token-in" | "token-out", units: number, inrMinor: number, o: { at?: Date; feature?: string } = {}) => {
  const at = o.at ?? new Date();
  return db.costEvent.create({ data: { at, day: at.toISOString().slice(0, 10), provider: "gemini", category: "ai", feature: o.feature ?? "agent", userId: ownerId, model: "test", units, unit, inrMinor, amountMinor: inrMinor } });
};
mock.module("../lib/agent/ai", () => ({
  agentModel: async (ownerId: string, _system: string, prompt: string) => {
    model.calls.push(prompt);
    const hit = model.script.find((s) => prompt.includes(s.has));
    if (hit?.tokens) {
      await book(ownerId, "token-in", hit.tokens[0], 0.5);
      await book(ownerId, "token-out", hit.tokens[1], 0.25);
    }
    return hit?.out ?? null;
  },
}));

const jobs: { name: string; data: unknown; opts?: { jobId?: string } }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string, data: unknown, opts?: { jobId?: string }) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  settings = await import("../lib/agent/settings");
  usage = await import("../lib/agent/usage");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CTA = "Try it free at outlly.com";
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;
const count = (s: string | null | undefined, needle: string) => (s ?? "").split(needle).length - 1;
const day = (days = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);

async function creator(agentRuns = 20) {
  const t = tag();
  const user = await db.user.create({ data: { name: `A${t}`, email: `r1568-auto-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1568-auto-${t}`, name: "Agent autonomy", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
async function post(c: Creator, at: Date | null, o: { status?: string; words?: string; only?: "instagram" | "youtube"; tags?: string } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1568-auto/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, scheduledAt: at, publishedAt: status === "published" ? at : null } });
  const words = o.words ?? `Caption of post ${n}.`;
  const platformStatus = status === "published" ? "published" : status === "failed" ? "failed" : "pending";
  const fail = status === "failed" ? { errorCode: "PLATFORM_ERROR", errorMessage: "The platform did not answer." } : {};
  if (o.only !== "youtube") await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: words, hashtags: o.tags ?? "#one #two", platformStatus, ...fail } });
  if (o.only !== "instagram") await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: words, hashtags: o.tags ?? "#one #two", platformStatus, ...fail } });
  return p;
}
const snapshot = (ownerId: string) =>
  db.post.findMany({ where: { userId: ownerId }, orderBy: { id: "asc" }, select: { id: true, status: true, scheduledAt: true, title: true, targets: { orderBy: { id: "asc" }, select: { id: true, platform: true, title: true, caption: true, description: true, hashtags: true, platformStatus: true } } } });
const ig = (postId: string) => db.postTarget.findFirstOrThrow({ where: { postId, platform: "instagram" } });
const send = (c: Creator, conversationId: string | null, text: string) => engine.sendMessage(c.session, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });
const taskRow = (id: string) => db.agentTask.findUniqueOrThrow({ where: { id } });
const opOf = (id: string) => db.agentOperation.findUniqueOrThrow({ where: { id } });
const monthlyTasks = (ownerId: string) => db.featureUse.count({ where: { userId: ownerId, feature: "agent_run" } });
const tomorrow = (h: number) => new Date(day(1).getTime() + h * HOUR);
const ADD = `Add "${CTA}" to the captions of all scheduled posts tomorrow.`;
const WENT_AHEAD = "Your agent settings let me make small reversible edits without asking, so I went ahead.";

describe("R1568 autonomy", () => {
  test("the default asks before every change", async () => {
    const c = await creator();
    for (let i = 0; i < 3; i++) await post(c, tomorrow(9 + i));
    expect(await settings.getAgentSettings(c.user.id)).toMatchObject({ autonomy: "ask", autoMaxPosts: 10, preferences: { cta: null, hashtags: [], times: [], accounts: [] } });
    const before = await snapshot(c.user.id);
    const r = await send(c, null, ADD);
    expect(r.task!.status).toBe("awaiting_approval");
    expect(r.reply!.text).toContain("Nothing changes until you approve.");
    expect(r.task!.operation!.auto ?? false).toBe(false);
    expect(await snapshot(c.user.id)).toEqual(before);
    expect(await monthlyTasks(c.user.id)).toBe(0);
  }, 60_000);

  test("auto-run reversible edits: a small caption edit is applied in the same turn, recorded as run without asking, and can be undone", async () => {
    const c = await creator();
    const other = await creator();
    const mine = [await post(c, tomorrow(9)), await post(c, tomorrow(10)), await post(c, tomorrow(11))];
    const later = await post(c, new Date(day(3).getTime() + 9 * HOUR));
    await post(other, tomorrow(9));
    const saved = await settings.saveAgentSettings(c.user.id, c.user.id, { autonomy: "auto_reversible", autoMaxPosts: 3 });
    expect(saved).toMatchObject({ autonomy: "auto_reversible", autoMaxPosts: 3 });
    const before = await snapshot(c.user.id);
    const foreign = await snapshot(other.user.id);

    const r = await send(c, null, ADD);
    expect(r.run).toBeNull();
    expect(r.task!.status).toBe("completed");
    expect(r.reply!.text).toContain("I found 3 posts");
    expect(r.reply!.text).toContain(WENT_AHEAD);
    expect(r.reply!.text).toContain("3 posts updated");
    expect(r.reply!.text).toContain("You can undo this.");
    const row = await taskRow(r.task!.id);
    expect(JSON.parse(row.plan!)).toEqual(["bulk_append_caption_text", "auto_approve", "apply", "verify"]);
    // The preview is stored all the same: every post before and after is on the card.
    const op = await opOf(r.task!.operation!.id);
    expect(op).toMatchObject({ status: "completed", autoApproved: true, matched: 3, changed: 3, failed: 0 });
    expect(op.approvedAt).not.toBeNull();
    expect(r.task!.operation!.auto).toBe(true);
    for (const p of mine) expect(count((await ig(p.id)).caption, CTA)).toBe(1);
    expect(count((await ig(later.id)).caption, CTA)).toBe(0);
    expect(await snapshot(other.user.id)).toEqual(foreign);
    // It is one of the month's tasks like an approved change, and the audit trail says who decided.
    expect(await monthlyTasks(c.user.id)).toBe(1);
    const events = await db.agentEvent.findMany({ where: { ownerId: c.user.id, type: "operation.auto_approved" } });
    expect(events).toHaveLength(1);
    expect(events[0]!.actor).toBe("agent");
    expect(events[0]!.summary).toContain("Ran without asking");
    expect(events[0]!.summary).not.toContain(CTA);

    const undo = await send(c, r.task!.conversationId!, "undo");
    expect(undo.reply!.text).toContain("Undone on 3 posts.");
    expect(await snapshot(c.user.id)).toEqual(before);
  }, 60_000);

  test("more posts than the creator allowed, and every change that is not a small reversible edit, still wait for a yes", async () => {
    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { autonomy: "auto_reversible", autoMaxPosts: 2 });
    for (let i = 0; i < 3; i++) await post(c, tomorrow(9 + i));
    await post(c, new Date(day(-1).getTime() + 9 * HOUR), { status: "failed" });
    const before = await snapshot(c.user.id);
    const jobs0 = jobs.length;

    const big = await send(c, null, ADD);
    expect(big.task!.status).toBe("awaiting_approval");
    expect(big.reply!.text).not.toContain(WENT_AHEAD);
    expect(big.reply!.text).toContain("Nothing changes until you approve.");

    const off = await send(c, null, "Unschedule the first 2 scheduled posts");
    expect((await taskRow(off.task!.id)).intent).toBe("unschedule");
    expect(off.task!.status).toBe("awaiting_approval");

    const retry = await send(c, null, "Retry the failed posts");
    expect((await taskRow(retry.task!.id)).intent).toBe("retry_failed");
    expect(retry.task!.status).toBe("awaiting_approval");

    expect(await snapshot(c.user.id)).toEqual(before);
    expect(jobs.length).toBe(jobs0);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, autoApproved: true } })).toBe(0);
    expect(await monthlyTasks(c.user.id)).toBe(0);
  }, 60_000);

  test("a move inside the limit runs and queues each post once; with no monthly task left the same request waits for a yes", async () => {
    const c = await creator(1);
    await settings.saveAgentSettings(c.user.id, c.user.id, { autonomy: "auto_reversible", autoMaxPosts: 5 });
    const a = await post(c, tomorrow(9));
    const b = await post(c, tomorrow(10));
    const jobs0 = jobs.length;
    const r = await send(c, null, "Move tomorrow's posts to 8 PM");
    expect(r.task!.status).toBe("completed");
    expect(r.reply!.text).toContain(WENT_AHEAD);
    for (const p of [a, b]) expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).scheduledAt!.toISOString()).toBe(tomorrow(20).toISOString());
    expect(jobs.slice(jobs0).map((j) => j.opts?.jobId).sort()).toEqual([a, b].map((p) => `sched-${p.id}-${tomorrow(20).getTime()}`).sort());
    expect(await monthlyTasks(c.user.id)).toBe(1);

    // The plan's one task this month is used: the agent does not run on its own, it shows the preview and waits.
    const before = await snapshot(c.user.id);
    const again = await send(c, null, ADD);
    expect(again.task!.status).toBe("awaiting_approval");
    expect(again.reply!.text).not.toContain(WENT_AHEAD);
    expect(await snapshot(c.user.id)).toEqual(before);
    expect((await opOf(again.task!.operation!.id)).autoApproved).toBe(false);
    expect(await monthlyTasks(c.user.id)).toBe(1);
  }, 60_000);

  test("settings: the patch is validated, and a stored value that can't be read asks", async () => {
    const c = await creator();
    const core = await import("../lib/agent/settings-core");
    for (const bad of [{ autonomy: "always" }, { autoMaxPosts: 0 }, { autoMaxPosts: 51 }, { autoMaxPosts: 2.5 }]) expect(core.SettingsInput.partial().safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    await settings.saveAgentSettings(c.user.id, c.user.id, { autonomy: "auto_reversible" });
    await db.agentSettings.update({ where: { ownerId: c.user.id }, data: { autonomy: "whatever", autoMaxPosts: 9999 } });
    expect(await settings.getAgentSettings(c.user.id)).toMatchObject({ autonomy: "ask", autoMaxPosts: 50 });
    // Another field saved later does not switch the level on or off.
    await settings.saveAgentSettings(c.user.id, c.user.id, { autonomy: "auto_reversible", autoMaxPosts: 7 });
    expect(await settings.saveAgentSettings(c.user.id, c.user.id, { maxActionsDay: 30 })).toMatchObject({ autonomy: "auto_reversible", autoMaxPosts: 7, maxActionsDay: 30 });
  }, 60_000);
});

describe("R1568 memory", () => {
  test("remember, use, show, forget: only what the creator said to save", async () => {
    const c = await creator();
    const posts = [await post(c, tomorrow(9)), await post(c, tomorrow(10))];
    const before = await snapshot(c.user.id);
    const p0 = planner.calls.length;

    const saved = await send(c, null, `Remember this CTA: ${CTA}`);
    expect(saved.run).toBeNull();
    expect(saved.reply!.text).toBe('Saved. When you say "add my CTA", I will use exactly that text.');
    expect((await settings.getAgentSettings(c.user.id)).preferences).toEqual({ cta: CTA, hashtags: [], times: [], accounts: [] });
    // Saving a preference is not a task and costs nothing.
    expect(await db.agentTask.count({ where: { ownerId: c.user.id } })).toBe(0);
    expect(await monthlyTasks(c.user.id)).toBe(0);
    expect(planner.calls.length).toBe(p0);
    expect(model.calls.length).toBe(0);
    // The event log says a preference changed, never what it is.
    const ev = await db.agentEvent.findMany({ where: { ownerId: c.user.id, type: "settings_changed" } });
    expect(ev).toHaveLength(1);
    expect(JSON.stringify(ev)).not.toContain("outlly.com");

    const conv = (await db.agentMessage.findUniqueOrThrow({ where: { id: saved.message.id } })).conversationId;
    const use = await send(c, conv, "Add my CTA to the captions of all scheduled posts tomorrow");
    expect(use.task!.status).toBe("awaiting_approval");
    expect(JSON.parse((await taskRow(use.task!.id)).entities)).toMatchObject({ action: "append_caption", text: CTA });
    expect(await snapshot(c.user.id)).toEqual(before);
    const yes = await send(c, conv, "yes");
    expect(yes.task!.status).toBe("completed");
    for (const p of posts) expect((await ig(p.id)).caption).toEndWith(`\n\n${CTA}`);

    const show = await send(c, conv, "What do you remember?");
    expect(show.reply!.text).toContain(`CTA: ${CTA}`);
    const one = await send(c, conv, "what's my cta");
    expect(one.reply!.text).toBe(`CTA: ${CTA}`);

    const forget = await send(c, conv, "Forget my CTA");
    expect(forget.reply!.text).toBe("Forgotten. I no longer remember your CTA.");
    expect((await settings.getAgentSettings(c.user.id)).preferences.cta).toBeNull();
    const none = await send(c, null, "Add my CTA to the captions of all scheduled posts tomorrow");
    expect(none.task!.status).toBe("awaiting_clarification");
    expect(none.reply!.text).toBe("You haven't asked me to remember a CTA yet. What text should I add? Paste it exactly as it should appear.");
    const empty = await send(c, null, "What do you remember?");
    expect(empty.reply!.text).toContain("I haven't been asked to remember anything yet.");
  }, 90_000);

  test("nothing is learned from what the creator does; \"remember this CTA\" after a change saves that change's text", async () => {
    const c = await creator();
    await post(c, tomorrow(9));
    const r = await send(c, null, ADD);
    await send(c, r.task!.conversationId!, "yes");
    expect((await settings.getAgentSettings(c.user.id)).preferences).toEqual({ cta: null, hashtags: [], times: [], accounts: [] });
    expect(await db.agentSettings.count({ where: { ownerId: c.user.id } })).toBe(0);

    const saved = await send(c, r.task!.conversationId!, "Remember this CTA");
    expect(saved.reply!.text).toContain("Saved.");
    expect((await settings.getAgentSettings(c.user.id)).preferences.cta).toBe(CTA);
    // With nothing to point at, the agent asks for the words.
    const d = await creator();
    const bare = await send(d, null, "Remember this CTA");
    expect(bare.reply!.text).toBe("Tell me the CTA to remember, for example: remember this CTA: Link in bio.");
    expect(await db.agentSettings.count({ where: { ownerId: d.user.id } })).toBe(0);
  }, 60_000);

  test("hashtags, posting times and preferred accounts", async () => {
    const c = await creator();
    const other = await creator();
    const a = await post(c, tomorrow(9), { only: "instagram" });
    const tags = await send(c, null, "Remember my hashtags: #outlly creators #outlly");
    expect(tags.reply!.text).toBe('Saved 2 hashtags. When you say "add my hashtags", I will use them.');
    const times = await send(c, null, "Remember my posting times: 6:30 pm, 9 am and 8");
    expect(times.reply!.text).toBe('Saved: 9 AM, 6:30 PM. "Move them to my usual time" uses the first one. I left out "8": say AM or PM.');
    const accounts = await send(c, null, "Remember my accounts: @mayatube and @nobody");
    expect(accounts.reply!.text).toContain("Saved 1 preferred account.");
    expect(accounts.reply!.text).toContain("I couldn't find a connected account called @nobody.");
    expect((await settings.getAgentSettings(c.user.id)).preferences).toEqual({ cta: null, hashtags: ["#outlly", "#creators"], times: ["09:00", "18:30"], accounts: [c.yt.id] });

    const add = await send(c, null, "Add my hashtags to tomorrow's Instagram posts");
    expect(JSON.parse((await taskRow(add.task!.id)).entities)).toMatchObject({ action: "add_hashtags", tags: ["#outlly", "#creators"], platforms: ["instagram"] });
    expect(add.task!.status).toBe("awaiting_approval");
    const move = await send(c, null, "Move tomorrow's posts to my usual time");
    expect(JSON.parse((await taskRow(move.task!.id)).entities)).toMatchObject({ action: "reschedule", toTime: { h: 9, min: 0 } });
    expect((await db.post.findUniqueOrThrow({ where: { id: a.id } })).scheduledAt!.toISOString()).toBe(tomorrow(9).toISOString());

    // An account id that is not the owner's is dropped by the settings form too, never stored.
    const forged = await settings.saveAgentSettings(c.user.id, c.user.id, { preferences: { accounts: [other.ig.id, c.ig.id] } });
    expect(forged.preferences.accounts).toEqual([c.ig.id]);
    // The other keys were not sent, so they are kept.
    expect(forged.preferences).toMatchObject({ hashtags: ["#outlly", "#creators"], times: ["09:00", "18:30"] });
    const all = await send(c, null, "Forget everything you remember");
    expect(all.reply!.text).toBe("Forgotten. I no longer remember any of your preferences.");
    expect((await settings.getAgentSettings(c.user.id)).preferences).toEqual({ cta: null, hashtags: [], times: [], accounts: [] });
  }, 90_000);
});

describe("R1568 tokens and cost on a task", () => {
  test("ledgerCost: the owner's agent model calls inside the window, and nothing else", async () => {
    const c = await creator();
    const other = await creator();
    const t0 = new Date("2026-12-10T10:00:00.000Z");
    const at = (ms: number) => new Date(t0.getTime() + ms);
    await book(c.user.id, "token-in", 1000, 0.4, { at: at(1000) });
    await book(c.user.id, "token-out", 200, 0.6, { at: at(1500) });
    await book(c.user.id, "token-in", 50, 0.02, { at: at(3000) });
    await book(c.user.id, "token-in", 9999, 9, { at: at(-1) });
    await book(c.user.id, "token-in", 9999, 9, { at: at(60_000) });
    await book(c.user.id, "token-in", 7777, 7, { at: at(1200), feature: "writing" });
    await book(other.user.id, "token-in", 5555, 5, { at: at(1200) });
    const got = await usage.ledgerCost(c.user.id, t0, at(3000));
    expect(got.tokensIn).toBe(1050);
    expect(got.tokensOut).toBe(200);
    expect(got.inrMinor).toBeCloseTo(1.02, 6);
    expect(await usage.ledgerCost(c.user.id, at(3000), t0)).toEqual({ tokensIn: 0, tokensOut: 0, inrMinor: 0 });
    // The tail of a turn: just after it ended, a few seconds long, and never into the next turn.
    expect(usage.tailWindow(t0)).toEqual({ from: at(1), to: at(usage.METER_GRACE_MS) });
    expect(usage.tailWindow(t0, at(2000))).toEqual({ from: at(1), to: at(1999) });
  }, 60_000);

  test("meterTask adds each turn once, picks up a call booked just after the turn, and never counts a call twice", async () => {
    const c = await creator();
    const task = await db.agentTask.create({ data: { ownerId: c.user.id, actorId: c.user.id, objective: "x", intent: "append_caption", status: "awaiting_approval", entities: "{}", source: "model" } });
    const t0 = new Date("2026-12-11T10:00:00.000Z");
    const at = (ms: number) => new Date(t0.getTime() + ms);
    // Turn 1: [0, 2000]. One call inside, one booked 800 ms after it ended.
    await book(c.user.id, "token-in", 1000, 0.5, { at: at(500) });
    await book(c.user.id, "token-out", 100, 0.25, { at: at(600) });
    await usage.meterTask(c.user.id, task.id, t0, at(2000));
    let row = await taskRow(task.id);
    expect(row).toMatchObject({ tokensIn: 1000, tokensOut: 100, meterFrom: t0, meterTo: at(2000) });
    expect(row.costInrMinor).toBeCloseTo(0.75, 6);
    await book(c.user.id, "token-out", 40, 0.1, { at: at(2800) });
    // Read between turns: the stored numbers plus the tail.
    const mid = await usage.taskCost(row);
    expect(mid.tokensOut).toBe(140);
    expect(mid.inrMinor).toBeCloseTo(0.85, 6);
    // Turn 2: [4000, 5000]. The tail of turn 1 is added now, once; turn 2's own call too.
    await book(c.user.id, "token-in", 300, 0.15, { at: at(4500) });
    await usage.meterTask(c.user.id, task.id, at(4000), at(5000));
    row = await taskRow(task.id);
    expect(row).toMatchObject({ tokensIn: 1300, tokensOut: 140, meterTo: at(5000) });
    expect(row.costInrMinor).toBeCloseTo(1.0, 6);
    const end = await usage.taskCost(row);
    expect([end.tokensIn, end.tokensOut]).toEqual([1300, 140]);
    // Someone else's task id changes nothing.
    const other = await creator();
    await usage.meterTask(other.user.id, task.id, t0, at(9000));
    expect((await taskRow(task.id)).tokensIn).toBe(1300);
  }, 60_000);

  test("a turn the model read carries its tokens and cost; a turn the rules read carries none; the admin page sees both and the auto-run", async () => {
    const c = await creator();
    await post(c, tomorrow(9));
    const byRules = await send(c, null, ADD);
    expect(await taskRow(byRules.task!.id)).toMatchObject({ source: "rules", aiCalls: 0, tokensIn: 0, tokensOut: 0, costInrMinor: 0 });
    expect((await taskRow(byRules.task!.id)).meterTo).not.toBeNull();

    model.script.push({ has: "tack Try it free", out: { kind: "request", action: "append_caption", text: CTA, statuses: ["scheduled"], dateWords: "tomorrow" }, tokens: [1234, 56] });
    const byModel = await send(c, null, "For my posts going out tomorrow, could you tack Try it free at outlly.com onto the bottom?");
    const row = await taskRow(byModel.task!.id);
    expect(row).toMatchObject({ source: "model", aiCalls: 1, tokensIn: 1234, tokensOut: 56 });
    expect(row.costInrMinor).toBeCloseTo(0.75, 6);
    // The yes makes no model call: the numbers stay as they are.
    await send(c, byModel.task!.conversationId!, "yes");
    expect(await taskRow(byModel.task!.id)).toMatchObject({ status: "completed", tokensIn: 1234, tokensOut: 56 });

    // One auto-run by another creator, so the admin count has something to count.
    const d = await creator();
    await post(d, tomorrow(9));
    await settings.saveAgentSettings(d.user.id, d.user.id, { autonomy: "auto_reversible" });
    const auto = await send(d, null, ADD);
    expect(auto.task!.status).toBe("completed");

    const admin = await import("../lib/agent/admin");
    const view = (await admin.agentAdminOverview("7d", "super")).tasks;
    expect(view.tokensIn).toBeGreaterThanOrEqual(1234);
    expect(view.tokensOut).toBeGreaterThanOrEqual(56);
    expect(view.costInrMinor).toBeGreaterThanOrEqual(0.75);
    expect(view.operations.auto).toBeGreaterThanOrEqual(1);
    const traced = view.trace.find((t) => t.id === byModel.task!.id)!;
    expect(traced).toMatchObject({ source: "model", aiCalls: 1, tokensIn: 1234, tokensOut: 56 });
    expect(traced.costInrMinor).toBeCloseTo(0.75, 6);
    expect(traced.operation!.auto).toBe(false);
    const ran = view.trace.find((t) => t.id === auto.task!.id)!;
    expect(ran.operation).toMatchObject({ auto: true, status: "completed" });
    expect(ran.tools).toContain("auto_approve");
    expect(view.topTools.some((t) => t.key === "auto_approve")).toBe(false);
    // Nothing a creator wrote is in what the admin page is given.
    expect(JSON.stringify(view)).not.toContain("outlly.com");
  }, 90_000);
});
