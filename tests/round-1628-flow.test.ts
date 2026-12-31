/**
 * R1628 the agent changes existing captions from a chat message, end to end on the test database: the request is
 * read, access is asked for when it is missing, the words are written into a preview, and only the yes saves them,
 * to captions and nothing else. The caption writer and the router model are fakes; no AI is called.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("../lib/agent/planner", () => ({ planRun: async () => ({ intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" }) }));
mock.module("../lib/agent/ai", () => ({ agentModel: async () => null }));

type Session = import("../lib/auth").SessionUser;
type Rewriter = import("../lib/agent/bulk").CaptionRewriter;
type TaskView = import("../lib/agent/views").TaskView;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let settings: typeof import("../lib/agent/settings");
let bulk: typeof import("../lib/agent/bulk");
let router: typeof import("../lib/agent/router/route");
let encrypt: (s: string) => string;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ASK = "change all schdeule captions int o tenglsih";

/** "Hello." comes back as "Hello. [te-Latn]", so what was written, for whom and from what is visible in the row. */
const calls: Parameters<Rewriter>[1][] = [];
const writer: Rewriter = async (_owner, i) => {
  calls.push(i);
  return { ok: true, items: i.places.map((p) => ({ id: p.id, text: `${p.text} [${i.language}]` })), model: "fake" } as Awaited<ReturnType<Rewriter>>;
};
const asked: string[] = [];
const silent = { complete: async ({ message }: { message: string }) => (asked.push(message), null) };

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => undefined };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  settings = await import("../lib/agent/settings");
  bulk = await import("../lib/agent/bulk");
  router = await import("../lib/agent/router/route");
  bulk.setCaptionRewriter(writer);
  router.setRouterModel(silent as never);
}, 60_000);
afterEach(() => {
  calls.length = 0;
  asked.length = 0;
  bulk.setCaptionRewriter(writer);
  router.setRouterModel(silent as never);
});
afterAll(async () => {
  bulk.setCaptionRewriter(null);
  router.setRouterModel(null);
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const inDays = (d: number, h = 9) => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) + d * DAY + h * HOUR);
};

async function creator(o: { ig?: string; yt?: string } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `R${t}`, email: `r1628-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1628-${t}`, name: "Agent R1628", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 50, agentReplies: 5, aiDaily: 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const account = (platform: string, username: string) => db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${username}-${t}`, username, accessToken: encrypt("tok"), status: "connected" } });
  const ig = await account("instagram", o.ig ?? "brightminds");
  const yt = await account("youtube", o.yt ?? "brighttube");
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  const m = await db.user.create({ data: { name: `M${t}`, email: `r1628-mate-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  await db.teamMember.create({ data: { ownerId: user.id, userId: m.id, email: m.email, role: "editor", accountIds: null, status: "active", tokenHash: `r1628-${t}` } });
  const editor = { id: user.id, role: "editor", scope: null, actor: { id: m.id, name: m.name, email: m.email }, timezone: "UTC" } as unknown as Session;
  return { user, session, editor, ig, yt, t, account };
}
type Creator = Awaited<ReturnType<typeof creator>>;
type Account = Creator["ig"];

let seq = 0;
async function post(c: Creator, d: number, o: { on?: Account[]; caption?: string; file?: string } = {}) {
  const n = ++seq;
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: o.file ?? `clip-${n}.mp4`, storageKey: `r1628/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status: "scheduled", title: `Post ${n}`, scheduledAt: inDays(d) } });
  const caption = o.caption ?? `Three habits that help you wake up early, part ${n}.`;
  for (const a of o.on ?? [c.ig, c.yt]) await db.postTarget.create({ data: { postId: p.id, platform: a.platform, socialAccountId: a.id, platformStatus: "pending", ...(a.platform === "youtube" ? { title: `Wake up early ${n}`, description: caption } : { caption, hashtags: "#morning" }) } });
  return p;
}
const stored = (id: string) => db.post.findUniqueOrThrow({ where: { id }, select: { status: true, scheduledAt: true, targets: { orderBy: { platform: "asc" }, select: { platform: true, caption: true, description: true, title: true, hashtags: true, platformStatus: true, socialAccountId: true } } } });
const words = async (id: string) => (await stored(id)).targets.map((t) => (t.platform === "youtube" ? t.description : t.caption));
const send = (s: Session, conversationId: string | null, text: string) => engine.sendMessage(s, conversationId, { text, clientKey: `k-${tag()}` }, { budgetMs: 20_000 });
const rowsOf = (t: TaskView) => db.agentOperationChange.findMany({ where: { operationId: t.operation!.id }, orderBy: { idx: "asc" } });
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));
const onlyIg = (c: Creator) => settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id] } });
const permsOf = async (c: Creator) => (await settings.getAgentSettings(c.user.id)).permissions;

describe("R1628 scheduled captions in Tenglish", () => {
  test("preview, yes, saved and checked: captions change, and times, titles, hashtags and accounts do not", async () => {
    const c = await creator();
    const posts = [await post(c, 2), await post(c, 3)];
    const before = await Promise.all(posts.map((p) => stored(p.id)));

    const r = await send(c.session, null, ASK);
    expect(r.task).toMatchObject({ action: "rewrite_captions", status: "awaiting_approval" });
    expect(r.task!.operation).toMatchObject({ kind: "rewrite_captions", what: "Rewrite scheduled captions in Tenglish", editable: true });
    expect(r.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2, total: 4 });
    expect(calls.map((x) => [x.language, x.places.length])).toEqual([["te-Latn", 2], ["te-Latn", 2]]);
    // Nothing is saved before the yes.
    expect(await Promise.all(posts.map((p) => stored(p.id)))).toEqual(before);

    const done = await tasks.approveTask(c.session, r.task!.id, { rev: r.task!.operation!.rev, budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    expect(done.operation).toMatchObject({ outcome: "completed", canUndo: true });
    const after = await Promise.all(posts.map((p) => stored(p.id)));
    const expected = before.map((p) => ({ ...p, targets: p.targets.map((t) => (t.platform === "youtube" ? { ...t, description: `${t.description} [te-Latn]` } : { ...t, caption: `${t.caption} [te-Latn]` })) }));
    expect(after).toEqual(expected);
    expect(asked).toEqual([]);

    const undone = await tasks.undoTask(c.session, r.task!.id, null);
    expect(undone.operation!.undo).toMatchObject({ undone: 2, conflicts: 0 });
    expect(await Promise.all(posts.map((p) => stored(p.id)))).toEqual(before);
  }, 60_000);

  test("asking twice while the preview waits keeps the one preview, and pays for the words once", async () => {
    const c = await creator();
    await post(c, 2);
    const r = await send(c.session, null, ASK);
    const again = await send(c.session, r.task!.conversationId, "change captions of schduled posts to tenglish");
    expect(again.task!.operation!.id).toBe(r.task!.operation!.id);
    expect(calls).toHaveLength(1);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, status: "preview" } })).toBe(1);
  }, 60_000);

  test("a chat that wandered off comes back: a correction, then 'use the caption engine', stay on captions", async () => {
    const c = await creator({ ig: "curiousminds" });
    const p = await post(c, 2);
    const first = await send(c.session, null, ASK);
    const cid = first.task!.conversationId!;
    const narrowed = await send(c.session, cid, "on Instagram curiiousminds");
    expect(narrowed.task).toMatchObject({ action: "rewrite_captions", status: "awaiting_approval" });
    expect((await rowsOf(narrowed.task!)).map((x) => x.platform)).toEqual(["instagram"]);
    const engineAsk = await send(c.session, cid, "no change captions of schduled post to tenglish");
    expect(engineAsk.task!.action).toBe("rewrite_captions");
    const last = await send(c.session, cid, "edit all captions to tenglsih using the caption engine");
    expect(last.task).toMatchObject({ action: "rewrite_captions", status: "awaiting_approval" });
    expect((await db.agentOperation.findMany({ where: { ownerId: c.user.id }, select: { kind: true } })).every((o) => o.kind === "rewrite_captions")).toBe(true);
    expect((await stored(p.id)).scheduledAt).toEqual(inDays(2));
  }, 60_000);

  test("a model that picks the wrong tool for a caption message does not get to move posts", async () => {
    const c = await creator();
    const p = await post(c, 2);
    router.setRouterModel({ complete: async () => ({ kind: "request", objective: "reschedule", action: "reschedule", statuses: ["scheduled"], confidence: 0.99 }) } as never);
    const r = await send(c.session, null, "please get my captions sounding like tenglish for everything thats going out");
    expect(["reschedule", "redistribute", "unschedule"]).not.toContain(r.task?.action ?? "");
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, kind: { in: ["reschedule", "redistribute", "unschedule"] } } })).toBe(0);
    expect((await stored(p.id)).scheduledAt).toEqual(inDays(2));
  }, 60_000);
});

describe("R1628 access is asked for, and the same request goes on", () => {
  test("allowed once: the task goes on by itself, and nothing is kept in settings", async () => {
    const c = await creator();
    await onlyIg(c);
    const p = await post(c, 2, { on: [c.yt] });
    const r = await send(c.session, null, ASK);
    expect(r.task).toMatchObject({ action: "rewrite_captions", status: "needs_permission" });
    expect(r.task!.access).toMatchObject({ op: "edit_captions", what: "Rewrite scheduled captions in Tenglish" });
    expect(r.task!.access!.accounts.map((a) => [a.id, a.state])).toEqual([[c.yt.id, "agent_denied"]]);
    expect(calls).toHaveLength(0);

    const on = await tasks.answerAccess(c.session, r.task!.id, { mode: "once" }, { budgetMs: 20_000 });
    expect(on).toMatchObject({ id: r.task!.id, action: "rewrite_captions", status: "awaiting_approval" });
    expect(on.access ?? null).toBe(null);
    expect((await permsOf(c)).grants ?? {}).toEqual({});
    expect((await permsOf(c)).accounts).toEqual([c.ig.id]);
    const done = await tasks.approveTask(c.session, on.id, { budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    expect((await words(p.id))[0]).toContain("[te-Latn]");

    // The yes was for that task only.
    await post(c, 4, { on: [c.yt] });
    const next = await send(c.session, null, ASK);
    expect(next.task!.status).toBe("needs_permission");
  }, 60_000);

  test("allowed for future tasks: captions on that account only, never its times", async () => {
    const c = await creator();
    await onlyIg(c);
    await post(c, 2, { on: [c.yt] });
    const r = await send(c.session, null, ASK);
    const on = await tasks.answerAccess(c.session, r.task!.id, { mode: "future", accountIds: [c.yt.id] }, { budgetMs: 20_000 });
    expect(on.status).toBe("awaiting_approval");
    expect((await permsOf(c)).grants).toEqual({ [c.yt.id]: ["edit_captions"] });
    await tasks.approveTask(c.session, on.id, { budgetMs: 20_000 });

    await post(c, 4, { on: [c.yt] });
    expect((await send(c.session, null, "change all scheduled captions to telugu")).task!.status).toBe("awaiting_approval");
    const move = await send(c.session, null, "Move all scheduled posts to 8 AM");
    expect(move.task).toMatchObject({ action: "reschedule", status: "needs_permission" });
  }, 60_000);

  test("'grant access' typed in the chat answers the card that is waiting, once", async () => {
    const c = await creator();
    await onlyIg(c);
    await post(c, 2, { on: [c.yt] });
    const r = await send(c.session, null, ASK);
    const on = await send(c.session, r.task!.conversationId, "grant access");
    expect(on.task).toMatchObject({ id: r.task!.id, status: "awaiting_approval" });
    expect((await permsOf(c)).grants ?? {}).toEqual({});
  }, 60_000);

  test("'check' after access was given in Settings picks the request up again", async () => {
    const c = await creator();
    await onlyIg(c);
    await post(c, 2, { on: [c.yt] });
    const r = await send(c.session, null, ASK);
    expect((await send(c.session, r.task!.conversationId, "check")).task).toMatchObject({ id: r.task!.id, status: "needs_permission" });
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id, c.yt.id] } });
    const on = await send(c.session, r.task!.conversationId, "check");
    expect(on.task).toMatchObject({ id: r.task!.id, action: "rewrite_captions", status: "awaiting_approval" });
  }, 60_000);

  test("no to access ends the task and changes nothing", async () => {
    const c = await creator();
    await onlyIg(c);
    const p = await post(c, 2, { on: [c.yt] });
    const before = await stored(p.id);
    const r = await send(c.session, null, ASK);
    expect((await tasks.cancelTask(c.session, r.task!.id)).status).toBe("cancelled");
    expect(await code(tasks.answerAccess(c.session, r.task!.id, { mode: "future" }))).toBe("NOT_PENDING");
    expect(await stored(p.id)).toEqual(before);
    expect((await permsOf(c)).grants ?? {}).toEqual({});
  }, 60_000);

  test("an older app, which only knows 'Review permissions', gets past the access card too", async () => {
    const c = await creator();
    await onlyIg(c);
    await post(c, 2, { on: [c.yt] });
    const r = await send(c.session, null, "change scheduled captions of @brighttube to tenglish");
    expect(r.task).toMatchObject({ status: "needs_permission", operation: null });
    const on = await tasks.grantAndResume(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(on.status).toBe("awaiting_approval");
    expect((await permsOf(c)).grants).toEqual({ [c.yt.id]: ["edit_captions"] });
  }, 60_000);

  test("two presses of the same button give access once", async () => {
    const c = await creator();
    await onlyIg(c);
    await post(c, 2, { on: [c.yt] });
    const r = await send(c.session, null, ASK);
    const both = await Promise.all([0, 1].map(() => code(tasks.answerAccess(c.session, r.task!.id, { mode: "once" }, { budgetMs: 20_000 }))));
    expect(both.filter((x) => x === "ok")).toHaveLength(1);
    expect(calls).toHaveLength(1);
  }, 60_000);

  test("a post on an allowed and a not allowed account: the allowed one goes on, the other says why", async () => {
    const c = await creator();
    await onlyIg(c);
    const p = await post(c, 2);
    const before = await words(p.id);
    const r = await send(c.session, null, ASK);
    expect(r.task!.status).toBe("awaiting_approval");
    expect((await rowsOf(r.task!)).map((x) => [x.platform, x.status, x.code])).toEqual(expect.arrayContaining([["instagram", "pending", null], ["youtube", "skipped", "blocked_agent_permission"]]));
    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(done).toMatchObject({ status: "partial", operation: { outcome: "partial" } });
    expect(await words(p.id)).toEqual([`${before[0]} [te-Latn]`, before[1]]);
  }, 60_000);

  test("one name on two platforms is both accounts; the platform picks one", async () => {
    const c = await creator({ ig: "brightmindstelugu", yt: "brightmindstelugu" });
    await post(c, 2, { on: [c.ig] });
    await post(c, 3, { on: [c.yt] });
    const both = await send(c.session, null, "change scheduled captions of @brightmindstelugu to tenglish");
    expect([...new Set((await rowsOf(both.task!)).map((x) => x.platform))].sort()).toEqual(["instagram", "youtube"]);
    const one = await send(c.session, null, "change scheduled captions of @brightmindstelugu on youtube to tenglish");
    expect([...new Set((await rowsOf(one.task!)).map((x) => x.platform))]).toEqual(["youtube"]);
  }, 60_000);

  test("a sign-in that ran out is said as such, never as missing agent access", async () => {
    const c = await creator();
    await db.socialAccount.update({ where: { id: c.yt.id }, data: { status: "needs_reconnect" } });
    await post(c, 2, { on: [c.yt] });
    const r = await send(c.session, null, "change scheduled captions of @brighttube to tenglish");
    const states = (r.task!.access?.accounts ?? []).map((a) => a.state);
    expect(states).not.toContain("agent_denied");
    if (r.task!.access) {
      expect(states).toEqual(["expired"]);
      expect(await code(tasks.answerAccess(c.session, r.task!.id, { mode: "future" }))).toBe("NOTHING_TO_DO");
    }
    expect((await permsOf(c)).grants ?? {}).toEqual({});
  }, 60_000);

  test("an editor can't give the agent access, and another creator can't reach the task at all", async () => {
    const c = await creator();
    await onlyIg(c);
    await post(c, 2, { on: [c.yt] });
    const r = await send(c.editor, null, ASK);
    expect(r.task!.status).toBe("needs_permission");
    expect(await code(tasks.answerAccess(c.editor, r.task!.id, { mode: "once" }))).toBe("ROLE");
    const other = await creator();
    for (const act of [
      () => tasks.answerAccess(other.session, r.task!.id, { mode: "once" }),
      () => tasks.recheckTask(other.session, r.task!.id),
      () => tasks.approveTask(other.session, r.task!.id),
      () => tasks.taskChanges(other.session, r.task!.id),
    ])
      expect(await code(act())).toBe("NOT_FOUND");
    // An account of someone else in the body is not something to allow.
    expect(await code(tasks.answerAccess(c.session, r.task!.id, { mode: "future", accountIds: [other.ig.id] }))).toBe("NOTHING_TO_DO");
    expect((await permsOf(c)).grants ?? {}).toEqual({});
  }, 60_000);
});

describe("R1628 the review before the yes", () => {
  test("one caption is reworded, one post is left out, and the yes saves exactly that", async () => {
    const c = await creator();
    const [a, b] = [await post(c, 2, { on: [c.ig] }), await post(c, 3, { on: [c.ig] })];
    const keep = await words(b.id);
    const r = await send(c.session, null, ASK);
    const old = r.task!.operation!.rev;
    const row = (await rowsOf(r.task!)).find((x) => x.postId === a.id)!;
    await tasks.editTaskChange(c.session, r.task!.id, { rowId: row.id, after: "Podduna levadaniki 3 tips." });
    const v = await tasks.editTaskChange(c.session, r.task!.id, { postId: b.id, selected: false });
    expect(v.operation!.counts).toMatchObject({ pending: 1, deselected: 1 });

    // A second tab still shows the version before the edits.
    expect(await code(tasks.approveTask(c.session, r.task!.id, { rev: old }))).toBe("CHANGED");
    expect(await words(a.id)).not.toContain("Podduna levadaniki 3 tips.");
    const done = await tasks.approveTask(c.session, r.task!.id, { rev: v.operation!.rev, budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    expect(await words(a.id)).toEqual(["Podduna levadaniki 3 tips."]);
    expect(await words(b.id)).toEqual(keep);
    expect(await code(tasks.editTaskChange(c.session, r.task!.id, { rowId: row.id, after: "Late" }))).toBe("NOT_PENDING");
    expect(await words(a.id)).toEqual(["Podduna levadaniki 3 tips."]);
  }, 60_000);

  test("a caption over the platform's limit is held back until it is fixed", async () => {
    const c = await creator();
    const p = await post(c, 2, { on: [c.ig] });
    const before = await words(p.id);
    const r = await send(c.session, null, ASK);
    const [row] = await rowsOf(r.task!);
    const long = await tasks.editTaskChange(c.session, r.task!.id, { rowId: row!.id, after: "a".repeat(2300) });
    expect(long).toMatchObject({ status: "awaiting_approval" });
    expect((await rowsOf(long))[0]).toMatchObject({ status: "flagged", code: "validation_failed" });
    expect(await code(tasks.approveTask(c.session, r.task!.id))).toBe("NOTHING_TO_DO");
    expect(await words(p.id)).toEqual(before);
    await tasks.editTaskChange(c.session, r.task!.id, { rowId: row!.id, after: "Short one." });
    expect((await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 })).status).toBe("completed");
    expect(await words(p.id)).toEqual(["Short one."]);
  }, 60_000);

  test("a post with no caption and nothing to read is left alone, not guessed", async () => {
    const c = await creator();
    const p = await post(c, 2, { on: [c.ig], caption: "VID_0042.mp4", file: "VID_0042.mp4" });
    await post(c, 3, { on: [c.ig] });
    const r = await send(c.session, null, ASK);
    expect((await rowsOf(r.task!)).find((x) => x.postId === p.id)).toMatchObject({ status: "skipped", code: "cannot_analyze" });
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(await words(p.id)).toEqual(["VID_0042.mp4"]);
  }, 60_000);

  test("captions the writer couldn't write can be tried again on the same preview", async () => {
    const c = await creator();
    const [a, b] = [await post(c, 2, { on: [c.ig] }), await post(c, 3, { on: [c.ig] })];
    const bad = (await words(b.id))[0]!;
    bulk.setCaptionRewriter((async (o: string, i: Parameters<Rewriter>[1], x: Parameters<Rewriter>[2]) => (i.places.some((p) => p.text === bad) ? { ok: false, blocked: null } : writer(o, i, x))) as Rewriter);
    const r = await send(c.session, null, ASK);
    expect(r.task!.status).toBe("awaiting_approval");
    expect((await rowsOf(r.task!)).map((x) => [x.postId, x.status, x.code])).toEqual([[a.id, "pending", null], [b.id, "skipped", "not_written"]]);
    bulk.setCaptionRewriter(writer);
    const v = await tasks.retryTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(v).toMatchObject({ status: "awaiting_approval" });
    expect(v.operation!.id).toBe(r.task!.operation!.id);
    expect(v.operation!.counts.pending).toBe(2);
    expect(await words(b.id)).toEqual([bad]);
  }, 60_000);

  test("the page is closed while the words are written: the next look carries on where it stopped", async () => {
    const c = await creator();
    for (let i = 0; i < 6; i++) await post(c, 2 + i, { on: [c.ig] });
    bulk.setCaptionRewriter((async (o: string, i: Parameters<Rewriter>[1], x: Parameters<Rewriter>[2]) => (await new Promise((r) => setTimeout(r, 400)), writer(o, i, x))) as Rewriter);
    const r = await engine.sendMessage(c.session, null, { text: ASK, clientKey: `k-${tag()}` }, { budgetMs: 100 });
    expect(await code(tasks.approveTask(c.session, r.task!.id))).toBe(r.task!.status === "planning" ? "NOT_READY" : "ok");
    let v = r.task!;
    for (let i = 0; i < 10 && v.status === "planning"; i++) v = await tasks.advanceTask(c.session, v.id, { budgetMs: 5_000 });
    expect(["awaiting_approval", "completed"]).toContain(v.status);
    expect(v.operation!.counts.posts).toBe(6);
    // Every post was written once, however many looks it took.
    expect(new Set(calls.map((x) => x.places[0]!.id)).size).toBe(6);
    expect(calls).toHaveLength(6);
  }, 60_000);

  test("Stop while the words are written ends it, and no caption is saved", async () => {
    const c = await creator();
    const posts = [];
    for (let i = 0; i < 6; i++) posts.push(await post(c, 2 + i, { on: [c.ig] }));
    const before = await Promise.all(posts.map((p) => words(p.id)));
    let stop: Promise<unknown> | null = null;
    bulk.setCaptionRewriter((async (o: string, i: Parameters<Rewriter>[1], x: Parameters<Rewriter>[2]) => {
      const t = await db.agentTask.findFirst({ where: { ownerId: c.user.id } });
      stop ??= tasks.cancelTask(c.session, t!.id);
      await stop;
      return writer(o, i, x);
    }) as Rewriter);
    const r = await send(c.session, null, ASK);
    expect(r.task!.status).toBe("cancelled");
    expect(calls.length).toBeLessThan(6);
    expect(await Promise.all(posts.map((p) => words(p.id)))).toEqual(before);
  }, 60_000);
});

describe("R1628 the posts moved on while the preview waited", () => {
  test("published in the meantime: that post keeps its words, the rest are saved", async () => {
    const c = await creator();
    const [a, b] = [await post(c, 2, { on: [c.ig] }), await post(c, 3, { on: [c.ig] })];
    const live = await words(a.id);
    const r = await send(c.session, null, ASK);
    await db.post.update({ where: { id: a.id }, data: { status: "published", publishedAt: new Date() } });
    await db.postTarget.updateMany({ where: { postId: a.id }, data: { platformStatus: "published" } });
    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(await words(a.id)).toEqual(live);
    expect((await words(b.id))[0]).toContain("[te-Latn]");
    expect(done.operation!.outcome).toBe("partial");
  }, 60_000);

  test("moved to another time in the meantime: the new time stays", async () => {
    const c = await creator();
    const p = await post(c, 2, { on: [c.ig] });
    const r = await send(c.session, null, ASK);
    await db.post.update({ where: { id: p.id }, data: { scheduledAt: inDays(5, 17) } });
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect((await stored(p.id)).scheduledAt).toEqual(inDays(5, 17));
  }, 60_000);

  test("edited by hand in the meantime: the creator's own words are never written over", async () => {
    const c = await creator();
    const p = await post(c, 2, { on: [c.ig] });
    const r = await send(c.session, null, ASK);
    await db.postTarget.updateMany({ where: { postId: p.id }, data: { caption: "My own words." } });
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(await words(p.id)).toEqual(["My own words."]);
  }, 60_000);

  test("undo leaves a caption that was edited after the change", async () => {
    const c = await creator();
    const [a, b] = [await post(c, 2, { on: [c.ig] }), await post(c, 3, { on: [c.ig] })];
    const was = await words(b.id);
    const r = await send(c.session, null, ASK);
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    await db.postTarget.updateMany({ where: { postId: a.id }, data: { caption: "Edited later." } });
    const u = await tasks.undoTask(c.session, r.task!.id, null);
    expect(u.operation!.undo).toMatchObject({ undone: 1, conflicts: 1 });
    expect(await words(a.id)).toEqual(["Edited later."]);
    expect(await words(b.id)).toEqual(was);
  }, 60_000);

  test("access taken back between the preview and the yes stops that account", async () => {
    const c = await creator();
    const p = await post(c, 2, { on: [c.yt] });
    const before = await words(p.id);
    const r = await send(c.session, null, ASK);
    await onlyIg(c);
    await code(tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 }));
    expect(await words(p.id)).toEqual(before);
  }, 60_000);
});
