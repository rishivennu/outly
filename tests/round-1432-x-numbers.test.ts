/**
 * R1432 X post numbers: off by default and silent while off; paid plans only; a frugal four-read schedule
 * (1 h, 24 h, 7 d, 30 d), batched per account in GET /2/tweets calls of up to 100 ids; 402 and 429 pause every
 * X read without touching the account or the posting-credits marker; every billed read metered and stored;
 * a monthly ceiling and a daily cap on the ceiling's own counter (reserved before each call, fail closed);
 * one sheet refresh per post per UTC day, ten per studio, inside the 35 day window.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

let db: typeof import("../lib/db").db;
let xn: typeof import("../lib/insights/x-numbers");
let core: typeof import("../lib/insights/x-numbers-core");
let post: typeof import("../lib/insights/post");
let sync: typeof import("../lib/analytics/sync");
let credits: typeof import("../lib/social/credits");
let enc: (s: string) => string;
let n = 0;
let planId = "";

const H = 3600_000;
const D = 864e5;
const T0 = Date.UTC(2026, 9, 1, 0, 0, 0); // a fixed fake clock: 2026-10-01 00:00 UTC
const at = (ms: number) => new Date(T0 + ms);
// Tests that write 100+ posts into SQLite take seconds on a busy machine, past bun's 5 s default.
const VOLUME_MS = 60_000;

const realFetch = globalThis.fetch;
type Call = { ids: string[]; auth: string; url: string };
let calls: Call[] = [];
let answer: (c: Call) => Response;
const pm = (id: string) => ({ impression_count: 1000 + id.length, like_count: 40, reply_count: 5, retweet_count: 3, quote_count: 2, bookmark_count: 7 });
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
const allFound = (c: Call) => ok({ data: c.ids.map((id) => ({ id, text: "t", public_metrics: pm(id) })) });

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  xn = await import("../lib/insights/x-numbers");
  core = await import("../lib/insights/x-numbers-core");
  post = await import("../lib/insights/post");
  sync = await import("../lib/analytics/sync");
  credits = await import("../lib/social/credits");
  enc = (await import("../lib/crypto")).encrypt;
  planId = (await db.plan.create({ data: { slug: `t-r1432-${Date.now()}`, name: "Test Creator", priceMinor: 100, state: "hidden", xPostLimit: 20 } })).id;
}, 60_000);

beforeEach(async () => {
  calls = [];
  answer = allFound;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const u = new URL(url);
    const c = { url, ids: (u.searchParams.get("ids") ?? "").split(",").filter(Boolean), auth: String((init?.headers as Record<string, string>)?.authorization ?? "") };
    calls.push(c);
    return answer(c);
  }) as typeof fetch;
  await db.postTarget.deleteMany({ where: { platform: "x" } });
  await db.costEvent.deleteMany({ where: { feature: "x-numbers" } });
  await db.costDaily.deleteMany({ where: { feature: "x-numbers" } });
  await db.setting.deleteMany({ where: { OR: [{ key: { in: ["x-numbers:pause", "x-numbers:call", "platform-credits:x", "subs.economics"] } }, { key: { startsWith: "x-numbers:used:" } }, { key: { startsWith: "x-numbers:refresh:" } }] } });
  (await import("../lib/subscriptions/policy")).clearPolicyCache();
  await db.accountSyncState.deleteMany({});
  credits.__resetCreditsMemory();
  await xn.saveXNumbersConfig({ enabled: true });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function owner(paid = true) {
  const u = await db.user.create({ data: { name: `X ${++n}`, email: `r1432-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  if (paid)
    await db.subscription.create({ data: { userId: u.id, planId, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 400 * D), autoRenew: false } });
  return u;
}
async function account(userId: string, tok = `tok-${++n}`) {
  return db.socialAccount.create({ data: { userId, platform: "x", platformUserId: `x-user-${++n}`, username: `creator${n}`, accessToken: enc(tok), status: "connected" } });
}
/** `count` published X destinations of one account, ids `<prefix>-0..`; `publishedAt` may give each its own time. */
async function posts(userId: string, accountId: string, count: number, publishedAt: Date | ((i: number) => Date), prefix = `p${++n}`) {
  const media = await db.media.create({ data: { userId, storageKey: `sample/${prefix}.mp4`, originalFilename: "a.mp4", mimeType: "video/mp4", size: 10, status: "ready" } });
  const ids = Array.from({ length: count }, (_, i) => `${prefix}-post-${i}`);
  await db.post.createMany({ data: ids.map((id) => ({ id, userId, mediaId: media.id, status: "published", title: "Clip" })) });
  await db.postTarget.createMany({
    data: ids.map((id, i) => ({ postId: id, platform: "x", socialAccountId: accountId, platformStatus: "published", platformPostId: `${prefix}-${i}`, platformUrl: `https://x.com/i/status/${prefix}-${i}`, publishedAt: typeof publishedAt === "function" ? publishedAt(i) : publishedAt })),
  });
  return db.postTarget.findMany({ where: { socialAccountId: accountId }, include: { socialAccount: true }, orderBy: { platformPostId: "asc" } });
}
const row = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id }, include: { socialAccount: true } });
/** The sheet on the fake clock (post.targetInsights runs on the real one). */
const sheetAt = (t: Awaited<ReturnType<typeof row>>, now: Date, refresh = false) =>
  xn.xTargetInsights(t, { targetId: t.id, platform: "x", accountName: null, url: t.platformUrl, publishedAt: t.publishedAt?.toISOString() ?? null, status: "unavailable", metrics: {}, unavailable: [], notes: [], fetchedAt: null, message: null }, { now, refresh });
const counted = (now: Date) => xn.xReadsThisMonth(now);
const bigCeiling = () => xn.saveXNumbersConfig({ enabled: true, monthlyReads: 10_000 });
const metered = async (userId?: string) => (await db.costEvent.aggregate({ where: { feature: "x-numbers", ...(userId ? { userId } : {}) }, _sum: { units: true } }))._sum.units ?? 0;

describe("switch off", () => {
  test("off by default: no X call, the old sheet sentence and the old sync answer", async () => {
    await db.setting.deleteMany({ where: { key: "x-numbers:config" } });
    (await import("../lib/cache")).invalidate("x-numbers:config");
    expect((await xn.xNumbersConfig()).enabled).toBe(false);
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, new Date(Date.now() - 2 * H));
    const ins = await post.targetInsights(t, { refresh: true });
    expect(ins.status).toBe("unavailable");
    expect(ins.message).toBe("Outlly can't read per-post analytics from X yet. Open the post on X to see them.");
    expect(ins.code).toBeUndefined();
    const r = await sync.syncMetrics({ now: new Date() });
    expect("x" in r).toBe(false);
    expect(await xn.syncXNumbers()).toBeNull();
    expect(await xn.xNumbersStatus()).toBeNull();
    expect(calls).toHaveLength(0);
    expect(await metered()).toBe(0);
  });
});

describe("plan gate", () => {
  test("Free has no X numbers: the sheet says so and the sync never reads its posts", async () => {
    const free = await owner(false);
    const a = await account(free.id);
    const [t] = await posts(free.id, a.id, 1, at(0));
    const ins = await post.targetInsights(t, { refresh: true });
    expect(ins.code).toBe("PLAN_LIMIT");
    expect(ins.message).toBe("X post numbers come with the paid plans. Upgrade in Billing to see them here.");
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(r).toMatchObject({ accounts: 0, calls: 0 });
    expect(calls).toHaveLength(0);
  });
  test("a paid plan is read", async () => {
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 1, at(0));
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(r).toMatchObject({ accounts: 1, calls: 1, returned: 1 });
  });
});

describe("the four-read schedule", () => {
  test("pure rule: 1 h, 24 h, 7 d, 30 d, once per UTC day, never after the 30 day read", () => {
    const p = T0;
    expect(core.xReadDue(p, null, p + 30 * 60_000)).toBe(false);
    expect(core.xReadDue(p, null, p + H)).toBe(true);
    expect(core.xReadDue(p, p + H, p + 20 * H)).toBe(false);
    expect(core.xReadDue(p, p + H, p + 24 * H)).toBe(true);
    expect(core.xReadDue(p, p + 24 * H, p + 6 * D)).toBe(false);
    expect(core.xReadDue(p, p + 24 * H, p + 7 * D)).toBe(true);
    expect(core.xReadDue(p, p + 7 * D, p + 30 * D)).toBe(true);
    expect(core.xReadDue(p, p + 30 * D, p + 31 * D)).toBe(false);
    expect(core.xReadDue(p, p + 30 * D, p + 34 * D)).toBe(false);
    // Not twice in one UTC day: read at 00:05, the 7 day mark passes at 22:00 the same day, so it waits for midnight.
    const q = T0 + 22 * H - 7 * D;
    expect(core.xReadDue(q, T0 + 5 * 60_000, T0 + 23 * H)).toBe(false);
    expect(core.xReadDue(q, T0 + 5 * 60_000, T0 + 24 * H + 60_000)).toBe(true);
  });

  test("through the sweeper with a fake clock: exactly four reads in 35 days", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0));
    const runs = [30 * 60_000, H + 60_000, 2 * H, 23 * H, 25 * H, 26 * H, 3 * D, 7 * D + H, 7 * D + 2 * H, 20 * D, 30 * D + H, 30 * D + 5 * H, 31 * D + H, 34 * D];
    const readAt: number[] = [];
    for (const ms of runs) {
      const before = calls.length;
      await xn.syncXNumbers({ now: at(ms) });
      if (calls.length > before) readAt.push(ms);
    }
    expect(readAt).toEqual([H + 60_000, 25 * H, 7 * D + H, 30 * D + H]);
    expect((await row(t.id)).metricsCheckedAt?.getTime()).toBe(T0 + 30 * D + H);
  });
});

describe("batching", () => {
  test("250 due posts of one account: 3 calls of 100, 100 and 50 ids, metered as 250", async () => {
    await bigCeiling();
    const u = await owner();
    const a = await account(u.id, "tok-solo");
    await posts(u.id, a.id, 250, at(0));
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(calls.map((c) => c.ids.length)).toEqual([100, 100, 50]);
    expect(new Set(calls.flatMap((c) => c.ids)).size).toBe(250);
    for (const c of calls) {
      expect(c.url.startsWith("https://api.x.com/2/tweets?ids=")).toBe(true);
      expect(new URL(c.url).searchParams.get("tweet.fields")).toBe("public_metrics");
      expect(c.url).not.toContain("non_public_metrics");
      expect(c.auth).toBe("Bearer tok-solo");
    }
    expect(r).toMatchObject({ accounts: 1, calls: 3, returned: 250, missing: 0, stopped: null });
    expect(await metered(u.id)).toBe(250);
    expect(await counted(at(2 * H))).toBe(250);
  }, VOLUME_MS);

  test("two accounts are read in separate calls, each with its own token", async () => {
    const u1 = await owner();
    const u2 = await owner();
    const a1 = await account(u1.id, "tok-one");
    const a2 = await account(u2.id, "tok-two");
    await posts(u1.id, a1.id, 2, at(0), "aa");
    await posts(u2.id, a2.id, 3, at(0), "bb");
    await xn.syncXNumbers({ now: at(2 * H) });
    expect(calls).toHaveLength(2);
    const byTok = Object.fromEntries(calls.map((c) => [c.auth, c.ids.sort()]));
    expect(byTok["Bearer tok-one"]).toEqual(["aa-0", "aa-1"]);
    expect(byTok["Bearer tok-two"]).toEqual(["bb-0", "bb-1", "bb-2"]);
    expect(await metered(u1.id)).toBe(2);
    expect(await metered(u2.id)).toBe(3);
  });
});

describe("a post X leaves out", () => {
  test("first miss: asked again at its next mark; second miss: never again. Not metered, not counted", async () => {
    const u = await owner();
    const a = await account(u.id);
    const ts = await posts(u.id, a.id, 3, at(0), "mm");
    answer = (c) => ok({ data: c.ids.filter((id) => id !== "mm-1").map((id) => ({ id, public_metrics: pm(id) })), errors: [{ resource_id: "mm-1", type: "https://api.x.com/2/problems/resource-not-found" }] });
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(r).toMatchObject({ returned: 2, missing: 1 });
    expect(await metered(u.id)).toBe(2);
    expect(await counted(at(2 * H))).toBe(2);
    const gone = ts.find((t) => t.platformPostId === "mm-1")!;
    expect((await row(gone.id)).lastSyncError).toBe("X_MISSING");
    const once = await post.targetInsights(await row(gone.id));
    expect(once).toMatchObject({ status: "unavailable", code: "X_MISSING" });
    expect(once.message).toContain("asks once more");

    await xn.syncXNumbers({ now: at(25 * H) });
    expect(calls).toHaveLength(2);
    expect(calls[1].ids.sort()).toEqual(["mm-0", "mm-1", "mm-2"]);
    expect((await row(gone.id)).lastSyncError).toBe("X_NOT_RETURNED");

    await xn.syncXNumbers({ now: at(7 * D + H) });
    expect(calls).toHaveLength(3);
    expect(calls[2].ids.sort()).toEqual(["mm-0", "mm-2"]);
    expect(await metered(u.id)).toBe(6);
    expect(await counted(at(7 * D + H))).toBe(6);
    const ins = await post.targetInsights(await row(gone.id), { refresh: true });
    expect(ins.code).toBe("X_NOT_RETURNED");
    expect(ins.message).toContain("deleted or protected on X");
    expect(calls).toHaveLength(3);
  });

  test("a post X answers again after one miss is back to normal", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "mb");
    answer = () => ok({ errors: [{ resource_id: "mb-0" }] });
    await xn.syncXNumbers({ now: at(2 * H) });
    expect((await row(t.id)).lastSyncError).toBe("X_MISSING");
    answer = allFound;
    await xn.syncXNumbers({ now: at(25 * H) });
    expect((await row(t.id)).lastSyncError).toBeNull();
    expect(await db.targetMetric.count({ where: { targetId: t.id } })).toBe(1);
  });
});

describe("out of credits (402) and rate limits (429)", () => {
  test("402 stops the whole batch, pauses X reads with its own reason, gives the reads back, never touches the posting marker", async () => {
    await bigCeiling();
    const u1 = await owner();
    const u2 = await owner();
    const a1 = await account(u1.id);
    const a2 = await account(u2.id);
    await posts(u1.id, a1.id, 150, at(0), "c1");
    const [t2] = await posts(u2.id, a2.id, 1, at(0), "c2");
    answer = () => new Response(JSON.stringify({ title: "CreditsDepleted", type: "https://api.x.com/2/problems/credits-depleted" }), { status: 402 });
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(r).toMatchObject({ calls: 1, stopped: "OUT_OF_CREDITS" });
    expect(calls).toHaveLength(1);
    expect(await credits.creditsOut("x")).toBeNull();
    for (const id of [a1.id, a2.id]) expect((await db.socialAccount.findUniqueOrThrow({ where: { id } })).status).toBe("connected");
    expect(await metered()).toBe(0);
    expect(await counted(at(2 * H))).toBe(0);
    expect(await xn.xPause(at(2 * H))).toMatchObject({ code: "OUT_OF_CREDITS" });

    // The sheet: no stored numbers yet, so it says X numbers are paused and the account is fine. No call.
    const sheet = await sheetAt(await row(t2.id), at(2 * H + 60_000), true);
    expect(sheet.status).toBe("unavailable");
    expect(sheet.code).toBe("OUT_OF_CREDITS");
    expect(sheet.message).toBe("X numbers are paused for now. Nothing is wrong with your X account, and Outlly picks them up again on its own.");
    expect(calls).toHaveLength(1);

    // Inside the pause nothing is asked.
    expect(await xn.syncXNumbers({ now: at(2 * H + 10 * 60_000) })).toMatchObject({ calls: 0, stopped: "PAUSED" });
    expect(calls).toHaveLength(1);
    expect((await xn.xNumbersStatus(at(2 * H)))?.pauseCode).toBe("OUT_OF_CREDITS");

    // Posting ran out meanwhile (R1407 marker): a good read after the pause leaves that marker alone.
    await credits.noteCredits("x", true, "credits-depleted");
    answer = allFound;
    const again = await xn.syncXNumbers({ now: at(2 * H + 31 * 60_000) });
    expect(again).toMatchObject({ stopped: null, returned: 151 });
    expect(await credits.creditsOut("x")).not.toBeNull();
  }, VOLUME_MS);

  test("a 429 asking for days waits at most 6 hours", async () => {
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 1, at(0), "rl6");
    answer = () => new Response("{}", { status: 429, headers: { "retry-after": String(3 * 86400) } });
    expect(await xn.syncXNumbers({ now: at(2 * H) })).toMatchObject({ calls: 1, stopped: "RATE_LIMITED" });
    expect((await xn.xPause(at(2 * H)))?.until).toBe(at(2 * H).getTime() + 6 * H);
    expect(await counted(at(2 * H))).toBe(0);
  });

  test("429 honours x-rate-limit-reset and stops the batch", async () => {
    await bigCeiling();
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 120, at(0), "rl");
    answer = () => new Response("{}", { status: 429, headers: { "x-rate-limit-reset": String(Math.floor(Date.now() / 1000) + 600) } });
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(r).toMatchObject({ calls: 1, stopped: "RATE_LIMITED" });
    const until = Date.parse((await xn.xNumbersStatus(at(2 * H)))!.pausedUntil!);
    expect(until - at(2 * H).getTime()).toBeGreaterThan(590_000);
    expect(until - at(2 * H).getTime()).toBeLessThanOrEqual(600_000);
    expect(await credits.creditsOut("x")).toBeNull();
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("connected");
    answer = allFound;
    expect(await xn.syncXNumbers({ now: at(2 * H + 300_000) })).toMatchObject({ stopped: "PAUSED", calls: 0 });
    expect(await xn.syncXNumbers({ now: at(2 * H + 601_000) })).toMatchObject({ stopped: null, calls: 2, returned: 120 });
  }, VOLUME_MS);

  test("an expired token cools the account only, nothing paused for everyone, the read given back", async () => {
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 1, at(0), "ae");
    answer = () => new Response("Unauthorized", { status: 401 });
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(r).toMatchObject({ calls: 1, failed: 1, stopped: null });
    const st = await db.accountSyncState.findUniqueOrThrow({ where: { accountId: a.id } });
    expect(st.lastError).toBe("AUTH_EXPIRED");
    expect(await xn.xPause(at(2 * H))).toBeNull();
    expect(await counted(at(2 * H))).toBe(0);
    await xn.syncXNumbers({ now: at(2 * H + 10 * 60_000) });
    expect(calls).toHaveLength(1);
  });

  test("any failed call cools the account, longer each time in a row; a good read clears it", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "cd");
    answer = () => new Response("oops", { status: 503 });
    const cool = async () => {
      const st = await db.accountSyncState.findUniqueOrThrow({ where: { accountId: a.id } });
      return st.cooldownUntil!.getTime() - st.lastTriedAt!.getTime();
    };
    let clock = 2 * H;
    await xn.syncXNumbers({ now: at(clock) });
    expect(calls).toHaveLength(1);
    expect(await cool()).toBe(30 * 60_000);
    await xn.syncXNumbers({ now: at(clock + 29 * 60_000) });
    expect(calls).toHaveLength(1);
    clock += 31 * 60_000;
    await xn.syncXNumbers({ now: at(clock) });
    expect(calls).toHaveLength(2);
    expect(await cool()).toBe(60 * 60_000);
    clock += 61 * 60_000;
    await xn.syncXNumbers({ now: at(clock) });
    expect(calls).toHaveLength(3);
    expect(await cool()).toBe(120 * 60_000);
    expect(await counted(at(clock))).toBe(0);
    expect((await row(t.id)).metricsCheckedAt).toBeNull();
    answer = allFound;
    clock += 121 * 60_000;
    await xn.syncXNumbers({ now: at(clock) });
    expect(calls).toHaveLength(4);
    expect((await db.accountSyncState.findUniqueOrThrow({ where: { accountId: a.id } })).cooldownUntil).toBeNull();
    expect(core.xNextCooldownMs(16 * H)).toBe(24 * H);
  });

  test("a call X never answered (timeout) keeps its reservation and pauses every X read (SLOW)", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 2, at(0), "to");
    answer = () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(r).toMatchObject({ calls: 1, stopped: "SLOW" });
    expect(await counted(at(2 * H))).toBe(2);
    expect(await metered()).toBe(0);
    expect((await row(t.id)).metricsCheckedAt).toBeNull();
    expect(await xn.xPause(at(2 * H))).toMatchObject({ code: "SLOW", streak: 1, until: at(2 * H + 30 * 60_000).getTime() });
    expect(await db.accountSyncState.findUnique({ where: { accountId: a.id } })).toBeNull();
  });
});

describe("a slow X", () => {
  test("6 accounts due, X never answers: one call in the first 30 minutes, then 1 post probes; the pause grows; a good read resets it", async () => {
    for (let i = 0; i < 6; i++) {
      const u = await owner();
      const a = await account(u.id);
      await posts(u.id, a.id, 20, at(0), `sl${i}`);
    }
    answer = () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    const start = 2 * H;
    for (let m = 0; m < 60; m++) await xn.syncXNumbers({ now: at(start + m * 60_000) });
    // Minute 0: one account's 20 posts. Minute 30: the pause is over, the next call is a probe of one post.
    expect(calls.map((c) => c.ids.length)).toEqual([20, 1]);
    expect(await counted(at(start))).toBe(21);
    expect(await metered()).toBe(0);
    let p = await xn.xPause(at(start + 30 * 60_000));
    expect(p).toMatchObject({ code: "SLOW", streak: 2, until: at(start + 90 * 60_000).getTime() });
    for (let m = 60; m < 240; m++) await xn.syncXNumbers({ now: at(start + m * 60_000) });
    expect(calls.map((c) => c.ids.length)).toEqual([20, 1, 1, 1]);
    p = await xn.xPause(at(start + 210 * 60_000));
    expect(p).toMatchObject({ code: "SLOW", streak: 4, until: at(start + 450 * 60_000).getTime() });
    expect(core.xSlowPauseMs(1)).toBe(30 * 60_000);
    expect(core.xSlowPauseMs(5)).toBe(6 * H);
    expect(core.xSlowPauseMs(9)).toBe(6 * H);
    expect(await counted(at(start))).toBe(23);

    // X answers again: the probe goes through, the streak is cleared, and the same run reads full batches again.
    answer = allFound;
    const r = await xn.syncXNumbers({ now: at(start + 450 * 60_000) });
    expect(calls[4].ids).toHaveLength(1);
    expect(calls.slice(5).every((c) => c.ids.length > 1)).toBe(true);
    expect(r).toMatchObject({ stopped: null, returned: 120 });
    expect(await db.setting.findUnique({ where: { key: "x-numbers:pause" } })).toBeNull();
  }, VOLUME_MS);

  test("a 429 between two slow calls keeps the streak: the next slow call doubles the pause, and the call after the 429 is a probe", async () => {
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 20, at(0), "sr");
    const slow = () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    answer = slow;
    const start = 2 * H;
    await xn.syncXNumbers({ now: at(start) });
    answer = () => new Response("{}", { status: 429 });
    expect(await xn.syncXNumbers({ now: at(start + 30 * 60_000) })).toMatchObject({ calls: 1, stopped: "RATE_LIMITED" });
    expect(await xn.xPause(at(start + 30 * 60_000))).toMatchObject({ code: "RATE_LIMITED", streak: 1 });
    answer = slow;
    let m = 31;
    for (; m < 120 && calls.length < 3; m++) await xn.syncXNumbers({ now: at(start + m * 60_000) });
    const third = start + (m - 1) * 60_000;
    expect(calls.map((c) => c.ids.length)).toEqual([20, 1, 1]);
    expect(await xn.xPause(at(third))).toMatchObject({ code: "SLOW", streak: 2, until: at(third + 60 * 60_000).getTime() });
  }, VOLUME_MS);

  test("two sweeps at once while X is slow: one full call between them, and the streak ends at 1", async () => {
    for (let i = 0; i < 2; i++) {
      const u = await owner();
      const a = await account(u.id);
      await posts(u.id, a.id, 20, at(0), `sw${i}`);
    }
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = new URL(String(input instanceof Request ? input.url : input));
      calls.push({ url: u.href, ids: (u.searchParams.get("ids") ?? "").split(",").filter(Boolean), auth: "" });
      await new Promise((ok) => setTimeout(ok, 400));
      throw new DOMException("The operation timed out.", "TimeoutError");
    }) as typeof fetch;
    const start = 2 * H;
    const rs = await Promise.all([xn.syncXNumbers({ now: at(start) }), xn.syncXNumbers({ now: at(start) })]);
    // One call, not a probe. It may carry fewer than 20 posts: the other sweep may have claimed some of them first.
    expect(calls).toHaveLength(1);
    expect(calls[0].ids.length).toBeGreaterThan(1);
    expect(rs.map((r) => r!.stopped).sort()).toEqual(["PAUSED", "SLOW"]);
    expect(await xn.xPause(at(start))).toMatchObject({ code: "SLOW", streak: 1, until: at(start + 30 * 60_000).getTime() });
    expect(await counted(at(start))).toBe(calls[0].ids.length);
    expect(await db.postTarget.count({ where: { platform: "x", metricsCheckedAt: { not: null } } })).toBe(0);
    expect(await db.setting.findUnique({ where: { key: "x-numbers:call" } })).toBeNull();
  }, VOLUME_MS);

  test("lookupX: no status within 5 s is NETWORK and unanswered", async () => {
    globalThis.fetch = ((_: unknown, init?: RequestInit) =>
      new Promise((_r, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    const t0 = Date.now();
    const e = await xn.lookupX("tok", ["a"]).then(() => null, (x) => x);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4_900);
    expect(Date.now() - t0).toBeLessThan(9_000);
    expect(e).toMatchObject({ code: "NETWORK", unanswered: true });
  }, VOLUME_MS);

  test("lookupX: a 200 whose body takes 6 s is still read (the body has its own bound)", async () => {
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(c) {
            setTimeout(() => {
              c.enqueue(new TextEncoder().encode(JSON.stringify({ data: [{ id: "a", public_metrics: pm("a") }] })));
              c.close();
            }, 6_000);
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    const m = await xn.lookupX("tok", ["a"]);
    expect(m.get("a")).toMatchObject({ impression_count: 1001 });
  }, VOLUME_MS);
});

describe("readers that take one history row", () => {
  async function mixed() {
    const u = await owner();
    const a = await account(u.id);
    const ts = await posts(u.id, a.id, 6, (i) => new Date(Date.now() - (1 + i) * 3 * H), `rd${++n}`);
    await db.targetMetric.createMany({ data: ts.flatMap((t) => [{ targetId: t.id, views: 500 }, { targetId: t.id, views: 800 }]) });
    const media = await db.media.findFirstOrThrow({ where: { userId: u.id } });
    await db.post.create({ data: { id: `yt-${u.id}`, userId: u.id, mediaId: media.id, status: "published", title: "Clip" } });
    const yt = await db.postTarget.create({ data: { postId: `yt-${u.id}`, platform: "youtube", platformStatus: "published", platformPostId: `yt-${u.id}`, publishedAt: new Date(Date.now() - 5 * H) } });
    await db.targetMetric.create({ data: { targetId: yt.id, views: 70 } });
    return u;
  }
  test("best time leaves X out", async () => {
    const u = await mixed();
    const { getBestTimes } = await import("../lib/schedule/best-time-server");
    expect((await getBestTimes(u.id, ["x", "youtube"], "UTC")).samples).toBe(1);
    expect((await getBestTimes(u.id, ["x"], "UTC")).samples).toBe(0);
  });
  test("the weekly report leaves X out", async () => {
    const u = await mixed();
    const { weeklyStats } = await import("../lib/reports/weekly");
    const w = await weeklyStats(u.id);
    expect(w.published).toBe(1);
    expect(w.byPlatform.map((b) => b.platform)).toEqual(["YouTube"]);
    expect(w.views).toBe(70);
  });
  test("X never stores a negative increment: a lowered count keeps the stored total until X passes it", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "neg");
    const seq = [
      { impression_count: 1000, like_count: 40 },
      { impression_count: 900, like_count: 50 },
      { impression_count: 1200, like_count: 50 },
    ];
    let k = 0;
    answer = (c) => ok({ data: c.ids.map((id) => ({ id, public_metrics: { reply_count: 1, retweet_count: 0, quote_count: 0, bookmark_count: 0, ...seq[k++] } })) });
    await xn.syncXNumbers({ now: at(2 * H) });
    await xn.syncXNumbers({ now: at(25 * H) });
    let rows = await db.targetMetric.findMany({ where: { targetId: t.id }, orderBy: { capturedAt: "asc" } });
    expect(rows.map((r) => [r.views, r.likes])).toEqual([
      [1000, 40],
      [0, 10],
    ]);
    expect((await sheetAt(await row(t.id), at(25 * H))).metrics).toMatchObject({ views: 1000, likes: 50 });
    await xn.syncXNumbers({ now: at(7 * D + H) });
    rows = await db.targetMetric.findMany({ where: { targetId: t.id }, orderBy: { capturedAt: "asc" } });
    expect(rows.map((r) => r.views)).toEqual([1000, 0, 200]);
    expect(rows.every((r) => r.views >= 0 && r.likes >= 0)).toBe(true);
  });
});

describe("a lost claim", () => {
  test("claimed at the 30 day read, then the process died: read again the next UTC day, not the same day", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "lost");
    await db.targetMetric.create({ data: { targetId: t.id, views: 10 } });
    await db.postTarget.update({ where: { id: t.id }, data: { metricsCheckedAt: at(7 * D + H) } });
    await xn.syncXNumbers({ now: at(30 * D + H) });
    expect(calls).toHaveLength(1);
    // Next: the 30 day read was claimed (metricsCheckedAt moved) but nothing was stored, as after a crash.
    const p2 = await posts(u.id, a.id, 1, at(0), "crash");
    const crashed = p2.find((x) => x.platformPostId === "crash-0")!;
    await db.postTarget.update({ where: { id: crashed.id }, data: { metricsCheckedAt: at(30 * D + H) } });
    await xn.syncXNumbers({ now: at(30 * D + 3 * H) });
    expect(calls.flatMap((c) => c.ids)).not.toContain("crash-0");
    await xn.syncXNumbers({ now: at(31 * D + H) });
    expect(calls.flatMap((c) => c.ids)).toContain("crash-0");
    expect(await db.targetMetric.count({ where: { targetId: crashed.id } })).toBe(1);
    // The 7 day post with history, read at its 30 day mark, is not read again.
    expect(calls.flatMap((c) => c.ids).filter((id) => id === "lost-0")).toHaveLength(1);
  });
});

describe("refresh details", () => {
  test("a refresh that fails before reaching X with AUTH_EXPIRED gives the studio its refresh back", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, new Date(Date.now() - 2 * H), "ax");
    await db.socialAccount.update({ where: { id: a.id }, data: { tokenExpiresAt: new Date(Date.now() - H), status: "needs_reconnect" } });
    const r = await row(t.id);
    const res = await sheetAt({ ...r, socialAccount: { ...r.socialAccount!, tokenExpiresAt: new Date(Date.now() - H) } }, new Date(), true);
    expect(res.code).toBe("AUTH_EXPIRED");
    expect(calls).toHaveLength(0);
    const key = `x-numbers:refresh:${new Date().toISOString().slice(0, 10)}:${u.id}`;
    expect((await db.setting.findUnique({ where: { key } }))?.value).toBe("0");
    expect(await counted(new Date())).toBe(0);
  });
  test("a 401 from X also gives the refresh back", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, new Date(Date.now() - 2 * H), "a401");
    answer = () => new Response("Unauthorized", { status: 401 });
    const res = await post.targetInsights(await row(t.id), { refresh: true });
    expect(res.code).toBe("AUTH_EXPIRED");
    expect(calls).toHaveLength(1);
    const key = `x-numbers:refresh:${new Date().toISOString().slice(0, 10)}:${u.id}`;
    expect((await db.setting.findUnique({ where: { key } }))?.value).toBe("0");
  });
  test("under a ceiling of 20 the sheet says refreshes are off, and calls nothing", async () => {
    await xn.saveXNumbersConfig({ enabled: true, monthlyReads: 19 });
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, new Date(Date.now() - 2 * H), "small");
    const res = await post.targetInsights(await row(t.id), { refresh: true });
    expect(res.message).toBe("Refresh is off for X posts right now. Outlly still reads each post on its own schedule.");
    expect(calls).toHaveLength(0);
    expect(core.xRefreshDayCap(19)).toBe(0);
    expect(core.xRefreshDayCap(20)).toBe(1);
  });
  test("the sweeper prunes only refresh rows two or more days old", async () => {
    const keys = ["2026-10-08", "2026-10-09", "2026-10-10", "2026-10-11"].map((d) => `x-numbers:refresh:${d}:someone`);
    for (const key of keys) await db.setting.create({ data: { key, value: "3" } });
    await xn.syncXNumbers({ now: new Date(Date.UTC(2026, 9, 10, 0, 0, 1)) });
    const left = (await db.setting.findMany({ where: { key: { startsWith: "x-numbers:refresh:" } } })).map((r) => r.key).sort();
    expect(left).toEqual(keys.slice(1));
  });
});

describe("sync state", () => {
  test("an account whose posts another sweep took is left alone", async () => {
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 3, at(0), "taken");
    const real = db.postTarget.updateMany;
    (db.postTarget as any).updateMany = async () => ({ count: 0 });
    try {
      expect(await xn.syncXNumbers({ now: at(2 * H) })).toMatchObject({ calls: 0 });
    } finally {
      (db.postTarget as any).updateMany = real;
    }
    expect(await db.accountSyncState.findUnique({ where: { accountId: a.id } })).toBeNull();
  });
});

describe("the ceiling's own counter", () => {
  test("a day takes at most a tenth of the month; the month stops at the ceiling; both say so in the admin status", async () => {
    await xn.saveXNumbersConfig({ enabled: true, monthlyReads: 1500 });
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 250, at(0), "bud");
    const r = await xn.syncXNumbers({ now: at(2 * H) });
    expect(calls.map((c) => c.ids.length)).toEqual([100, 50]);
    expect(r).toMatchObject({ returned: 150, stopped: "BUDGET" });
    expect(await counted(at(2 * H))).toBe(150);
    expect(await xn.xNumbersStatus(at(2 * H))).toMatchObject({ month: "2026-10", ceiling: 1500, used: 150, booked: 150, dayCap: 150, dayUsed: 150, dayReached: true, budgetReached: false, blocked: null });
    expect(await xn.syncXNumbers({ now: at(3 * H) })).toMatchObject({ stopped: "BUDGET", calls: 0 });

    // Late in the month only 30 reads are left: the next day's reads stop there, not at the day cap.
    await db.setting.update({ where: { key: "x-numbers:used:2026-10" }, data: { value: JSON.stringify({ used: 1470, day: "2026-10-01", dayUsed: 150, dayRefresh: 0 }) } });
    const r2 = await xn.syncXNumbers({ now: at(D + H) });
    expect(r2).toMatchObject({ returned: 30, stopped: "BUDGET" });
    expect(calls.map((c) => c.ids.length)).toEqual([100, 50, 30]);
    expect(await xn.xNumbersStatus(at(D + H))).toMatchObject({ used: 1500, budgetReached: true });
    expect(await xn.syncXNumbers({ now: at(2 * D + H) })).toMatchObject({ stopped: "BUDGET", calls: 0 });
    expect(calls).toHaveLength(3);
    // November: the count starts again.
    expect(await counted(new Date(Date.UTC(2026, 10, 1, 1)))).toBe(0);
    expect((await xn.xNumbersStatus(new Date(Date.UTC(2026, 10, 1, 1))))?.budgetReached).toBe(false);
  }, VOLUME_MS);

  test("reads are reserved before the call is sent", async () => {
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 7, at(0), "rv");
    const seen: number[] = [];
    answer = (c) => {
      seen.push(c.ids.length);
      return allFound(c);
    };
    const realFetch2 = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(await counted(at(2 * H)));
      return realFetch2(input, init);
    }) as typeof fetch;
    await xn.syncXNumbers({ now: at(2 * H) });
    expect(seen).toEqual([7, 7]);
  });

  test("two sweeps at once can't pass the day cap or read a post twice", async () => {
    await xn.saveXNumbersConfig({ enabled: true, monthlyReads: 300 });
    const accts = [];
    for (let i = 0; i < 4; i++) {
      const u = await owner();
      const a = await account(u.id);
      await posts(u.id, a.id, 20, at(0), `cc${i}`);
      accts.push(a);
    }
    const [r1, r2] = await Promise.all([xn.syncXNumbers({ now: at(2 * H) }), xn.syncXNumbers({ now: at(2 * H) })]);
    // A post one sweep lost to the other's claim is skipped by it; when the other then gets fewer reads than it claimed
    // (the day cap is shared), it hands the rest back. Those are still due, so the next sweep reads them.
    const r3 = await xn.syncXNumbers({ now: at(2 * H + 60_000) });
    const ids = calls.flatMap((c) => c.ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(30);
    expect(r1!.returned + r2!.returned + r3!.returned).toBe(30);
    expect(await metered()).toBe(30);
    expect(await counted(at(2 * H))).toBe(30);
  }, VOLUME_MS);

  test("a counter that can't be read stops every read and pauses with its reason", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "cn");
    await db.setting.create({ data: { key: "x-numbers:used:2026-10", value: "not a counter" } });
    expect(await xn.syncXNumbers({ now: at(2 * H) })).toMatchObject({ calls: 0, stopped: "COUNTER" });
    expect(await xn.xPause(at(2 * H))).toMatchObject({ code: "COUNTER" });
    expect(await xn.xNumbersStatus(at(2 * H))).toMatchObject({ blocked: "COUNTER", pauseCode: "COUNTER", counterKey: "x-numbers:used:2026-10", counterRaw: "not a counter" });
    const sheet = await sheetAt(await row(t.id), at(2 * H + 60_000), true);
    expect(sheet.code).toBe("OUT_OF_CREDITS");
    expect(calls).toHaveLength(0);
  });

  test("no x_read rate in Economics means off, with the reason", async () => {
    const pol = await import("../lib/subscriptions/policy");
    const econ = await pol.getEconomics();
    await db.setting.upsert({ where: { key: "subs.economics" }, create: { key: "subs.economics", value: JSON.stringify({ ...econ, rates: { ...econ.rates, x_read: 0 } }) }, update: { value: JSON.stringify({ ...econ, rates: { ...econ.rates, x_read: 0 } }) } });
    pol.clearPolicyCache();
    expect((await pol.getEconomics()).rates.x_read).toBe(0);
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "nr");
    expect(await xn.syncXNumbers({ now: at(2 * H) })).toMatchObject({ calls: 0, stopped: "NO_RATE" });
    expect(await xn.xNumbersStatus(at(2 * H))).toMatchObject({ blocked: "NO_RATE" });
    await post.targetInsights(await row(t.id), { refresh: true });
    expect(calls).toHaveLength(0);
  });

  test("a read the ledger can't book pauses every read after it (LEDGER)", async () => {
    const u = await owner();
    const a = await account(u.id);
    await posts(u.id, a.id, 3, at(0), "lg");
    const realTx = db.$transaction;
    (db as any).$transaction = async () => {
      throw new Error("ledger down");
    };
    let r;
    try {
      r = await xn.syncXNumbers({ now: at(2 * H) });
    } finally {
      (db as any).$transaction = realTx;
    }
    expect(r).toMatchObject({ calls: 1, returned: 3, stopped: "LEDGER" });
    expect(await counted(at(2 * H))).toBe(3);
    expect(await xn.xPause(at(2 * H))).toMatchObject({ code: "LEDGER" });
    expect(await xn.syncXNumbers({ now: at(2 * H + 60_000) })).toMatchObject({ calls: 0, stopped: "PAUSED" });
  });

  test("pure counter: month, day and refresh share", () => {
    expect(core.xDayCap(2000)).toBe(200);
    expect(core.xRefreshDayCap(2000)).toBe(100);
    expect(core.xDayCap(0)).toBe(0);
    const u0 = core.parseUsage(null);
    const a1 = core.reserveFrom(u0, 150, 2000, "2026-10-01", true);
    expect(a1.got).toBe(100);
    const a2 = core.reserveFrom(a1.next, 150, 2000, "2026-10-01");
    expect(a2.got).toBe(100);
    expect(core.reserveFrom(a2.next, 1, 2000, "2026-10-01").got).toBe(0);
    const b = core.reserveFrom(a2.next, 500, 2000, "2026-10-02");
    expect(b).toMatchObject({ got: 200, next: { used: 400, day: "2026-10-02", dayUsed: 200, dayRefresh: 0 } });
    expect(core.releaseFrom(b.next, 50, "2026-10-02")).toMatchObject({ used: 350, dayUsed: 150 });
    expect(() => core.parseUsage('{"used":-1}')).toThrow();
  });
});

describe("switch-on day with a backlog", () => {
  test("5,000 due posts across 50 studios, ceiling 2,000: 200 reads on day one, newest first, and a new post's 1 h read the next morning", async () => {
    const sw = at(12 * H); // switched on at noon UTC, 2026-10-01
    const all: { id: string; publishedAt: number }[] = [];
    for (let s = 0; s < 50; s++) {
      const u = await owner();
      const a = await account(u.id);
      // Spread over 1-34 days old, each post its own second, so "newest" is unambiguous.
      const ts = await posts(u.id, a.id, 100, (i) => new Date(sw.getTime() - (1 + ((s * 100 + i) % 34)) * D - (s * 100 + i) * 1000), `bk${s}`);
      for (const t of ts) all.push({ id: t.id, publishedAt: t.publishedAt!.getTime() });
    }
    expect(all).toHaveLength(5000);
    // A sweeper run every minute from noon to midnight would be 720 runs; twelve spread over the day show the same cap.
    for (let m = 0; m < 12 * 60; m += 60) await xn.syncXNumbers({ now: new Date(sw.getTime() + m * 60_000) });
    const day1 = calls.flatMap((c) => c.ids);
    expect(day1).toHaveLength(200);
    expect(new Set(day1).size).toBe(200);
    expect(await metered()).toBe(200);
    expect(await counted(sw)).toBe(200);
    const read = await db.postTarget.findMany({ where: { platform: "x", metricsCheckedAt: { not: null } }, select: { id: true } });
    const newest = [...all].sort((x, y) => y.publishedAt - x.publishedAt).slice(0, 200).map((x) => x.id);
    expect(new Set(read.map((x) => x.id))).toEqual(new Set(newest));
    // Each of them got one read (its latest passed mark), none of the 8+ day old posts was touched while newer ones waited.
    expect(await db.targetMetric.count({ where: { target: { platform: "x" } } })).toBe(200);

    // Next morning: a post published at 06:00 UTC gets its 1 h read first, inside day two's cap.
    const u = await owner();
    const a = await account(u.id);
    const [fresh] = await posts(u.id, a.id, 1, at(D + 6 * H), "morning");
    const before = calls.length;
    await xn.syncXNumbers({ now: at(D + 7 * H + 60_000) });
    expect(calls[before].ids[0]).toBe("morning-0");
    expect((await row(fresh.id)).metricsCheckedAt?.getTime()).toBe(at(D + 7 * H + 60_000).getTime());
    // One run makes at most 10 calls; the rest of day two's 200 follow in the next runs, and no more.
    for (let m = 2; m < 12 * 60; m += 60) await xn.syncXNumbers({ now: at(D + 7 * H + m * 60_000) });
    expect(calls.slice(before).flatMap((c) => c.ids)).toHaveLength(200);
    expect(await counted(at(D + 8 * H))).toBe(400);
  }, 240_000);
});

describe("time budget", () => {
  test("a call starts only when the lookup timeout and its writes fit", async () => {
    expect(core.xRowsThatFit(15_000)).toBe(0);
    expect(core.xRowsThatFit(15_020)).toBe(1);
    expect(core.xRowsThatFit(16_000)).toBe(50);
    expect(core.xRowsThatFit(18_000)).toBe(100);
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 120, at(0), "tb");
    expect(await xn.syncXNumbers({ now: at(2 * H), budgetMs: 14_000 })).toMatchObject({ calls: 0, stopped: "TIME" });
    expect(calls).toHaveLength(0);
    expect(await counted(at(2 * H))).toBe(0);
    expect((await row(t.id)).metricsCheckedAt).toBeNull();
    await xn.syncXNumbers({ now: at(2 * H), budgetMs: 16_000 });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].ids.length).toBeLessThanOrEqual(50);
    expect(xn.X_PASS_BUDGET_MS).toBe(20_000);
  }, VOLUME_MS);
});

describe("paid-for reads are always stored", () => {
  test("two reads 15 minutes apart (across midnight UTC) both land in history", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "ss");
    let views = 100;
    answer = (c) => ok({ data: c.ids.map((id) => ({ id, public_metrics: { ...pm(id), impression_count: (views += 50) } })) });
    await xn.syncXNumbers({ now: at(23 * H + 50 * 60_000) });
    await xn.syncXNumbers({ now: at(24 * H + 5 * 60_000) });
    expect(calls).toHaveLength(2);
    const rows = await db.targetMetric.findMany({ where: { targetId: t.id }, orderBy: { capturedAt: "asc" } });
    expect(rows.map((r) => r.views)).toEqual([150, 50]);
    expect(await metered(u.id)).toBe(2);
  });
});

describe("the post sheet", () => {
  test("opening never reads X; one refresh per post per UTC day; stored numbers and their age", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, new Date(Date.now() - 30 * 60_000), "sh");
    const waiting = await post.targetInsights(await row(t.id));
    expect(waiting).toMatchObject({ status: "unavailable", code: "WAITING", message: "Outlly reads this post's X numbers about an hour after it goes live. Check back then." });
    const opened = await post.postInsights(u.id, t.postId);
    expect(opened.targets[0].code).toBe("WAITING");
    expect(calls).toHaveLength(0);

    const fresh = await post.targetInsights(await row(t.id), { refresh: true });
    expect(calls).toHaveLength(1);
    expect(fresh.status).toBe("live");
    expect(fresh.metrics).toMatchObject({ views: 1000 + "sh-0".length, likes: 40, comments: 5, shares: 5, saves: 7 });
    expect(fresh.fetchedAt).toBeTruthy();
    expect(fresh.notes).toContain("Outlly reads X numbers about 1 hour, 1 day, 7 days and 30 days after posting, so these are as of its last read.");
    expect(await metered(u.id)).toBe(1);

    const second = await post.targetInsights(await row(t.id), { refresh: true });
    expect(calls).toHaveLength(1);
    expect(second.status).toBe("live");
    expect(second.notes[0]).toBe("Outlly reads each X post at most once a day. Refresh again after midnight UTC.");
    expect(second.fetchedAt).toBe(fresh.fetchedAt);
    const reopened = await post.targetInsights(await row(t.id));
    expect(reopened.metrics.likes).toBe(40);
    expect(calls).toHaveLength(1);
  });

  test("refresh only in the first 35 days, ten per studio per UTC day", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [old] = await posts(u.id, a.id, 1, new Date(Date.now() - 40 * D), "old");
    const tooOld = await post.targetInsights(await row(old.id), { refresh: true });
    expect(tooOld).toMatchObject({ status: "unavailable", code: "WAITING", message: "Outlly reads X numbers for 35 days after posting. These are from its last read." });
    expect(calls).toHaveLength(0);

    const ts = (await posts(u.id, a.id, 11, new Date(Date.now() - 2 * H), "ten")).filter((t) => t.platformPostId!.startsWith("ten-"));
    expect(ts).toHaveLength(11);
    const out = [];
    for (const t of ts) out.push(await post.targetInsights(await row(t.id), { refresh: true }));
    expect(calls).toHaveLength(10);
    expect(out.slice(0, 10).every((r) => r.status === "live")).toBe(true);
    expect(out[10]).toMatchObject({ status: "unavailable", code: "WAITING", message: "Today's 10 X refreshes for this studio are used up. They come back after midnight UTC." });
    expect((await row(ts[10].id)).metricsCheckedAt).toBeNull();
    expect(await metered(u.id)).toBe(10);
    expect(await counted(new Date())).toBe(10);
  });

  test("allowed again on the next UTC day", () => {
    expect(core.xRefreshAllowed(null, T0)).toBe(true);
    expect(core.xRefreshAllowed(T0 + H, T0 + 23 * H)).toBe(false);
    expect(core.xRefreshAllowed(T0 + 23 * H, T0 + 24 * H)).toBe(true);
  });
});

describe("metric mapping", () => {
  test("impressions as views, replies as comments, reposts + quotes as shares, bookmarks as saves", () => {
    const m = core.xMetrics({ impression_count: 2000, like_count: 50, reply_count: 10, retweet_count: 6, quote_count: 4, bookmark_count: 20 });
    expect(m).toEqual({ views: 2000, likes: 50, comments: 10, shares: 10, saves: 20, engagementRate: 4.5 });
    expect(core.xMetrics({ like_count: 1, repost_count: 2, quote_count: 0 }).shares).toBe(2);
    expect(core.xMetrics({ like_count: 1 }).saves).toBeUndefined();
    expect(core.xMetrics(undefined)).toEqual({});
  });

  test("a first answer without impressions stores nothing; a later one that drops a count keeps the last value", async () => {
    const m = core.xMetrics({ like_count: 3, reply_count: 1, retweet_count: 0, quote_count: 0, bookmark_count: 0 });
    expect(m.views).toBeUndefined();
    expect(m.engagementRate).toBeUndefined();
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "ni");
    const noViews = { like_count: 3, reply_count: 1, retweet_count: 0, quote_count: 0, bookmark_count: 0 };
    answer = (c) => ok({ data: c.ids.map((id) => ({ id, public_metrics: noViews })) });
    await xn.syncXNumbers({ now: at(2 * H) });
    expect(await db.targetMetric.count({ where: { targetId: t.id } })).toBe(0);
    expect(await metered(u.id)).toBe(1);
    expect((await row(t.id)).lastSyncError).toBe("X_PARTIAL");
    const ins = await post.targetInsights(await row(t.id));
    expect(ins).toMatchObject({ status: "unavailable", code: "X_PARTIAL" });

    answer = allFound;
    await xn.syncXNumbers({ now: at(25 * H) });
    expect((await row(t.id)).lastSyncError).toBeNull();
    answer = (c) => ok({ data: c.ids.map((id) => ({ id, public_metrics: { ...noViews, like_count: 90 } })) });
    await xn.syncXNumbers({ now: at(7 * D + H) });
    const sum = await db.targetMetric.aggregate({ where: { targetId: t.id }, _sum: { views: true, likes: true } });
    expect(sum._sum).toEqual({ views: 1000 + "ni-0".length, likes: 90 });
    const live = await post.targetInsights(await row(t.id));
    expect(live.status).toBe("live");
    expect(live.metrics).toMatchObject({ views: 1000 + "ni-0".length, likes: 90 });
    expect(live.supported).toEqual(["views", "likes", "comments", "shares", "saves", "engagementRate"]);
  });

  test("stored numbers match what X returned", async () => {
    const u = await owner();
    const a = await account(u.id);
    const [t] = await posts(u.id, a.id, 1, at(0), "st");
    await xn.syncXNumbers({ now: at(2 * H) });
    const [m] = await db.targetMetric.findMany({ where: { targetId: t.id } });
    expect(m).toMatchObject({ views: 1000 + "st-0".length, likes: 40, comments: 5, shares: 5, saves: 7 });
  });
});
