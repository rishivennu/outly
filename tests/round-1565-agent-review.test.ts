/**
 * R1565 Outlly Agent 2.0, review fixes on a bulk change: accounts the agent may not use (M2), posts that were
 * already approved (M3), a retry under the right person (M1), a change that got stuck or ran twice (L3, L4), the
 * monthly count (L5), what can be undone (L8), archived posts (L9), captions written once (L10) and a post that
 * started going out (L11). Each case goes through the engine against the test database; the caption writer is
 * scripted in this file only (no model is called).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as realAdapt from "../lib/ai/adapt";
import { mayAutoRun } from "../lib/agent/settings-core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("../lib/agent/planner", () => ({ planRun: async () => ({ intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" }) }));
mock.module("../lib/agent/ai", () => ({ agentModel: async () => null }));

// The caption writer. "ai": it writes; "offline": no model answered; "held": it waits until the test lets it go.
const writer = { mode: "ai" as "ai" | "offline" | "held", calls: [] as string[], started: () => {}, release: () => {}, gate: Promise.resolve() };
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[] }) => {
    writer.calls.push(input.text);
    const source = writer.mode === "offline" ? "offline" : "ai";
    if (writer.mode === "held") {
      writer.started();
      await writer.gate;
    }
    return { core: input.text, items: input.platforms.map((p) => ({ platform: p, caption: `Written for ${p}: ${input.text}`, description: `Described for ${p}: ${input.text}`, title: `A title for ${p}`, hashtags: "#written", note: "" })), source };
  },
}));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let bulk: typeof import("../lib/agent/bulk");
let agentPosts: typeof import("../lib/agent/posts");
let settings: typeof import("../lib/agent/settings");
let usage: typeof import("../lib/agent/usage");
let encrypt: (s: string) => string;
const jobs: { name: string }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string) => void jobs.push({ name }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  bulk = await import("../lib/agent/bulk");
  agentPosts = await import("../lib/agent/posts");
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
const day = (days = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);
const tomorrow = (h: number) => new Date(day(1).getTime() + h * HOUR);
const ADD = `Add "${CTA}" to the captions of all scheduled posts tomorrow.`;
const OFF = "Unschedule all scheduled posts tomorrow";
const WRITE = "Write captions for all my posts with missing captions";
const WENT_AHEAD = "Your agent settings let me make small reversible edits without asking, so I went ahead.";
// R1574: the blocked post is its own count (never "skipped" or "already had it"), with a code the card and the "why" answer read.
const OFF_LIMITS = "This post goes to an account the agent isn't allowed to manage, so it was left as it is.";
const count = (s: string | null | undefined, needle: string) => (s ?? "").split(needle).length - 1;

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `R${t}`, email: `r1565-review-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1565-review-${t}`, name: "Agent review", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5, aiDaily: 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
async function post(c: Creator, at: Date | null, o: { status?: string; only?: "instagram"; words?: string; story?: string; requireApproval?: boolean } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1565-review/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, story: o.story ?? null, scheduledAt: at, requireApproval: o.requireApproval ?? false } });
  const words = o.words ?? `Caption of post ${n}.`;
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: words, platformStatus: "pending" } });
  if (!o.only) await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: words, platformStatus: "pending" } });
  return p;
}
const send = (c: Creator, conversationId: string | null, text: string) => engine.sendMessage(c.session, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });
const postRow = (id: string) => db.post.findUniqueOrThrow({ where: { id }, select: { status: true, scheduledAt: true, targets: { orderBy: { id: "asc" }, select: { platformStatus: true, caption: true, description: true } } } });
const opRow = (id: string) => db.agentOperation.findUniqueOrThrow({ where: { id } });
const rowsOf = (operationId: string) => db.agentOperationChange.findMany({ where: { operationId }, orderBy: { idx: "asc" } });
const igWords = async (postId: string) => (await db.postTarget.findFirst({ where: { postId, platform: "instagram" } }))?.caption ?? null;
const slots = (ownerId: string, opId: string) => db.featureUse.count({ where: { userId: ownerId, feature: "agent_run", ref: `op:${opId}` } });
const src = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");

describe("R1565 review M2: a move or an unschedule is for the whole post", () => {
  test("a post that also goes to an account the agent may not use is left on the schedule, and said", async () => {
    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id] } });
    const both = await post(c, tomorrow(9));
    const solo = await post(c, tomorrow(10), { only: "instagram" });
    const r = await send(c, null, OFF);
    expect(r.task!.action).toBe("unschedule");
    expect(r.task!.status).toBe("awaiting_approval");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 2, pending: 1, skipped: 0, blocked: 1 });
    const rows = await rowsOf(r.task!.operation!.id);
    expect(rows.find((x) => x.postId === both.id)).toMatchObject({ status: "skipped", code: "blocked_agent_permission", reason: OFF_LIMITS });
    expect(rows.find((x) => x.postId === solo.id)).toMatchObject({ status: "pending" });

    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    // R1574: one post changed and one blocked is a partial result, never "completed".
    expect(done.status).toBe("partial");
    expect(done.operation!.outcome).toBe("partial");
    expect(await postRow(solo.id)).toMatchObject({ status: "draft", scheduledAt: null });
    expect(await postRow(both.id)).toMatchObject({ status: "scheduled", scheduledAt: tomorrow(9) });
  }, 60_000);

  test("the same for a new time", async () => {
    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id] } });
    const both = await post(c, tomorrow(9));
    const solo = await post(c, tomorrow(10), { only: "instagram" });
    const r = await send(c, null, "Change the next five scheduled posts to 7 PM");
    expect(r.task!.action).toBe("reschedule");
    expect(r.task!.status).toBe("awaiting_approval");
    const rows = await rowsOf(r.task!.operation!.id);
    expect(rows.find((x) => x.postId === both.id)).toMatchObject({ status: "skipped", code: "blocked_agent_permission", reason: OFF_LIMITS });
    expect(rows.find((x) => x.postId === solo.id)).toMatchObject({ status: "pending" });
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect((await postRow(solo.id)).scheduledAt).toEqual(tomorrow(19));
    expect((await postRow(both.id)).scheduledAt).toEqual(tomorrow(9));
  }, 60_000);

  test("with every account allowed, both posts are in the change", async () => {
    const c = await creator();
    await post(c, tomorrow(9));
    await post(c, tomorrow(10), { only: "instagram" });
    const r = await send(c, null, OFF);
    expect(r.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2, skipped: 0 });
  }, 60_000);
});

describe("R1565 review M3: new words send an approved post back for approval, so the preview says how many", () => {
  async function approved(c: Creator, at: Date) {
    const p = await post(c, at, { requireApproval: true });
    await db.reviewRequest.create({ data: { postId: p.id, tokenHash: `r1565-review-${tag()}`, status: "approved", decidedAt: new Date(), expiresAt: new Date(Date.now() + DAY), createdById: null } });
    return p;
  }

  test("the count is in the reply and on the card, and nothing is said when no post was approved", async () => {
    const c = await creator();
    await approved(c, tomorrow(9));
    await post(c, tomorrow(10));
    // Waiting for approval, not approved yet: new words change nothing about that.
    await post(c, tomorrow(11), { requireApproval: true });
    const r = await send(c, null, ADD);
    expect(r.task!.status).toBe("awaiting_approval");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 3, pending: 3 });
    expect(r.task!.operation!.reapprove).toBe(1);
    expect(r.reply!.text).toContain("1 of these was already approved and will need approval again.");
    // Read again (a refresh), the card still says it.
    expect((await tasks.taskView(c.user.id, r.task!.id))!.operation!.reapprove).toBe(1);

    const d = await creator();
    await post(d, tomorrow(9));
    const plain = await send(d, null, ADD);
    expect(plain.task!.operation!.reapprove).toBe(0);
    expect(plain.reply!.text).not.toContain("approval again");
    // A new time is not new words: the approval stands, so nothing is said.
    const e = await creator();
    await approved(e, tomorrow(9));
    const moved = await send(e, null, "Change the next five scheduled posts to 7 PM");
    expect(moved.task!.operation!.reapprove).toBe(0);
  }, 60_000);

  test("it is never done without a yes: the auto-run level waits when an approval would be reset", async () => {
    const on = { autonomy: "auto_reversible" as const, autoMaxPosts: 10 };
    expect(mayAutoRun(on, { action: "append_caption", risk: "reversible", posts: 2 })).toBe(true);
    expect(mayAutoRun(on, { action: "append_caption", risk: "reversible", posts: 2, reapprove: 0 })).toBe(true);
    expect(mayAutoRun(on, { action: "append_caption", risk: "reversible", posts: 2, reapprove: 1 })).toBe(false);

    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { autonomy: "auto_reversible" });
    const p = await approved(c, tomorrow(9));
    const r = await send(c, null, ADD);
    expect(r.task!.status).toBe("awaiting_approval");
    expect(r.reply!.text).not.toContain(WENT_AHEAD);
    expect(r.reply!.text).toContain("will need approval again");
    expect(count(await igWords(p.id), CTA)).toBe(0);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, autoApproved: true } })).toBe(0);

    // The same workspace setting with no approved post in the change does go ahead.
    const d = await creator();
    await settings.saveAgentSettings(d.user.id, d.user.id, { autonomy: "auto_reversible" });
    const q = await post(d, tomorrow(9));
    const ran = await send(d, null, ADD);
    expect(ran.reply!.text).toContain(WENT_AHEAD);
    expect(count(await igWords(q.id), CTA)).toBe(1);
  }, 60_000);
});

describe("R1565 review L3, L4, L5: a change that stopped half way, and the monthly count", () => {
  test("a change left in 'verifying' is finished by the next run and by the sweep, and keeps what it counted", async () => {
    const c = await creator();
    const p = await post(c, tomorrow(9), { only: "instagram" });
    const r = await send(c, null, ADD);
    const opId = r.task!.operation!.id;
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect((await opRow(opId)).status).toBe("completed");

    const stuck = () => db.$transaction([db.agentOperation.update({ where: { id: opId }, data: { status: "verifying", finishedAt: null, leaseUntil: null } }), db.agentTask.update({ where: { id: r.task!.id }, data: { status: "verifying", finishedAt: null } })]);
    await stuck();
    await bulk.runOperation(c.user.id, opId, { budgetMs: 5_000 });
    expect(await opRow(opId)).toMatchObject({ status: "completed", changed: 1, failed: 0 });
    expect((await opRow(opId)).finishedAt).not.toBeNull();
    expect((await tasks.taskView(c.user.id, r.task!.id))!.status).toBe("completed");

    await stuck();
    expect(await bulk.sweepOperations(new Date(Date.now() + 60_000), Date.now() + 20_000)).toBeGreaterThanOrEqual(1);
    expect((await opRow(opId)).status).toBe("completed");
    expect(count(await igWords(p.id), CTA)).toBe(1);
    expect(await slots(c.user.id, opId)).toBe(1);
  }, 60_000);

  test("a row is written once: only a row still pending is marked, and a retry runs as the person who asked", () => {
    const code = src("lib/agent/bulk.ts");
    expect(code).toContain('await db.agentOperationChange.updateMany({ where: { id: { in: rows.map((r) => r.id) }, status: "pending" }, data: { status: m.status');
    expect(code).toContain("await runAsApiPrincipal(user, () => retryTarget(op.ownerId, targetId));");
    // Taking a post off the schedule no longer goes through the composer's unschedule, which can cancel a post that is going out.
    expect(code).not.toMatch(/import \{[^}]*unschedulePost[^}]*\} from/);
    expect(code).not.toContain("unschedulePost(");
  });

  test("a change that was made and then undone keeps its monthly task; one that never changed anything gives it back", async () => {
    const c = await creator();
    await post(c, tomorrow(9), { only: "instagram" });
    const r = await send(c, null, ADD);
    const opId = r.task!.operation!.id;
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(await slots(c.user.id, opId)).toBe(1);
    await tasks.undoTask(c.session, r.task!.id, null);
    // The change is finished once more with nothing applied any longer (a retry, a runner picked up late).
    await db.agentOperation.update({ where: { id: opId }, data: { status: "verifying", finishedAt: null, leaseUntil: null } });
    await bulk.runOperation(c.user.id, opId, { budgetMs: 5_000 });
    expect(await slots(c.user.id, opId)).toBe(1);

    // Edited between the preview and the yes: nothing is changed, so the task goes back.
    const d = await creator();
    const q = await post(d, tomorrow(9), { only: "instagram" });
    const s = await send(d, null, ADD);
    await db.postTarget.updateMany({ where: { postId: q.id }, data: { caption: "Edited by hand since." } });
    const done = await tasks.approveTask(d.session, s.task!.id, { budgetMs: 20_000 });
    expect(done.operation!.counts.changed).toBe(0);
    expect(await slots(d.user.id, s.task!.operation!.id)).toBe(0);
  }, 60_000);

  test("a retry is the same task: it never takes a second one, in the same month or a later one", async () => {
    const c = await creator();
    await post(c, tomorrow(9), { only: "instagram" });
    const r = await send(c, null, ADD);
    const opId = r.task!.operation!.id;
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    const who = await tasks.whoOf(c.session);
    const fail = async () => {
      await db.agentOperationChange.updateMany({ where: { operationId: opId }, data: { status: "failed", reason: "The save didn't go through." } });
      await db.agentOperation.update({ where: { id: opId }, data: { status: "failed", failed: 1, changed: 0 } });
    };

    await fail();
    expect(await usage.holdsAgentRun(c.user.id, `op:${opId}`)).toBe(true);
    await bulk.retryFailed(who, opId);
    await bulk.runOperation(c.user.id, opId, { budgetMs: 5_000 });
    expect(await slots(c.user.id, opId)).toBe(1);

    // The yes was last month: the retry still finds it.
    await fail();
    await db.featureUse.updateMany({ where: { userId: c.user.id, feature: "agent_run", ref: `op:${opId}` }, data: { period: "2020-01" } });
    await bulk.retryFailed(who, opId);
    expect(await slots(c.user.id, opId)).toBe(1);
    expect(await db.featureUse.count({ where: { userId: c.user.id, feature: "agent_run" } })).toBe(1);
    expect(await usage.holdsAgentRun(c.user.id, "op:none")).toBe(false);
  }, 60_000);
});

describe("R1565 review L8, L9, L11", () => {
  test("the card knows which changes can be put back: words and times can, an unschedule can't", async () => {
    const c = await creator();
    await post(c, tomorrow(9));
    const add = await send(c, null, ADD);
    expect(add.task!.operation!.undoable).toBe(true);
    const off = await send(c, null, OFF);
    expect(off.task!.operation!.risk).toBe("reversible");
    expect(off.task!.operation!.undoable).toBe(false);
    const card = src("components/agent/TaskCard.tsx");
    expect(card).toContain("op.undoable === false && <p");
    expect(card).toContain("This one can't be undone from here.</p>");
  }, 60_000);

  test("stopping an unschedule from the chat doesn't promise an undo; stopping a caption change does", async () => {
    const stop = async (ask: string) => {
      const c = await creator();
      for (let i = 0; i < 45; i++) await post(c, new Date(tomorrow(1).getTime() + i * 60_000), { only: "instagram" });
      const r = await send(c, null, ask);
      await tasks.approveTask(c.session, r.task!.id, { confirmed: true, budgetMs: 1 });
      return (await send(c, r.task!.conversationId, "cancel")).reply!.text;
    };
    const words = await stop(ADD);
    expect(words).toContain("Stopped.");
    expect(words).toContain("You can undo what was changed.");
    const off = await stop(OFF);
    expect(off).toContain("Stopped.");
    expect(off).not.toContain("undo");
  }, 100_000);

  test("an archived or deleted post is not read by its id", async () => {
    const c = await creator();
    const live = await post(c, tomorrow(9));
    const archived = await post(c, tomorrow(10));
    await db.post.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    const who = await tasks.whoOf(c.session);
    expect((await agentPosts.getPost(who, live.id))?.id).toBe(live.id);
    expect(await agentPosts.getPost(who, archived.id)).toBeNull();
  }, 60_000);

  test("unschedule: a booked post becomes a draft, and one that started going out after the preview is left alone", async () => {
    const c = await creator();
    const stays = await post(c, tomorrow(9));
    const going = await post(c, tomorrow(10));
    const r = await send(c, null, OFF);
    expect(r.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2 });
    await db.post.update({ where: { id: going.id }, data: { status: "publishing" } });
    const before = await postRow(going.id);
    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(done.operation!.counts).toMatchObject({ changed: 1, failed: 0 });
    expect(await postRow(stays.id)).toMatchObject({ status: "draft", scheduledAt: null });
    // Not a draft, not cancelled: every destination is as it was.
    expect(await postRow(going.id)).toEqual(before);
    const row = (await rowsOf(r.task!.operation!.id)).find((x) => x.postId === going.id)!;
    expect(row.status).not.toBe("applied");
    expect(row.appliedAt).toBeNull();
  }, 60_000);
});

describe("R1565 review L10: captions are written once", () => {
  const bare = (c: Creator, n: number) => post(c, tomorrow(9 + n), { only: "instagram", words: "", story: `Story number ${n} about the sale.` });
  const NOW = "Those captions are being written right now. Ask again in a moment.";
  const ELSEWHERE = "Captions for these posts are already written and waiting for a yes in another chat. Approve or cancel them there first.";

  test("the same ask from two tabs at the same moment writes and charges once", async () => {
    writer.mode = "ai";
    const c = await creator();
    await bare(c, 0);
    await bare(c, 1);
    const w0 = writer.calls.length;
    const [a, b] = await Promise.all([send(c, null, WRITE), send(c, null, WRITE)]);
    expect(writer.calls.length).toBe(w0 + 2);
    const texts = [a.reply!.text, b.reply!.text];
    expect(texts.filter((t) => t.includes(NOW)).length).toBe(1);
    const won = [a, b].find((x) => x.task!.status === "awaiting_approval")!;
    expect(won.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2 });
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, kind: "generate_captions" } })).toBe(1);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, status: "preparing" } })).toBe(0);

    // A third ask from another chat finds them written and does not write them again.
    const late = await send(c, null, WRITE);
    expect(late.reply!.text).toContain(ELSEWHERE);
    expect(writer.calls.length).toBe(w0 + 2);
    // The yes in the chat that holds them saves them.
    const yes = await send(c, won.task!.conversationId, "yes");
    expect(yes.task!.status).toBe("completed");
  }, 60_000);

  test("nothing to show leaves no claim behind, so the next ask starts fresh", async () => {
    const c = await creator();
    await bare(c, 0);
    writer.mode = "offline";
    const none = await send(c, null, WRITE);
    writer.mode = "ai";
    expect(none.reply!.text).toContain("couldn't write it");
    // What is kept is the record of why (finished, holding no key), never a claim or a preview.
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, status: { in: ["preparing", "preview"] } } })).toBe(0);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, idemKey: { not: null } } })).toBe(0);
    const again = await send(c, null, WRITE);
    expect(again.task!.status).toBe("awaiting_approval");
  }, 60_000);

  test("a writer that died is replaced after two minutes, and its late answer is not shown as a second preview", async () => {
    const c = await creator();
    await bare(c, 0);
    writer.mode = "held";
    let release = () => {};
    writer.gate = new Promise<void>((r) => (release = r));
    const started = new Promise<void>((r) => (writer.started = r));
    const slow = send(c, null, WRITE);
    await started;
    writer.mode = "ai";
    const claim = await db.agentOperation.findFirstOrThrow({ where: { ownerId: c.user.id, status: "preparing" } });
    // Still fresh: a second ask waits.
    expect((await send(c, null, WRITE)).reply!.text).toContain(NOW);
    // Two minutes on, nobody is writing: the next ask takes over.
    await db.agentOperation.update({ where: { id: claim.id }, data: { createdAt: new Date(Date.now() - 180_000) } });
    const taken = await send(c, null, WRITE);
    expect(taken.task!.status).toBe("awaiting_approval");
    expect(taken.task!.operation!.id).not.toBe(claim.id);
    release();
    const late = await slow;
    expect(late.reply!.text).toContain(NOW);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, status: "preview" } })).toBe(1);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, status: "preparing" } })).toBe(0);
  }, 60_000);

  const taskRow = (id: string) => db.agentTask.findUniqueOrThrow({ where: { id } });
  const asOwner = (c: Creator) => ({ actorId: c.user.id, role: "owner" as const });
  /** An editor of the workspace with every account: reaches only the tasks they started. */
  async function editorOf(c: Creator) {
    const t = tag();
    const mate = await db.user.create({ data: { name: `M${t}`, email: `r1565-review-mate-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
    await db.teamMember.create({ data: { ownerId: c.user.id, userId: mate.id, email: mate.email, role: "editor", accountIds: null, status: "active", tokenHash: `r1565-review-${t}` } });
    return { id: c.user.id, role: "editor", scope: null, actor: { id: mate.id, name: mate.name, email: mate.email }, timezone: "UTC" } as unknown as Session;
  }

  test("re-review M-a: deleting the chat closes its waiting captions, and the same ask is answered again without a second writing", async () => {
    writer.mode = "ai";
    const c = await creator();
    const posts = [await bare(c, 0), await bare(c, 1)];
    const first = await send(c, null, WRITE);
    expect(first.task!.status).toBe("awaiting_approval");
    const opId = first.task!.operation!.id;
    const w = writer.calls.length;
    // While the chat is there, another chat is told where they wait.
    expect((await send(c, null, WRITE)).reply!.text).toContain(ELSEWHERE);

    await engine.deleteConversation(c.user.id, first.task!.conversationId!, asOwner(c));
    expect((await taskRow(first.task!.id)).status).toBe("cancelled");
    expect(await opRow(opId)).toMatchObject({ status: "superseded", idemKey: null });

    const again = await send(c, null, WRITE);
    expect(again.reply!.text).not.toContain(ELSEWHERE);
    expect(again.task!.status).toBe("awaiting_approval");
    expect(again.task!.id).not.toBe(first.task!.id);
    // Written a moment ago for the same unchanged posts: the same words are shown again, nothing is written twice.
    expect(again.task!.operation!.id).toBe(opId);
    expect(again.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2 });
    expect(writer.calls.length).toBe(w);
    expect((await taskRow(first.task!.id)).operationId).toBeNull();
    const yes = await send(c, again.task!.conversationId, "yes");
    expect(yes.task!.status).toBe("completed");
    for (const p of posts) expect(await igWords(p.id)).toStartWith("Written for instagram");
  }, 90_000);

  test("re-review M-a: captions closed with their chat more than ten minutes ago are written fresh", async () => {
    writer.mode = "ai";
    const c = await creator();
    await bare(c, 0);
    const first = await send(c, null, WRITE);
    const opId = first.task!.operation!.id;
    await engine.deleteConversation(c.user.id, first.task!.conversationId!, asOwner(c));
    await db.agentOperation.update({ where: { id: opId }, data: { updatedAt: new Date(Date.now() - 11 * 60_000) } });
    const w = writer.calls.length;
    const again = await send(c, null, WRITE);
    expect(again.task!.status).toBe("awaiting_approval");
    expect(again.task!.operation!.id).not.toBe(opId);
    expect(writer.calls.length).toBe(w + 1);
    expect((await opRow(opId)).status).toBe("superseded");
  }, 60_000);

  test("re-review M-a: a preview left behind by a chat that is gone no longer blocks its posts", async () => {
    writer.mode = "ai";
    const c = await creator();
    await bare(c, 0);
    const first = await send(c, null, WRITE);
    const opId = first.task!.operation!.id;
    // The state a chat deleted before this fix left: the task still waits, the preview still holds the key.
    await db.agentConversation.delete({ where: { id: first.task!.conversationId! } });
    expect((await opRow(opId)).status).toBe("preview");
    expect((await taskRow(first.task!.id)).status).toBe("awaiting_approval");
    const again = await send(c, null, WRITE);
    expect(again.reply!.text).not.toContain(ELSEWHERE);
    expect(again.task!.status).toBe("awaiting_approval");
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, status: "preview" } })).toBe(1);
    // A closed task's preview (cancelled from its card) gives way the same way.
    const d = await creator();
    await bare(d, 0);
    const held = await send(d, null, WRITE);
    await db.agentTask.update({ where: { id: held.task!.id }, data: { status: "cancelled" } });
    const next = await send(d, null, WRITE);
    expect(next.reply!.text).not.toContain(ELSEWHERE);
    expect(next.task!.status).toBe("awaiting_approval");
  }, 90_000);

  test("re-review M-a: captions waiting under a task the asker can't open don't block them, and stay the other person's", async () => {
    writer.mode = "ai";
    const c = await creator();
    const editor = await editorOf(c);
    const p = await bare(c, 0);
    const mine = await send(c, null, WRITE);
    const opId = mine.task!.operation!.id;
    const w = writer.calls.length;
    const theirs = await engine.sendMessage(editor, null, { text: WRITE, clientKey: key() }, { budgetMs: 20_000 });
    expect(theirs.reply!.text).not.toContain(ELSEWHERE);
    expect(theirs.task!.status).toBe("awaiting_approval");
    expect(theirs.task!.operation!.id).not.toBe(opId);
    expect(writer.calls.length).toBe(w + 1);
    // The owner's preview was not touched: it still waits, and the owner's yes saves it.
    expect((await opRow(opId)).status).toBe("preview");
    expect((await taskRow(mine.task!.id)).status).toBe("awaiting_approval");
    const yes = await send(c, mine.task!.conversationId, "yes");
    expect(yes.task!.status).toBe("completed");
    expect(await igWords(p.id)).toStartWith("Written for instagram");

    // The other way round the owner can open the editor's task, so is told where the captions wait.
    const d = await creator();
    const editorD = await editorOf(d);
    await bare(d, 0);
    const first = await engine.sendMessage(editorD, null, { text: WRITE, clientKey: key() }, { budgetMs: 20_000 });
    expect(first.task!.status).toBe("awaiting_approval");
    const w2 = writer.calls.length;
    expect((await send(d, null, WRITE)).reply!.text).toContain(ELSEWHERE);
    expect(writer.calls.length).toBe(w2);
    expect((await opRow(first.task!.operation!.id)).status).toBe("preview");
  }, 90_000);

  test("re-review 4: the sweep closes a writing claim that is ten minutes old, and leaves a fresh one", async () => {
    const c = await creator();
    const claim = (ago: number) =>
      db.agentOperation.create({ data: { ownerId: c.user.id, actorId: c.user.id, kind: "generate_captions", params: "{}", scope: "{}", summary: "Write captions", risk: "reversible", status: "preparing", idemKey: `gen:${tag()}`, matched: 1, total: 0, createdAt: new Date(Date.now() - ago) } });
    const old = await claim(11 * 60_000);
    const fresh = await claim(60_000);
    await bulk.sweepOperations(new Date(), Date.now() + 5_000);
    expect(await opRow(old.id)).toMatchObject({ status: "superseded", idemKey: null });
    expect(await opRow(fresh.id)).toMatchObject({ status: "preparing", idemKey: fresh.idemKey });
  }, 60_000);

  test("re-review 5: a lookup that asks 'which post?' in between does not make the captions be written twice", async () => {
    writer.mode = "ai";
    const c = await creator();
    const posts = [await bare(c, 0), await bare(c, 1)];
    await post(c, new Date(Date.now() - 2 * DAY), { status: "published", only: "instagram", words: "Beach morning walk" });
    await post(c, new Date(Date.now() - DAY), { status: "published", only: "instagram", words: "Beach evening walk" });
    const first = await send(c, null, WRITE);
    expect(first.task!.status).toBe("awaiting_approval");
    expect(first.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2 });
    const conv = first.task!.conversationId!;
    const opId = first.task!.operation!.id;
    const w = writer.calls.length;

    const which = await send(c, conv, "Show the numbers for my post about beach");
    expect(which.task!.status).toBe("awaiting_clarification");
    expect(which.reply!.text).toBe('2 posts match "beach". Which one?');
    // A question that only reads leaves the written captions waiting.
    expect((await opRow(opId)).status).toBe("preview");

    const again = await send(c, conv, WRITE);
    expect(again.task!.status).toBe("awaiting_approval");
    expect(again.task!.operation!.id).toBe(opId);
    expect(again.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2 });
    expect(writer.calls.length).toBe(w);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id, kind: "generate_captions" } })).toBe(1);
    expect((await taskRow(which.task!.id)).status).toBe("cancelled");
    const yes = await send(c, conv, "yes");
    expect(yes.task!.id).toBe(again.task!.id);
    expect(yes.task!.status).toBe("completed");
    for (const p of posts) expect(await igWords(p.id)).toStartWith("Written for instagram");

    // A post edited in between is a different request: those are written again.
    const d = await creator();
    const [one] = [await bare(d, 0)];
    const a = await send(d, null, WRITE);
    await engine.deleteConversation(d.user.id, a.task!.conversationId!, asOwner(d));
    await db.post.update({ where: { id: one.id }, data: { story: "A new story about the launch." } });
    const w2 = writer.calls.length;
    const b = await send(d, null, WRITE);
    expect(b.task!.operation!.id).not.toBe(a.task!.operation!.id);
    expect(writer.calls.length).toBe(w2 + 1);
  }, 120_000);
});
