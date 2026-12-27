/**
 * R1595 lane A, REVIEW2 fixes end to end through engine.sendMessage on the test database: acceptance scenarios 1, 3,
 * 4 and 6, literal text kept exactly, two close Instagram handles asked about, performance and account questions
 * answered by their own services, chat undo after generated hashtags, and posts work never handed to the planner
 * while the router model is out. Handles are made up.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";
import { smallCreator } from "./fixtures/round-1595-seed";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[] }) => ({
    core: input.text,
    items: input.platforms.map((p) => ({ platform: p, caption: `Written for ${p}.`, description: `Described for ${p}.`, title: `A title for ${p}`, hashtags: "#written #byagent", note: "" })),
    source: "ai",
  }),
}));
const planner = { calls: [] as string[] };
mock.module("../lib/agent/planner", () => ({
  planRun: async (p: { instruction?: string }) => {
    planner.calls.push(p?.instruction ?? "");
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" };
  },
}));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let encrypt: (s: string) => string;
let engine: typeof import("../lib/agent/engine");
let router: typeof import("../lib/agent/router/route");
const DAY = 86_400_000;
const HOUR = 3_600_000;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  router = await import("../lib/agent/router/route");
  // The router model is out for the whole file: every answer comes from the rules (S1).
  router.setRouterModel({ complete: async () => null });
}, 60_000);
afterAll(async () => {
  router.setRouterModel(null);
  await db.$disconnect();
});

const send = (s: unknown, conversationId: string | null, text: string) => engine.sendMessage(s as Session, conversationId, { text, clientKey: `k-${Date.now()}-${Math.random().toString(36).slice(2)}` }, { budgetMs: 20_000 });
const convOf = async (messageId: string) => (await db.agentMessage.findUniqueOrThrow({ where: { id: messageId } })).conversationId;
const soon = (i: number) => new Date(Date.now() + 2 * DAY + i * HOUR);

describe("R1595 REVIEW2: acceptance through sendMessage", () => {
  test("1. 'Give me all scheduled posts' lists every scheduled destination on its card", async () => {
    const c = await smallCreator(db as never, encrypt, "Sone");
    for (let i = 0; i < 3; i++) await c.post(soon(i));
    await c.post(new Date(Date.now() - DAY), { status: "published" });
    const r = await send(c.session, null, "Give me all scheduled posts");
    expect([r.task?.action, r.task?.status]).toEqual(["list", "completed"]);
    expect(r.task?.cards?.scheduled?.total).toBe(6);
    expect(planner.calls).toEqual([]);
  }, 60_000);

  test("3. captions for scheduled posts without captions: only the empty ones are written after the yes", async () => {
    const c = await smallCreator(db as never, encrypt, "Sthree");
    const empty = await c.post(soon(0), { caption: null, only: "instagram" });
    const full = await c.post(soon(1), { only: "instagram" });
    const p = await send(c.session, null, "Generate captions for scheduled posts without captions");
    expect(p.task?.status).toBe("awaiting_approval");
    await send(c.session, await convOf(p.message.id), "yes");
    const rows = await db.postTarget.findMany({ where: { postId: { in: [empty.id, full.id] } }, select: { postId: true, caption: true } });
    expect(rows.find((x) => x.postId === empty.id)?.caption).toBe("Written for instagram.");
    expect(rows.find((x) => x.postId === full.id)?.caption).toBe("Words of clip 2.");
  }, 90_000);

  test("4 + S7. hashtags for scheduled Instagram reels: added on Instagram only; 'undo' in the chat puts them back", async () => {
    const c = await smallCreator(db as never, encrypt, "Sfour");
    const ps = [await c.post(soon(0)), await c.post(soon(1))];
    const snap = () => db.postTarget.findMany({ where: { postId: { in: ps.map((x) => x.id) } }, select: { id: true, platform: true, hashtags: true, caption: true, description: true }, orderBy: { id: "asc" } });
    const before = await snap();
    const p = await send(c.session, null, "Generate hashtags for all scheduled Instagram reels");
    expect([p.task?.action, p.task?.status]).toEqual(["generate_hashtags", "awaiting_approval"]);
    const conv = await convOf(p.message.id);
    const done = await send(c.session, conv, "yes");
    expect(done.reply?.text).toContain("You can undo this.");
    const after = await snap();
    for (const a of after) {
      const b = before.find((x) => x.id === a.id)!;
      expect([a.platform, a.caption, a.description, a.hashtags!.includes("#written")]).toEqual([b.platform, b.caption, b.description, a.platform === "instagram"]);
    }
    const undo = await send(c.session, conv, "undo");
    expect(undo.reply?.text).toContain("Undone");
    expect((await snap()).map((x) => x.hashtags)).toEqual(before.map((x) => x.hashtags));
  }, 90_000);

  test("6. 'Change all scheduled posts to 8 AM': every post moves to 08:00 after the yes, words untouched", async () => {
    const c = await smallCreator(db as never, encrypt, "Ssix");
    const ps = [await c.post(new Date(Date.now() + 3 * DAY + 2 * HOUR)), await c.post(new Date(Date.now() + 4 * DAY + 5 * HOUR))];
    const p = await send(c.session, null, "Change all scheduled posts to 8 AM");
    expect([p.task?.action, p.task?.status]).toEqual(["reschedule", "awaiting_approval"]);
    await send(c.session, await convOf(p.message.id), "yes");
    const rows = await db.post.findMany({ where: { id: { in: ps.map((x) => x.id) } }, select: { scheduledAt: true, targets: { select: { caption: true } } } });
    expect(rows.every((r) => r.scheduledAt!.getUTCHours() === 8 && r.scheduledAt!.getUTCMinutes() === 0)).toBe(true);
    expect(rows.flatMap((r) => r.targets.map((t) => t.caption)).every((x) => x === null || /^Words of clip \d\.$/.test(x))).toBe(true);
  }, 90_000);

  test("B1. quoted words are written exactly as typed, never typo-fixed", async () => {
    const c = await smallCreator(db as never, encrypt, "Slit");
    const post = await c.post(soon(0), { only: "instagram" });
    const ask = await send(c.session, null, "Add 'Watch the full video' to my schduled posts");
    expect(ask.task?.status).toBe("awaiting_clarification");
    const conv = await convOf(ask.message.id);
    const p = await send(c.session, conv, "All scheduled posts");
    expect(p.task?.status).toBe("awaiting_approval");
    await send(c.session, conv, "yes");
    const row = await db.postTarget.findFirstOrThrow({ where: { postId: post.id }, select: { caption: true } });
    expect(row.caption).toContain("Watch the full video");
    expect(row.caption).not.toContain("videos");
  }, 90_000);

  test("two close Instagram handles: asked which one, with both as chips; nothing runs", async () => {
    const c = await smallCreator(db as never, encrypt, "Sclose");
    for (const u of ["sunset_cafe", "sunset_cafes"]) await db.socialAccount.create({ data: { userId: c.user.id, platform: "instagram", platformUserId: `mock-${u}-${c.t}`, username: u, accessToken: encrypt("tok"), status: "connected" } });
    const r = await send(c.session, null, "Give me scheduled posts for sunset_caf");
    expect(r.task ?? null).toBeNull();
    expect(r.reply?.text).toContain("Which account did you mean");
    expect(r.reply?.data?.accounts?.map((a) => a.handle).sort()).toEqual(["sunset_cafe", "sunset_cafes"]);
  }, 60_000);

  test("S2. performance and account questions get their own answers, never a list of every post", async () => {
    const c = await smallCreator(db as never, encrypt, "Sperf");
    await c.post(new Date(Date.now() - 5 * DAY), { status: "published" });
    await c.post(soon(0));
    for (const t of ["Explain why my videos are underperforming", "Which of my posts are underperforming?"]) {
      const r = await send(c.session, null, t);
      expect([t, r.task?.action ?? null]).not.toEqual([t, "list"]);
      expect(r.reply?.text).not.toMatch(/^I found \d+ posts/);
      expect(r.run).toBeNull();
    }
    await db.socialAccount.updateMany({ where: { id: c.ig.id }, data: { status: "needs_reconnect" } });
    const a = await send(c.session, null, "Reconnect my Instagram");
    expect(a.reply?.text).toContain("needs reconnecting");
    expect(a.reply?.data?.accounts?.map((x) => [x.id, x.action])).toEqual([[c.ig.id, "reconnect"]]);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);
  }, 60_000);

  test("S1. with the model out, an unread message about existing posts is answered, never planned", async () => {
    const c = await smallCreator(db as never, encrypt, "Sone1");
    await c.post(soon(0));
    const before = planner.calls.length;
    const r = await send(c.session, null, "fix the words on my upcoming reels pls");
    expect(r.run).toBeNull();
    expect(planner.calls.length).toBe(before);
    expect(r.reply?.text.length).toBeGreaterThan(0);
  }, 60_000);
});
