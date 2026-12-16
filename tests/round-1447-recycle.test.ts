/**
 * R1447 automatic reposting: "repeat this post every N weeks, M times". Each repeat is a copy booked into the next free
 * queue slot by the minute sweep (housekeeping slot), as the studio owner, through schedulePost (never "now").
 * Behind the Release 3 switch "recycling"; LinkedIn only in this version; Free and approval posts can't repeat.
 */
import { afterAll, beforeAll, describe, expect, mock, setDefaultTimeout, test } from "bun:test";

// Several cases build whole studios (plan, accounts, posts, slots); on a busy machine one can pass 5 s.
setDefaultTimeout(30_000);
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import type { Slot } from "../lib/slots";

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string) => void jar.set(k, v ?? ""),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const g = globalThis as unknown as { __r1447User?: unknown; __queueBackend?: unknown };
mock.module("../lib/auth", () => ({
  ...realAuth,
  getCurrentUser: async () => {
    const { apiPrincipal } = await import("../lib/api-principal");
    return apiPrincipal() ?? g.__r1447User ?? null;
  },
}));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let release: typeof import("../lib/release3");
let core: typeof import("../lib/recycle/core");
let rules: typeof import("../lib/recycle/rules");
let run: typeof import("../lib/recycle/run");
let roles: typeof import("../lib/team/roles");
let listRoute: typeof import("../app/api/recycle/route");
let oneRoute: typeof import("../app/api/recycle/[id]/route");
let dup: typeof import("../lib/posts/duplicate");
const jobs: { name: string; data: Record<string, unknown> }[] = [];
let previousBackend: unknown;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: Record<string, unknown>) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  release = await import("../lib/release3");
  core = await import("../lib/recycle/core");
  rules = await import("../lib/recycle/rules");
  run = await import("../lib/recycle/run");
  roles = await import("../lib/team/roles");
  listRoute = await import("../app/api/recycle/route");
  oneRoute = await import("../app/api/recycle/[id]/route");
  dup = await import("../lib/posts/duplicate");
  await release.saveRelease3({ recycling: true });
}, 60_000);
afterAll(async () => {
  g.__queueBackend = previousBackend;
  delete g.__r1447User;
  await release.saveRelease3({});
});

const DAY = 86_400_000;
const WEEK = 7 * DAY;
let n = 0;
const tag = () => `${Date.now()}-${++n}`;
const read = (p: string) => readFileSync(p, "utf8");

async function person(opts: { paid?: boolean; platforms?: string[] } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `R${t}`, email: `r1447-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  if (opts.paid !== false) {
    const p = await db.plan.create({ data: { slug: `r1447-${t}`, name: "Creator", priceMinor: 100, state: "hidden" } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 400 * DAY) } });
  }
  const accounts: Record<string, { id: string }> = {};
  for (const platform of opts.platforms ?? ["linkedin", "instagram"])
    accounts[platform] = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  return { user, accounts };
}
type Owner = Awaited<ReturnType<typeof person>>;
const session = (u: { id: string; createdAt: Date; timezone: string }, role = "owner", actor: unknown = null) =>
  ({ ...u, role, joinedAt: u.createdAt, actor, scope: null }) as unknown as import("../lib/auth").SessionUser;

/** A post that went out five weeks ago on the given platforms (LinkedIn and Instagram by default). */
async function published(owner: Owner, opts: { platforms?: string[]; requireApproval?: boolean; weeksAgo?: number; mediaGone?: boolean } = {}) {
  const at = new Date(Date.now() - (opts.weeksAgo ?? 5) * WEEK);
  const m = await db.media.create({ data: { userId: owner.user.id, originalFilename: "a.mp4", storageKey: `r1447/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready", deletedAt: opts.mediaGone ? new Date() : null } });
  return db.post.create({
    data: {
      userId: owner.user.id,
      mediaId: m.id,
      title: "Launch day",
      status: "published",
      publishedAt: at,
      launchedAt: at,
      requireApproval: !!opts.requireApproval,
      targets: {
        create: (opts.platforms ?? ["linkedin", "instagram"]).map((platform) => ({
          platform,
          socialAccountId: owner.accounts[platform]!.id,
          caption: `hello ${platform}`,
          title: "t",
          firstComment: platform === "linkedin" ? "first!" : null,
          platformStatus: "published",
          publishedAt: at,
        })),
      },
    },
    include: { targets: true },
  });
}
async function setSlots(userId: string, slots: Slot[]) {
  await db.queueSlot.deleteMany({ where: { userId } });
  for (const s of slots) await db.queueSlot.create({ data: { userId, day: s.day, minute: Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3)) } });
}
/** Hourly slots, half an hour off the clock, every day. */
function hourly(now = new Date()) {
  const minute = (Math.round((now.getUTCMinutes() + 30) / 5) * 5) % 60;
  const times = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
  return [0, 1, 2, 3, 4, 5, 6].flatMap((day) => times.map((time) => ({ day, time })));
}
async function ready(opts: Parameters<typeof published>[1] & { paid?: boolean; slots?: boolean } = {}) {
  const owner = await person({ paid: opts.paid });
  if (opts.slots !== false) await setSlots(owner.user.id, hourly());
  const post = await published(owner, opts);
  return { owner, post, me: session(owner.user) };
}
const code = async (p: Promise<unknown>) => p.then(() => "ok", (e: { status?: number; code?: string }) => `${e.status} ${e.code}`);
const copies = (userId: string, sourceTitle = "Launch day") => db.post.findMany({ where: { userId, title: { startsWith: `${sourceTitle} (repeat` } }, include: { targets: true } });
const later = () => new Date(Date.now() + 1000);

describe("R1447 the rules in core", () => {
  test("gap 2 to 26 weeks, 1 to 12 repeats, with plain words", () => {
    const ok = (everyWeeks: number, maxRuns: number) => core.RuleInput.safeParse({ postId: "p", everyWeeks, maxRuns }).success;
    expect([ok(2, 1), ok(26, 12), ok(4, 3)]).toEqual([true, true, true]);
    expect([ok(1, 3), ok(27, 3), ok(4, 0), ok(4, 13), ok(2.5, 3)]).toEqual([false, false, false, false, false]);
    const bad = core.RuleInput.safeParse({ postId: "p", everyWeeks: 1, maxRuns: 3 });
    expect(bad.success ? "" : bad.error.issues[0]!.message).toBe("Repeat every 2 to 26 weeks.");
    // A patch never fills in defaults (Zod 4 .partial() would reset a column).
    expect(core.RulePatch.parse({})).toEqual({});
  });
  test("titles, first and next dates, resume", () => {
    expect(core.repeatTitle("Launch day", 2, 6)).toBe("Launch day (repeat 2 of 6)");
    expect(core.repeatTitle("Launch day (copy)", 1, 3)).toBe("Launch day (repeat 1 of 3)");
    expect(core.repeatTitle("Launch day (repeat 1 of 3)", 2, 3)).toBe("Launch day (repeat 2 of 3)");
    expect(core.repeatTitle(null, 1, 1)).toBe("Post (repeat 1 of 1)");
    const now = new Date("2027-03-01T00:00:00Z");
    expect(core.firstRepeatAt(now, new Date("2027-02-25T00:00:00Z"), 2).toISOString()).toBe("2027-03-11T00:00:00.000Z");
    expect(core.firstRepeatAt(now, new Date("2026-01-01T00:00:00Z"), 2).toISOString()).toBe(now.toISOString());
    expect(core.nextRepeatAt(now, 4).getTime() - now.getTime()).toBe(4 * WEEK);
    expect(core.resumeAt(new Date("2027-01-01T00:00:00Z"), now).toISOString()).toBe(now.toISOString());
    expect(core.RECYCLE_PLATFORMS).toEqual(["linkedin"]);
    expect(Object.keys(core.RECYCLE_CLOSED).sort()).toEqual(["facebook", "instagram", "threads", "tiktok", "x", "youtube"]);
  });
});

describe("R1447 making a rule", () => {
  test("a live LinkedIn post repeats on LinkedIn only, first due a full gap after it went out (or now)", async () => {
    const { post, me } = await ready({ weeksAgo: 1 });
    const now = new Date();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 4, maxRuns: 3 }, now);
    expect(core.parsePlatforms(rule.platforms)).toEqual(["linkedin"]);
    expect(rule.status).toBe("active");
    expect(Math.abs(rule.nextAt.getTime() - (post.publishedAt!.getTime() + 4 * WEEK))).toBeLessThan(1000);
    // Only one open rule per post.
    expect(await code(rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 2 }))).toBe("409 ALREADY_REPEATING");
  });
  test("refused: switch off, Free plan, approval posts, nothing on LinkedIn, no queue times", async () => {
    const a = await ready();
    await release.saveRelease3({});
    expect(await code(rules.createRule(a.me, { postId: a.post.id, everyWeeks: 4, maxRuns: 3 }))).toBe("403 FEATURE_OFF");
    await release.saveRelease3({ recycling: true });
    const free = await ready({ paid: false });
    expect(await code(rules.createRule(free.me, { postId: free.post.id, everyWeeks: 4, maxRuns: 3 }))).toBe("402 PLAN");
    const appr = await ready({ requireApproval: true });
    expect(await code(rules.createRule(appr.me, { postId: appr.post.id, everyWeeks: 4, maxRuns: 3 }))).toBe("400 NOT_REPEATABLE");
    const ig = await ready({ platforms: ["instagram"] });
    expect(await code(rules.createRule(ig.me, { postId: ig.post.id, everyWeeks: 4, maxRuns: 3 }))).toBe("400 NOT_REPEATABLE");
    await rules.createRule(ig.me, { postId: ig.post.id, everyWeeks: 4, maxRuns: 3 }).catch((e: Error) => expect(e.message).toContain("Instagram"));
    const noSlots = await ready({ slots: false });
    expect(await code(rules.createRule(noSlots.me, { postId: noSlots.post.id, everyWeeks: 4, maxRuns: 3 }))).toBe("409 NO_QUEUE_SLOTS");
    expect(await code(rules.createRule(a.me, { postId: a.post.id, everyWeeks: 1, maxRuns: 3 }))).not.toBe("ok");
  });
  test("the sheet's options say what can repeat and why not", async () => {
    const { post, me } = await ready();
    const o = await rules.repeatOptions(me, post.id);
    expect(o.blocked).toBeNull();
    expect(o.hasSlots).toBe(true);
    expect(o.firstSlot).not.toBeNull();
    expect(o.platforms).toEqual([
      { platform: "linkedin", open: true, why: null },
      { platform: "instagram", open: false, why: core.RECYCLE_CLOSED.instagram! },
    ]);
    const free = await ready({ paid: false });
    expect((await rules.repeatOptions(free.me, free.post.id)).blocked).toBe(rules.FREE_WORDS);
  });
  test("editors can't set up or change repeats; managers can", () => {
    expect(roles.memberBlock("editor", "POST", "/api/recycle")).toContain("Editors can't set up repeats");
    expect(roles.memberBlock("editor", "PATCH", "/api/recycle/abc")).toContain("Editors can't set up repeats");
    expect(roles.memberBlock("editor", "GET", "/api/recycle")).toBeNull();
    expect(roles.memberBlock("manager", "POST", "/api/recycle")).toBeNull();
  });
});

describe("R1447 the sweep books repeats", () => {
  test("a due rule books a LinkedIn copy into a free queue slot, never now, keeping the first comment and the file", async () => {
    const { owner, post, me } = await ready();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 4, maxRuns: 3 });
    const before = Date.now();
    const res = await run.runDueRecycles(later());
    expect(res).toMatchObject({ booked: 1, paused: 0 });
    const made = await copies(owner.user.id);
    expect(made.length).toBe(1);
    const c = made[0]!;
    expect(c.title).toBe("Launch day (repeat 1 of 3)");
    expect(c.status).toBe("scheduled");
    expect(c.scheduledAt!.getTime()).toBeGreaterThan(before + 60_000);
    // On one of the studio's queue times.
    const minutes = new Set((await db.queueSlot.findMany({ where: { userId: owner.user.id } })).map((s) => s.minute));
    expect(minutes.has(c.scheduledAt!.getUTCHours() * 60 + c.scheduledAt!.getUTCMinutes())).toBe(true);
    expect(c.mediaId).toBe(post.mediaId);
    expect(c.targets.map((t) => [t.platform, t.caption, t.firstComment])).toEqual([["linkedin", "hello linkedin", "first!"]]);
    const after = await db.recycleRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect([after.runs, after.status, after.lastPostId, after.lockUntil]).toEqual([1, "active", c.id, null]);
    expect(after.nextAt.getTime() - after.lastRunAt!.getTime()).toBe(4 * WEEK);
    expect(await db.recycleCopy.findMany({ where: { ruleId: rule.id }, select: { runNo: true, outcome: true, postId: true } })).toEqual([{ runNo: 1, outcome: "booked", postId: c.id }]);
    expect(jobs.some((j) => j.name === "SCHEDULED_POST" && j.data.postId === c.id)).toBe(true);
    // Not due again until the gap has passed.
    expect((await run.runDueRecycles(later())).booked ?? 0).toBe(0);
    expect((await copies(owner.user.id)).length).toBe(1);
  });
  test("two sweeps at once make one copy", async () => {
    const { owner, post, me } = await ready();
    await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 2 });
    const now = later();
    await Promise.all([run.runDueRecycles(now), run.runDueRecycles(now), run.runDueRecycles(now)]);
    expect((await copies(owner.user.id)).length).toBe(1);
  });
  test("the last repeat finishes the rule", async () => {
    const { owner, post, me } = await ready();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 1 });
    expect((await run.runDueRecycles(later())).done).toBeGreaterThanOrEqual(1);
    expect((await db.recycleRule.findUniqueOrThrow({ where: { id: rule.id } })).status).toBe("done");
    expect((await copies(owner.user.id))[0]!.title).toBe("Launch day (repeat 1 of 1)");
  });
  test("switched off: nothing is made", async () => {
    const { owner, post, me } = await ready();
    await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 2 });
    await release.saveRelease3({});
    expect(await run.runDueRecycles(later())).toEqual({ off: true });
    await release.saveRelease3({ recycling: true });
    expect((await copies(owner.user.id)).length).toBe(0);
  });
  test("no queue times: paused with the reason, no draft left, the creator is told", async () => {
    const { owner, post, me } = await ready();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 2 });
    await setSlots(owner.user.id, []);
    await run.runDueRecycles(later());
    const r = await db.recycleRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect([r.status, r.runs, r.pausedReason]).toEqual(["paused", 0, "No queue times are set. Add them in Settings > Queue slots."]);
    expect((await copies(owner.user.id)).length).toBe(0);
    expect(await db.recycleCopy.count({ where: { ruleId: rule.id } })).toBe(0);
    const notice = await db.notice.findFirst({ where: { userId: owner.user.id, kind: "recycle" } });
    expect(notice?.href).toBe("/content/repeats");
    expect(notice?.body).toContain("Launch day");
    // Resume needs the queue back first, then picks up from now (never a burst of missed repeats).
    expect(await code(rules.changeRule(me, rule.id, { status: "active" }))).toBe("409 NO_QUEUE_SLOTS");
    await setSlots(owner.user.id, hourly());
    const back = await rules.changeRule(me, rule.id, { status: "active" });
    expect(back.status).toBe("active");
    expect(back.pausedReason).toBeNull();
    expect(back.nextAt.getTime()).toBeGreaterThanOrEqual(r.nextAt.getTime());
    await run.runDueRecycles(later());
    expect((await copies(owner.user.id)).length).toBe(1);
  });
  test("a disconnected account, a gone file, a plan downgrade and a post taken down each pause the rule", async () => {
    const a = await ready();
    const ra = await rules.createRule(a.me, { postId: a.post.id, everyWeeks: 2, maxRuns: 2 });
    await db.socialAccount.update({ where: { id: a.owner.accounts.linkedin!.id }, data: { status: "needs_reconnect" } });
    const b = await ready();
    const rb = await rules.createRule(b.me, { postId: b.post.id, everyWeeks: 2, maxRuns: 2 });
    await db.media.update({ where: { id: b.post.mediaId! }, data: { deletedAt: new Date() } });
    const c = await ready();
    const rc = await rules.createRule(c.me, { postId: c.post.id, everyWeeks: 2, maxRuns: 2 });
    await db.subscription.updateMany({ where: { userId: c.owner.user.id }, data: { status: "canceled", currentPeriodEnd: new Date(Date.now() - DAY) } });
    const d = await ready();
    const rd = await rules.createRule(d.me, { postId: d.post.id, everyWeeks: 2, maxRuns: 2 });
    await db.postTarget.updateMany({ where: { postId: d.post.id, platform: "linkedin" }, data: { removedAt: new Date() } });
    await run.runDueRecycles(later());
    const reason = async (id: string) => (await db.recycleRule.findUniqueOrThrow({ where: { id } })).pausedReason;
    expect(await reason(ra.id)).toBe("Reconnect LinkedIn to keep repeating.");
    expect(await reason(rb.id)).toBe("The file for this post is gone, so it can't repeat.");
    expect(await reason(rc.id)).toContain(rules.FREE_WORDS);
    expect(await reason(rd.id)).toContain("live on LinkedIn");
    for (const o of [a, b, c, d]) expect((await copies(o.owner.user.id)).length).toBe(0);
  });
  test("a run left half done by a crashed sweep is taken over, not booked twice", async () => {
    const { owner, post, me } = await ready();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 3 });
    // The crashed sweep had booked its copy but not counted it yet.
    const orphan = await db.post.create({ data: { userId: owner.user.id, title: "Launch day (repeat 1 of 3)", status: "scheduled", scheduledAt: new Date(Date.now() + DAY) } });
    const old = new Date(Date.now() - 10 * 60_000);
    await db.recycleCopy.create({ data: { ruleId: rule.id, runNo: 1, outcome: "booking", postId: orphan.id, at: old } });
    await run.runDueRecycles(later());
    const r = await db.recycleRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect(r.runs).toBe(1);
    expect((await copies(owner.user.id)).map((p) => p.id)).toEqual([orphan.id]);
    // A leftover draft is removed and the run is made properly.
    const b = await ready();
    const rb = await rules.createRule(b.me, { postId: b.post.id, everyWeeks: 2, maxRuns: 3 });
    const draft = await db.post.create({ data: { userId: b.owner.user.id, title: "Launch day (repeat 1 of 3)" } });
    await db.recycleCopy.create({ data: { ruleId: rb.id, runNo: 1, outcome: "booking", postId: draft.id, at: old } });
    await run.runDueRecycles(later());
    expect(await db.post.findUnique({ where: { id: draft.id } })).toBeNull();
    const made = await copies(b.owner.user.id);
    expect(made.map((p) => p.status)).toEqual(["scheduled"]);
    expect(await db.recycleCopy.findFirst({ where: { ruleId: rb.id, runNo: 1 }, select: { outcome: true, postId: true } })).toEqual({ outcome: "booked", postId: made[0]!.id });
    // A sweep that died before it noted its copy: the draft is found by the run's title and removed.
    const c = await ready();
    const rc = await rules.createRule(c.me, { postId: c.post.id, everyWeeks: 2, maxRuns: 3 });
    await db.recycleCopy.create({ data: { ruleId: rc.id, runNo: 1, outcome: "booking", at: old } });
    const lost = await db.post.create({ data: { userId: c.owner.user.id, title: "Launch day (repeat 1 of 3)" } });
    await run.runDueRecycles(later());
    expect(await db.post.findUnique({ where: { id: lost.id } })).toBeNull();
    expect((await copies(c.owner.user.id)).map((p) => p.status)).toEqual(["scheduled"]);
  });
  test("a run another sweep is still making (younger than the lock) is left alone", async () => {
    const { owner, post, me } = await ready();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 3 });
    const draft = await db.post.create({ data: { userId: owner.user.id, title: "Launch day (repeat 1 of 3)" } });
    await db.recycleCopy.create({ data: { ruleId: rule.id, runNo: 1, outcome: "booking", postId: draft.id } });
    expect(await run.runDueRecycles(later())).toMatchObject({ booked: 0, skipped: 1 });
    expect(await db.post.findUnique({ where: { id: draft.id } })).not.toBeNull();
    const r = await db.recycleRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect([r.status, r.runs]).toEqual(["active", 0]);
  });
  test("a shorter or longer gap before the first repeat moves the first one", async () => {
    const { post, me } = await ready();
    // Went out five weeks ago: every 4 weeks is due now, every 8 weeks is three weeks off.
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 4, maxRuns: 3 });
    expect(rule.nextAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    const moved = await rules.changeRule(me, rule.id, { everyWeeks: 8 });
    expect(Math.round((moved.nextAt.getTime() - Date.now()) / WEEK)).toBe(3);
  });
  test("pause, change and stop; stop is final", async () => {
    const { post, me } = await ready();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 4, maxRuns: 3 });
    expect((await rules.changeRule(me, rule.id, { status: "paused" })).status).toBe("paused");
    expect(await run.runDueRecycles(later())).toMatchObject({ booked: 0 });
    expect((await rules.changeRule(me, rule.id, { everyWeeks: 6, maxRuns: 5 })).everyWeeks).toBe(6);
    expect((await rules.changeRule(me, rule.id, { status: "stopped" })).status).toBe("stopped");
    expect(await code(rules.changeRule(me, rule.id, { status: "active" }))).toBe("409 FINAL");
    // A stopped rule frees the post for a new one.
    expect((await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 1 })).status).toBe("active");
  });
  test("deleting the post removes its rules; repeats already made stay", async () => {
    const { owner, post, me } = await ready();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 3 });
    await run.runDueRecycles(later());
    await db.post.delete({ where: { id: post.id } });
    expect(await db.recycleRule.findUnique({ where: { id: rule.id } })).toBeNull();
    expect((await copies(owner.user.id)).length).toBe(1);
  });
  test("old finished rules are pruned after 90 days", async () => {
    const { post, me } = await ready();
    const rule = await rules.createRule(me, { postId: post.id, everyWeeks: 2, maxRuns: 1 });
    await db.recycleRule.update({ where: { id: rule.id }, data: { status: "stopped" } });
    expect(await rules.pruneRules(new Date(Date.now() + 91 * DAY))).toBeGreaterThanOrEqual(1);
    expect(await db.recycleRule.findUnique({ where: { id: rule.id } })).toBeNull();
  });
});

describe("R1447 routes", () => {
  const req = (method: string, path: string, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } });
  test("create, list, pause and stop through the API; editors are refused", async () => {
    const { post, me, owner } = await ready();
    g.__r1447User = me;
    const made = await listRoute.POST(req("POST", "/api/recycle", { postId: post.id, everyWeeks: 3, maxRuns: 2 }), { params: Promise.resolve({}) } as never);
    expect(made.status).toBe(201);
    const id = ((await made.json()) as { rule: { id: string } }).rule.id;
    const list = (await (await listRoute.GET(req("GET", "/api/recycle"), { params: Promise.resolve({}) } as never)).json()) as { rules: { id: string; status: string; title: string; platforms: string[] }[] };
    expect(list.rules.map((r) => [r.id, r.status, r.title, r.platforms])).toEqual([[id, "active", "Launch day", ["linkedin"]]]);
    const opts = (await (await listRoute.GET(req("GET", `/api/recycle?postId=${post.id}`), { params: Promise.resolve({}) } as never)).json()) as { rule: { id: string } | null };
    expect(opts.rule?.id).toBe(id);
    const paused = await oneRoute.PATCH(req("PATCH", `/api/recycle/${id}`, { status: "paused" }), { params: Promise.resolve({ id }) } as never);
    expect(((await paused.json()) as { rules: { status: string }[] }).rules[0]!.status).toBe("paused");
    const stopped = await oneRoute.DELETE(req("DELETE", `/api/recycle/${id}`), { params: Promise.resolve({ id }) } as never);
    expect(((await stopped.json()) as { rules: { status: string }[] }).rules[0]!.status).toBe("stopped");
    // Someone else's rule is not found.
    const other = await ready();
    g.__r1447User = other.me;
    expect((await oneRoute.PATCH(req("PATCH", `/api/recycle/${id}`, { status: "paused" }), { params: Promise.resolve({ id }) } as never)).status).toBe(404);
    // An editor in the owner's studio.
    g.__r1447User = session(owner.user, "editor", { id: other.owner.user.id, name: "Ed", email: "ed@test.dev" });
    const ed = await listRoute.POST(req("POST", "/api/recycle", { postId: post.id, everyWeeks: 3, maxRuns: 2 }), { params: Promise.resolve({}) } as never);
    expect(ed.status).toBe(403);
    delete g.__r1447User;
  });
});

describe("R1447 wiring", () => {
  test("the sweep runs repeats on the housekeeping slot only (so never when shed)", () => {
    const src = read("app/api/cron/sweep/route.ts");
    expect(src).toMatch(/const repeats = plan\.housekeeping \? await import\("@\/lib\/recycle\/run"\)/);
    expect(src).toContain("agents, repeats }");
  });
  test("a Pause or Stop pressed during a run stands; a booked copy is never undone; a failing rule steps back", () => {
    const src = read("lib/recycle/run.ts");
    // Status only moves on while the rule is still active.
    expect(src).toContain('db.recycleRule.updateMany({ where: { id: rule.id, status: "active" }, data: { ...counted, status: done ? "done" : "active", pausedReason: null } })');
    expect(src).toContain('db.recycleRule.updateMany({ where: { id: rule.id, status: "active" }, data: { status: "paused", pausedReason: reason } })');
    expect(src).not.toMatch(/db\.recycleRule\.update\(\{/);
    // A refusal after the copy left Drafts counts the run instead of freeing it (Resume would post it twice).
    expect(src).toContain('if (now2 && now2.status !== "draft")');
    expect(src).toContain("nextAt: new Date(Date.now() + RETRY_MS)");
  });
  test("document posts get a page tile wherever a thumbnail shows", () => {
    expect(read("lib/retention/home.ts")).toContain('doc: p.format === "document"');
    expect(read("components/home/RecycleCard.tsx")).toContain('p.doc ? <DocTile');
    for (const f of ["components/content/ContentLibrary.tsx", "components/posts/PostModal.tsx", "components/approvals/ApprovalsBoard.tsx", "components/recycle/RepeatsView.tsx"]) expect(read(f)).toContain("<DocTile");
    expect(read("components/content/ContentLibrary.tsx")).not.toMatch(/format === "document"[^\n]*<Thumb/);
  });
  test("the admin switch row, the studio's features, the Home button and the Repeats page", () => {
    expect(read("components/admin/Release3Card.tsx")).toContain('{ key: "recycling", label: "Automatic reposting"');
    expect(read("app/(studio)/layout.tsx")).toContain("recycling: !!r3?.recycling");
    expect(read("components/shell/Features.tsx")).toContain("recycling: false");
    const card = read("components/home/RecycleCard.tsx");
    expect(card).toContain("{recycling && (");
    expect(card).toContain("<RepeatSheet");
    expect(read("app/(studio)/content/repeats/page.tsx")).toContain('if (!(await featureOn("recycling"))) notFound();');
    // R1497: Repeats is a Content tab while the switch is on (it was a link under the Content header).
    expect(read("lib/content-tabs.ts")).toContain('{ id: "repeats", label: "Repeats", href: "/content/repeats" }');
    expect(read("components/content/ContentTabs.tsx")).toContain("const tabs = contentTabs(recycling);");
  });
  test("both schemas carry the tables", () => {
    for (const f of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const s = read(f);
      expect(s).toContain("model RecycleRule {");
      expect(s).toContain("@@unique([ruleId, runNo])");
      expect(s).toContain('recycleRules RecycleRule[] @relation("RecycleSource")');
    }
  });
  test("Duplicate still makes a full copy", async () => {
    const { owner, post } = await ready();
    const v = await dup.duplicatePost(owner.user.id, post.id);
    expect(v.title).toBe("Launch day (copy)");
    expect(v.targets.map((t: { platform: string }) => t.platform).sort()).toEqual(["instagram", "linkedin"]);
  });
});
