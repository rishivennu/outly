/**
 * R1595 lane A, end to end through engine.sendMessage on the test database: router v2 resolves accounts before
 * anything runs, keeps one TaskState per chat, fills the scheduled card, pages it owner-scoped, and logs each turn
 * under one correlation id. No planner and no model are reached for posts work.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { seedR1595, type Seed } from "./fixtures/round-1595-seed";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
const planner = { calls: [] as string[] };
mock.module("../lib/agent/planner", () => ({
  planRun: async (p: { instruction?: string }) => {
    planner.calls.push(p?.instruction ?? "");
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" };
  },
}));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let router: typeof import("../lib/agent/router/route");
let S: Seed;
const modelCalls: string[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  const { encrypt } = await import("../lib/crypto");
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  router = await import("../lib/agent/router/route");
  router.setRouterModel({
    complete: async ({ message }) => {
      modelCalls.push(message);
      return null;
    },
  });
  S = await seedR1595(db as never, encrypt);
}, 60_000);
afterAll(async () => {
  router.setRouterModel(null);
  await db.$disconnect();
});

const session = (id: string) => ({ id, role: "owner", scope: null, actor: null, timezone: "UTC" }) as unknown as Session;
const key = () => `k-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const send = (s: Session, conversationId: string | null, text: string) => engine.sendMessage(s, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });
const stateOf = async (id: string) => JSON.parse((await db.agentConversation.findUniqueOrThrow({ where: { id }, select: { taskState: true } })).taskState ?? "null");
const grant = (accounts: string[]) => db.agentSettings.update({ where: { ownerId: S.u1.id }, data: { permissions: JSON.stringify({ accounts }) } });

describe("R1595 lane A: routed turns through sendMessage", () => {
  test("scheduled -> Instagram -> a typo'd account the agent may not use -> granted: one objective, held until granted, paged", async () => {
    const me = session(S.u1.id);
    const runsBefore = await db.agentRun.count({ where: { ownerId: S.u1.id } });

    const a = await send(me, null, "Give me the scheduled posts");
    const conv = a.task!.conversationId!;
    expect([a.run, a.task!.status, a.task!.action]).toEqual([null, "completed", "list"]);
    const cardA = a.task!.cards!.scheduled!;
    expect(cardA.total).toBe(15);
    expect(cardA.restricted).toEqual([{ accountId: S.acc.curious.id, handle: expect.stringContaining("brightpixel_studio"), count: 45, platform: "instagram", reason: "not_allowed" }]);
    expect(a.task!.cards!.diagnostics?.objective).toBe("retrieve_scheduled");
    expect((await stateOf(conv)).objective).toBe("retrieve_scheduled");

    const b = await send(me, conv, "On Instagram");
    expect(b.run).toBeNull();
    const cardB = b.task!.cards!.scheduled!;
    expect(cardB.rows.length).toBeGreaterThan(0);
    expect(cardB.rows.every((r) => r.platform === "instagram")).toBe(true);
    const sb = await stateOf(conv);
    expect([sb.objective, sb.platforms]).toEqual(["retrieve_scheduled", ["instagram"]]);

    // Held: connected but not granted. R1628: the list waits on its own access card; no run.
    const c = await send(me, conv, "On brightpixl_studio");
    expect([c.run, c.task?.status, c.task?.access?.op]).toEqual([null, "needs_permission", "read"]);
    expect(c.reply!.text).toContain("I need permission to see posts on @brightpixel_studio");
    expect(c.reply!.data?.accounts?.map((x) => [x.id, x.action])).toEqual([[S.acc.curious.id, "grant_access"]]);
    const sc = await stateOf(conv);
    expect([sc.objective, sc.platforms, sc.lastResult?.status]).toEqual(["retrieve_scheduled", ["instagram"], "blocked"]);

    await grant([...S.granted, S.acc.curious.id]);
    try {
      const d = await send(me, conv, "On brightpixl_studio");
      expect(d.reply!.text).toContain("closest match to 'brightpixl_studio'");
      const cardD = d.task!.cards!.scheduled!;
      expect([cardD.total, cardD.rows.length, cardD.restricted, cardD.unlinked]).toEqual([45, 30, [], 0]);
      expect(cardD.rows.every((r) => r.accountId === S.acc.curious.id)).toBe(true);
      const next = await tasks.taskScheduledPage(me, d.task!.id, cardD.nextCursor);
      expect([next.page.rows.length, next.page.nextCursor]).toEqual([15, null]);
      expect(new Set([...cardD.rows, ...next.page.rows].map((r) => r.postId))).toEqual(new Set(S.curious.map((x) => x.post.id)));
      // Another owner never reaches this task's page.
      await expect(tasks.taskScheduledPage(session(S.u2.id), d.task!.id, null)).rejects.toMatchObject({ status: 404 });

      const row = await db.agentTask.findUniqueOrThrow({ where: { id: d.task!.id }, select: { correlationId: true } });
      expect(row.correlationId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
      const types = (await db.agentEvent.findMany({ where: { ownerId: S.u1.id, correlationId: row.correlationId }, select: { type: true } })).map((e) => e.type);
      expect(types).toEqual(expect.arrayContaining(["v2.route", "v2.resolve", "v2.service", "v2.state", "v2.outcome"]));
    } finally {
      await grant(S.granted);
    }
    expect(planner.calls).toEqual([]);
    expect(await db.agentRun.count({ where: { ownerId: S.u1.id } })).toBe(runsBefore);
    expect(await db.agentStep.count({ where: { ownerId: S.u1.id } })).toBe(0);
  }, 60_000);

  test("every turn logs a route and an outcome, a control too", async () => {
    const me = session(S.u1.id);
    const a = await send(me, null, "Give me the scheduled posts");
    const conv = a.task!.conversationId!;
    await send(me, conv, "cancel");
    const events = await db.agentEvent.findMany({ where: { ownerId: S.u1.id, type: { in: ["v2.route", "v2.outcome"] }, createdAt: { gte: new Date(Date.now() - 60_000) } }, select: { type: true, correlationId: true } });
    const byCid = new Map<string, string[]>();
    for (const e of events) byCid.set(e.correlationId ?? "", [...(byCid.get(e.correlationId ?? "") ?? []), e.type]);
    expect([...byCid.values()].every((t) => t.includes("v2.route") && t.includes("v2.outcome"))).toBe(true);
    expect(byCid.size).toBeGreaterThanOrEqual(2);
  }, 60_000);
});
