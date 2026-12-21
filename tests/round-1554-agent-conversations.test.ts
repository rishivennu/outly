/**
 * R1554 (12-21): renaming, archiving and deleting agent chats. Owner scoped (another workspace's id is a 404 and
 * changes nothing), only the person who started a chat or an owner or manager may change it, a chat with a task
 * still going can't be deleted, and deleting keeps finished tasks (they lose the chat, not their history).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { AgentPlan } from "../lib/agent/types";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

// The planner is a fake; `duringPlan` lets a test act while a send is between its chat check and its message write.
let duringPlan: (() => Promise<void>) | null = null;
const PLAN: AgentPlan = { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" };
mock.module("../lib/agent/planner", () => ({ planRun: async () => (duringPlan && (await duringPlan()), PLAN) }));

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  engine = await import("../lib/agent/engine");
});
afterAll(async () => {
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
async function user() {
  const t = tag();
  return db.user.create({ data: { name: `C${t}`, email: `r1554c-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
}
const owner = (id: string) => ({ actorId: id, role: "owner" as const });
async function chat(ownerId: string, actorId: string, title = "Plan the week") {
  return engine.createConversation(ownerId, actorId, title);
}
async function runIn(ownerId: string, conversationId: string, status: string) {
  return db.agentRun.create({ data: { ownerId, conversationId, instruction: `do ${status}`, status } });
}

describe("R1554 rename and archive", () => {
  test("rename trims and keeps the rest; archive hides it from the list, ?archived lists it, bring back restores", async () => {
    const u = await user();
    const c = await chat(u.id, u.id);
    const r = await engine.updateConversation(u.id, c.id, { title: "  Launch week  " }, owner(u.id));
    expect(r).toMatchObject({ id: c.id, title: "Launch week", archived: false, status: null });
    await engine.updateConversation(u.id, c.id, { archived: true }, owner(u.id));
    expect((await engine.listConversations(u.id)).map((x) => x.id)).not.toContain(c.id);
    const arch = await engine.listConversations(u.id, { archived: true });
    expect(arch.map((x) => x.id)).toEqual([c.id]);
    expect(arch[0]!.archived).toBe(true);
    expect((await engine.conversationView(u.id, c.id)).archived).toBe(true);
    await engine.updateConversation(u.id, c.id, { archived: false }, owner(u.id));
    expect((await engine.listConversations(u.id)).map((x) => x.id)).toContain(c.id);
  });
  test("the body is validated: a name, a boolean, nothing else, something to change", () => {
    const P = engine.ConversationPatch;
    expect(P.safeParse({ title: "ok" }).success).toBe(true);
    expect(P.safeParse({ archived: true }).success).toBe(true);
    expect(P.safeParse({}).success).toBe(false);
    expect(P.safeParse({ title: "   " }).success).toBe(false);
    expect(P.safeParse({ title: "x".repeat(121) }).success).toBe(false);
    expect(P.safeParse({ archived: "yes" }).success).toBe(false);
    expect(P.safeParse({ title: "ok", ownerId: "someone" }).success).toBe(false);
  });
  test("the list says the newest task's status, and the chat view carries its runs oldest first", async () => {
    const u = await user();
    const c = await chat(u.id, u.id);
    const first = await runIn(u.id, c.id, "completed");
    await new Promise((r) => setTimeout(r, 5));
    const second = await runIn(u.id, c.id, "running");
    expect((await engine.listConversations(u.id)).find((x) => x.id === c.id)?.status).toBe("running");
    const v = await engine.conversationView(u.id, c.id);
    expect(v.runs?.map((x) => x.id)).toEqual([first.id, second.id]);
  });
});

describe("R1554 delete", () => {
  test("refused with 409 while a task in it is still going, archive still works", async () => {
    const u = await user();
    const c = await chat(u.id, u.id);
    await runIn(u.id, c.id, "awaiting_approval");
    await expect(engine.deleteConversation(u.id, c.id, owner(u.id))).rejects.toMatchObject({ status: 409, code: "RUN_ACTIVE" });
    expect(await db.agentConversation.count({ where: { id: c.id } })).toBe(1);
    await engine.updateConversation(u.id, c.id, { archived: true }, owner(u.id));
  });
  test("deletes the chat and its messages, keeps finished tasks without a chat", async () => {
    const u = await user();
    const c = await chat(u.id, u.id);
    const done = await runIn(u.id, c.id, "completed");
    await db.agentMessage.create({ data: { conversationId: c.id, ownerId: u.id, role: "user", text: "hello", runId: done.id, clientKey: `k-${tag()}` } });
    expect(await engine.deleteConversation(u.id, c.id, owner(u.id))).toEqual({ deleted: true, id: c.id });
    expect(await db.agentConversation.count({ where: { id: c.id } })).toBe(0);
    expect(await db.agentMessage.count({ where: { conversationId: c.id } })).toBe(0);
    const kept = await db.agentRun.findUnique({ where: { id: done.id } });
    expect(kept?.status).toBe("completed");
    expect(kept?.conversationId).toBeNull();
    expect(await db.agentEvent.count({ where: { ownerId: u.id, type: "conversation.deleted" } })).toBe(1);
  });
});

describe("R1554 who may change a chat", () => {
  test("another workspace's chat is a 404 for every change, and nothing moves", async () => {
    const a = await user();
    const b = await user();
    const c = await chat(a.id, a.id, "Mine");
    await expect(engine.updateConversation(b.id, c.id, { title: "Hijack" }, owner(b.id))).rejects.toMatchObject({ status: 404 });
    await expect(engine.updateConversation(b.id, c.id, { archived: true }, owner(b.id))).rejects.toMatchObject({ status: 404 });
    await expect(engine.deleteConversation(b.id, c.id, owner(b.id))).rejects.toMatchObject({ status: 404 });
    const row = await db.agentConversation.findUnique({ where: { id: c.id } });
    expect(row).toMatchObject({ title: "Mine", archivedAt: null });
  });
  test("an editor changes only their own chats; a manager may change any in the workspace", async () => {
    const o = await user();
    const ed = await user();
    const mine = await chat(o.id, ed.id, "Editor's");
    const theirs = await chat(o.id, o.id, "Owner's");
    await expect(engine.updateConversation(o.id, theirs.id, { title: "x" }, { actorId: ed.id, role: "editor" })).rejects.toMatchObject({ status: 403 });
    await expect(engine.deleteConversation(o.id, theirs.id, { actorId: ed.id, role: "editor" })).rejects.toMatchObject({ status: 403 });
    expect((await engine.updateConversation(o.id, mine.id, { title: "Renamed" }, { actorId: ed.id, role: "editor" })).title).toBe("Renamed");
    expect((await engine.updateConversation(o.id, theirs.id, { title: "By manager" }, { actorId: ed.id, role: "manager" })).title).toBe("By manager");
  });
});

const DAY = 86_400_000;
async function agentOwner() {
  const u = await user();
  const t = tag();
  const p = await db.plan.create({ data: { slug: `r1554c-${t}`, name: "Agent test", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 10, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  return { u, session: { id: u.id, role: "owner", scope: null, actor: null } as unknown as import("../lib/auth").SessionUser };
}

describe("R1554 fixes", () => {
  test("a message sent to an archived chat brings it back into the list", async () => {
    const { u, session } = await agentOwner();
    const c = await chat(u.id, u.id);
    await engine.updateConversation(u.id, c.id, { archived: true }, owner(u.id));
    await engine.sendMessage(session, c.id, { text: "Write a caption", clientKey: `k-${tag()}` }, { budgetMs: 50 });
    const listed = (await engine.listConversations(u.id)).find((x) => x.id === c.id);
    expect(listed?.archived).toBe(false);
    expect((await engine.listConversations(u.id, { archived: true })).map((x) => x.id)).not.toContain(c.id);
  });
  test("a chat deleted while a send is on its way: the send answers 404 and the task it started is cancelled", async () => {
    const { u, session } = await agentOwner();
    const c = await chat(u.id, u.id);
    duringPlan = async () => {
      await db.agentRun.updateMany({ where: { ownerId: u.id, conversationId: c.id }, data: { conversationId: null } });
      await db.agentConversation.delete({ where: { id: c.id } });
    };
    const key = `k-${tag()}`;
    try {
      await expect(engine.sendMessage(session, c.id, { text: "Plan my week", clientKey: key }, { budgetMs: 50 })).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    } finally {
      duringPlan = null;
    }
    const run = await db.agentRun.findFirst({ where: { ownerId: u.id, clientKey: `chat:${key}` } });
    expect(run?.status).toBe("cancelled");
    expect(await db.agentMessage.count({ where: { ownerId: u.id } })).toBe(0);
  });
  test("the delete checks for a running task inside the same transaction as its writes", () => {
    const e = src("lib/agent/engine.ts");
    const body = e.slice(e.indexOf("export async function deleteConversation"), e.indexOf("export type SendInput"));
    expect(body).toContain("await db.$transaction(async (tx) => {");
    expect(body.indexOf("$transaction")).toBeLessThan(body.indexOf("tx.agentRun.count("));
    expect(body).toContain("tx.agentConversation.deleteMany(");
    expect(body).not.toContain("await db.agentRun.count(");
  });
  test("rename and archive keep the chat's place in the history", async () => {
    const u = await user();
    const c = await chat(u.id, u.id);
    const old = new Date(Date.now() - 3 * DAY);
    await db.agentConversation.update({ where: { id: c.id }, data: { updatedAt: old } });
    await engine.updateConversation(u.id, c.id, { title: "New name" }, owner(u.id));
    await engine.updateConversation(u.id, c.id, { archived: true }, owner(u.id));
    await engine.updateConversation(u.id, c.id, { archived: false }, owner(u.id));
    expect((await db.agentConversation.findUnique({ where: { id: c.id } }))?.updatedAt.getTime()).toBe(old.getTime());
  });
  test("each chat shows its own newest run", async () => {
    const u = await user();
    const a = await chat(u.id, u.id, "A");
    const b = await chat(u.id, u.id, "B");
    await runIn(u.id, a.id, "failed");
    await new Promise((r) => setTimeout(r, 5));
    await runIn(u.id, b.id, "running");
    await new Promise((r) => setTimeout(r, 5));
    await runIn(u.id, a.id, "completed");
    const list = await engine.listConversations(u.id);
    expect(list.find((x) => x.id === a.id)?.status).toBe("completed");
    expect(list.find((x) => x.id === b.id)?.status).toBe("running");
  });
  test("`mine` says who may change a chat, the same rule the server enforces", async () => {
    const o = await user();
    const ed = await user();
    const theirs = await chat(o.id, ed.id, "Editor's");
    const owners = await chat(o.id, o.id, "Owner's");
    const mineOf = async (who?: { actorId: string; role: "owner" | "manager" | "editor" }) => Object.fromEntries((await engine.listConversations(o.id, { who })).map((x) => [x.id, x.mine]));
    expect(await mineOf({ actorId: ed.id, role: "editor" })).toEqual({ [theirs.id]: true, [owners.id]: false });
    expect(await mineOf({ actorId: ed.id, role: "manager" })).toEqual({ [theirs.id]: true, [owners.id]: true });
    expect(await mineOf()).toEqual({ [theirs.id]: undefined, [owners.id]: undefined });
    expect(src("lib/agent/engine.ts")).toContain("listConversations(ownerId, { who: { actorId: realUserId(user), role: user.role } })");
    expect(src("app/api/agent/conversations/route.ts")).toContain("who: { actorId: realUserId(user), role: user.role }");
  });
});

describe("R1554 routes", () => {
  test("PATCH and DELETE are rate limited, zod parsed and pass the real actor and role", () => {
    const r = src("app/api/agent/conversations/[id]/route.ts");
    expect(r).toContain("export const PATCH = route<");
    expect(r).toContain("export const DELETE = route<");
    expect(r).toContain("ConversationPatch.parse(");
    expect(r).toContain("{ actorId: realUserId(user), role: user.role }");
    expect(r).toContain("{ limit: [30, 60_000] }");
    expect(r).toContain("{ limit: [20, 60_000] }");
    expect(r).toContain("export const GET = route<");
    const list = src("app/api/agent/conversations/route.ts");
    expect(list).toContain('searchParams.get("archived") === "1"');
  });
});
