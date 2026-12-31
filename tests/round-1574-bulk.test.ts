/**
 * R1574 Outlly Agent 2.0, bulk changes that tell the truth: a post the agent may not manage is "blocked" (never
 * "no changes required"), "Review permissions" grants exactly that and makes a fresh preview, a time that has already
 * passed waits for the creator's decision, each post keeps its own date when only a time is asked for, and "why did it
 * fail?" is answered from the stored rows. Pure parts first, then each case through the engine on the test database
 * (no model is called).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blockerText, codeOf, isWhyFailed, outcomeOf, recoveryOf, type OutcomeTally } from "../lib/agent/outcome-core";
import { parseTurn } from "../lib/agent/intent-core";
import { doneText, NEEDS_DECISION_TEXT, NEEDS_PERMISSION_TEXT, OPEN_STATUSES, previewText } from "../lib/agent/task-core";
import { resultLine } from "../components/agent/chat-core";
import { memberBlock } from "../lib/team/roles";
import { TaskDecideBody } from "../lib/agent/route-core";
import { blockedLine, grantLabel, headerStatus, isPastRow, needsLine, pickedTime, restrictionReason, taskTone } from "../components/agent/task-card-core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("../lib/agent/planner", () => ({ planRun: async () => ({ intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" }) }));
mock.module("../lib/agent/ai", () => ({ agentModel: async () => null }));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const src = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
const tally = (o: Partial<OutcomeTally>): OutcomeTally => ({ pending: 0, changed: 0, already: 0, flagged: 0, skipped: 0, failed: 0, conflicts: 0, blocked: 0, needsInput: 0, ...o });

describe("R1574 outcomes: how a change ended, from codes", () => {
  test("a preview where every post is blocked is 'blocked', never 'no changes'", () => {
    expect(outcomeOf("preview", tally({ blocked: 6, skipped: 6 }))).toBe("blocked");
    expect(outcomeOf("completed", tally({ blocked: 6, skipped: 6 }))).toBe("blocked");
    expect(outcomeOf("preview", tally({ needsInput: 2, flagged: 2 }))).toBe("needs_input");
    expect(outcomeOf("preview", tally({ already: 4 }))).toBe("no_changes");
    expect(outcomeOf("completed", tally({ already: 4 }))).toBe("no_changes");
    expect(outcomeOf("preview", tally({ pending: 3, blocked: 1 }))).toBe("pending");
  });
  test("some changed and some held is partial; all changed is completed; nothing saved is failed", () => {
    expect(outcomeOf("completed", tally({ changed: 3 }))).toBe("completed");
    expect(outcomeOf("partial", tally({ changed: 3, blocked: 2 }))).toBe("partial");
    expect(outcomeOf("failed", tally({ failed: 2 }))).toBe("failed");
    expect(outcomeOf("cancelled", tally({ changed: 1 }))).toBe("cancelled");
    // Review M3: every post hit a clash or a rule, so nothing changed: never "Partially completed".
    expect(outcomeOf("completed", tally({ flagged: 2 }))).toBe("not_changed");
    expect(outcomeOf("completed", tally({ conflicts: 1, skipped: 1 }))).toBe("not_changed");
    expect(resultLine({ status: "completed", kind: "reschedule", outcome: "not_changed", counts: { done: 0, total: 0, failed: 0, skipped: 0 } })).toBe("Nothing was changed");
  });
  test("rows stored before R1574 read their code back from the reason", () => {
    expect(codeOf("skipped", "This post goes to an account the agent isn't allowed to use, so it was left on the schedule.")).toBe("blocked_agent_permission");
    expect(codeOf("conflict", "")).toBe("concurrent_edit");
    expect(codeOf("flagged", "That time has already passed.")).toBe("past_time");
    expect(codeOf("failed", "Timeout")).toBe("failed");
    expect(codeOf("skipped", "whatever", "kept_original")).toBe("kept_original");
    expect(codeOf("applied", null)).toBe(null);
  });
  test("the next step for each blocker, in order", () => {
    expect(recoveryOf([{ code: "blocked_agent_permission", posts: 6 }]).map((r) => r.label)).toEqual(["Review permissions"]);
    expect(recoveryOf([{ code: "past_time", posts: 1 }, { code: "failed", posts: 1 }], { canUndo: true }).map((r) => r.id)).toEqual(["pick_time", "retry", "undo"]);
  });
});

describe("R1574 'why did it fail?' is about the last change and names the real blocker", () => {
  test("the question is recognised, numbers questions are not", () => {
    for (const q of ["why did it fail?", "Why are you unable to change?", "what went wrong?", "why didn't it change", "so why can't you move them", "Why were they skipped?"]) expect(isWhyFailed(q)).toBe(true);
    for (const q of ["why are my views down?", "why is my reach not growing", "Move all posts to 8 AM", "what is the best time to post?"]) expect(isWhyFailed(q)).toBe(false);
  });
  test("six blocked posts: the blocker, what stayed, and how to grant", () => {
    const text = blockerText({ kind: "reschedule", finished: false, changed: 0, reasons: [{ code: "blocked_agent_permission", posts: 6 }], canGrant: true, restrictedNames: ["@mayatube"] });
    expect(text).toContain("I couldn't update these 6 posts because they have destinations (@mayatube) that I don't currently have permission to manage.");
    expect(text).toContain("Their original publishing times remain unchanged.");
    expect(text).toContain("Review permissions");
    expect(text.trim().endsWith("?")).toBe(false);
    const editor = blockerText({ kind: "append_caption", finished: false, changed: 0, reasons: [{ code: "blocked_agent_permission", posts: 1 }], canGrant: false });
    expect(editor).toContain("Their captions remain unchanged.");
    expect(editor).toContain("Ask the owner or a manager");
  });
  test("nothing blocked says so, instead of asking which change", () => {
    expect(blockerText({ kind: "reschedule", finished: true, changed: 3, reasons: [], canGrant: true })).toContain("Nothing failed in the last change: 3 posts were updated.");
    expect(blockerText({ kind: "reschedule", finished: true, changed: 0, reasons: [], canGrant: true })).toContain("already holds what you asked for");
  });
});

describe("R1574 the words: preview, done, result line, card", () => {
  test("a preview with nothing to approve says what holds it back", () => {
    const all = previewText("Move them to 8 AM", "Scheduled posts tomorrow", 6, 0, { blocked: 6, moves: true });
    expect(all).toContain("I found 6 posts (Scheduled posts tomorrow), but I can't change any of them yet.");
    expect(all).toContain("6 posts are blocked");
    expect(all).toContain("original time");
    expect(all).not.toContain("none of them needs");
    const some = previewText("Move them to 8 AM", "Scheduled posts tomorrow", 5, 3, { blocked: 2, moves: true });
    expect(some).toContain("on 3 of them? Nothing changes until you approve.");
    expect(some).toContain("The others keep their original times if you approve.");
    expect(previewText("Move them", "Scheduled posts", 2, 0, { needsInput: 2, moves: true })).toContain("2 posts need your decision");
    expect(previewText("Add the CTA", "Scheduled posts", 4, 0)).toContain("none of them needs this change");
  });
  test("done: blocked is never 'nothing needed changing'", () => {
    const c = { matched: 6, total: 0, changed: 0, already: 0, skipped: 6, failed: 0, flagged: 0, blocked: 6 };
    const t = doneText("Move them to 8 AM", c);
    expect(t.startsWith("Nothing was changed.")).toBe(true);
    expect(t).toContain("6 blocked because the agent needs permission");
    expect(t).toContain("Review permissions");
    expect(t).not.toContain("Nothing needed changing");
    expect(doneText("Move them", { matched: 2, total: 0, changed: 0, already: 2, skipped: 0, failed: 0, flagged: 0 })).toContain("2 already had it");
  });
  test("the result line says blocked, needs a decision, or no changes, from the outcome", () => {
    expect(resultLine({ status: "preview", kind: "reschedule", outcome: "blocked", counts: { done: 0, total: 0, failed: 0, skipped: 6, blocked: 6 } })).toBe("6 posts blocked: permission needed");
    expect(resultLine({ status: "preview", kind: "reschedule", outcome: "needs_input", counts: { done: 0, total: 0, failed: 0, skipped: 0, needsInput: 1 } })).toBe("1 post needs your decision");
    expect(resultLine({ status: "completed", kind: "reschedule", outcome: "no_changes", counts: { done: 0, total: 0, failed: 0, skipped: 0 } })).toBe("No changes required");
    expect(resultLine({ status: "completed", kind: "reschedule", counts: { done: 0, total: 0, failed: 0, skipped: 2, blocked: 2 } })).toBe("Nothing was changed, 2 blocked");
    expect(resultLine({ status: "partial", kind: "reschedule", outcome: "partial", counts: { done: 3, total: 5, failed: 0, skipped: 2, blocked: 2 } })).toContain("3 of 5 posts updated");
  });
  test("the card: header, blocked line, decision line, the grant button, picked times", () => {
    expect(headerStatus({ status: "completed", statusLabel: "Done" }, { status: "completed", outcome: "blocked", outcomeLabel: "Blocked" }, "result")).toEqual({ tone: "warn", label: "Blocked" });
    expect(headerStatus({ status: "needs_permission", statusLabel: "Needs permission" }, { status: "preview", outcome: "blocked", outcomeLabel: "Blocked" }, "preview").label).toBe("Needs permission");
    expect(blockedLine({ kind: "reschedule", counts: { blocked: 6 } as never, result: { restricted: 6 } as never })).toBe("6 posts are blocked: the agent doesn't have permission to manage 6 destinations on them. They keep their original publishing time.");
    expect(blockedLine({ kind: "append_caption", counts: { blocked: 0 } as never, result: null as never })).toBe(null);
    // Review M5: one destination of a post kept from the agent still shows the note (and Review permissions).
    expect(blockedLine({ kind: "append_caption", counts: { blocked: 0 } as never, result: { restricted: 2 } as never })).toBe("2 destinations are blocked: the agent doesn't have permission to manage them, so they stay as they are.");
    expect(needsLine(2)).toBe("2 posts need your decision: the time you asked for has already passed on their date.");
    expect(grantLabel([{ id: "a1", source: "account" }])).toBe("Allow agent to manage this account");
    expect(grantLabel([{ id: "a1", source: "account" }, { id: "a2", source: "platform" }])).toBe("Allow agent to manage these accounts");
    expect(grantLabel([{ id: null, source: "schedules" }] as never)).toBe("Allow agent to manage schedules");
    expect(restrictionReason({ source: "account", platform: "youtube", needsReconnect: true }, (p) => p)).toBe("Needs to be connected again");
    expect(restrictionReason({ source: "platform", platform: "youtube", needsReconnect: false }, () => "YouTube")).toBe("YouTube is off for the agent");
    expect(isPastRow({ code: "past_time", status: "flagged" })).toBe(true);
    expect(isPastRow({ code: "past_time", status: "pending" })).toBe(false);
    const now = Date.UTC(2026, 11, 23, 6);
    expect(pickedTime("2020-01-01T08:00", now)).toBe(null);
    expect(pickedTime("not a time", now)).toBe(null);
    expect(pickedTime("2027-01-02T08:30", now)).toBe(new Date("2027-01-02T08:30").toISOString());
    expect(taskTone("needs_permission")).toBe("warn");
    expect(taskTone("needs_attention")).toBe("warn");
    expect(OPEN_STATUSES).toContain("needs_permission");
    expect(OPEN_STATUSES).toContain("needs_attention");
    expect(NEEDS_PERMISSION_TEXT).toContain("Review permissions");
    expect(NEEDS_DECISION_TEXT).toContain("keep the original time, move to the next day, or pick another time");
  });
  test("no dashes in the new words", () => {
    for (const s of [NEEDS_PERMISSION_TEXT, NEEDS_DECISION_TEXT, previewText("Move them", "Scheduled posts", 6, 0, { blocked: 6, moves: true }), blockerText({ kind: "reschedule", finished: false, changed: 0, reasons: [{ code: "blocked_agent_permission", posts: 2 }, { code: "past_time", posts: 1 }], canGrant: true })]) expect(/[\u2013\u2014]/.test(s)).toBe(false);
  });
});

describe("R1574 a time only: each post keeps its own date (spec 21)", () => {
  const now = new Date("2026-12-23T06:00:00Z");
  test("the spec's ways of saying it all keep the dates", () => {
    for (const m of ["Update all scheduled posts to morning 8 AM on their existing dates across all weeks.", "Update all scheduled posts to morning 8 AM.", "Keep their dates but publish everything at 8 AM.", "Move all my scheduled posts to 8 AM, keep the same dates"]) {
      const t = parseTurn(m, { now, tz: "Asia/Kolkata" } as never) as { kind: string; action?: string; entities?: { toTime?: unknown; toDay?: unknown; allDates?: boolean } };
      expect(t.kind).toBe("request");
      expect(t.action).toBe("reschedule");
      expect(t.entities?.toTime).toEqual({ h: 8, min: 0 });
      expect(t.entities?.toDay ?? null).toBe(null);
      expect(t.entities?.allDates).toBe(true);
    }
  });
  test("8 AM on each post's own local date, through daylight saving and across a UTC midnight", async () => {
    const { requestedAt } = await import("../lib/agent/bulk");
    const eight = { toDay: undefined, toTime: { h: 8, min: 0 } } as never;
    // New York: 7 Mar is EST (UTC-5), 9 Mar is EDT (UTC-4).
    expect(requestedAt(new Date("2026-03-07T15:00:00Z"), eight, "America/New_York")!.toISOString()).toBe("2026-03-07T13:00:00.000Z");
    expect(requestedAt(new Date("2026-03-09T14:00:00Z"), eight, "America/New_York")!.toISOString()).toBe("2026-03-09T12:00:00.000Z");
    // Kolkata: 20:00 UTC on the 24th is already 25 Dec there, so 8 AM is on the 25th.
    expect(requestedAt(new Date("2026-12-24T12:30:00Z"), eight, "Asia/Kolkata")!.toISOString()).toBe("2026-12-24T02:30:00.000Z");
    expect(requestedAt(new Date("2026-12-24T20:00:00Z"), eight, "Asia/Kolkata")!.toISOString()).toBe("2026-12-25T02:30:00.000Z");
    expect(requestedAt(null, eight, "UTC")).toBe(null);
  });
});

describe("R1574 the permissions route is the owner's or a manager's", () => {
  test("editors are kept off it, and it is rate limited", () => {
    expect(memberBlock("editor", "POST", "/api/agent/tasks/t1/permissions")).toContain("Editors can't change what the agent may manage");
    expect(memberBlock("manager", "POST", "/api/agent/tasks/t1/permissions")).toBe(null);
    expect(memberBlock("editor", "POST", "/api/agent/tasks/t1/decide")).toBe(null);
    const route = src("app/api/agent/tasks/[id]/permissions/route.ts");
    expect(route).toContain("grantAndResume");
    expect(route).toMatch(/limit|rate/i);
    expect(src("app/api/agent/tasks/[id]/decide/route.ts")).toContain("decideTask");
    // Review L1: one picked time is for one post.
    expect(TaskDecideBody.safeParse({ choice: "at", at: "2027-01-02T08:30:00Z" }).success).toBe(false);
    expect(TaskDecideBody.safeParse({ choice: "at", at: "2027-01-02T08:30:00Z", postId: "p1" }).success).toBe(true);
    expect(TaskDecideBody.safeParse({ choice: "next_day" }).success).toBe(true);
  });
});

/* ------------------------------------------------------------------ through the engine */

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let settings: typeof import("../lib/agent/settings");
let encrypt: (s: string) => string;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => undefined };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  settings = await import("../lib/agent/settings");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;
const day = (days = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);
const tomorrow = (h: number) => new Date(day(1).getTime() + h * HOUR);

async function creator(tz = "UTC", mate = false) {
  const t = tag();
  const user = await db.user.create({ data: { name: `R${t}`, email: `r1574-bulk-${t}@test.dev`, passwordHash: "x", timezone: tz } });
  const plan = await db.plan.create({ data: { slug: `r1574-bulk-${t}`, name: "Agent R1574", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5, aiDaily: 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: tz } as unknown as Session;
  let editor: Session | null = null;
  if (mate) {
    const m = await db.user.create({ data: { name: `M${t}`, email: `r1574-mate-${t}@test.dev`, passwordHash: "x", timezone: tz } });
    await db.teamMember.create({ data: { ownerId: user.id, userId: m.id, email: m.email, role: "editor", accountIds: null, status: "active", tokenHash: `r1574-bulk-${t}` } });
    editor = { id: user.id, role: "editor", scope: null, actor: { id: m.id, name: m.name, email: m.email }, timezone: tz } as unknown as Session;
  }
  return { user, session, editor, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
async function post(c: Creator, at: Date, o: { only?: "instagram" } = {}) {
  const n = ++seq;
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1574-bulk/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status: "scheduled", title: `Post ${n}`, scheduledAt: at } });
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `Caption of post ${n}.`, platformStatus: "pending" } });
  if (!o.only) await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: `Caption of post ${n}.`, platformStatus: "pending" } });
  return p;
}
const send = (s: Session, conversationId: string | null, text: string) => engine.sendMessage(s, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });
const timeOf = async (id: string) => (await db.post.findUniqueOrThrow({ where: { id }, select: { scheduledAt: true } })).scheduledAt?.toISOString() ?? null;
const rowsOf = (operationId: string) => db.agentOperationChange.findMany({ where: { operationId }, orderBy: { idx: "asc" } });
// Every post on its own date, so no two land on one time.
const MOVE = "Update all scheduled posts to morning 8 AM.";
const eightOn = (d: number) => new Date(day(d).getTime() + 8 * HOUR).toISOString();

describe("R1574 six blocked posts (spec 32, 87)", () => {
  test("blocked, not 'no changes required'; 'why did it fail?' names the blocker; Review permissions grants and makes a fresh preview", async () => {
    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id] } });
    const posts = [];
    for (let i = 0; i < 6; i++) posts.push(await post(c, new Date(day(1 + i).getTime() + 9 * HOUR)));
    const before = await Promise.all(posts.map((p) => timeOf(p.id)));

    const r = await send(c.session, null, MOVE);
    expect(r.task!.action).toBe("reschedule");
    expect(r.task!.status).toBe("needs_permission");
    expect(r.task!.operation!.outcome).toBe("blocked");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 6, pending: 0, blocked: 6 });
    expect(r.task!.operation!.result?.restrictedAccounts?.map((a) => a.id)).toEqual([c.yt.id]);
    expect(r.reply!.text).toContain("can't change any of them yet");
    expect(r.reply!.text).not.toContain("No changes required");
    expect(r.reply!.text).not.toContain("none of them needs");
    const rows = await rowsOf(r.task!.operation!.id);
    expect(rows.every((x) => x.code === "blocked_agent_permission" && x.status === "skipped")).toBe(true);
    expect(rows.map((x) => x.after)).toEqual(posts.map((_, i) => eightOn(1 + i)));
    expect(await Promise.all(posts.map((p) => timeOf(p.id)))).toEqual(before);

    const why = await send(c.session, r.task!.conversationId, "why did it fail?");
    expect(why.reply!.text).toContain("I couldn't update these 6 posts");
    expect(why.reply!.text).toContain("don't currently have permission to manage");
    expect(why.reply!.text).toContain("Their original publishing times remain unchanged.");
    expect(why.reply!.text).not.toMatch(/which (change|task)/i);

    const fresh = await tasks.grantAndResume(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(fresh.status).toBe("awaiting_approval");
    expect(fresh.operation!.id).not.toBe(r.task!.operation!.id);
    expect(fresh.operation!.counts).toMatchObject({ posts: 6, pending: 6, blocked: 0 });
    expect((await settings.getAgentSettings(c.user.id)).permissions.accounts.sort()).toEqual([c.ig.id, c.yt.id].sort());
    expect(await Promise.all(posts.map((p) => timeOf(p.id)))).toEqual(before);
    const msgs = await db.agentMessage.findMany({ where: { conversationId: r.task!.conversationId! }, orderBy: { createdAt: "desc" }, take: 1 });
    expect(msgs[0]!.text.startsWith("Access granted.")).toBe(true);

    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(done.operation!.outcome).toBe("completed");
    expect(await Promise.all(posts.map((p) => timeOf(p.id)))).toEqual(posts.map((_, i) => eightOn(1 + i)));
  }, 60_000);

  test("R1628: a yes in the chat allows this task only, and the change still waits for its own yes", async () => {
    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id] } });
    const p = await post(c, tomorrow(9));
    const before = await timeOf(p.id);
    const r = await send(c.session, null, MOVE);
    expect(r.task!.status).toBe("needs_permission");
    const yes = await send(c.session, r.task!.conversationId, "yes");
    expect(yes.reply!.text).toContain("Nothing changes until you approve");
    expect(yes.task).toMatchObject({ id: r.task!.id, status: "awaiting_approval" });
    expect(await timeOf(p.id)).toBe(before);
    expect((await settings.getAgentSettings(c.user.id)).permissions).toMatchObject({ accounts: [c.ig.id] });
    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(done.operation!.outcome).toBe("completed");
    expect(await timeOf(p.id)).toBe(eightOn(1));
  }, 60_000);

  test("a change kept off by a switch (schedules) grants that switch", async () => {
    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { manageSchedules: false } });
    await post(c, tomorrow(9));
    const r = await send(c.session, null, MOVE);
    expect(r.task!.status).toBe("needs_permission");
    expect(r.task!.operation!.outcome).toBe("blocked");
    const fresh = await tasks.grantAndResume(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(fresh.status).toBe("awaiting_approval");
    expect((await settings.getAgentSettings(c.user.id)).permissions.manageSchedules).toBe(true);
  }, 60_000);

  test("an editor can't grant: the task stays blocked and the settings stay as they were", async () => {
    const c = await creator("UTC", true);
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id] } });
    await post(c, tomorrow(9));
    const r = await send(c.editor!, null, MOVE);
    expect(r.task!.status).toBe("needs_permission");
    await expect(tasks.grantAndResume(c.editor!, r.task!.id)).rejects.toMatchObject({ status: 403 });
    expect((await settings.getAgentSettings(c.user.id)).permissions.accounts).toEqual([c.ig.id]);
    const why = await send(c.editor!, r.task!.conversationId, "why can't you move them?");
    expect(why.reply!.text).toContain("Ask the owner or a manager");
  }, 60_000);

  test("review M2: a manager limited to some accounts can't turn a whole platform on", async () => {
    const c = await creator("UTC", true);
    await db.teamMember.updateMany({ where: { ownerId: c.user.id }, data: { role: "manager" } });
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { platforms: ["instagram"] } });
    await post(c, tomorrow(9));
    const limited = { ...(c.editor as object), role: "manager", scope: [c.ig.id, c.yt.id], baseScope: [c.ig.id, c.yt.id] } as unknown as Session;
    // The limited manager starts it (a limited person reaches only the tasks they started).
    const r = await send(limited, null, MOVE);
    expect(r.task!.status).toBe("needs_permission");
    await expect(tasks.grantAndResume(limited, r.task!.id)).rejects.toMatchObject({ status: 403, code: "ROLE" });
    expect((await settings.getAgentSettings(c.user.id)).permissions.platforms).toEqual(["instagram"]);
    const fresh = await tasks.grantAndResume(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(fresh.status).toBe("awaiting_approval");
  }, 60_000);

  test("review M1: deleting the chat closes a blocked change and frees its posts", async () => {
    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id] } });
    await post(c, tomorrow(9));
    const r = await send(c.session, null, MOVE);
    expect(r.task!.status).toBe("needs_permission");
    await engine.deleteConversation(c.user.id, r.task!.conversationId!, { actorId: c.user.id, role: "owner" as never });
    expect((await db.agentTask.findUniqueOrThrow({ where: { id: r.task!.id } })).status).toBe("cancelled");
    expect((await db.agentOperation.findUniqueOrThrow({ where: { id: r.task!.operation!.id } })).status).toBe("superseded");
  }, 60_000);
});

/** A fixed-offset zone where it is about noon now, so "today at 1 AM" has passed and later today is still ahead. */
function noonZone(now = new Date()) {
  const n = 12 - now.getUTCHours();
  return { tz: n === 0 ? "Etc/GMT" : n > 0 ? `Etc/GMT-${n}` : `Etc/GMT+${-n}`, offset: n };
}

describe("R1574 a time that has already passed waits for a decision (spec 22)", () => {
  test("keep one, move the other to the next day: only then is there something to approve", async () => {
    const { tz, offset } = noonZone();
    const c = await creator(tz);
    const local = new Date(Date.now() + offset * HOUR);
    const localDay = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
    const at = (h: number, plusDays = 0) => new Date(localDay + plusDays * DAY + h * HOUR - offset * HOUR);
    const keep = await post(c, at(18), { only: "instagram" });
    const next = await post(c, at(20), { only: "instagram" });

    const r = await send(c.session, null, "Move all scheduled posts today to 1 AM");
    expect(r.task!.action).toBe("reschedule");
    expect(r.task!.status).toBe("needs_attention");
    expect(r.task!.operation!.outcome).toBe("needs_input");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 2, pending: 0, needsInput: 2 });
    expect(r.reply!.text).toContain("2 posts need your decision");
    const rows = await rowsOf(r.task!.operation!.id);
    expect(rows.every((x) => x.code === "past_time" && x.status === "flagged")).toBe(true);

    const why = await send(c.session, r.task!.conversationId, "why didn't it change?");
    expect(why.reply!.text).toContain("has already passed");

    const one = await tasks.decideTask(c.session, r.task!.id, { choice: "keep", postId: keep.id });
    expect(one.status).toBe("needs_attention");
    const two = await tasks.decideTask(c.session, r.task!.id, { choice: "next_day", postId: next.id });
    expect(two.status).toBe("awaiting_approval");
    const after = await rowsOf(r.task!.operation!.id);
    expect(after.find((x) => x.postId === keep.id)).toMatchObject({ status: "skipped", code: "kept_original" });
    expect(after.find((x) => x.postId === next.id)).toMatchObject({ status: "pending", after: at(1, 1).toISOString() });
    expect(await timeOf(keep.id)).toBe(at(18).toISOString());
    expect(await timeOf(next.id)).toBe(at(20).toISOString());

    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(done.operation!.outcome).toBe("completed");
    expect(await timeOf(keep.id)).toBe(at(18).toISOString());
    expect(await timeOf(next.id)).toBe(at(1, 1).toISOString());
  }, 60_000);

  test("a picked time must be ahead; keeping every post closes the change with nothing changed", async () => {
    const { tz, offset } = noonZone();
    const c = await creator(tz);
    const local = new Date(Date.now() + offset * HOUR);
    const at = (h: number) => new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + h * HOUR - offset * HOUR);
    const p = await post(c, at(19), { only: "instagram" });
    const r = await send(c.session, null, "Move all scheduled posts today to 1 AM");
    expect(r.task!.status).toBe("needs_attention");
    await expect(tasks.decideTask(c.session, r.task!.id, { choice: "at", postId: p.id, at: new Date(Date.now() - HOUR) })).rejects.toMatchObject({ status: 422 });
    const kept = await tasks.decideTask(c.session, r.task!.id, { choice: "keep" });
    expect(kept.status).toBe("completed");
    expect(await timeOf(p.id)).toBe(at(19).toISOString());
  }, 60_000);
});

describe("R1574 a time only, through the engine: every week, each on its own date", () => {
  test("8 AM on each post's own date across weeks", async () => {
    const c = await creator();
    const a = await post(c, new Date(day(1).getTime() + 9 * HOUR), { only: "instagram" });
    const b = await post(c, new Date(day(8).getTime() + 15 * HOUR), { only: "instagram" });
    const d = await post(c, new Date(day(15).getTime() + 20 * HOUR), { only: "instagram" });
    const r = await send(c.session, null, "Update all scheduled posts to morning 8 AM on their existing dates across all weeks.");
    expect(r.task!.action).toBe("reschedule");
    expect(r.task!.status).toBe("awaiting_approval");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 3, pending: 3 });
    await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(await timeOf(a.id)).toBe(new Date(day(1).getTime() + 8 * HOUR).toISOString());
    expect(await timeOf(b.id)).toBe(new Date(day(8).getTime() + 8 * HOUR).toISOString());
    expect(await timeOf(d.id)).toBe(new Date(day(15).getTime() + 8 * HOUR).toISOString());
  }, 60_000);
});
