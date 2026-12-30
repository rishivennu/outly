/**
 * R1626 (user, 12-30: "fix the watch dog notifications in the admin"). What was wrong, all of it read from the live
 * records: half of the "platform unreachable" alerts were our own 250 ms connect limit; a warning came with every flap
 * and a second push when it cleared; one long warning became "has failed" on a service Outlly runs fine without; a
 * reminder every 30 minutes, all day; and a push that arrived on its second try was filed as refused.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createECDH, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { vapidKeys } from "@/lib/push/vapid";
import { endpointHash } from "@/lib/push/webpush";
import { bellByHand, notifyIncident } from "@/lib/health/alerts";
import { runCheck, type CheckCtx } from "@/lib/health/checks";
import { alertText, clockTime, lasted, reminderDue, reminderGap, shouldEscalate } from "@/lib/health/core";
import { LAST_CYCLE_KEY, runHealthCycle } from "@/lib/health/engine";
import { serviceById } from "@/lib/health/registry";

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = new Date("2026-12-30T09:54:00Z"); // 3:24 pm in India
const later = (ms: number) => new Date(T0.getTime() + ms);

const realFetch = globalThis.fetch;
/** What the push service says to each send, in order (201 after that; 0 = no answer at all). */
let answers: number[] = [];
let pushes = 0;
const clean = async () => {
  await db.healthAlertDelivery.deleteMany();
  await db.healthIncident.deleteMany();
  await db.healthCheck.deleteMany();
  await db.pushDelivery.deleteMany();
  await db.adminEvent.deleteMany();
  await db.adminUser.deleteMany();
};
beforeEach(async () => {
  answers = [];
  pushes = 0;
  globalThis.fetch = (async () => {
    pushes++;
    const s = answers.shift() ?? 201;
    if (s === 0) throw new Error("network");
    return new Response(null, { status: s });
  }) as never;
  await clean();
});
afterEach(() => void (globalThis.fetch = realFetch));
afterAll(clean);

let n = 0;
async function admin(devices = 1, prefs?: string) {
  const v = await vapidKeys();
  const a = await db.adminUser.create({ data: { login: `w1626-${++n}`, name: "Rishi", role: "super", passwordHash: "x", notifyPrefs: prefs } });
  for (let i = 0; i < devices; i++) {
    const e = createECDH("prime256v1");
    e.generateKeys();
    const endpoint = `https://web.push.apple.com/w1626-${n}-${i}-${randomBytes(4).toString("hex")}`;
    await db.adminPushSub.create({ data: { adminId: a.id, endpointHash: endpointHash(endpoint), endpoint: encrypt(endpoint), p256dh: encrypt(e.getPublicKey().toString("base64url")), auth: encrypt(randomBytes(16).toString("base64url")), vapidKey: v.publicKey, platform: "ios", device: "iPhone", client: "Home Screen app" } });
  }
  return a;
}
const incident = (service: string, severity: string, more: Record<string, unknown> = {}) =>
  db.healthIncident.create({ data: { service, severity, title: `${service} ${severity}`, description: "No answer from the host", errorDetail: "", likelyCause: "", firstDetectedAt: T0, lastObservedAt: T0, ...more } });
const log = (incidentId: string) => db.healthAlertDelivery.findMany({ where: { incidentId }, orderBy: { createdAt: "asc" }, select: { channel: true, status: true, detail: true, kind: true } });

describe("when the Watchdog speaks again", () => {
  test("a critical nobody picked up: after 30 minutes, then 2 hours, 6 hours, and once a day", () => {
    let last: Date | null = null;
    const said: number[] = [];
    for (let m = 1; m <= 72 * 60; m++) {
      const inc = { severity: "critical", status: "open", notifiedAt: T0, lastReminderAt: last };
      if (reminderDue(inc, later(m * MIN).getTime())) {
        said.push(m);
        last = later(m * MIN);
      }
    }
    expect(said.map((m) => m / 60)).toEqual([0.5, 2.5, 8.5, 32.5, 56.5]);
    expect(reminderGap(T0, null)).toBe(30 * MIN);
  });
  test("once somebody acknowledges it or looks into it there are no more reminders", () => {
    for (const status of ["acknowledged", "investigating", "resolved"]) expect(reminderDue({ severity: "critical", status, notifiedAt: T0, lastReminderAt: null }, later(48 * HOUR).getTime())).toBe(false);
  });
  test("time alone makes a warning critical only on a service Outlly cannot run without", () => {
    const inc = { severity: "warning", firstDetectedAt: T0, occurrences: 40, status: "open" };
    expect(shouldEscalate(inc, later(5 * HOUR).getTime(), "critical")).toBe(true);
    for (const c of ["high", "normal"] as const) expect(shouldEscalate(inc, later(5 * HOUR).getTime(), c)).toBe(false);
  });
  test("a warning that comes and goes speaks once in two hours, and never holds back a critical", async () => {
    await admin();
    const say = async (kind: "warning" | "critical", at: Date) => (await notifyIncident(kind, await incident("platform-api", kind), at)).skipped ?? "said";
    expect(await say("warning", T0)).toBe("said");
    await db.healthAlertDelivery.updateMany({ data: { createdAt: T0 } });
    expect(await say("warning", later(20 * MIN))).toBe("cooldown");
    expect(await say("critical", later(5 * MIN))).toBe("said");
    await db.healthAlertDelivery.updateMany({ data: { createdAt: T0 } });
    expect(await say("warning", later(121 * MIN))).toBe("said");
  });
  test("Pip runs on the same models as the AI text, so it is recorded but one alert speaks for both", () => {
    expect(serviceById("pip")!.follows).toBe("ai-text");
    expect(readFileSync("lib/health/engine.ts", "utf8")).toContain("cfg.muted.includes(svc.id) || !!svc.follows || !!opts.quiet");
  });
});

describe("the words of an alert", () => {
  const inc = { id: "abc", service: "platform-api", severity: "warning", title: "Platform APIs is degraded", description: "No answer from Telegram (api.telegram.org, ETIMEDOUT)", firstDetectedAt: T0, occurrences: 1 };
  test("the title says which service and how bad, the body what was found and since when on the reader's own clock", () => {
    const t = alertText("warning", inc, "Platform APIs", { tz: "Asia/Kolkata", now: later(MIN).getTime() });
    expect(t.title).toBe("Warning: Platform APIs");
    expect(t.body).toBe("No answer from Telegram (api.telegram.org, ETIMEDOUT).\nSince 3:24 pm.");
    expect(t.href).toBe("/admin/health?incident=abc");
  });
  test("still critical, now critical, recovered", () => {
    const c = { ...inc, severity: "critical" };
    const say = (k: "critical" | "escalation" | "reminder" | "recovery", more = {}) => alertText(k, { ...c, ...more }, "Database", { tz: "Asia/Kolkata", now: later(150 * MIN).getTime() });
    expect(say("critical").title).toBe("Critical: Database");
    expect(say("escalation").title).toBe("Now critical: Database");
    expect(say("reminder").title).toBe("Still critical: Database");
    expect(say("reminder").body).toContain("Not fixed for 2 h 30 min, since 3:24 pm.");
    const r = say("recovery", { resolvedAt: later(12 * MIN) });
    expect(r.title).toBe("Recovered: Database");
    expect(r.body).toBe("Working again after 12 min.\nIt was: No answer from Telegram (api.telegram.org, ETIMEDOUT).");
    expect(r.short).toBe("Working again after 12 min.");
  });
  test("durations and times as people say them", () => {
    expect([1_000, 12 * MIN, 2 * HOUR, 140 * MIN, 24 * HOUR, 75 * HOUR].map(lasted)).toEqual(["1 min", "12 min", "2 h", "2 h 20 min", "1 day", "3 days"]);
    expect(clockTime(T0, "Asia/Kolkata", later(26 * HOUR).getTime())).toBe("30 Dec, 3:24 pm");
    expect(clockTime(T0, "America/New_York", T0.getTime())).toBe("4:54 am");
  });
});

describe("where an alert goes", () => {
  test("one row in the bell for the whole life of an incident, green at the end", async () => {
    await admin();
    const inc = await incident("db", "critical");
    await notifyIncident("critical", inc, T0);
    await notifyIncident("reminder", inc, later(30 * MIN));
    await notifyIncident("recovery", { ...inc, resolvedAt: later(40 * MIN) }, later(40 * MIN));
    const rows = await db.adminEvent.findMany();
    expect(rows.map((r) => [r.kind, r.title])).toEqual([["watchdog_recovery", "Recovered: Database"]]);
    expect(rows[0]!.body).toBe("Working again after 40 min.");
    expect(pushes).toBe(3);
  });
  test("still that one row when the incident has been open for longer than a week", async () => {
    const inc = await incident("db", "critical");
    await notifyIncident("critical", inc, T0);
    await db.adminEvent.updateMany({ data: { createdAt: later(-12 * 24 * HOUR), lastAt: later(-12 * 24 * HOUR) } });
    await notifyIncident("recovery", { ...inc, firstDetectedAt: later(-12 * 24 * HOUR), resolvedAt: T0 }, T0);
    expect((await db.adminEvent.findMany()).map((r) => r.title)).toEqual(["Recovered: Database"]);
  });
  test("closed or reopened by hand: the row says so, and no phone rings", async () => {
    await admin();
    const inc = await incident("db", "critical");
    await notifyIncident("critical", inc, T0);
    expect(pushes).toBe(1);
    await bellByHand("resolved", inc, "Rishi", later(25 * MIN));
    expect(await db.adminEvent.findMany({ select: { kind: true, title: true, body: true, count: true } })).toEqual([{ kind: "watchdog_recovery", title: "Resolved: Database", body: "Rishi closed it after 25 min.", count: 1 }]);
    await bellByHand("reopened", inc, "Rishi", later(30 * MIN));
    expect(await db.adminEvent.findMany({ select: { kind: true, title: true, body: true } })).toEqual([{ kind: "watchdog_critical", title: "Critical: Database", body: "Rishi opened it again. No answer from the host." }]);
    expect(pushes).toBe(1);
  });
  test("closing one that nobody was told about adds nothing", async () => {
    await bellByHand("resolved", await incident("db", "critical"), "Rishi", T0);
    expect(await db.adminEvent.count()).toBe(0);
  });
  test("two incidents are two rows", async () => {
    await notifyIncident("critical", await incident("db", "critical"), T0);
    await notifyIncident("critical", await incident("storage", "critical"), T0);
    expect(await db.adminEvent.count()).toBe(2);
  });
  test("a warning that clears up stays in the bell: no second push", async () => {
    await admin();
    const inc = await incident("platform-api", "warning");
    await notifyIncident("warning", inc, T0);
    expect(pushes).toBe(1);
    const r = await notifyIncident("recovery", { ...inc, resolvedAt: later(10 * MIN) }, later(10 * MIN));
    expect([pushes, r.bell]).toEqual([1, "sent"]);
  });
  test("nobody heard that it broke (cooldown), so nobody hears that it works", async () => {
    await admin();
    await notifyIncident("warning", await incident("platform-api", "warning"), T0);
    const second = await incident("platform-api", "warning");
    await notifyIncident("warning", second, new Date());
    expect((await notifyIncident("recovery", { ...second, resolvedAt: new Date() }, new Date())).skipped).toBe("never-told");
    expect(await db.adminEvent.count()).toBe(1);
  });
  test("quiet hours hold a warning back from the phone, never a critical", async () => {
    await admin(1, JSON.stringify({ quiet: { on: true, start: "00:00", end: "23:59" }, tz: "UTC" }));
    const warn = await incident("platform-api", "warning");
    expect((await notifyIncident("warning", warn, T0)).push.devices).toBe(0);
    expect((await log(warn.id)).find((d) => d.channel === "push")).toMatchObject({ status: "skipped", detail: "quiet hours" });
    expect(await db.adminEvent.count()).toBe(1);
    expect((await notifyIncident("critical", await incident("db", "critical"), T0)).push.sent).toBe(1);
  });
});

describe("what the record says about a push", () => {
  test("one device took it and one did not answer yet: sent, with the retry in words", async () => {
    await admin(2);
    answers = [201, 503];
    const inc = await incident("db", "critical");
    expect((await notifyIncident("critical", inc, T0)).push).toEqual({ devices: 2, sent: 1, retrying: 1, failed: 0 });
    expect((await log(inc.id)).filter((d) => d.channel === "push")).toEqual([{ channel: "push", status: "sent", kind: "critical", detail: "1 of 2 device(s) accepted by the push service; 1 did not answer and will be tried again" }]);
  });
  test("no answer yet is retrying, a refusal for good is failed", async () => {
    await admin();
    answers = [0, 400];
    const a = await incident("db", "critical");
    await notifyIncident("critical", a, T0);
    expect((await log(a.id)).find((d) => d.channel === "push")!.status).toBe("retrying");
    const b = await incident("storage", "critical");
    await notifyIncident("critical", b, T0);
    expect((await log(b.id)).find((d) => d.channel === "push")!.status).toBe("failed");
  });
});

const ctx = (fetcher: (url: string) => number | null, now = new Date()): CheckCtx => ({
  now,
  origin: "http://localhost",
  deadlineMs: 9_000,
  fetch: (async (u: string) => {
    const s = fetcher(String(u));
    if (s === null) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ETIMEDOUT" } });
    return new Response(null, { status: s });
  }) as never,
});

describe("Platform APIs", () => {
  beforeEach(async () => void (await db.socialAccount.deleteMany()));
  const connect = async (platform: string) => {
    const user = await db.user.create({ data: { email: `w1626-${++n}@example.com`, name: "W" } });
    await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `p${n}`, username: "w", accessToken: "x" } });
  };
  test("one lost connection is asked again before anybody hears of it", async () => {
    const seen: Record<string, number> = {};
    const r = await runCheck("platform-api", ctx((u) => ((seen[u] = (seen[u] ?? 0) + 1) === 1 && u.includes("telegram") ? null : 404)));
    expect(r.level).toBe("ok");
    expect(Object.entries(seen).filter(([, k]) => k > 1).map(([u]) => new URL(u).hostname)).toEqual(["api.telegram.org"]);
  });
  test("a platform nobody has connected is written down, not alerted; one that is in use is a warning that names it", async () => {
    await connect("youtube");
    const idle = await runCheck("platform-api", ctx((u) => (u.includes("telegram") ? null : 200)));
    expect(idle.level).toBe("ok");
    expect(idle.detail).toContain("no answer from Telegram (api.telegram.org, ETIMEDOUT), which nobody has connected");
    expect(idle.metrics!.unreachable).toBe(1);
    await connect("telegram");
    const used = await runCheck("platform-api", ctx((u) => (u.includes("telegram") ? null : 200)));
    expect([used.level, used.detail]).toEqual(["warning", "No answer from Telegram (api.telegram.org, ETIMEDOUT)"]);
  });
  test("no host at all is still critical", async () => {
    expect((await runCheck("platform-api", ctx(() => null))).level).toBe("critical");
  });
  test("a host gets two seconds to connect, not Node's 250 ms", () => {
    expect(readFileSync("instrumentation-node.ts", "utf8")).toContain("net.setDefaultAutoSelectFamilyAttemptTimeout?.(2_000);");
  });
});

describe("a warning somebody acknowledged turns critical", () => {
  const start = async (status: string) => {
    const a = await admin();
    const inc = await incident("app", "warning", { status, notifiedAt: T0, ackAt: T0, ackById: a.id });
    await runHealthCycle({ origin: "http://localhost", only: ["app"], source: "test", now: later(4 * MIN), fetch: ctx(() => 500).fetch });
    return db.healthIncident.findUniqueOrThrow({ where: { id: inc.id } });
  };
  test("it asks again: open, with nobody on it, and the reminders run", async () => {
    const inc = await start("acknowledged");
    expect([inc.severity, inc.status, inc.ackAt, inc.ackById]).toEqual(["critical", "open", null, null]);
    expect(reminderDue(inc, later(35 * MIN).getTime())).toBe(true);
  });
  test("an admin who is already investigating stays on it", async () => {
    const inc = await start("investigating");
    expect([inc.severity, inc.status, !!inc.ackAt]).toEqual(["critical", "investigating", true]);
  });
});

describe("the Watchdog about itself", () => {
  const cycle = (at: number) => db.setting.upsert({ where: { key: LAST_CYCLE_KEY }, create: { key: LAST_CYCLE_KEY, value: JSON.stringify({ at, ms: 900, ran: 30, threw: 0, source: "sweep" }) }, update: { value: JSON.stringify({ at, ms: 900, ran: 30, threw: 0, source: "sweep" }) } });
  const put = (incidentId: string, channel: string, status: string) => db.healthAlertDelivery.create({ data: { incidentId, kind: "critical", channel, status, detail: "" } });
  const check = () => runCheck("watchdog", ctx(() => 200));
  afterAll(async () => void (await db.setting.deleteMany({ where: { key: LAST_CYCLE_KEY } })));
  test("an alert is lost only when nothing took it, and its own alerts never count", async () => {
    await cycle(Date.now());
    const [a, b, own] = await Promise.all([incident("db", "critical"), incident("storage", "critical"), incident("watchdog", "warning")]);
    await put(a.id, "push", "failed");
    await put(a.id, "email", "sent");
    await put(b.id, "push", "retrying");
    await put(own.id, "push", "failed");
    const waiting = await db.pushDelivery.create({ data: { scope: "admin", ownerId: "a", subId: "s1626", kind: "watchdog_critical", tag: `watchdog:${b.id}`, status: "retrying" } });
    expect((await check()).level).toBe("ok");
    await db.pushDelivery.update({ where: { id: waiting.id }, data: { status: "accepted" } });
    expect((await check()).level).toBe("ok");
    // Every retry was used up: that alert reached nobody after all.
    await db.pushDelivery.update({ where: { id: waiting.id }, data: { status: "failed" } });
    expect(await check()).toMatchObject({ level: "warning", detail: "1 alert in the last hour reached no device and no inbox", affected: 1 });
  });
  test("one slow sweep is not a stopped Watchdog; five quiet minutes are", async () => {
    await cycle(Date.now() - 4.5 * MIN);
    expect((await check()).level).toBe("ok");
    await cycle(Date.now() - 6 * MIN);
    expect((await check()).level).toBe("critical");
  });
});
