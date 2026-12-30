/**
 * R1550 (12-21): Outlly's own nudges, written like a friend who checks on you ("Did you eat today, Nina?") and then
 * says one true thing about your posts. Every number comes from the creator's own drafts, schedule and week; the
 * same creator, day and slot always read the same words; and an admin's typed text is always sent as typed.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as realCache from "next/cache";
import { GREET_SLOTS, type GreetSlot } from "@/lib/notify-core";
import { IDLE_TIERS, LEGACY_GREET, LEGACY_IDLE, NOTIFY_CONFIG_DEFAULT, mergeNotifyConfig } from "@/lib/notify-config-core";
import { pickLine, seedOf } from "@/lib/notify-assist";
import { FACTS_FRESH_MS, IDLE_TITLES, NO_FACTS, echoes, factLine, fillName, goalNudgeCopy, greetingBody, idleCopy, laterBody, type NudgeFacts } from "@/lib/notify-voice-core";

mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const DASH_OR_EMOJI = /[\u2013\u2014\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

/** Every creator shape worth checking: none to many drafts, scheduled or not, goal met, behind, none; new or quiet. */
const SHAPES: NudgeFacts[] = [];
for (const drafts of [0, 1, 4])
  for (const dueSoon of [0, 1, 3])
    for (const [goal, weekDone, streak] of [[0, 0, 0], [3, 0, 0], [3, 1, 2], [3, 3, 5], [2, 4, 1]])
      for (const lastPostDays of [null, 0, 2, 9]) SHAPES.push({ drafts, dueSoon, goal, weekDone, streak, lastPostDays, awayDays: 11, india: drafts === 1 });

const allowed = (f: NudgeFacts) => new Set([f.drafts, f.dueSoon, f.goal, f.weekDone, f.streak, f.lastPostDays, f.awayDays, Math.max(0, f.goal - f.weekDone)].filter((n) => n !== null && n !== undefined).map(String));
const numbers = (s: string) => s.match(/\d+/g) ?? [];

describe("R1550 the lines only say what is true", () => {
  test("every number in every greeting and nudge is one of the creator's own", () => {
    let checked = 0;
    for (const f of SHAPES) {
      const ok = allowed(f);
      for (const slot of GREET_SLOTS)
        for (let d = 0; d < 3; d++) {
          const body = greetingBody(slot, f, `u:${d}:${slot}`, "Hey Nina");
          for (const n of numbers(body)) expect(ok.has(n)).toBe(true);
          checked++;
        }
      for (const t of IDLE_TIERS) {
        const c = idleCopy(t, NOTIFY_CONFIG_DEFAULT.idle[t], f, `k:${t}`, "Nina");
        for (const n of numbers(`${c.title} ${c.body}`)) expect(ok.has(n)).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("drafts, a schedule and the goal are said right, in the singular too", () => {
    expect(factLine("morning", { ...NO_FACTS, dueSoon: 1, lastPostDays: 0 }, "s")).toMatch(/^1 post is (going out|lined up)/);
    expect(factLine("morning", { ...NO_FACTS, dueSoon: 2, lastPostDays: 0 }, "s")).toMatch(/^2 posts are/);
    const one = factLine("afternoon", { ...NO_FACTS, drafts: 1, lastPostDays: 0 }, "s");
    expect(one).toMatch(/^Your draft/);
    expect(one).not.toContain("1 draft");
    expect(factLine("night", { ...NO_FACTS, drafts: 3, lastPostDays: 0 }, "s")).toContain("Your 3 drafts");
    expect(factLine("evening", { ...NO_FACTS, goal: 3, weekDone: 1, lastPostDays: 0 }, "a")).toMatch(/1 of 3|2 posts away/);
    expect(factLine("evening", { ...NO_FACTS, goal: 3, weekDone: 3, streak: 4, lastPostDays: 0 }, "a")).toContain("4 weeks in a row");
    expect(factLine("evening", { ...NO_FACTS, lastPostDays: null }, "a")).toMatch(/first/i);
    expect(factLine("morning", { ...NO_FACTS, lastPostDays: 1 }, "a")).toMatch(/Nothing is scheduled|calendar is clear/);
  });

  test("a schedule comes first (reassurance), then a met goal, then drafts", () => {
    expect(factLine("morning", { ...NO_FACTS, dueSoon: 1, drafts: 2, goal: 2, weekDone: 2, lastPostDays: 0 }, "x")).toContain("1 post");
    expect(factLine("morning", { ...NO_FACTS, drafts: 2, goal: 2, weekDone: 2, lastPostDays: 0 }, "x")).toMatch(/goal/i);
    expect(factLine("morning", { ...NO_FACTS, drafts: 2, goal: 3, weekDone: 1, lastPostDays: 0 }, "x")).toMatch(/2 drafts/);
  });

  test("'nothing scheduled' is only said when nothing is scheduled at all, not just in the next day", () => {
    const posted = { ...NO_FACTS, lastPostDays: 1 };
    for (const slot of GREET_SLOTS)
      for (let i = 0; i < 40; i++) {
        const later = factLine(slot, { ...posted, scheduled: 2 }, `s${i}`);
        expect(later).not.toMatch(/Nothing is scheduled|calendar is clear/);
        expect(later).toMatch(/2 posts are (scheduled|already scheduled)|Your next 2 posts are already scheduled/);
        expect(factLine(slot, { ...posted, scheduled: 1 }, `s${i}`)).toMatch(/1 post is scheduled|Your next post is already scheduled/);
        expect(factLine(slot, posted, `s${i}`)).toMatch(/Nothing is scheduled|calendar is clear/);
        // A first post already scheduled further out is never "one upload away"; a long gap with one planned is not nagged.
        for (const lastPostDays of [null, 9]) {
          const planned = factLine(slot, { ...NO_FACTS, lastPostDays, scheduled: 1 }, `s${i}`);
          expect(planned).toMatch(/1 post is scheduled|Your next post is already scheduled/);
          expect(planned).not.toMatch(/upload away|Nothing posted|since your last post|went out/);
        }
      }
  });

  test("at night it never asks for work tonight", () => {
    for (const f of SHAPES) expect(factLine("night", f, "n")).not.toMatch(/\bnow\b|\btoday\b/i);
  });

  test("no line anywhere has an emoji or a dash for punctuation", () => {
    const text = [JSON.stringify(NOTIFY_CONFIG_DEFAULT), JSON.stringify(IDLE_TITLES)];
    for (const f of SHAPES.slice(0, 40)) for (const s of GREET_SLOTS) text.push(greetingBody(s, f, `e:${s}`, ""));
    for (const t of text) expect(t).not.toMatch(DASH_OR_EMOJI);
  });
});

describe("R1550 the warm voice", () => {
  test("every greeting asks after them by name, the way a friend texts", () => {
    for (const s of GREET_SLOTS) {
      expect(NOTIFY_CONFIG_DEFAULT.greet[s].lines.length).toBeGreaterThanOrEqual(4);
      for (const l of NOTIFY_CONFIG_DEFAULT.greet[s].lines) expect(l).toContain("{name}");
    }
    expect(NOTIFY_CONFIG_DEFAULT.greet.afternoon.lines).toContain("Did you eat today, {name}?");
    expect(NOTIFY_CONFIG_DEFAULT.idle.h24.title).toBe("Did you eat today, {name}?");
    for (const t of IDLE_TIERS) for (const l of IDLE_TITLES[t]) expect(l).toContain("{name}");
  });

  test("the caring aside is skipped when the title already asked about food or sleep", () => {
    expect(echoes("Did you eat lunch, Nina?", "Eat first, then the rest.")).toBe(true);
    expect(echoes("How was your day, Nina?", "Eat something first.")).toBe(false);
    for (let d = 0; d < 60; d++) {
      const body = greetingBody("afternoon", { ...NO_FACTS, drafts: 2, lastPostDays: 0 }, `u:${d}`, "Did you eat lunch, Nina?");
      expect(body).not.toMatch(/^(Eat first|Drink some water|Pehle khaana)/);
    }
  });

  test("Hinglish asides only for creators on Indian time", () => {
    const hinglish = /Pehle|Chai break|Khaana/;
    const say = (india: boolean) => GREET_SLOTS.flatMap((s) => Array.from({ length: 80 }, (_, d) => greetingBody(s, { ...NO_FACTS, lastPostDays: 0, india }, `h:${d}:${s}`, "Hey Nina")));
    expect(say(false).some((b) => hinglish.test(b))).toBe(false);
    expect(say(true).some((b) => hinglish.test(b))).toBe(true);
  });

  test("the same creator, day and slot read the same; a month of days reads differently", () => {
    const f = { ...NO_FACTS, drafts: 2, lastPostDays: 1 };
    expect(greetingBody("morning", f, "u1:2026-12-21:morning")).toBe(greetingBody("morning", f, "u1:2026-12-21:morning"));
    for (const s of GREET_SLOTS) {
      const titles = new Set<string>();
      const bodies = new Set<string>();
      for (let d = 1; d <= 30; d++) {
        const seed = `cm4xq1u0001:2026-12-${String(d).padStart(2, "0")}:${s}`;
        const t = pickLine(NOTIFY_CONFIG_DEFAULT.greet[s].lines, seed, "Nina");
        titles.add(t);
        bodies.add(greetingBody(s, f, seed, t));
      }
      expect(titles.size).toBeGreaterThanOrEqual(3);
      expect(bodies.size).toBeGreaterThanOrEqual(3);
    }
  });

  test("the seed spreads evenly, so no line is everybody's line", () => {
    const hits = [0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) hits[seedOf(`u${i}:2026-12-21:morning`) % 4]++;
    for (const h of hits) expect(h).toBeGreaterThan(800);
  });

  test("no name reads cleanly, never 'there' in a warm line", () => {
    expect(fillName("We miss you, {name}.", "")).toBe("We miss you.");
    expect(fillName("{name}, where did you go?", "")).toBe("Where did you go?");
    expect(fillName("Hey {name}, everything okay?", " ")).toBe("Hey, everything okay?");
    expect(fillName("Did you eat today, {name}?", "Nina")).toBe("Did you eat today, Nina?");
  });

  test("an admin's typed title and body go out as typed; the built-in ones rotate and speak to the week", () => {
    const typed = idleCopy("d3", { title: "Back soon, {name}?", body: "We kept your seat warm." }, { ...NO_FACTS, drafts: 2 }, "k", "Nina");
    expect(typed).toEqual({ title: "Back soon, Nina?", body: "We kept your seat warm." });
    const built = idleCopy("d3", NOTIFY_CONFIG_DEFAULT.idle.d3, { ...NO_FACTS, drafts: 2, awayDays: 4 }, "k", "Nina");
    expect(IDLE_TITLES.d3.map((t) => fillName(t, "Nina"))).toContain(built.title);
    expect(built.body).toContain("4 days");
    expect(built.body).toContain("Your 2 drafts are safe with us.");
    const titles = new Set(Array.from({ length: 40 }, (_, i) => idleCopy("h24", NOTIFY_CONFIG_DEFAULT.idle.h24, NO_FACTS, `k${i}`, "Nina").title));
    expect(titles.size).toBeGreaterThanOrEqual(2);
  });

  test("the Friday goal nudge counts only real posts", () => {
    const c = goalNudgeCopy("Nina", { done: 1, goal: 3, streak: 2 }, "w1");
    expect(c.title).toContain("Nina");
    expect(c.title).toMatch(/2 (more )?posts/);
    expect(c.body).toBe("1 of 3 out this week. The weekend is still yours. Keep your 2-week run going.");
    expect(goalNudgeCopy("", { done: 0, goal: 1, streak: 0 }, "w2").body).toBe("Nothing out yet this week, and that is fine. The weekend is still yours.");
  });
});

describe("R1550 the admin's config moves to the warm lines", () => {
  test("lines nobody ever edited move to the new defaults; anything typed stays", () => {
    const old = mergeNotifyConfig({ greet: Object.fromEntries(GREET_SLOTS.map((s) => [s, { on: true, lines: LEGACY_GREET[s] }])), idle: Object.fromEntries(IDLE_TIERS.map((t) => [t, { ...LEGACY_IDLE[t], on: NOTIFY_CONFIG_DEFAULT.idle[t].on, minutes: NOTIFY_CONFIG_DEFAULT.idle[t].minutes }])) });
    expect(old.greet).toEqual(NOTIFY_CONFIG_DEFAULT.greet);
    expect(old.idle).toEqual(NOTIFY_CONFIG_DEFAULT.idle);
    const mine = mergeNotifyConfig({ greet: { morning: { lines: ["Hi {name}."] } }, idle: { d7: { title: "Come back?" } } });
    expect(mine.greet.morning.lines).toEqual(["Hi {name}."]);
    expect(mine.idle.d7.title).toBe("Come back?");
  });

  test("personal lines are on by default and the admin can switch them off", () => {
    expect(NOTIFY_CONFIG_DEFAULT.personal).toBe(true);
    expect(mergeNotifyConfig({ personal: false }).personal).toBe(false);
    expect(mergeNotifyConfig({ personal: "no" }).personal).toBe(true);
    expect(src("app/api/admin/notifications/route.ts")).toContain("personal: z.boolean().optional()");
    expect(src("components/admin/NotificationsPanel.tsx")).toContain("Personal lines");
  });
});

// ------------------------------------------------------------------ database

let db: typeof import("../lib/db").db;
let assistant: typeof import("../lib/retention/assistant");
let n = 0;
const tag = () => `${Date.now().toString(36)}${n++}`;
const mkUser = (data: Record<string, unknown> = {}) => db.user.create({ data: { name: "Nina Patel", email: `w1550-${tag()}@test.dev`, passwordHash: "x", timezone: "UTC", ...data } });

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  assistant = await import("../lib/retention/assistant");
});

describe("R1550 facts read from the creator's own posts", () => {
  test("drafts, the next day's schedule, the week and the last post", async () => {
    const now = new Date();
    const u = await mkUser({ postingGoal: 3 });
    expect(await assistant.nudgeFacts(u.id, now)).toMatchObject({ drafts: 0, dueSoon: 0, weekDone: 0, goal: 3, lastPostDays: null, india: false });
    await db.post.create({ data: { userId: u.id, status: "draft" } });
    await db.post.create({ data: { userId: u.id, status: "draft", archivedAt: now } });
    await db.post.create({ data: { userId: u.id, status: "scheduled", scheduledAt: new Date(now.getTime() + 36e5) } });
    await db.post.create({ data: { userId: u.id, status: "scheduled", scheduledAt: new Date(now.getTime() + 3 * 864e5) } });
    const done = await db.post.create({ data: { userId: u.id, status: "published" } });
    const acct = await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `w1550-${tag()}`, username: "w", accessToken: "t", status: "connected" } });
    await db.postTarget.create({ data: { postId: done.id, socialAccountId: acct.id, platform: "instagram", platformStatus: "published", publishedAt: new Date(now.getTime() - 2 * 864e5 - 60_000), caption: "hi" } });
    const f = await assistant.nudgeFacts(u.id, now);
    expect(f.drafts).toBe(1);
    expect(f.dueSoon).toBe(1);
    expect(f.scheduled).toBe(2);
    expect(f.lastPostDays).toBe(2);
    expect((await assistant.nudgeFacts((await mkUser({ timezone: "Asia/Kolkata" })).id, now)).india).toBe(true);
  });

  test("a greeting's line is personal by default and plain when the admin switched it off", async () => {
    const u = await mkUser();
    await db.post.create({ data: { userId: u.id, status: "draft" } });
    await db.post.create({ data: { userId: u.id, status: "draft" } });
    const now = new Date("2026-11-05T13:02:00Z");
    const a = await assistant.recordGreeting(u, "afternoon", "2026-11-05", NOTIFY_CONFIG_DEFAULT.greet.afternoon.lines, now);
    const ev = await db.notifyEvent.findUniqueOrThrow({ where: { id: a.id! } });
    const p = JSON.parse(ev.payload);
    expect(p.title).toContain("Nina");
    expect(p.body).toMatch(/2 drafts/);
    const u2 = await mkUser();
    await db.post.create({ data: { userId: u2.id, status: "draft" } });
    const b = await assistant.recordGreeting(u2, "afternoon", "2026-11-05", NOTIFY_CONFIG_DEFAULT.greet.afternoon.lines, now, false);
    expect(JSON.parse((await db.notifyEvent.findUniqueOrThrow({ where: { id: b.id! } })).payload).body).toBe("1 draft is waiting. Pick one up when you have a minute.");
  });

  test("an away nudge asks after them by name and says how long, truthfully", async () => {
    const seen = new Date("2026-11-01T09:00:00Z");
    const u = await mkUser({ lastActiveAt: seen });
    await db.post.create({ data: { userId: u.id, status: "draft" } });
    const only = [{ id: u.id, name: u.name, timezone: "UTC", notifyPrefs: u.notifyPrefs, lastActiveAt: seen, lastSeenAt: null }];
    const at = new Date("2026-11-04T10:00:00Z");
    expect((await assistant.sweepInactivity(at, only)).sent).toBe(1);
    const ev = await db.notifyEvent.findFirstOrThrow({ where: { userId: u.id, kind: "inactivity" } });
    const p = JSON.parse(ev.payload);
    expect(p.title).toContain("Nina");
    expect(p.title).not.toContain("{name}");
    expect(p.body).toContain("3 days");
    expect(p.body).toContain("Your draft is safe with us.");
  });

  test("a step already sent is skipped before any of the creator's posts are read", async () => {
    const seen = new Date("2026-11-01T09:00:00Z");
    const u = await mkUser({ lastActiveAt: seen });
    const only = [{ id: u.id, name: u.name, timezone: "UTC", notifyPrefs: u.notifyPrefs, lastActiveAt: seen, lastSeenAt: null }];
    expect((await assistant.sweepInactivity(new Date("2026-11-04T10:00:00Z"), only)).sent).toBe(1);
    const posts = db.post as unknown as { count: (...a: unknown[]) => Promise<number> };
    const real = posts.count;
    let reads = 0;
    posts.count = (...a: unknown[]) => {
      reads++;
      return real.apply(db.post, a);
    };
    try {
      // The same step, a minute and an hour later: nothing new, and nothing read.
      expect((await assistant.sweepInactivity(new Date("2026-11-04T10:01:00Z"), only)).sent).toBe(0);
      expect((await assistant.sweepInactivity(new Date("2026-11-04T11:00:00Z"), only)).sent).toBe(0);
      expect(reads).toBe(0);
      // The counter is real: reading the facts once is three counts (next day, scheduled, drafts).
      await assistant.nudgeFacts(u.id, new Date());
      expect(reads).toBe(3);
    } finally {
      posts.count = real;
    }
    const src1 = src("lib/retention/assistant.ts");
    expect(src1).toContain("const sent = await sentKeys(due.map((d) => d.key));");
    expect(src1.indexOf("if (seen) return { id: seen.id, duplicate: true };")).toBeLessThan(src1.indexOf("greetingBody(slot, await nudgeFacts"));
  });

  test("a nudge sent late says nothing about the posts; on time it does", async () => {
    const { processEvent } = await import("../lib/notify-engine");
    const u = await mkUser();
    await db.post.create({ data: { userId: u.id, status: "draft" } });
    await db.post.create({ data: { userId: u.id, status: "draft" } });
    const old = new Date(Date.now() - FACTS_FRESH_MS - 60_000);
    const a = await assistant.recordGreeting(u, "evening", "2026-11-06", NOTIFY_CONFIG_DEFAULT.greet.evening.lines, old);
    const ev = await db.notifyEvent.findUniqueOrThrow({ where: { id: a.id! } });
    const p = JSON.parse(ev.payload);
    expect(p.body).toMatch(/2 drafts/);
    expect(p.later).toBe(laterBody(`${u.id}:2026-11-06:evening`));
    await processEvent(ev as never, new Date());
    const late = await db.notice.findFirstOrThrow({ where: { userId: u.id, kind: "greet" } });
    expect(late.body).toBe(p.later);
    expect(late.body).not.toMatch(/draft/);
    const u2 = await mkUser();
    await db.post.create({ data: { userId: u2.id, status: "draft" } });
    const b = await assistant.recordGreeting(u2, "evening", "2026-11-06", NOTIFY_CONFIG_DEFAULT.greet.evening.lines, new Date());
    await processEvent((await db.notifyEvent.findUniqueOrThrow({ where: { id: b.id! } })) as never, new Date());
    expect((await db.notice.findFirstOrThrow({ where: { userId: u2.id, kind: "greet" } })).body).toMatch(/draft/);
  });

  test("the Friday goal nudge and the sweeps use the warm voice", () => {
    expect(src("lib/retention/sweep.ts")).toContain("goalNudgeCopy(");
    expect(src("lib/retention/assistant.ts")).toContain("idleCopy(");
    expect(src("lib/retention/assistant.ts")).toContain("greetingBody(");
  });
});
