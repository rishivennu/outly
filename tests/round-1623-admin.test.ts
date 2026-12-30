import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createECDH, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { vapidKeys } from "@/lib/push/vapid";
import { endpointHash } from "@/lib/push/webpush";
import { drainAdminPushes, pruneDeliveries, pushReceipt, raiseAdminEvent } from "@/lib/admin/notify";
import { adminPrefDefaults, areaOf, BURST, categoriesFor, decideAdmin, deviceHealth, groupKeyOf, parseAdminPrefs, patchAdminPrefs, speaksAgain } from "@/lib/admin/notify-core";
import { overLimit, tally } from "@/lib/admin/ops-core";
import { webPushToAdmins } from "@/lib/health/admin-push";

const realFetch = globalThis.fetch;
let answers: number[] = [];
let sent: string[] = [];
beforeEach(async () => {
  answers = [];
  sent = [];
  globalThis.fetch = (async (u: string) => {
    sent.push(String(u));
    const s = answers.shift() ?? 201;
    if (s === 0) throw new Error("network");
    return new Response(null, { status: s });
  }) as never;
  await db.pushDelivery.deleteMany();
  await db.adminEvent.deleteMany();
  await db.adminUser.deleteMany();
});
afterEach(() => void (globalThis.fetch = realFetch));

let n = 0;
async function admin(role = "super", devices = 1, prefs?: string) {
  const v = await vapidKeys();
  const a = await db.adminUser.create({ data: { login: `a${++n}`, name: "Rishi", role, passwordHash: "x", notifyPrefs: prefs } });
  for (let i = 0; i < devices; i++) {
    const e = createECDH("prime256v1");
    e.generateKeys();
    const endpoint = `https://web.push.apple.com/${n}-${i}-${randomBytes(4).toString("hex")}`;
    await db.adminPushSub.create({ data: { adminId: a.id, endpointHash: endpointHash(endpoint), endpoint: encrypt(endpoint), p256dh: encrypt(e.getPublicKey().toString("base64url")), auth: encrypt(randomBytes(16).toString("base64url")), vapidKey: v.publicKey, platform: "ios", device: "iPhone", client: "Home Screen app" } });
  }
  return a;
}

describe("R1623 admin rules", () => {
  test("a new creator is a push for people who may see users, and never for marketing", () => {
    const p = adminPrefDefaults();
    const now = new Date();
    expect(decideAdmin("signup", "super", p, now).push).toBe(true);
    expect(decideAdmin("signup", "marketing", p, now)).toEqual({ push: false, why: "role" });
  });
  test("Watchdog and Live Support keep their own push, admin clicks stay in the bell, unknown kinds are super only", () => {
    const p = adminPrefDefaults();
    expect(decideAdmin("watchdog_critical", "super", p, new Date()).why).toBe("own");
    expect(decideAdmin("live_request", "support", p, new Date()).why).toBe("own");
    expect(decideAdmin("integration", "super", p, new Date()).why).toBe("bell_only");
    expect(areaOf("something_new")).toBe("team");
  });
  test("quiet hours hold ordinary alerts, not critical ones, in the admin's own time zone", () => {
    const p = patchAdminPrefs(adminPrefDefaults(), { quiet: { on: true, start: "22:00", end: "07:00" }, tz: "Asia/Kolkata" });
    const night = new Date("2026-12-30T18:00:00Z"); // 23:30 in Kolkata
    expect(decideAdmin("signup", "super", p, night).why).toBe("quiet");
    expect(decideAdmin("ticket_urgent", "super", p, night).push).toBe(true);
    expect(decideAdmin("signup", "super", p, new Date("2026-12-30T08:00:00Z")).push).toBe(true);
  });
  test("a burst keeps ordinary alerts in the bell and lets critical ones through", () => {
    const p = adminPrefDefaults();
    expect(decideAdmin("signup", "super", p, new Date(), BURST.max).why).toBe("burst");
    expect(decideAdmin("security", "super", p, new Date(), BURST.max).push).toBe(true);
  });
  test("prefs: broken JSON is the defaults, junk is ignored", () => {
    expect(parseAdminPrefs("{nope")).toEqual(adminPrefDefaults());
    const p = patchAdminPrefs(adminPrefDefaults(), { push: { money: false, nope: true }, tz: "Mars/Base", quiet: { start: "99:00" } });
    expect(p.push.money).toBe(false);
    expect(Object.keys(p.push)).not.toContain("nope");
    expect(p.tz).toBe("Asia/Kolkata");
    expect(p.quiet.start).toBe("22:00");
  });
  test("roles are only offered categories they can hear from", () => {
    expect(categoriesFor("finance")).toContain("money");
    expect(categoriesFor("finance")).not.toContain("content");
    expect(categoriesFor("marketing")).not.toContain("support");
    expect(categoriesFor("super")).not.toContain("team");
  });
  test("grouping: same problem folds, a payment never does, given keys keep their digits", () => {
    expect(groupKeyOf("ai_outage", "No AI model answered a caption request")).toBe(groupKeyOf("ai_outage", "No AI model  answered a caption request"));
    expect(groupKeyOf("subscription_new", "A")).toBeNull();
    expect(groupKeyOf("ops_storage", "x", "files:80")).not.toBe(groupKeyOf("ops_storage", "x", "files:90"));
    expect([1, 9, 10, 11, 50, 100, 150, 200].filter(speaksAgain)).toEqual([10, 50, 100, 200]);
  });
  test("device health says what the record says", () => {
    const now = Date.now();
    const d = { muted: false, failures: 0, lastPushAt: new Date(now - 1000), lastErrorAt: null, lastSeenAt: new Date(now) };
    expect(deviceHealth(d, now)).toBe("good");
    expect(deviceHealth({ ...d, lastPushAt: null }, now)).toBe("unproven");
    expect(deviceHealth({ ...d, lastErrorAt: new Date(now) }, now)).toBe("trouble");
    expect(deviceHealth({ ...d, muted: true, failures: 2 }, now)).toBe("muted");
    expect(deviceHealth({ ...d, lastSeenAt: new Date(now - 61 * 864e5) }, now)).toBe("stale");
  });
  test("ops thresholds", () => {
    expect(overLimit(79, 100)).toBeNull();
    expect(overLimit(81, 100)).toBe(80);
    expect(overLimit(96, 100)).toBe(95);
    expect(overLimit(5, 0)).toBeNull();
    expect(tally([{ platform: "x", userId: "a" }, { platform: "x", userId: "a" }, { platform: "x", userId: "b" }])).toEqual([["x", { count: 3, people: 2 }]]);
  });
});

describe("R1623 admin delivery", () => {
  test("an event reaches every device of every allowed admin exactly once, even drained twice", async () => {
    await admin("super", 2);
    await admin("marketing", 1);
    await raiseAdminEvent("signup", "New creator registered", "Asha joined Outlly.", "/admin/users");
    expect(await db.pushDelivery.count({ where: { status: "pending" } })).toBe(2);
    await Promise.all([drainAdminPushes(), drainAdminPushes()]);
    expect(sent.length).toBe(2);
    await drainAdminPushes(new Date(Date.now() + 864e5));
    expect(sent.length).toBe(2);
    const rows = await db.pushDelivery.findMany();
    expect(rows.every((r) => r.status === "accepted" && r.sentAt && r.payload === null)).toBe(true);
  });
  test("a temporary refusal backs off 1, 5, 15, 60 minutes, then is given up on and says why", async () => {
    const a = await admin();
    answers = [503, 0, 429, 500, 503];
    let now = new Date();
    await raiseAdminEvent("subscription_new", "Asha subscribed to Creator", undefined, "/admin/payments", {}, now);
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      await drainAdminPushes(now);
      const r = (await db.pushDelivery.findFirst())!;
      if (r.nextAt) waits.push(Math.round((r.nextAt.getTime() - now.getTime()) / 60_000)), (now = r.nextAt);
    }
    expect(waits).toEqual([1, 5, 15, 60]);
    const end = (await db.pushDelivery.findFirst())!;
    expect(end.status).toBe("failed");
    expect(end.error).toContain("503");
    expect((await db.adminPushSub.findFirst({ where: { adminId: a.id } }))!.lastError).toContain("503");
  });
  test("one dead device is removed and recorded; the other still gets the alert", async () => {
    await admin("super", 2);
    answers = [410, 201];
    await raiseAdminEvent("ticket_new", "New ticket T-1", "Help", "/admin/tickets/1");
    const r = await drainAdminPushes();
    expect([r.gone, r.accepted]).toEqual([1, 1]);
    expect(await db.adminPushSub.count()).toBe(1);
  });
  test("a repeated operational problem folds into one row and one push", async () => {
    await admin();
    for (let i = 0; i < 5; i++) await raiseAdminEvent("ops_rate_limit", "YouTube is limiting our requests", `${i} requests`, "/admin/health", { groupKey: "youtube" });
    const rows = await db.adminEvent.findMany();
    expect(rows.length).toBe(1);
    expect(rows[0].count).toBe(5);
    expect(await db.pushDelivery.count()).toBe(1);
  });
  test("the same problem reported several times in the same moment is still one row, and the last words are the last report's", async () => {
    await admin();
    await Promise.all([1, 2, 3, 4, 5, 6].map((i) => raiseAdminEvent("ops_rate_limit", "YouTube is limiting our requests", `${i} requests`, "/admin/health", { groupKey: "youtube" })));
    const rows = await db.adminEvent.findMany({ where: { kind: "ops_rate_limit" } });
    expect(rows.length).toBe(1);
    expect(rows[0].count).toBe(6);
    expect(rows[0].body).toBe("6 requests");
    // A report that fails does not hold up the ones behind it.
    const real = db.adminEvent.findFirst;
    let once = true;
    (db.adminEvent as unknown as { findFirst: unknown }).findFirst = ((...a: Parameters<typeof real>) => (once ? ((once = false), Promise.reject(new Error("db away"))) : real.apply(db.adminEvent, a))) as unknown;
    try {
      const [a, b] = await Promise.all([raiseAdminEvent("ops_rate_limit", "YouTube is limiting our requests", "7", "/admin/health", { groupKey: "youtube" }), raiseAdminEvent("ops_rate_limit", "YouTube is limiting our requests", "8", "/admin/health", { groupKey: "youtube" })]);
      expect(a).toBeNull();
      expect(b?.repeated).toBe(true);
    } finally {
      (db.adminEvent as unknown as { findFirst: unknown }).findFirst = real;
    }
    expect((await db.adminEvent.findMany({ where: { kind: "ops_rate_limit" } })).map((r) => [r.count, r.body])).toEqual([[7, "8"]]);
  });
  test("a check that keeps finding the same thing refreshes the row without counting it up or ringing again", async () => {
    await admin();
    for (let i = 1; i <= 12; i++) await raiseAdminEvent("ops_rate_limit", "YouTube is limiting our requests", `${i} requests`, "/admin/health", { groupKey: "youtube", refresh: true });
    const rows = await db.adminEvent.findMany();
    expect(rows.map((r) => [r.count, r.body])).toEqual([[1, "12 requests"]]);
    expect(await db.pushDelivery.count()).toBe(1);
  });
  test("an admin switched off between the event and the send gets nothing", async () => {
    const a = await admin();
    await raiseAdminEvent("signup", "New creator registered");
    await db.adminUser.update({ where: { id: a.id }, data: { active: false } });
    expect(await drainAdminPushes()).toMatchObject({ accepted: 0, failed: 1 });
  });
  test("muted device and switched-off category stay silent; the bell row is still there", async () => {
    const a = await admin("super", 1, JSON.stringify({ push: { money: false } }));
    await raiseAdminEvent("topup", "Top-up bought");
    expect(await db.pushDelivery.count()).toBe(0);
    await db.adminPushSub.updateMany({ where: { adminId: a.id }, data: { muted: true } });
    await raiseAdminEvent("signup", "New creator registered");
    expect(await db.pushDelivery.count()).toBe(0);
    expect(await db.adminEvent.count()).toBe(2);
  });
  test("a push raised by Watchdog is recorded, and a temporary refusal stays queued", async () => {
    await admin();
    answers = [500];
    const r = await webPushToAdmins({ title: "Database", body: "down", tag: "watchdog:db", kind: "watchdog_critical" }, { roles: ["super"] });
    expect([r.sent, r.retrying, r.failed]).toEqual([0, 1, 0]);
    const row = (await db.pushDelivery.findFirst())!;
    expect(row.status).toBe("retrying");
    await drainAdminPushes(row.nextAt!);
    expect((await db.pushDelivery.findFirst())!.status).toBe("accepted");
  });
  test("receipts: shown then clicked, unknown ids and old rows do nothing", async () => {
    await admin();
    await raiseAdminEvent("signup", "New creator registered");
    await drainAdminPushes();
    const { id } = (await db.pushDelivery.findFirst())!;
    expect(await pushReceipt("nope", "shown")).toBe(false);
    expect(await pushReceipt(id, "shown")).toBe(true);
    expect(await pushReceipt(id, "clicked")).toBe(true);
    const r = (await db.pushDelivery.findFirst())!;
    expect(!!r.shownAt && !!r.clickedAt).toBe(true);
    expect((await db.adminPushSub.findFirst())!.lastShownAt).not.toBeNull();
    expect(await pushReceipt(id, "shown", new Date(Date.now() + 4 * 864e5))).toBe(false);
  });
  test("old rows are pruned after 30 days", async () => {
    await admin();
    await raiseAdminEvent("signup", "New creator registered");
    expect(await pruneDeliveries()).toBe(0);
    expect(await pruneDeliveries(new Date(Date.now() + 31 * 864e5))).toBe(1);
  });
});
