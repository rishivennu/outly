/**
 * R1575 agent polish after the R1574 live check: the composer line says the same as the card ("Needs permission"),
 * a paused run is not "Working", the Settings Save bar sits under the scrolling body, a yes applies the rows pending
 * now, a double "Allow" makes one fresh preview, Allow is hidden when nothing is grantable, a picked time is read back
 * in the schedule's time zone, diagnose reads the newest posts first, and the avatar sweep reads a bounded page.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { activeWork } from "../components/agent/workspace-core";
import { canGrant, GRANT_OUTSIDE_TEXT, zoneLine } from "../components/agent/task-card-core";
import { availability } from "../components/agent/chat-core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("../lib/agent/planner", () => ({ planRun: async () => ({ intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" }) }));
mock.module("../lib/agent/ai", () => ({ agentModel: async () => null }));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const src = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
const DASH_OR_EMOJI = /[\u2013\u2014]|\p{Extended_Pictographic}/u;

const counts = { posts: 3, total: 0, done: 0, pending: 0, changed: 0, already: 0, flagged: 0, skipped: 3, failed: 0, conflicts: 0, blocked: 3, needsInput: 0 };
const preview = (status: string, statusLabel: string) => ({ id: "t1", status, statusLabel, operation: { id: "o1", status: "preview", what: "Move them to 8 AM", counts }, list: null, replies: [], error: null, question: null }) as never;

describe("R1575 the composer line matches the card", () => {
  test("a preview held for access or a decision says so; a plain preview still waits for your approval", () => {
    expect(activeWork({ run: null, conversationId: "c", tasks: [preview("needs_permission", "Needs permission")] })).toMatchObject({ kind: "task", label: "Needs permission", line: "Move them to 8 AM", needsYou: true });
    expect(activeWork({ run: null, conversationId: "c", tasks: [preview("needs_attention", "Needs attention")] })).toMatchObject({ label: "Needs attention", needsYou: true });
    expect(activeWork({ run: null, conversationId: "c", tasks: [preview("awaiting_approval", "Waiting for approval")] })).toMatchObject({ label: "Waiting for your approval" });
  });
  test("the availability pill is Working only for a run that is planning, queued or running", () => {
    const view = src("components/agent/AgentView.tsx");
    expect(view).toContain("const working = !!live && isRunActive(live.status);");
    expect(view).not.toContain('!["awaiting_info", "awaiting_approval"].includes(live.status)');
    expect(availability({ code: "ok" } as never, false)).toEqual({ label: "Available", tone: "ok" });
  });
});

describe("R1575 Settings: the Save bar is outside the scrolling body", () => {
  test("Sheet renders an optional footer after its scroll body; Settings passes its bar there", () => {
    const sheet = src("components/shared/Sheet.tsx").replace(/\r\n/g, "\n");
    const body = sheet.indexOf('className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6"');
    const foot = sheet.indexOf('{footer && <div className="shrink-0">{footer}</div>}');
    expect(body).toBeGreaterThan(0);
    expect(foot).toBeGreaterThan(sheet.indexOf("</PresenceBoundary>", body));
    expect(sheet).toContain("footer?: React.ReactNode;");
    const settings = src("components/agent/SettingsSheet.tsx");
    expect(settings).toContain('<Sheet open={open} onOpenChange={close} title="Agent settings" footer={footer}>');
    expect(settings).toContain("data-agent-settings-footer");
    expect(settings).not.toContain("sticky bottom-0");
  });
});

describe("R1575 the grant button and the picked time", () => {
  test("Allow is offered only when it can allow something for this person", () => {
    expect(canGrant([{ id: "a1" }], [{ accountId: "a1" }])).toBe(true);
    expect(canGrant([{ id: "a1" }, { id: "a2" }], [{ accountId: "a2" }])).toBe(true);
    expect(canGrant([{ id: "a1" }], [{ accountId: "b1" }])).toBe(false);
    // An empty or unloaded list never hides it: the server still decides.
    expect(canGrant([{ id: "a1" }], [])).toBe(true);
    // A switch (captions, schedules) covers every account, so it is always grantable by someone who may decide.
    expect(canGrant([{ id: null }], [])).toBe(true);
    const card = src("components/agent/TaskCard.tsx");
    expect(card).toContain("{canDecide && grantable && (");
    expect(card).toContain("{canDecide && !grantable && <p");
    expect(DASH_OR_EMOJI.test(GRANT_OUTSIDE_TEXT)).toBe(false);
  });
  test("a time picked on the device is read back in the schedule's zone when the two differ", () => {
    const at = new Date("2026-12-24T02:30:00.000Z");
    const line = zoneLine(at, "Asia/Kolkata", "Europe/London")!;
    expect(line).toContain("in Asia/Kolkata, the time zone your schedule uses.");
    expect(line).toMatch(/8:00/);
    expect(zoneLine(at, "America/New_York", "UTC")).toContain("in America/New York");
    expect(zoneLine(at, "Asia/Kolkata", "Asia/Kolkata")).toBe(null);
    // An alias of the same zone (Chrome on Windows says Asia/Calcutta) is the same clock, so nothing is shown.
    expect(zoneLine(at, "Asia/Kolkata", "Asia/Calcutta")).toBe(null);
    expect(zoneLine(at, "Europe/London", "UTC")).toBe(null);
    expect(zoneLine(at, null, "UTC")).toBe(null);
    expect(zoneLine(null, "Asia/Kolkata", "UTC")).toBe(null);
    expect(zoneLine(at, "Not/AZone", "UTC")).toBe(null);
    // The card passes the picked time as pickedTime returns it, an ISO string.
    expect(zoneLine(at.toISOString(), "Asia/Kolkata", "UTC")).toBe(line);
    expect(zoneLine("not a time", "Asia/Kolkata", "UTC")).toBe(null);
    expect(DASH_OR_EMOJI.test(line)).toBe(false);
    const card = src("components/agent/TaskCard.tsx");
    expect(card).toContain("tz={op.result?.timezone}");
    expect(card).toContain("data-agent-pick-zone");
  });
});

describe("R1575 in the source: diagnose order and the avatar sweep", () => {
  test("diagnose asks for the newest posts first; findPosts honours the order", () => {
    expect(src("lib/agent/diagnose.ts")).toContain('order: "desc" };');
    const p = src("lib/agent/posts.ts");
    expect(p).toContain('orderBy: q.order === "desc" ? NEWEST_FIRST : SOONEST_FIRST, skip, take: PAGE');
    expect(p).toContain('[{ publishedAt: { sort: "desc", nulls: "last" } }, { scheduledAt: { sort: "desc", nulls: "last" } }, { id: "desc" }]');
  });
  test("the avatar sweep reads every linked avatar a page at a time, by id", () => {
    const a = src("lib/social/avatars.ts");
    expect(a).toContain('orderBy: { id: "asc" },');
    expect(a).toContain("take: SCAN_PAGE,");
    expect(a).toContain("...(after ? { id: { gt: after } } : {})");
  });
  test("a grant whose fresh preview fails marks the task failed with a clear line", () => {
    const t = src("lib/agent/task.ts");
    expect(t).toContain("data: { status: \"failed\", error: GRANTED_NO_PREVIEW, finishedAt: new Date() }");
  });
});

/* ------------------------------------------------------------------ against the database */

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let settings: typeof import("../lib/agent/settings");
let bulk: typeof import("../lib/agent/bulk");
let posts: typeof import("../lib/agent/posts");
let encrypt: (s: string) => string;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => undefined };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  settings = await import("../lib/agent/settings");
  bulk = await import("../lib/agent/bulk");
  posts = await import("../lib/agent/posts");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;
const day = (days = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `R${t}`, email: `r1575-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1575-${t}`, name: "Agent R1575", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5, aiDaily: 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
async function post(c: Creator, at: Date) {
  const n = ++seq;
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1575/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status: "scheduled", title: `Post ${n}`, scheduledAt: at } });
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `Caption of post ${n}.`, platformStatus: "pending" } });
  await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: `Caption of post ${n}.`, platformStatus: "pending" } });
  return p;
}
const send = (s: Session, conversationId: string | null, text: string) => engine.sendMessage(s, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });
const MOVE = "Update all scheduled posts to morning 8 AM.";
const nine = (d: number) => new Date(day(d).getTime() + 9 * HOUR);
const whoOf = (c: Creator) => ({ ownerId: c.user.id, actorId: c.user.id, now: new Date() }) as never;

describe("R1575 review L2: a yes applies the rows pending now", () => {
  test("a stale total (0) does not refuse a preview that has pending rows, and the total is written at the yes", async () => {
    const c = await creator();
    await post(c, nine(1));
    await post(c, nine(2));
    const r = await send(c.session, null, MOVE);
    expect(r.task!.status).toBe("awaiting_approval");
    const id = r.task!.operation!.id;
    await db.agentOperation.update({ where: { id }, data: { total: 0 } });
    const op = await bulk.approveOperation(whoOf(c), id);
    expect(op.status).not.toBe("preview");
    const pending = await db.agentOperationChange.count({ where: { operationId: id, status: "pending" } });
    const row = await db.agentOperation.findUniqueOrThrow({ where: { id } });
    expect(row.total).toBeGreaterThan(0);
    expect(row.total).toBeGreaterThanOrEqual(pending);
  }, 60_000);

  test("a stale total with no pending rows is still 'nothing to change'", async () => {
    const c = await creator();
    await post(c, nine(1));
    const r = await send(c.session, null, MOVE);
    const id = r.task!.operation!.id;
    await db.agentOperationChange.updateMany({ where: { operationId: id, status: "pending" }, data: { status: "skipped" } });
    await db.agentOperation.update({ where: { id }, data: { total: 3 } });
    await expect(bulk.approveOperation(whoOf(c), id)).rejects.toMatchObject({ status: 409, code: "NOTHING_TO_DO" });
    expect((await db.agentOperation.findUniqueOrThrow({ where: { id } })).status).toBe("preview");
  }, 60_000);
});

describe("R1575 review L3: pressing Allow twice makes one fresh preview", () => {
  test("two grants at once: one wins, the other gets a 409, and only one preview waits", async () => {
    const c = await creator();
    await settings.saveAgentSettings(c.user.id, c.user.id, { permissions: { accounts: [c.ig.id] } });
    await post(c, nine(1));
    await post(c, nine(2));
    const r = await send(c.session, null, MOVE);
    expect(r.task!.status).toBe("needs_permission");
    const [a, b] = await Promise.allSettled([tasks.grantAndResume(c.session, r.task!.id, { budgetMs: 20_000 }), tasks.grantAndResume(c.session, r.task!.id, { budgetMs: 20_000 })]);
    const won = [a, b].filter((x) => x.status === "fulfilled");
    const lost = [a, b].filter((x) => x.status === "rejected") as PromiseRejectedResult[];
    expect(won.length).toBe(1);
    expect(lost.length).toBe(1);
    expect(lost[0]!.reason).toMatchObject({ status: 409 });
    expect((won[0] as PromiseFulfilledResult<{ status: string }>).value.status).toBe("awaiting_approval");
    expect(await db.agentOperation.count({ where: { taskId: r.task!.id, status: "preview" } })).toBe(1);
    expect((await settings.getAgentSettings(c.user.id)).permissions.accounts.sort()).toEqual([c.ig.id, c.yt.id].sort());
    const said = await db.agentMessage.count({ where: { conversationId: r.task!.conversationId!, text: { startsWith: "Access granted." } } });
    expect(said).toBe(1);
  }, 90_000);
});

describe("R1575 review L7: findPosts reads newest first when asked", () => {
  test("order desc keeps the latest post under a limit; the default stays soonest first", async () => {
    const c = await creator();
    const early = await post(c, nine(1));
    const late = await post(c, nine(5));
    const who = { ownerId: c.user.id, actorId: c.user.id, scope: null, settings: await settings.getAgentSettings(c.user.id), tz: "UTC", now: new Date() };
    const newest = await posts.findPosts(who, { statuses: ["scheduled"], limit: 1, order: "desc" });
    expect(newest.posts.map((p) => p.id)).toEqual([late.id]);
    const soonest = await posts.findPosts(who, { statuses: ["scheduled"], limit: 1 });
    expect(soonest.posts.map((p) => p.id)).toEqual([early.id]);
  }, 60_000);
});
