/**
 * R1565 Outlly Agent 2.0, review fixes: who may read, approve, undo, retry or stop a task, and who may change what
 * the agent remembers. A team member reaches only the tasks they started (the owner and a manager with every account
 * reach all of them), an editor never starts a retry (a retry publishes), and a message sent twice is one turn.
 * Each case goes through the engine and the card actions against the test database.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isLocked, LOCKED_TEXT, reapproveText, stopText } from "../components/agent/task-card-core";
import { hasSecretDetails } from "../lib/agent/policy-core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("../lib/agent/planner", () => ({ planRun: async () => ({ intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" }) }));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let settings: typeof import("../lib/agent/settings");
let encrypt: (s: string) => string;
const jobs: { name: string }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string) => void jobs.push({ name }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  settings = await import("../lib/agent/settings");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CTA = "Try it free at outlly.com";
const SENTENCE = `Add "${CTA}" in captions of all scheduled posts of this week.`;
const RETRY_ROLE = "Editors can't publish. Ask the owner or a manager to retry it.";
const MEMORY_ROLE = "Editors can't change what the agent remembers. Ask the owner or a manager.";
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;
const weekStart = (now = new Date()) => {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY);
};
/** A time inside this week that is still to come where it can be (the week's last hours). */
const thisWeek = (n: number) => new Date(weekStart().getTime() + 7 * DAY - (n + 1) * HOUR);
const count = (s: string | null | undefined, needle: string) => (s ?? "").split(needle).length - 1;

/** An owner, and one team member (`mate`) seen under four sets of rights. */
async function workspace(mateRole: "editor" | "manager" = "editor") {
  const t = tag();
  const user = await db.user.create({ data: { name: `O${t}`, email: `r1565-roles-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const mate = await db.user.create({ data: { name: `M${t}`, email: `r1565-mate-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1565-roles-${t}`, name: "Agent roles", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  await db.teamMember.create({ data: { ownerId: user.id, userId: mate.id, email: mate.email, role: mateRole, accountIds: null, status: "active", tokenHash: `r1565-roles-${t}` } });
  const actor = { id: mate.id, name: mate.name, email: mate.email };
  const as = (role: string, scope: string[] | null, member: boolean) => ({ id: user.id, role, scope, actor: member ? actor : null, timezone: "UTC" }) as unknown as Session;
  return { user, mate, ig, yt, t, owner: as("owner", null, false), editor: as("editor", [ig.id], true), editorAll: as("editor", null, true), manager: as("manager", null, true), managerIg: as("manager", [ig.id], true) };
}
type Space = Awaited<ReturnType<typeof workspace>>;

let seq = 0;
async function post(c: Space, at: Date, o: { status?: string; only?: "instagram" } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1565-roles/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, scheduledAt: at } });
  const platformStatus = status === "failed" ? "failed" : "pending";
  const fail = status === "failed" ? { errorCode: "PLATFORM_ERROR", errorMessage: "The platform did not answer." } : {};
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `Caption of post ${n}.`, platformStatus, ...fail } });
  if (!o.only) await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: `Caption of post ${n}.`, platformStatus, ...fail } });
  return p;
}
const snapshot = (ownerId: string) =>
  db.post.findMany({ where: { userId: ownerId }, orderBy: { id: "asc" }, select: { id: true, status: true, scheduledAt: true, targets: { orderBy: { id: "asc" }, select: { id: true, caption: true, description: true, hashtags: true, platformStatus: true } } } });
const ytWords = async (postId: string) => (await db.postTarget.findFirst({ where: { postId, platform: "youtube" } }))?.description ?? null;
const igWords = async (postId: string) => (await db.postTarget.findFirst({ where: { postId, platform: "instagram" } }))?.caption ?? null;
const send = (who: Session, conversationId: string | null, text: string) => engine.sendMessage(who, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });
const opRow = (id: string) => db.agentOperation.findUniqueOrThrow({ where: { id } });
const taskRow = (id: string) => db.agentTask.findUniqueOrThrow({ where: { id } });
const cta = async (ownerId: string) => (await settings.getAgentSettings(ownerId)).preferences.cta;

describe("R1565 review H1: a task belongs to the person who started it", () => {
  test("who reaches every task and who reaches only their own", async () => {
    const c = await workspace();
    expect(tasks.reachOf(c.owner)).toEqual({});
    expect(tasks.reachOf(c.manager)).toEqual({});
    expect(tasks.reachOf(c.managerIg)).toEqual({ actorId: c.mate.id });
    expect(tasks.reachOf(c.editorAll)).toEqual({ actorId: c.mate.id });
    expect(tasks.reachOf(c.editor)).toEqual({ actorId: c.mate.id });
    // The workspace bar narrows `scope` for the owner too; what they may work on at all is `baseScope`.
    expect(tasks.reachOf({ ...(c.owner as unknown as Record<string, unknown>), scope: [c.ig.id], baseScope: null } as unknown as Session)).toEqual({});
    expect(tasks.reachOf({ ...(c.manager as unknown as Record<string, unknown>), scope: null, baseScope: [c.ig.id] } as unknown as Session)).toEqual({ actorId: c.mate.id });
  });

  test("a member can't read, approve, undo, retry, continue, stop or poll the owner's change; the owner and a full manager can", async () => {
    const c = await workspace("manager");
    const posts = [await post(c, thisWeek(1)), await post(c, thisWeek(0))];
    const r = await send(c.owner, null, SENTENCE);
    const id = r.task!.id;
    expect(r.task!.status).toBe("awaiting_approval");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2, total: 4 });
    const before = await snapshot(c.user.id);

    const gone = { status: 404, code: "NOT_FOUND" };
    for (const who of [c.editor, c.editorAll, c.managerIg]) {
      await expect(tasks.taskChanges(who, id, {})).rejects.toMatchObject(gone);
      await expect(tasks.approveTask(who, id, { budgetMs: 20_000 })).rejects.toMatchObject(gone);
      await expect(tasks.undoTask(who, id, null)).rejects.toMatchObject(gone);
      await expect(tasks.retryTask(who, id)).rejects.toMatchObject(gone);
      await expect(tasks.continueTask(who, id)).rejects.toMatchObject(gone);
      await expect(tasks.cancelTask(who, id)).rejects.toMatchObject(gone);
      await expect(tasks.advanceTask(who, id)).rejects.toMatchObject(gone);
      expect(await tasks.taskView(c.user.id, id, tasks.reachOf(who))).toBeNull();
    }
    expect(await snapshot(c.user.id)).toEqual(before);
    expect((await opRow(r.task!.operation!.id)).status).toBe("preview");
    expect((await taskRow(id)).status).toBe("awaiting_approval");

    // A manager with every account reads it, and the owner's yes still works.
    expect((await tasks.taskChanges(c.manager, id, {})).lines.length).toBe(4);
    const done = await tasks.approveTask(c.owner, id, { budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    for (const p of posts) expect(count(await ytWords(p.id), CTA)).toBe(1);

    // The change is made: a member still can't put it back, a full manager can.
    await expect(tasks.undoTask(c.editorAll, id, null)).rejects.toMatchObject(gone);
    for (const p of posts) expect(count(await ytWords(p.id), CTA)).toBe(1);
    const undone = await tasks.undoTask(c.manager, id, null);
    // Counted in posts: both posts, each on both platforms.
    expect(undone.operation!.undo).toMatchObject({ undone: 2, conflicts: 0, skipped: 0 });
    for (const p of posts) expect(count(await ytWords(p.id), CTA)).toBe(0);
  }, 90_000);

  test("yes, undo, retry and cancel typed in the chat by a member never act on the owner's change", async () => {
    const c = await workspace();
    const posts = [await post(c, thisWeek(1)), await post(c, thisWeek(0))];
    const r = await send(c.owner, null, SENTENCE);
    const conv = r.task!.conversationId!;
    const opId = r.task!.operation!.id;
    const before = await snapshot(c.user.id);

    for (const word of ["yes", "cancel"]) {
      await send(c.editorAll, conv, word).catch(() => null);
      expect((await opRow(opId)).status).toBe("preview");
      expect((await taskRow(r.task!.id)).status).toBe("awaiting_approval");
    }
    expect(await snapshot(c.user.id)).toEqual(before);

    const yes = await send(c.owner, conv, "yes");
    expect(yes.task!.id).toBe(r.task!.id);
    expect(yes.task!.status).toBe("completed");
    for (const p of posts) expect(count(await ytWords(p.id), CTA)).toBe(1);

    for (const word of ["undo that", "try again", "cancel"]) {
      await send(c.editorAll, conv, word).catch(() => null);
      const op = await opRow(opId);
      expect(op.status).toBe("completed");
      expect(op.undoneAt).toBeNull();
    }
    for (const p of posts) expect(count(await ytWords(p.id), CTA)).toBe(1);
  }, 90_000);

  test("a chat shows each person the task cards they may reach", async () => {
    const c = await workspace();
    await post(c, thisWeek(1));
    const mine = await post(c, thisWeek(0), { only: "instagram" });
    const r = await send(c.owner, null, SENTENCE);
    const conv = r.task!.conversationId!;
    const ids = async (reach?: import("../lib/agent/task").Reach) => (await engine.conversationView(c.user.id, conv, reach)).tasks!.map((t) => t.id).sort();

    expect(await ids()).toEqual([r.task!.id]);
    expect(await ids(tasks.reachOf(c.owner))).toEqual([r.task!.id]);
    expect(await ids(tasks.reachOf(c.manager))).toEqual([r.task!.id]);
    expect(await ids(tasks.reachOf(c.editor))).toEqual([]);
    expect(await ids(tasks.reachOf(c.managerIg))).toEqual([]);

    // The member's own request in the same chat: a task of their own, on the one post they may see.
    const own = await send(c.editor, conv, SENTENCE);
    expect(own.task!.id).not.toBe(r.task!.id);
    expect(own.task!.operation!.counts).toMatchObject({ posts: 1, pending: 1, total: 1 });
    expect(await ids(tasks.reachOf(c.editor))).toEqual([own.task!.id]);
    expect(await ids(tasks.reachOf(c.owner))).toEqual([r.task!.id, own.task!.id].sort());

    // Their yes approves theirs, and only theirs.
    const yes = await send(c.editor, conv, "yes");
    expect(yes.task!.id).toBe(own.task!.id);
    expect(yes.task!.status).toBe("completed");
    expect(count(await igWords(mine.id), CTA)).toBe(1);
    expect((await opRow(r.task!.operation!.id)).status).toBe("preview");
  }, 90_000);
});

describe("R1565 review H1: an editor never starts a retry", () => {
  test("asked in the chat, the editor is told before any card exists; the owner's ask makes a preview", async () => {
    const c = await workspace();
    await post(c, new Date(Date.now() - DAY), { status: "failed" });
    const before = await snapshot(c.user.id);
    const jobs0 = jobs.length;

    const no = await send(c.editorAll, null, "Retry the failed posts");
    expect(no.reply!.text).toContain(RETRY_ROLE);
    expect(no.run).toBeNull();
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);
    expect(await db.agentTask.count({ where: { ownerId: c.user.id, status: "awaiting_approval" } })).toBe(0);

    const ok = await send(c.owner, null, "Retry the failed posts");
    expect(ok.task!.status).toBe("awaiting_approval");
    expect(ok.task!.decideOnly).toBe(true);
    expect(ok.task!.operation!.undoable).toBe(false);
    expect(await snapshot(c.user.id)).toEqual(before);
    expect(jobs.length).toBe(jobs0);
  }, 60_000);

  test("a retry the person started as a manager can't be approved, retried or continued once they are an editor", async () => {
    const c = await workspace("manager");
    await post(c, new Date(Date.now() - DAY), { status: "failed" });
    const asked = await send(c.manager, null, "Retry the failed posts");
    const id = asked.task!.id;
    expect(asked.task!.status).toBe("awaiting_approval");
    expect((await taskRow(id)).actorId).toBe(c.mate.id);
    const before = await snapshot(c.user.id);
    const jobs0 = jobs.length;

    const role = { status: 403, code: "ROLE", message: RETRY_ROLE };
    await expect(tasks.approveTask(c.editorAll, id, { confirmed: true })).rejects.toMatchObject(role);
    await expect(tasks.retryTask(c.editorAll, id)).rejects.toMatchObject(role);
    await expect(tasks.continueTask(c.editorAll, id)).rejects.toMatchObject(role);
    const said = await send(c.editorAll, asked.task!.conversationId!, "yes");
    expect(said.reply!.text).toContain(RETRY_ROLE);

    expect((await opRow(asked.task!.operation!.id)).status).toBe("preview");
    expect(await snapshot(c.user.id)).toEqual(before);
    expect(jobs.length).toBe(jobs0);
    // Reading it and cancelling it stay theirs.
    expect((await tasks.taskChanges(c.editorAll, id, {})).lines.length).toBeGreaterThan(0);
    expect((await tasks.cancelTask(c.editorAll, id)).status).toBe("cancelled");
  }, 60_000);

  test("the card: no Approve, Continue or Retry for a person who can't start it, and Stop only promises an undo that exists", () => {
    expect(isLocked({ decideOnly: true }, false)).toBe(true);
    expect(isLocked({ decideOnly: true }, true)).toBe(false);
    expect(isLocked({ decideOnly: false }, false)).toBe(false);
    expect(isLocked({}, false)).toBe(false);
    expect(LOCKED_TEXT).toBe("Only the owner or a manager can start this change.");
    expect(stopText(true)).toBe("Stopped. Posts already changed stay changed; you can undo them.");
    expect(stopText(undefined)).toBe(stopText(true));
    expect(stopText(false)).toBe("Stopped. Posts already changed stay changed.");
    expect(reapproveText(0)).toBe("");
    expect(reapproveText(undefined)).toBe("");
    expect(reapproveText(1)).toBe("1 of these was already approved and will need approval again.");
    expect(reapproveText(3)).toBe("3 of these were already approved and will need approval again.");

    const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
    expect(read("components/agent/ChatThread.tsx")).toContain("<TaskCard task={task} disabled={sayDisabled || !!sending} canDecide={canDecide}");
    const card = read("components/agent/TaskCard.tsx");
    expect(card).toContain("const locked = isLocked(task, canDecide);");
    expect(card).toContain("{op.canRetry && !locked && (");
    expect(card).toContain("stopText(op.undoable)");
    expect(card).not.toContain("you can undo them");
    expect(read("components/agent/AgentView.tsx")).toContain("stopText(taskToStop.operation?.undoable)");
    expect(read("app/api/agent/conversations/[id]/route.ts")).toContain("conversationView(user.id, params.id, reachOf(user))");
  });
});

describe("R1565 review M4: what the agent remembers is the owner's or a manager's to change", () => {
  test("an editor can read it and can't save or forget it; a manager can", async () => {
    const c = await workspace();
    expect((await send(c.owner, null, "Remember this CTA: Link in bio")).reply!.text).toContain("Saved.");
    expect(await cta(c.user.id)).toBe("Link in bio");

    const save = await send(c.editorAll, null, "Remember this CTA: Buy from my shop");
    expect(save.reply!.text).toBe(MEMORY_ROLE);
    const forget = await send(c.editorAll, null, "Forget my CTA");
    expect(forget.reply!.text).toBe(MEMORY_ROLE);
    const all = await send(c.editorAll, null, "Forget everything you remember");
    expect(all.reply!.text).toBe(MEMORY_ROLE);
    expect(await cta(c.user.id)).toBe("Link in bio");
    const show = await send(c.editorAll, null, "What do you remember?");
    expect(show.reply!.text).toContain("Link in bio");

    await send(c.manager, null, "Remember this CTA: Shop the sale");
    expect(await cta(c.user.id)).toBe("Shop the sale");
  }, 60_000);

  test("a password, a card or an ID number is never saved, by anyone; an email or a phone number is a fair CTA", async () => {
    const c = await workspace();
    await send(c.owner, null, "Remember this CTA: Link in bio");
    const secret = await send(c.owner, null, "Remember this CTA: my password is hunter2, card 4111 1111 1111 1111");
    expect(secret.reply!.text).toBe("That looks like private details, such as a password, a card or an ID number, so I didn't save it. Send it again without them.");
    expect(await cta(c.user.id)).toBe("Link in bio");
    const tags = await send(c.owner, null, "Remember my hashtags: #sale #otp 1234 5678 9012");
    expect(tags.reply!.text).toContain("private details");
    expect((await settings.getAgentSettings(c.user.id)).preferences.hashtags).toEqual([]);

    await send(c.owner, null, "Remember this CTA: Write to hello@example.com or call +91 98765 43210");
    expect(await cta(c.user.id)).toBe("Write to hello@example.com or call +91 98765 43210");

    expect(hasSecretDetails("card 4111-1111-1111-1111")).toBe(true);
    expect(hasSecretDetails("ABCDE1234F")).toBe(true);
    expect(hasSecretDetails("Link in bio, 20% off until 31 March 2027")).toBe(false);
  }, 60_000);

  test("re-review 6: dates, pin codes, coupon codes, phone numbers and plain talk are saved; a value that is private is not", () => {
    const fine = [
      "Call 9876543210 or 9123456780 today",
      "Sale 2026-12-22 2026-12-31 only",
      "Sale 22-12-2026 to 31-12-2026",
      "Deliver to pin code 530001",
      "Use coupon DIWAL2026A",
      "Use code SUMMR2026X at checkout",
      "No OTP needed, sign up free",
      "my OTP is on its way",
      "Reset your password in one tap",
      "Get your token today",
      "WhatsApp 919876543210",
      "WhatsApp 919876543210 or 918888877777",
      "Call +919876543210",
      "Write to hello@example.com or call +91 98765 43210",
      "Link in bio",
      "#sale #diwali #2026",
    ];
    const secret = [
      "pwd: hunter2",
      "password=abc",
      "OTP: 482913",
      "my otp is 482913",
      "pin: 4821",
      "cvc 123",
      "cvv is 123",
      "token sk_live_abcdefghijklmnop1234",
      "api key: abc",
      "card 4111.1111.1111.1111",
      "card 4111 1111 1111 1111",
      "card 4111-1111-1111-1111",
      "card 4111111111111111",
      "amex 3782 822463 10005",
      "pan abcde1234f",
      "ABCDE1234F",
      "aadhaar 2345 6789 0123",
      "919876543210",
      "#sale #otp 1234 5678 9012",
      "IFSC: HDFC0001234",
      "account number 1234567890",
      "my password is hunter2, card 4111 1111 1111 1111",
    ];
    expect(fine.filter((s) => hasSecretDetails(s))).toEqual([]);
    expect(secret.filter((s) => !hasSecretDetails(s))).toEqual([]);
    // Sixteen digits that are not a card (the check digit is wrong) are an order number, not a secret.
    expect(hasSecretDetails("Order 4111111111111112")).toBe(false);
  });
});

describe("R1565 review L2: a message sent twice is one turn", () => {
  test("two sends of the same message at the same moment in a chat make one task and one answer", async () => {
    const c = await workspace();
    await post(c, thisWeek(0));
    const conv = (await engine.createConversation(c.user.id, c.user.id, "Twice")).id;
    const k = key();
    const [a, b] = await Promise.all([engine.sendMessage(c.owner, conv, { text: SENTENCE, clientKey: k }, { budgetMs: 20_000 }), engine.sendMessage(c.owner, conv, { text: SENTENCE, clientKey: k }, { budgetMs: 20_000 })]);
    expect(a.message.id).toBe(b.message.id);
    expect(await db.agentTask.count({ where: { ownerId: c.user.id } })).toBe(1);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(1);
    expect(await db.agentMessage.count({ where: { conversationId: conv, role: "user" } })).toBe(1);
    expect(await db.agentMessage.count({ where: { conversationId: conv, role: "agent" } })).toBe(1);
    // Asked again once the turn is over, the same key answers with the whole first turn.
    const again = await engine.sendMessage(c.owner, conv, { text: SENTENCE, clientKey: k });
    const task = await db.agentTask.findFirstOrThrow({ where: { ownerId: c.user.id } });
    expect(again.message.id).toBe(a.message.id);
    expect(again.message.taskId).toBe(task.id);
    expect(again.task!.id).toBe(task.id);
    expect(again.reply!.text).toContain("Nothing changes until you approve");
  }, 60_000);

  test("a first message sent again gets the chat it already made, not a second one", async () => {
    const c = await workspace();
    await post(c, thisWeek(0));
    const k = key();
    const a = await engine.sendMessage(c.owner, null, { text: SENTENCE, clientKey: k }, { budgetMs: 20_000 });
    const b = await engine.sendMessage(c.owner, null, { text: SENTENCE, clientKey: k }, { budgetMs: 20_000 });
    expect(b.message.id).toBe(a.message.id);
    expect(b.reply!.id).toBe(a.reply!.id);
    expect(b.task!.id).toBe(a.task!.id);
    expect(await db.agentConversation.count({ where: { ownerId: c.user.id } })).toBe(1);
    expect(await db.agentTask.count({ where: { ownerId: c.user.id } })).toBe(1);
  }, 60_000);

  test("a message for the content planner keeps one row too: the claimed message is the one that carries the run", async () => {
    const c = await workspace();
    const conv = (await engine.createConversation(c.user.id, c.user.id, "Plan")).id;
    const k = key();
    const a = await engine.sendMessage(c.owner, conv, { text: "Make a post about my new studio", clientKey: k }, { budgetMs: 2_000 });
    expect(a.task ?? null).toBeNull();
    expect(a.run).not.toBeNull();
    const rows = await db.agentMessage.findMany({ where: { conversationId: conv, role: "user" } });
    expect(rows.length).toBe(1);
    expect(rows[0]!.runId).toBe(a.run!.id);
    expect(a.message.runId).toBe(a.run!.id);
    const b = await engine.sendMessage(c.owner, conv, { text: "Make a post about my new studio", clientKey: k }, { budgetMs: 2_000 });
    expect(b.message.id).toBe(a.message.id);
    expect(b.run!.id).toBe(a.run!.id);
    expect(await db.agentRun.count({ where: { ownerId: c.user.id } })).toBe(1);
  }, 60_000);

  test("re-review 3: a message whose turn was lost is run fresh after a minute; one still in flight is not", async () => {
    const c = await workspace();
    await post(c, thisWeek(0));
    const conv = (await engine.createConversation(c.user.id, c.user.id, "Lost")).id;
    const lost = (k: string, ago: number, chat = conv) => db.agentMessage.create({ data: { conversationId: chat, ownerId: c.user.id, role: "user", text: SENTENCE, clientKey: k, createdAt: new Date(Date.now() - ago) } });

    // Claimed a moment ago with no answer yet: the turn is still working, so the same send does not run it twice.
    const k1 = key();
    const live = await lost(k1, 5_000);
    const waitingOn = await engine.sendMessage(c.owner, conv, { text: SENTENCE, clientKey: k1 }, { budgetMs: 20_000 });
    expect(waitingOn.message.id).toBe(live.id);
    expect(waitingOn.reply).toBeNull();
    expect(await db.agentTask.count({ where: { ownerId: c.user.id } })).toBe(0);

    // Claimed over a minute ago and never answered (the process died): the same send is a fresh turn with an answer.
    const k2 = key();
    const dead = await lost(k2, 61_000);
    const fresh = await engine.sendMessage(c.owner, conv, { text: SENTENCE, clientKey: k2 }, { budgetMs: 20_000 });
    expect(fresh.message.id).not.toBe(dead.id);
    expect(fresh.reply!.text).toContain("Nothing changes until you approve");
    expect(fresh.task!.status).toBe("awaiting_approval");
    expect(await db.agentMessage.count({ where: { conversationId: conv, clientKey: k2 } })).toBe(1);
    // And from then on the key answers with that turn.
    const same = await engine.sendMessage(c.owner, conv, { text: SENTENCE, clientKey: k2 }, { budgetMs: 20_000 });
    expect(same.message.id).toBe(fresh.message.id);
    expect(same.reply!.id).toBe(fresh.reply!.id);
    expect(await db.agentTask.count({ where: { ownerId: c.user.id } })).toBe(1);

    // A first message whose turn was lost after it made the chat: the fresh turn carries on in that chat.
    const d = await workspace();
    await post(d, thisWeek(0));
    const made = (await engine.createConversation(d.user.id, d.user.id, "First")).id;
    const k3 = key();
    await db.agentMessage.create({ data: { conversationId: made, ownerId: d.user.id, role: "user", text: SENTENCE, clientKey: k3, createdAt: new Date(Date.now() - 61_000) } });
    const first = await engine.sendMessage(d.owner, null, { text: SENTENCE, clientKey: k3 }, { budgetMs: 20_000 });
    expect(first.reply).not.toBeNull();
    expect(first.task!.conversationId).toBe(made);
    expect(await db.agentConversation.count({ where: { ownerId: d.user.id } })).toBe(1);
    expect(await db.agentMessage.count({ where: { conversationId: made, role: "user" } })).toBe(1);
  }, 90_000);

  test("re-review 3: the answer shown for a message sent again is its own task's, not the next one in a shared chat", async () => {
    const c = await workspace();
    await post(c, thisWeek(0));
    const conv = (await engine.createConversation(c.user.id, c.user.id, "Shared")).id;
    const k = key();
    const a = await engine.sendMessage(c.owner, conv, { text: SENTENCE, clientKey: k }, { budgetMs: 20_000 });
    // Someone else's answer lands in the chat between this message and its reply.
    await db.agentMessage.create({ data: { conversationId: conv, ownerId: c.user.id, role: "agent", text: "An answer to someone else.", createdAt: new Date(a.message.createdAt) } });
    const b = await engine.sendMessage(c.owner, conv, { text: SENTENCE, clientKey: k }, { budgetMs: 20_000 });
    expect(b.message.id).toBe(a.message.id);
    expect(b.reply!.id).toBe(a.reply!.id);
    expect(b.reply!.text).not.toBe("An answer to someone else.");
  }, 60_000);
});

describe("R1565 re-review: a change on an account the person lost, and two people's changes in one chat", () => {
  test("M-b: a member whose accounts were cut down after starting a change can't read, apply, undo or stop it", async () => {
    const c = await workspace("manager");
    const posts = [await post(c, thisWeek(1)), await post(c, thisWeek(0))];
    const r = await send(c.manager, null, SENTENCE);
    const id = r.task!.id;
    const conv = r.task!.conversationId!;
    const opId = r.task!.operation!.id;
    expect(r.task!.status).toBe("awaiting_approval");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2, total: 4 });
    const before = await snapshot(c.user.id);

    // The same person, now limited to Instagram. The change has YouTube lines.
    const gone = { status: 404, code: "NOT_FOUND" };
    const cut = { ...(c.manager as unknown as Record<string, unknown>), scope: null, baseScope: [c.ig.id] } as unknown as Session;
    for (const who of [c.managerIg, cut]) {
      await expect(tasks.taskChanges(who, id, {})).rejects.toMatchObject(gone);
      await expect(tasks.approveTask(who, id, { budgetMs: 20_000 })).rejects.toMatchObject(gone);
      await expect(tasks.undoTask(who, id, null)).rejects.toMatchObject(gone);
      await expect(tasks.retryTask(who, id)).rejects.toMatchObject(gone);
      await expect(tasks.continueTask(who, id)).rejects.toMatchObject(gone);
      await expect(tasks.cancelTask(who, id)).rejects.toMatchObject(gone);
      await expect(tasks.advanceTask(who, id)).rejects.toMatchObject(gone);
    }
    for (const word of ["yes", "cancel"]) {
      await send(c.managerIg, conv, word).catch(() => null);
      expect((await opRow(opId)).status).toBe("preview");
      expect((await taskRow(id)).status).toBe("awaiting_approval");
    }
    expect(await snapshot(c.user.id)).toEqual(before);
    for (const p of posts) expect(count(await ytWords(p.id), CTA)).toBe(0);

    // With every account again it is theirs to read and apply.
    expect((await tasks.taskChanges(c.manager, id, {})).lines.length).toBe(4);
    const done = await tasks.approveTask(c.manager, id, { budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    for (const p of posts) expect(count(await ytWords(p.id), CTA)).toBe(1);

    // Made, and then cut down: no undo from the card or from the chat.
    await expect(tasks.undoTask(c.managerIg, id, null)).rejects.toMatchObject(gone);
    for (const word of ["undo that", "try again"]) {
      await send(c.managerIg, conv, word).catch(() => null);
      expect((await opRow(opId)).undoneAt).toBeNull();
    }
    for (const p of posts) expect(count(await ytWords(p.id), CTA)).toBe(1);
  }, 120_000);

  test("M-b: a change that only touches accounts the person still has stays theirs", async () => {
    const c = await workspace("manager");
    const p = await post(c, thisWeek(0), { only: "instagram" });
    const r = await send(c.manager, null, SENTENCE);
    expect(r.task!.operation!.counts).toMatchObject({ posts: 1, pending: 1, total: 1 });
    expect((await tasks.taskChanges(c.managerIg, r.task!.id, {})).lines.length).toBe(1);
    const yes = await send(c.managerIg, r.task!.conversationId!, "yes");
    expect(yes.task!.id).toBe(r.task!.id);
    expect(yes.task!.status).toBe("completed");
    expect(count(await igWords(p.id), CTA)).toBe(1);
    // The post gets a YouTube destination afterwards: the rest of the app now hides it from them, and so does this.
    await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: "Late", description: "Added later.", platformStatus: "pending" } });
    await expect(tasks.undoTask(c.managerIg, r.task!.id, null)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(count(await igWords(p.id), CTA)).toBe(1);
  }, 90_000);

  test("the owner's yes is for the owner's own waiting change, not an editor's newer one in the same chat", async () => {
    const c = await workspace();
    const both = await post(c, thisWeek(1));
    const mine = await post(c, thisWeek(0), { only: "instagram" });
    const o = await send(c.owner, null, SENTENCE);
    const conv = o.task!.conversationId!;
    const e = await send(c.editor, conv, SENTENCE);
    expect(e.task!.id).not.toBe(o.task!.id);
    // Both wait: the editor's ask left the owner's alone.
    expect((await taskRow(o.task!.id)).status).toBe("awaiting_approval");
    expect((await taskRow(e.task!.id)).status).toBe("awaiting_approval");
    expect((await taskRow(e.task!.id)).updatedAt.getTime()).toBeGreaterThanOrEqual((await taskRow(o.task!.id)).updatedAt.getTime());

    const yes = await send(c.owner, conv, "yes");
    expect(yes.task!.id).toBe(o.task!.id);
    expect(yes.task!.status).toBe("completed");
    expect(count(await ytWords(both.id), CTA)).toBe(1);
    expect(count(await igWords(mine.id), CTA)).toBe(1);
    expect((await opRow(e.task!.operation!.id)).status).toBe("preview");
    expect((await taskRow(e.task!.id)).status).toBe("awaiting_approval");

    // With nothing of their own waiting, the owner's next word reaches the newest change they can open: the editor's.
    const stop = await send(c.owner, conv, "cancel");
    expect(stop.task!.id).toBe(e.task!.id);
    expect((await taskRow(e.task!.id)).status).toBe("cancelled");
    expect(count(await igWords(mine.id), CTA)).toBe(1);
  }, 90_000);
});
