import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";
import { NOTIFY_DEFAULTS, MUTE_FOREVER, applyPatch, centreTabOf, decide, mutedNow, parseNotifyPrefs, serializeNotifyPrefs, CENTRE_TABS, EVENTS } from "@/lib/notify-core";
import { applyClear, applyRead, dayGroup, grouped, inTab, noticeTime, swipeAct, SWIPE_AT, type Notice } from "@/lib/client/notice-list";
import { clashKey, clashOf, gatherCopy, gatherDue, summaryCopy, type Slot } from "@/lib/retention/watch-core";
import { sendEvening, sweepClashes, sweepLate } from "@/lib/retention/watch";
import { clipSettled, newDevice, saleMade, securityChanged } from "@/lib/notify-moments";
import { NotifyPatchInput } from "@/lib/notify-input";
import { NOTIFY_INTRO_VERSION, notifyIntroDue, parseUiPrefs, serializeUiPrefs } from "@/lib/nav-config";
import { muteUntil } from "@/components/settings/notifications/Extras";

const src = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = new Date("2026-12-30T12:00:00Z");
const go = (kind: string, p = NOTIFY_DEFAULTS, ctx = {}) => decide(p, kind, NOW, "Asia/Kolkata", ctx);

describe("R1623 what a creator can turn down", () => {
  test("muting what can wait never holds a failed post, a lost sign-in or a payment", () => {
    const p = applyPatch(NOTIFY_DEFAULTS, { mute: MUTE_FOREVER });
    for (const k of ["milestone", "new_comment", "post_live", "greet"]) expect(go(k, p)).toMatchObject({ push: false, bell: true, reason: "muted" });
    for (const k of ["post_failed", "reconnect", "payment_failed", "security_alert", "post_delayed"]) expect(go(k, p).push).toBe(true);
    expect(mutedNow({ mute: new Date(NOW.getTime() - 1).toISOString() }, NOW)).toBe(false);
  });
  test("a gathered group waits for its note; what is urgent in it does not", () => {
    const p = applyPatch(NOTIFY_DEFAULTS, { freq: { id: "publishing", every: "daily" } });
    expect(go("post_live", p)).toMatchObject({ push: false, email: false, bell: true, reason: "daily" });
    expect(go("post_failed", p).push).toBe(true);
    expect(applyPatch(p, { freq: { id: "publishing", every: "instant" } }).freq).toEqual({});
    // an account or security alert cannot be gathered at all
    expect(applyPatch(p, { freq: { id: "security", every: "weekly" } }).freq).toEqual({ publishing: "daily" });
  });
  test("a platform or account switched off is silent, its failures are not", () => {
    const p = applyPatch(applyPatch(NOTIFY_DEFAULTS, { source: { platform: "facebook", on: false } }), { source: { account: "a1", on: false } });
    expect(go("milestone", p, { platform: "facebook" })).toMatchObject({ wanted: false, reason: "source_off" });
    expect(go("milestone", p, { platform: "instagram", accountId: "a1" }).wanted).toBe(false);
    expect(go("milestone", p, { platform: "instagram", accountId: "a2" }).wanted).toBe(true);
    expect(go("post_failed", p, { platform: "facebook" }).push).toBe(true);
    expect(applyPatch(p, { source: { platform: "facebook", on: true } }).off.platforms).toEqual([]);
  });
  test("settings survive a round trip, and settings saved before this round keep their meaning", () => {
    const p = applyPatch(NOTIFY_DEFAULTS, { ms: { mode: "custom", views: [1_000, 100, 7] }, mute: MUTE_FOREVER, freq: { id: "engagement", every: "weekly" }, source: { platform: "x", on: false } });
    const back = parseNotifyPrefs(serializeNotifyPrefs(p));
    expect(back).toEqual(p);
    expect(back.ms.views).toEqual([100, 1_000]);
    const old = parseNotifyPrefs(JSON.stringify({ ev: { milestone: false, engagement_spike: true } }));
    expect([old.ev.engagement_milestone, old.ev.follower_milestone, old.ev.record, old.ev.trending]).toEqual([false, false, false, true]);
    expect(old.ev.daily_summary).toBe(false);
  });
  test("one switch is one change: the page never has to send the others with it", () => {
    for (const p of [{ ev: { milestone: false } }, { assist: { greet: { morning: false } } }, { ch: { push: true } }, { freq: { id: "engagement", every: "daily" } }]) {
      expect(NotifyPatchInput.parse(p)).toEqual(p as never);
    }
    expect(NotifyPatchInput.safeParse({ ev: { nonsense: true } }).success).toBe(false);
    // and nothing it left out is filled in
    expect(applyPatch(NOTIFY_DEFAULTS, NotifyPatchInput.parse({ ev: { milestone: false } }) as never).ev).toEqual({ ...NOTIFY_DEFAULTS.ev, milestone: false });
  });
  test("every event has a home in the bell's filters", () => {
    expect(CENTRE_TABS.map((t) => t.title)).toEqual(["All", "Performance", "Publishing", "Engagement", "System"]);
    for (const e of EVENTS) expect(centreTabOf(e)).not.toBe("all");
  });
  test("'until tomorrow morning' is 8:00 tomorrow here", () => {
    const at = new Date(muteUntil("morning", new Date(2026, 11, 30, 23, 50)));
    expect([at.getDate(), at.getHours()]).toEqual([31, 8]);
  });
});

describe("R1623 the bell's list", () => {
  const now = new Date(2026, 11, 30, 0, 10);
  const n = (o: Partial<Notice>): Notice => ({ id: "a", kind: "milestone", tone: "info", title: "t", body: "b", href: null, action: null, read: false, createdAt: now.toISOString(), ...o });
  test("Today, Yesterday and Earlier are calendar days on this device", () => {
    expect(dayGroup(new Date(2026, 11, 29, 23, 50).toISOString(), now)).toBe("Yesterday");
    expect(dayGroup(new Date(2026, 11, 28, 23, 59).toISOString(), now)).toBe("Earlier");
    const g = grouped([n({ id: "old", createdAt: new Date(2026, 11, 1).toISOString() }), n({ id: "new" })], now);
    expect(g.map((x) => [x.day, x.items.map((i) => i.id)])).toEqual([["Today", ["new"]], ["Earlier", ["old"]]]);
    expect(noticeTime(new Date(now.getTime() - 5 * MIN).toISOString(), now)).toBe("5 min ago");
    expect(noticeTime(now.toISOString(), now)).toBe("Just now");
  });
  test("the count follows a tap, and one that was already read takes nothing off", () => {
    const l = { notices: [n({ id: "a" }), n({ id: "b", read: true })], unread: 7 };
    expect(applyRead(l, ["b"]).unread).toBe(7);
    expect(applyRead(l, ["a"]).unread).toBe(6);
    expect(applyRead(l, "all")).toMatchObject({ unread: 0 });
    expect(applyClear(l, ["a"])).toEqual({ notices: [l.notices[1]], unread: 6 });
  });
  test("a short slide does nothing; left clears, right marks read, and only while unread", () => {
    expect([swipeAct(-SWIPE_AT + 1, false), swipeAct(-SWIPE_AT, false), swipeAct(SWIPE_AT, false), swipeAct(SWIPE_AT, true)]).toEqual([null, "clear", "read", null]);
    expect(inTab(n({ kind: "new_comment" }), "messages")).toBe(true);
  });
  test("the row keeps the buttons beside the slide, and the filters are one row", () => {
    const s = src("components/shell/NoticeRows.tsx");
    expect(s).toContain('aria-label={`Dismiss "${n.title}"`}');
    expect(s).toContain('aria-label={`Mark "${n.title}" read`}');
    expect(s).toContain("overflow-x-auto");
    expect(s.match(/line-clamp-2/g)!.length).toBe(2);
    expect(src("app/globals.css")).not.toContain(".nf-tabs { display: flex; flex-wrap: wrap");
  });
});

describe("R1623 what the engine notices by itself", () => {
  const slot = (o: Partial<Slot>): Slot => ({ id: "a", at: 0, format: "video", batchId: null, splitGroup: null, accounts: ["x"], ...o });
  test("a clash: same account, under 10 minutes, not booked together on purpose", () => {
    const a = slot({});
    expect(clashOf(a, [slot({ id: "b", at: 9 * MIN })])?.id).toBe("b");
    expect(clashOf(a, [slot({ id: "b", at: 10 * MIN })])).toBeNull();
    expect(clashOf(a, [slot({ id: "b", at: MIN, accounts: ["y"] })])).toBeNull();
    expect(clashOf(a, [slot({ id: "b", at: MIN, format: "story" })])).toBeNull();
    expect(clashOf(slot({ batchId: "k" }), [slot({ id: "b", at: MIN, batchId: "k" })])).toBeNull();
    expect(clashKey(a, slot({ id: "b" }))).toBe(clashKey(slot({ id: "b" }), a));
  });
  test("gathered notes go at 7 in the evening, the weekly one on Sunday", () => {
    const p = { freq: { engagement: "daily", clipper: "weekly" } as const };
    expect(gatherDue(p, 18, 0)).toEqual([]);
    expect(gatherDue(p, 19, 3).map((x) => x.every)).toEqual(["daily"]);
    expect(gatherDue(p, 19, 0).map((x) => x.every)).toEqual(["daily", "weekly"]);
    expect(gatherCopy("daily", [{ tab: "messages", n: 4 }, { tab: "performance", n: 1 }])).toEqual({ title: "5 updates today", body: "4 from your audience and 1 about your numbers. Open your notifications to catch up." });
    expect(gatherCopy("daily", [])).toBeNull();
  });
  test("the evening summary says nothing about nothing, and no percentage of a handful", () => {
    expect(summaryCopy([], 500)).toBeNull();
    const c = summaryCopy([{ id: "1", title: "A", platform: "YouTube", views: 900 }, { id: "2", title: "B", platform: "Instagram", views: 100 }], 500)!;
    expect(c.title).toBe("1,000 views in the last 24 hours");
    expect(c.body).toContain("100% more than the day before");
    expect(c.body).toContain('"A" on YouTube (900)');
    expect(summaryCopy([{ id: "1", title: "A", platform: "X", views: 40 }], 3)!.body).toBe('All from "A" on X.');
  });

  let k = 0;
  const uniq = () => `${Date.now()}${++k}`;
  const mk = (data = {}) => db.user.create({ data: { name: "Rishi", email: `w${uniq()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata", ...data } });
  const acct = (userId: string) => db.socialAccount.create({ data: { userId, platform: "instagram", platformUserId: uniq(), username: "biz", accessToken: "x" } });
  const book = async (userId: string, accountId: string, at: Date) => db.post.create({ data: { userId, title: "T", format: "video", status: "scheduled", scheduledAt: at, targets: { create: { platform: "instagram", socialAccountId: accountId } } } });

  test("a late post is told on the second look, once, with a link to it", async () => {
    const u = await mk();
    const p = await book(u.id, (await acct(u.id)).id, new Date(NOW.getTime() - 20 * MIN));
    await sweepLate(NOW);
    expect(await db.notice.count({ where: { userId: u.id } })).toBe(0);
    await sweepLate(new Date(NOW.getTime() + 5 * MIN));
    await sweepLate(new Date(NOW.getTime() + 10 * MIN));
    const got = await db.notice.findMany({ where: { userId: u.id } });
    expect(got.map((x) => [x.kind, x.href])).toEqual([["post_delayed", `/create?post=${p.id}`]]);
    // read is read: the next run, five minutes later, does not make it new again
    await db.notice.updateMany({ where: { userId: u.id }, data: { readAt: NOW } });
    await sweepLate(new Date(NOW.getTime() + 15 * MIN));
    expect(await db.notice.count({ where: { userId: u.id, readAt: null } })).toBe(0);
  });
  test("two posts minutes apart are one question, and the link opens that day in the creator's zone", async () => {
    const u = await mk();
    const a = await acct(u.id);
    const at = new Date(Date.now() + 2 * DAY);
    at.setUTCHours(20, 0, 0, 0); // 01:30 the next day in Kolkata
    await book(u.id, a.id, at);
    await book(u.id, a.id, new Date(at.getTime() + 4 * MIN));
    await sweepClashes(new Date());
    await sweepClashes(new Date());
    const got = await db.notice.findMany({ where: { userId: u.id } });
    expect(got).toHaveLength(1);
    const day = new Date(at.getTime() + DAY).toISOString().slice(0, 10);
    expect(got[0].href).toBe(`/calendar?day=${day}`);
  });
  test("the evening note counts what was held back, once a day, at 7 in the evening only", async () => {
    const prefs = applyPatch(NOTIFY_DEFAULTS, { freq: { id: "engagement", every: "daily" } });
    const u = await mk({ notifyPrefs: JSON.stringify(prefs) });
    const evening = new Date("2026-12-30T13:40:00Z"); // 19:10 in Kolkata
    for (let i = 0; i < 3; i++) await db.notifyDelivery.create({ data: { userId: u.id, kind: "new_comment", category: "messages", channel: "push", status: "skipped", reason: "daily", createdAt: new Date(evening.getTime() - HOUR) } });
    const person = { id: u.id, timezone: "Asia/Kolkata", notifyPrefs: u.notifyPrefs };
    expect(await sendEvening(person, prefs, new Date("2026-12-30T10:00:00Z"))).toEqual([]);
    expect(await sendEvening(person, prefs, evening)).toEqual(["gathered"]);
    expect(await sendEvening(person, prefs, new Date(evening.getTime() + 10 * MIN))).toEqual([]);
    const ev = await db.notifyEvent.findFirst({ where: { userId: u.id } });
    expect(JSON.parse(ev!.payload).title).toBe("3 updates today");
  });
  test("a sale, a security change and a new device say what happened, once", async () => {
    const u = await mk();
    await saleMade(u.id, { id: "o1" + u.id, title: "Preset pack", amount: "Rs 499", test: true });
    await saleMade(u.id, { id: "o1" + u.id, title: "Preset pack", amount: "Rs 499", test: true });
    await securityChanged(u.id, "off", NOW);
    const got = await db.notice.findMany({ where: { userId: u.id }, orderBy: { createdAt: "asc" } });
    expect(got.map((x) => x.kind)).toEqual(["sale", "security_alert"]);
    expect(got[0].body).toContain("This was a test order.");
    // a brand-new account has nothing to compare with, so its first sign-in is quiet
    const s = await db.userSession.create({ data: { id: `s${uniq()}`, userId: u.id, label: "Chrome on Windows", expiresAt: new Date(Date.now() + DAY) } as never });
    expect(await newDevice(u.id, s.id)).toBeNull();
    expect(await clipSettled("no-such-job", u.id)).toBeNull();
  });
});

describe("R1623 the announcement", () => {
  const s = src("components/shell/NotifyIntro.tsx");
  test("the user's words, and the permission question only from the button", () => {
    expect(s).toContain('title="Never miss a milestone."');
    expect(s).toContain("Get notified when your content takes off, reaches new milestones or needs your attention, even when you're away from Outlly.");
    expect(s).toContain("Enable smart notifications");
    expect(s).toContain("Customize preferences");
    expect(s.match(/enablePush\(/g)).toHaveLength(1);
    expect(s).toContain("onClick={enable}");
    expect(s).not.toContain("requestPermission");
    expect(s).not.toMatch(/[\u2013\u2014]/);
  });
  test("once per version, saved on the account, a day after joining", () => {
    const old = new Date(NOW.getTime() - 5 * DAY);
    expect(notifyIntroDue({ v: 1 }, old, NOW)).toBe(true);
    expect(notifyIntroDue({ v: 1 }, new Date(NOW.getTime() - HOUR), NOW)).toBe(false);
    const p = parseUiPrefs(serializeUiPrefs({ v: 1, notifyIntro: { v: NOTIFY_INTRO_VERSION, state: "dismissed", at: "x" } }));
    expect(p.notifyIntro?.state).toBe("dismissed");
    expect(notifyIntroDue(p, old, NOW)).toBe(false);
    expect(parseUiPrefs(JSON.stringify({ notifyIntro: { v: 1, state: "maybe" } })).notifyIntro).toBeUndefined();
  });
});
