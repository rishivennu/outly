/**
 * R1572 the Agent server, for the conversational redesign: chats named after what was asked (lib/agent/title-core.ts),
 * an agent that still talks while automation is paused or off, an answer typed into the composer that carries on
 * the run that asked, and older messages paged back. Pure rules first, then the engine against a real database.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

// The content planner is reached only by a message that is not a task turn. It answers with a question.
const planner = { calls: [] as string[] };
mock.module("../lib/agent/planner", () => ({
  planRun: async (p: { instruction?: string }) => {
    planner.calls.push(p?.instruction ?? "");
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["Which video do you mean?"], source: "keywords" };
  },
}));
mock.module("../lib/agent/ai", () => ({ agentModel: async () => null }));

import { chatTitle, isFollowUp } from "../lib/agent/title-core";

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let encrypt: (s: string) => string;

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const DASH_OR_EMOJI = /[\u2013\u2014\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CTA = "Try it free at outlly.com";
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;

describe("R1572 chat titles", () => {
  const cases: [string, string][] = [
    [`add '${CTA}' to the end of my scheduled captions this week`, "Update this week's scheduled captions"],
    [`Add "${CTA}" to all scheduled captions this week.`, "Update this week's scheduled captions"],
    ["plan my content for next week", "Plan next week's content"],
    ["how did my instagram posts do last month", "Review Instagram performance"],
    ["instagram performance", "Review Instagram performance"],
    ["How is my YouTube doing?", "Review YouTube performance"],
    ["retry my failed posts", "Fix failed publishing jobs"],
    ["fix failed publishing", "Fix failed publishing jobs"],
    ["show all failed posts", "Review failed posts"],
    ["add #test to my scheduled posts", "Add hashtags to scheduled posts"],
    ["move my scheduled posts to friday", "Reschedule posts"],
    ["reply to comments", "Reply to comments"],
    ["write captions for this video", "Write captions"],
    ["show my drafts", "Review drafts"],
    ["export project X", "Export a video project"],
  ];
  for (const [text, want] of cases) test(`${text} -> ${want}`, () => expect(chatTitle(text)).toBe(want));

  test("anything else is the message, cleaned: no links, tags, mentions, quotes or end punctuation", () => {
    expect(chatTitle('Create a post about our new pricing for https://outlly.com and @maya #launch!')).toBe("Create a post about our new pricing");
    expect(chatTitle('write a post about "launch day"?')).toBe("Write a post about launch day");
    expect(chatTitle("   make   a   reel   ")).toBe("Make a reel");
    expect(chatTitle("MAKE A REEL ABOUT COFFEE")).toBe("Make a reel about coffee");
    expect(chatTitle("don't touch Maya's posts")).toBe("Don't touch Maya's posts");
    expect(chatTitle("")).toBe("");
    expect(chatTitle("https://outlly.com")).toBe("");
  });

  test("at most 60 characters, cut between words, never with an ellipsis or a dangling joining word", () => {
    const long = "Make a 30 second teaser about the launch of our brand new creator dashboard for agencies and freelancers";
    const t = chatTitle(long);
    expect(t.length).toBeLessThanOrEqual(60);
    expect(long.startsWith(t)).toBe(true);
    expect(long.charAt(t.length)).toBe(" ");
    expect(t).not.toMatch(/\.\.\.$|\u2026$/);
    expect(t).not.toMatch(/\s(?:a|an|the|to|and|or|of|for|in|on|with|my|our)$/i);
    expect(chatTitle("x".repeat(90)).length).toBeLessThanOrEqual(60);
    for (const [text] of cases) expect(chatTitle(text)).not.toMatch(DASH_OR_EMOJI);
  });

  test("short follow-ups never name a chat", () => {
    for (const s of ["yes", "Yes!", "no", "OK", "okay.", "sure", "continue", "Go ahead", "try again", "retry", "This week", "next week", "today", "Tomorrow.", "all", "All upcoming posts", "Instagram only", "only TikTok", "YouTube only", "cancel", "stop", "thanks", "Thank you!", "3", "12", "24 Dec", "Dec 24th", "2026-12-24", "24/12", "Friday", "next friday", "9 am", "6:30 PM", "  "])
      expect(isFollowUp(s), s).toBe(true);
    for (const s of ["retry my failed posts", "plan my content for next week", "yes add it to all of them", "show my drafts", "Instagram performance", "add #test to my scheduled posts", "Create a post about our pricing"]) expect(isFollowUp(s), s).toBe(false);
  });

  test("the engine names chats with these rules, never with the first 60 characters", () => {
    const e = read("lib/agent/engine.ts");
    expect(e).not.toContain("clip(text, 60)");
    expect(e).toContain("const title = isFollowUp(text) ? null : chatTitle(text);");
    expect(e).toContain('where: { id: cid, ownerId, title: "" }, data: { title }');
    expect(read("lib/agent/title-core.ts")).not.toMatch(/^import /m);
  });

  test("the card's yes, retry, undo and continue stay strict; only chat turns that talk pass a pause", () => {
    const t = read("lib/agent/task.ts");
    for (const fn of ["approveTask", "undoTask", "retryTask", "continueTask"]) {
      const body = t.slice(t.indexOf(`export async function ${fn}(`), t.indexOf("\n}\n", t.indexOf(`export async function ${fn}(`)));
      expect(body, fn).toContain("assertAgentAccess(user.id, user.role, { newRun: false });");
      expect(body, fn).not.toContain("talk");
    }
    expect(t).toContain('const ACTS = new Set<Decision["do"]>(["approve", "continue", "retry", "undo"]);');
    expect(t).toContain("talk: !ACTS.has(d.do)");
    expect(read("lib/agent/access.ts")).toContain('if (opts.talk && (code === "stopped" || code === "disabled")) return;');
  });
});

/* ------------------------------------------------------------------ against the database */

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
}, 60_000);
afterAll(async () => {
  await db?.$disconnect();
});

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `S${t}`, email: `r1572-srv-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1572-srv-${t}`, name: "Agent server", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;
let seq = 0;
async function post(c: Creator, at: Date) {
  const n = ++seq;
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1572-srv/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status: "scheduled", title: `Post ${n}`, scheduledAt: at } });
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `Caption of post ${n}.`, hashtags: "#one", platformStatus: "pending" } });
  return p;
}
const send = (c: Creator, conversationId: string | null, text: string, clientKey = key()) => engine.sendMessage(c.session, conversationId, { text, clientKey }, { budgetMs: 20_000 });
const titleOf = async (id: string) => (await db.agentConversation.findUniqueOrThrow({ where: { id } })).title;
const pause = (c: Creator, data: { stoppedAt?: Date | null; enabled?: boolean }) => db.agentSettings.upsert({ where: { ownerId: c.user.id }, create: { ownerId: c.user.id, ...data }, update: data });

describe("R1572 chats are named after what was asked", () => {
  test("a follow-up first message makes an untitled chat; the next real request names it", async () => {
    const c = await creator();
    const first = await send(c, null, "This week");
    const id = (await db.agentMessage.findUniqueOrThrow({ where: { id: first.message.id } })).conversationId;
    expect(await titleOf(id)).toBe("");
    expect((await engine.conversationView(c.user.id, id)).title).toBe("New chat");
    await send(c, id, "Yes");
    expect(await titleOf(id)).toBe("");
    await send(c, id, "show my drafts");
    expect(await titleOf(id)).toBe("Review drafts");
    // Filled once: a later request does not rename it.
    await send(c, id, "show all failed posts");
    expect(await titleOf(id)).toBe("Review drafts");
  }, 60_000);

  test("a new chat gets its title from the first request; a name someone gave it is never replaced", async () => {
    const c = await creator();
    const r = await send(c, null, "show my drafts");
    const id = r.task!.conversationId!;
    expect(await titleOf(id)).toBe("Review drafts");
    const planned = await send(c, null, "plan my content for next week");
    expect(await titleOf(planned.run!.conversationId!)).toBe("Plan next week's content");
    const empty = await engine.createConversation(c.user.id, c.user.id, null);
    await engine.updateConversation(c.user.id, empty.id, { title: "My own name" }, { actorId: c.user.id, role: "owner" });
    await send(c, empty.id, "show my drafts");
    expect(await titleOf(empty.id)).toBe("My own name");
  }, 60_000);
});

describe("R1572 the agent talks while automation is paused or off", () => {
  test("paused: a lookup answers, a planner request gets the paused reply and no run, a yes is still refused", async () => {
    const c = await creator();
    const soon = new Date(Date.now() + HOUR);
    const p = await post(c, soon);
    const caption = (await db.postTarget.findFirstOrThrow({ where: { postId: p.id } })).caption;
    await pause(c, { stoppedAt: new Date() });

    const look = await send(c, null, "show my scheduled posts");
    expect(look.run).toBeNull();
    expect(look.task?.status).toBe("completed");
    expect(look.reply!.text).not.toBe(engine.HELD_REPLY.stopped);
    const conv = look.task!.conversationId!;

    const calls = planner.calls.length;
    const k = key();
    const held = await send(c, conv, "Create a post about our new pricing", k);
    expect(held.run).toBeNull();
    expect(held.reply!.text).toBe(engine.HELD_REPLY.stopped);
    expect(held.reply!.text).not.toMatch(DASH_OR_EMOJI);
    expect(await db.agentRun.count({ where: { ownerId: c.user.id } })).toBe(0);
    expect(planner.calls.length).toBe(calls);
    // The same send again is the same turn, not a second answer.
    const again = await send(c, conv, "Create a post about our new pricing", k);
    expect(again.message.id).toBe(held.message.id);
    expect(again.reply!.id).toBe(held.reply!.id);
    expect(await db.agentMessage.count({ where: { conversationId: conv, role: "agent" } })).toBe(2);

    // A change is prepared and waits; nothing runs while paused, from the chat or from the card.
    const prep = await send(c, conv, `Add "${CTA}" to all scheduled captions this week.`);
    expect(prep.task!.status).toBe("awaiting_approval");
    const opId = prep.task!.operation!.id;
    await expect(send(c, conv, "yes")).rejects.toMatchObject({ status: 423, code: "AGENT_STOPPED" });
    await expect(tasks.approveTask(c.session, prep.task!.id)).rejects.toMatchObject({ status: 423 });
    expect((await db.agentOperation.findUniqueOrThrow({ where: { id: opId } })).status).toBe("preview");
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: p.id } })).caption).toBe(caption);

    // Back on: the same yes applies it.
    await pause(c, { stoppedAt: null });
    const yes = await send(c, conv, "yes");
    expect(yes.task!.id).toBe(prep.task!.id);
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: p.id } })).caption).toContain(CTA);
  }, 90_000);

  test("switched off: the same, with the reply that points at Settings", async () => {
    const c = await creator();
    await pause(c, { enabled: false });
    const r = await send(c, null, "Create a post about our new pricing");
    expect(r.run).toBeNull();
    expect(r.reply!.text).toBe(engine.HELD_REPLY.disabled);
    expect(await db.agentRun.count({ where: { ownerId: c.user.id } })).toBe(0);
    const conv = (await db.agentMessage.findUniqueOrThrow({ where: { id: r.message.id } })).conversationId;
    expect(await titleOf(conv)).toBe("Create a post about our new pricing");
    const look = await send(c, conv, "show my drafts");
    expect(look.task?.status).toBe("completed");
  }, 60_000);
});

describe("R1572 an answer typed into the composer carries on the run that asked", () => {
  test("the run asks, 'This week' answers the same run; a fresh request after a task turn starts its own", async () => {
    const c = await creator();
    const first = await send(c, null, "Create a post about our new pricing");
    expect(first.run!.status).toBe("awaiting_info");
    const conv = first.run!.conversationId!;
    const calls = planner.calls.length;
    const ans = await send(c, conv, "This week");
    expect(await db.agentRun.count({ where: { ownerId: c.user.id } })).toBe(1);
    expect(ans.run!.id).toBe(first.run!.id);
    expect(ans.message.runId).toBe(first.run!.id);
    expect(ans.reply!.runId).toBe(first.run!.id);
    expect(planner.calls.length).toBe(calls + 1);
    expect(planner.calls.at(-1)).toContain("This week");

    // Something else was said in between: the old question no longer takes the next message.
    await send(c, conv, "show my drafts");
    const fresh = await send(c, conv, "Make a reel about coffee");
    expect(fresh.run!.id).not.toBe(first.run!.id);
    expect(await db.agentRun.count({ where: { ownerId: c.user.id } })).toBe(2);
  }, 60_000);
});

describe("R1572 older messages page back", () => {
  test("before=<oldest id> returns the 50 before it, in order, with hasMore, and only the runs those point at", async () => {
    const c = await creator();
    const conv = await engine.createConversation(c.user.id, c.user.id, "Paging");
    const old = await db.agentRun.create({ data: { ownerId: c.user.id, actorId: c.user.id, conversationId: conv.id, instruction: "old", status: "completed" } });
    const recent = await db.agentRun.create({ data: { ownerId: c.user.id, actorId: c.user.id, conversationId: conv.id, instruction: "recent", status: "completed" } });
    const t0 = Date.now() - 200 * 60_000;
    const rows: { conversationId: string; ownerId: string; role: string; text: string; createdAt: Date; runId: string | null }[] = [];
    // 120 messages, two to a timestamp, so the order between equal times is tested too.
    for (let i = 0; i < 120; i++) rows.push({ conversationId: conv.id, ownerId: c.user.id, role: i % 2 ? "agent" : "user", text: `m${i}`, createdAt: new Date(t0 + Math.floor(i / 2) * 60_000), runId: i === 5 ? old.id : i === 110 ? recent.id : null });
    for (const r of rows) await db.agentMessage.create({ data: r });

    const p1 = await engine.conversationView(c.user.id, conv.id);
    expect(p1.messages.length).toBe(50);
    expect(p1.hasMore).toBe(true);
    expect(p1.runs!.map((r) => r.id).sort()).toEqual([old.id, recent.id].sort());
    const p2 = await engine.conversationView(c.user.id, conv.id, {}, { before: p1.messages[0]!.id });
    expect(p2.messages.length).toBe(50);
    expect(p2.hasMore).toBe(true);
    expect(p2.runs).toEqual([]);
    const p3 = await engine.conversationView(c.user.id, conv.id, {}, { before: p2.messages[0]!.id });
    expect(p3.messages.length).toBe(20);
    expect(p3.hasMore).toBe(false);
    expect(p3.runs!.map((r) => r.id)).toEqual([old.id]);
    const all = [...p3.messages, ...p2.messages, ...p1.messages];
    expect(new Set(all.map((m) => m.id)).size).toBe(120);
    const times = all.map((m) => m.createdAt);
    expect([...times].sort()).toEqual(times);
    expect(all.map((m) => m.text).sort()).toEqual(rows.map((r) => r.text).sort());
    await expect(engine.conversationView(c.user.id, conv.id, {}, { before: "nope" })).rejects.toMatchObject({ status: 404 });
    const other = await creator();
    await expect(engine.conversationView(other.user.id, conv.id, {}, { before: p1.messages[0]!.id })).rejects.toMatchObject({ status: 404 });
  }, 90_000);

  test("the chat route reads ?before=", () => {
    const r = read("app/api/agent/conversations/[id]/route.ts");
    expect(r).toContain('searchParams.get("before")');
    expect(r).toContain("conversationView(user.id, params.id, reachOf(user),");
  });
});
