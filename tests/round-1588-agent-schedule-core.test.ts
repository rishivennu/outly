/**
 * R1588 scheduling assistant, the deterministic engine (pure: no database, no model).
 *  - "One reel per day at 10 PM": 30 reels on 10 days become 30 reels on 30 days, in their order, from today.
 *  - Today is skipped when its time has passed or its day is already used; a fixed post uses up its day.
 *  - One video going to three platforms is one item: it never clashes with itself.
 *  - A posting-frequency conflict (same day) is told apart from an exact-time clash.
 *  - Rhythms: two a day, every other day, three a week, weekdays, weekends, per account, only the clashing posts.
 *  - The plan is checked from scratch before it is shown or run.
 */
import { describe, expect, test } from "bun:test";
import {
  EXACT_MS,
  ONE_PER_DAY,
  answerSchedule,
  detectConflicts,
  frequencyLabel,
  keepTimeAsk,
  normalizeAsk,
  onlyConflictsAsk,
  parseFrequency,
  planRedistribution,
  scheduleQuestion,
  validatePlan,
  violations,
  wantsRedistribute,
  type Frequency,
  type Plan,
  type PlanInput,
} from "../lib/agent/schedule-core";

const TZ = "Asia/Kolkata";
// Saturday 26 December 2026, 5:30 PM in Kolkata.
const NOW = new Date("2026-12-26T12:00:00Z");
const TEN_PM = { h: 22, min: 0 };
const f = (x: Partial<Frequency>): Frequency => ({ perDay: null, everyDays: null, perWeek: null, days: null, ...x });
/** A wall-clock time in Kolkata ("2026-12-27T09:00"). */
const ist = (s: string) => new Date(`${s}:00+05:30`);
const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const hm = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
const weekday = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(d);
const gap = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
/** 30 reels on the 10 days from tomorrow, three a day: 9:30 AM, 12:30 PM and 3:30 PM. */
const thirty = (accounts = ["ig"]) => Array.from({ length: 30 }, (_, i) => ({ id: `r${String(i).padStart(2, "0")}`, at: new Date(Date.UTC(2026, 11, 27 + Math.floor(i / 3), 4 + (i % 3) * 3)), accounts }));
const input = (more: Partial<PlanInput> = {}): PlanInput => ({ items: thirty(), fixed: [], freq: f({ perDay: 1 }), time: TEN_PM, tz: TZ, now: NOW, ...more });
/** The plan's moves in the content's original order. */
const inOrder = (p: Plan) => [...p.moves].sort((a, b) => a.from.getTime() - b.from.getTime() || a.id.localeCompare(b.id));
const daysOf = (p: Plan) => inOrder(p).map((m) => day(m.to));
const perDay = (p: Plan) => daysOf(p).reduce((m, d) => m.set(d, (m.get(d) ?? 0) + 1), new Map<string, number>());

describe("R1588 one reel per day at 10 PM", () => {
  test("30 reels on 10 days become 30 reels on 30 consecutive days from today, in their order, at 10 PM", () => {
    const plan = planRedistribution(input());
    expect(plan.moves).toHaveLength(30);
    expect(plan.noSlot).toEqual([]);
    const days = daysOf(plan);
    expect(days[0]).toBe("2026-12-26");
    expect(days[29]).toBe("2027-01-24");
    for (let i = 1; i < days.length; i++) expect(gap(days[i - 1]!, days[i]!)).toBe(1);
    expect(new Set(plan.moves.map((m) => hm(m.to)))).toEqual(new Set(["22:00"]));
    expect(inOrder(plan).map((m) => m.id)).toEqual(thirty().map((i) => i.id));
    expect(plan.moves.every((m) => m.changed)).toBe(true);
    expect(validatePlan(input(), plan)).toEqual({ ok: true, problems: [], violations: [] });
  });

  test("today is skipped when 10 PM has already passed", () => {
    const late = input({ now: new Date("2026-12-26T17:00:00Z") });
    const days = daysOf(planRedistribution(late));
    expect(days[0]).toBe("2026-12-27");
    expect(days[29]).toBe("2027-01-25");
  });

  test("a time less than a minute away is treated as passed", () => {
    const days = daysOf(planRedistribution(input({ now: new Date("2026-12-26T16:29:30Z") })));
    expect(days[0]).toBe("2026-12-27");
  });

  test("today is skipped when its one post is already used by a published post on that account", () => {
    const plan = planRedistribution(input({ fixed: [{ id: "published", at: ist("2026-12-26T09:00"), accounts: ["ig"] }] }));
    expect(daysOf(plan)[0]).toBe("2026-12-27");
    expect(daysOf(plan)[29]).toBe("2027-01-25");
  });

  test("a post on another account does not use the day", () => {
    const plan = planRedistribution(input({ fixed: [{ id: "other", at: ist("2026-12-26T09:00"), accounts: ["yt"] }] }));
    expect(daysOf(plan)[0]).toBe("2026-12-26");
  });

  test("a fixed post in the middle is stepped over and the period grows by a day", () => {
    const i = input({ fixed: [{ id: "pinned", at: ist("2026-12-28T22:00"), accounts: ["ig"] }] });
    const plan = planRedistribution(i);
    const days = daysOf(plan);
    expect(days).not.toContain("2026-12-28");
    expect(days[29]).toBe("2027-01-25");
    expect(validatePlan(i, plan).ok).toBe(true);
  });

  test("with no time asked, each reel keeps its own time of day on its new date", () => {
    const i = input({ time: null });
    const plan = planRedistribution(i);
    for (const m of plan.moves) expect(hm(m.to)).toBe(hm(m.from));
    // Every reel's own time today (9:30 AM to 3:30 PM) has passed, so the spread starts tomorrow.
    expect(daysOf(plan)[0]).toBe("2026-12-27");
    expect(validatePlan(i, plan).ok).toBe(true);
  });

  test("a post that is already on its right day and time is marked unchanged", () => {
    const items = [{ id: "a", at: ist("2026-12-26T22:00"), accounts: ["ig"] }, { id: "b", at: ist("2026-12-26T22:30"), accounts: ["ig"] }];
    const plan = planRedistribution(input({ items }));
    expect(plan.moves.find((m) => m.id === "a")!.changed).toBe(false);
    expect(plan.moves.find((m) => m.id === "b")!.changed).toBe(true);
    expect(day(plan.moves.find((m) => m.id === "b")!.to)).toBe("2026-12-27");
  });

  test("an item listed twice is planned once", () => {
    const items = thirty();
    const plan = planRedistribution(input({ items: [...items, items[0]!] }));
    expect(plan.moves).toHaveLength(30);
  });

  test("hundreds of reels spread without a gap and stay valid", () => {
    const items = Array.from({ length: 400 }, (_, i) => ({ id: `x${String(i).padStart(3, "0")}`, at: new Date(Date.UTC(2027, 0, 1, 4) + i * 3_600_000), accounts: ["ig"] }));
    const i = input({ items });
    const plan = planRedistribution(i);
    expect(plan.moves).toHaveLength(400);
    expect(new Set(daysOf(plan)).size).toBe(400);
    expect(validatePlan(i, plan).ok).toBe(true);
  });
});

describe("R1588 rhythms", () => {
  test("two a day: 30 reels on 15 days, two different times a day, the earlier reel first", () => {
    const i = input({ freq: f({ perDay: 2 }) });
    const plan = planRedistribution(i);
    const counts = perDay(plan);
    expect(counts.size).toBe(15);
    expect([...counts.values()].every((n) => n === 2)).toBe(true);
    const ordered = inOrder(plan);
    for (let k = 1; k < ordered.length; k++) expect(ordered[k]!.to.getTime()).toBeGreaterThan(ordered[k - 1]!.to.getTime());
    for (let k = 1; k < ordered.length; k++) expect(ordered[k]!.to.getTime() - ordered[k - 1]!.to.getTime()).toBeGreaterThanOrEqual(EXACT_MS);
    expect(validatePlan(i, plan).ok).toBe(true);
  });

  test("one reel every two days leaves a free day between reels", () => {
    const i = input({ freq: f({ everyDays: 2 }) });
    const plan = planRedistribution(i);
    const days = daysOf(plan);
    for (let k = 1; k < days.length; k++) expect(gap(days[k - 1]!, days[k]!)).toBe(2);
    expect(validatePlan(i, plan).ok).toBe(true);
  });

  test("three a week: Monday, Wednesday and Friday, never four in a week", () => {
    const i = input({ freq: f({ perWeek: 3 }) });
    const plan = planRedistribution(i);
    expect(new Set(plan.moves.map((m) => weekday(m.to)))).toEqual(new Set(["Mon", "Wed", "Fri"]));
    expect(daysOf(plan)[0]).toBe("2026-12-28");
    expect(validatePlan(i, plan).ok).toBe(true);
  });

  test("weekdays only never lands on a Saturday or Sunday (today is a Saturday)", () => {
    const i = input({ freq: f({ perDay: 1, days: "weekdays" }) });
    const plan = planRedistribution(i);
    expect(plan.moves.some((m) => ["Sat", "Sun"].includes(weekday(m.to)))).toBe(false);
    expect(daysOf(plan)[0]).toBe("2026-12-28");
    expect(validatePlan(i, plan).ok).toBe(true);
  });

  test("weekends only uses Saturdays and Sundays, starting today", () => {
    const i = input({ freq: f({ perDay: 1, days: "weekends" }) });
    const plan = planRedistribution(i);
    expect(new Set(plan.moves.map((m) => weekday(m.to)))).toEqual(new Set(["Sat", "Sun"]));
    expect(daysOf(plan)[0]).toBe("2026-12-26");
    expect(validatePlan(i, plan).ok).toBe(true);
  });

  test("the rhythm is held per account: an Instagram reel and a YouTube video can share a day", () => {
    const items = [
      { id: "ig1", at: ist("2026-12-27T09:00"), accounts: ["ig"] },
      { id: "yt1", at: ist("2026-12-27T10:00"), accounts: ["yt"] },
      { id: "ig2", at: ist("2026-12-27T11:00"), accounts: ["ig"] },
      { id: "yt2", at: ist("2026-12-27T12:00"), accounts: ["yt"] },
    ];
    const plan = planRedistribution(input({ items }));
    const at = (id: string) => day(plan.moves.find((m) => m.id === id)!.to);
    expect([at("ig1"), at("yt1"), at("ig2"), at("yt2")]).toEqual(["2026-12-26", "2026-12-26", "2026-12-27", "2026-12-27"]);
  });

  test("one video to Instagram, YouTube and Facebook moves as one item and holds the day on all three", () => {
    const items = [
      { id: "launch", at: ist("2026-12-27T09:00"), accounts: ["ig", "yt", "fb"] },
      { id: "short", at: ist("2026-12-27T10:00"), accounts: ["yt"] },
    ];
    const i = input({ items });
    const plan = planRedistribution(i);
    expect(plan.moves.filter((m) => m.id === "launch")).toHaveLength(1);
    expect(day(plan.moves.find((m) => m.id === "launch")!.to)).toBe("2026-12-26");
    expect(day(plan.moves.find((m) => m.id === "short")!.to)).toBe("2026-12-27");
    expect(validatePlan(i, plan).ok).toBe(true);
  });
});

describe("R1588 only the posts that clash move", () => {
  test("the first post of each crowded day stays; the others go to the next free day at their own time", () => {
    const items = thirty().slice(0, 6);
    const i = input({ items, onlyConflicts: true, time: null });
    const plan = planRedistribution(i);
    const by = new Map(plan.moves.map((m) => [m.id, m]));
    expect(by.get("r00")!.changed).toBe(false);
    expect(by.get("r03")!.changed).toBe(false);
    expect(plan.moves.filter((m) => m.changed)).toHaveLength(4);
    expect(new Set(perDay(plan).values())).toEqual(new Set([1]));
    for (const m of plan.moves) expect(hm(m.to)).toBe(hm(m.from));
    expect(validatePlan(i, plan).ok).toBe(true);
  });
});

describe("R1588 conflicts: frequency is not the same as an exact clash", () => {
  const b = (id: string, at: string, accounts = ["ig"]) => ({ id, at: ist(at), accounts });

  test("two posts at different times on one day break one-a-day, but are not an exact clash", () => {
    const r = detectConflicts([b("a", "2026-12-27T09:00"), b("c", "2026-12-27T18:00")], ONE_PER_DAY, TZ);
    expect(r.violations.map((v) => v.kind)).toEqual(["frequency"]);
    expect(r.days).toBe(1);
    expect(r.exact).toBe(0);
    expect(r.posts.sort()).toEqual(["a", "c"]);
  });

  test("two posts five minutes apart on one account are an exact clash too", () => {
    const r = detectConflicts([b("a", "2026-12-27T09:00"), b("c", "2026-12-27T09:05")], ONE_PER_DAY, TZ);
    expect(r.violations.map((v) => v.kind).sort()).toEqual(["exact", "frequency"]);
    expect(r.exact).toBe(1);
  });

  test("the same minute on two different accounts is no clash", () => {
    expect(violations([b("a", "2026-12-27T09:00", ["ig"]), b("c", "2026-12-27T09:00", ["yt"])], ONE_PER_DAY, TZ)).toEqual([]);
  });

  test("one video going to three platforms never clashes with itself", () => {
    expect(violations([b("launch", "2026-12-27T09:00", ["ig", "yt", "fb"])], ONE_PER_DAY, TZ)).toEqual([]);
  });

  test("a shared video and an Instagram-only reel on one day clash on Instagram only", () => {
    const v = violations([b("launch", "2026-12-27T09:00", ["ig", "yt", "fb"]), b("reel", "2026-12-27T20:00", ["ig"])], ONE_PER_DAY, TZ);
    expect(v).toHaveLength(1);
    expect(v[0]!.account).toBe("ig");
    expect(v[0]!.ids).toEqual(["launch", "reel"]);
  });

  test("two a day allows two and flags three", () => {
    const two = [b("a", "2026-12-27T09:00"), b("c", "2026-12-27T18:00")];
    expect(detectConflicts(two, f({ perDay: 2 }), TZ).violations).toEqual([]);
    expect(detectConflicts([...two, b("d", "2026-12-27T21:00")], f({ perDay: 2 }), TZ).days).toBe(1);
  });

  test("every two days flags posts on back-to-back days; three a week flags a fourth", () => {
    expect(violations([b("a", "2026-12-27T09:00"), b("c", "2026-12-28T09:00")], f({ everyDays: 2 }), TZ).map((v) => v.kind)).toEqual(["gap"]);
    const week = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"].map((d, k) => b(`w${k}`, `${d}T09:00`));
    expect(violations(week, f({ perWeek: 3 }), TZ).map((v) => v.kind)).toEqual(["week"]);
  });

  test("a day is read in the creator's time zone: 11 PM and 1 AM the next morning in Kolkata are two days", () => {
    const pair = [b("late", "2026-12-27T23:00"), b("early", "2026-12-28T01:00")];
    expect(violations(pair, ONE_PER_DAY, TZ)).toEqual([]);
    // In UTC both fall on 27 December.
    expect(violations(pair, ONE_PER_DAY, "UTC").map((v) => v.kind)).toEqual(["frequency"]);
  });
});

describe("R1588 the plan is checked before it is shown or run", () => {
  const i = input();
  const good = () => planRedistribution(i);

  test("a lost post, a doubled post or a stranger is caught", () => {
    const p = good();
    expect(validatePlan(i, { ...p, moves: p.moves.slice(1) }).problems.join()).toContain("missing");
    expect(validatePlan(i, { ...p, moves: [...p.moves, p.moves[0]!] }).problems.join()).toContain("twice");
    expect(validatePlan(i, { ...p, moves: [...p.moves, { ...p.moves[0]!, id: "zz" }] }).problems.join()).toContain("not one of the posts");
  });

  test("a move into the past is caught", () => {
    const p = good();
    p.moves[0] = { ...p.moves[0]!, to: new Date(NOW.getTime() - 3_600_000), changed: true };
    expect(validatePlan(i, p).problems.join()).toContain("past");
  });

  test("a changed content order is caught", () => {
    const p = good();
    const [a, c] = [p.moves[0]!, p.moves[1]!];
    p.moves[0] = { ...a, to: c.to };
    p.moves[1] = { ...c, to: a.to };
    expect(validatePlan(i, p).problems.join()).toContain("order");
  });

  test("a day left over the rhythm is caught", () => {
    const p = good();
    p.moves[1] = { ...p.moves[1]!, to: new Date(p.moves[0]!.to.getTime() + 3_600_000) };
    expect(validatePlan(i, p).problems.join()).toContain("rhythm conflict");
  });

  test("a weekend date in a weekdays-only plan is caught", () => {
    const w = input({ freq: f({ perDay: 1, days: "weekdays" }) });
    const p = planRedistribution(w);
    p.moves[0] = { ...p.moves[0]!, to: ist("2027-01-02T22:00"), changed: true };
    expect(validatePlan(w, p).problems.join()).toContain("leaves out");
  });

  test("no free day: what does not fit is listed, never dropped", () => {
    const small = input({ items: thirty().slice(0, 5), horizonDays: 2 });
    const p = planRedistribution(small);
    expect(p.moves).toHaveLength(3);
    expect(p.noSlot).toEqual(["r03", "r04"]);
    expect(validatePlan(small, p).ok).toBe(true);
  });
});

describe("R1588 reading the words, typos and all", () => {
  test("spreading the dates is told apart from one time for everything", () => {
    for (const s of [
      "There are multiple reels scheduled on the same day. Spread them across the days, one reel per day at 10 PM.",
      "Check my calendar and spread all scheduled reels across one reel per day at 10 PM.",
      "Spread all my scheduled reels across one post per day.",
      "sprad my reels one reel a dya at 10pm",
      "fix the conflicts",
      "reschedule only the conflicting posts",
      "keep their times but spread them one per day",
    ])
      expect([s, wantsRedistribute(s)]).toEqual([s, true]);
    for (const s of ["move all scheduled posts to 8 AM", "Do I have two posts scheduled today?", "How many reels are going out tomorrow?", "Write a post about my best video tips", "At 10 PM."]) expect([s, wantsRedistribute(s)]).toEqual([s, false]);
  });

  test("common misspellings are read as the words they mean", () => {
    expect(normalizeAsk("sprad my reels one reel a dya at 10pm")).toBe("spread my reels one reel a day at 10pm");
    expect(normalizeAsk("3x a week")).toBe("3 times a week");
  });

  test("rhythms in plain words", () => {
    const cases: [string, Partial<Frequency>][] = [
      ["one reel per day", { perDay: 1 }],
      ["two per day", { perDay: 2 }],
      ["one reel every two days", { everyDays: 2 }],
      ["every other day", { everyDays: 2 }],
      ["three posts per week", { perWeek: 3 }],
      ["3x a week", { perWeek: 3 }],
      ["weekdays only", { days: "weekdays" }],
      ["no weekends", { days: "weekdays" }],
    ];
    for (const [s, want] of cases) expect([s, parseFrequency(s)]).toEqual([s, f(want)]);
    expect(parseFrequency("At 10 PM.")).toBeNull();
  });

  test("only-the-clashes and keep-the-times are read", () => {
    expect(onlyConflictsAsk("fix the conflicts")).toBe(true);
    expect(onlyConflictsAsk("move only the overlapping reels")).toBe(true);
    expect(onlyConflictsAsk("spread my reels one a day")).toBe(false);
    expect(keepTimeAsk("keep their times but spread them one per day")).toBe(true);
    expect(keepTimeAsk("spread them at 10 PM")).toBe(false);
  });

  test("calendar questions are questions, not changes", () => {
    for (const s of ["Do I have two posts scheduled today?", "Are there any overlapping scheduled posts?", "Is my calendar overcrowded?", "How many reels are going out tomorrow?", "Are there multiple posts scheduled on the same day?", "check my calendar"]) expect([s, scheduleQuestion(s) !== null]).toEqual([s, true]);
    expect(scheduleQuestion("How many reels are going out tomorrow?")!.format).toBe("video");
    for (const s of ["how many comments did my last post get", "Any new comments?", "When should I post on Instagram?", "spread my reels one a day"]) expect([s, scheduleQuestion(s)]).toEqual([s, null]);
  });

  test("rhythm labels", () => {
    expect(frequencyLabel(f({ perDay: 1 }), "reel")).toBe("one reel a day");
    expect(frequencyLabel(f({ perDay: 2 }))).toBe("two posts a day");
    expect(frequencyLabel(f({ everyDays: 2, days: "weekdays" }), "reel")).toBe("one reel every two days, weekdays only");
    expect(frequencyLabel(f({ perWeek: 3 }))).toBe("three posts a week");
    expect(frequencyLabel(null)).toBe("one post a day");
  });
});

describe("R1588 the read-only answer about the calendar", () => {
  const ig = { id: "ig", label: "Instagram @rishi" };
  const posts = [
    { id: "a", title: "Launch reel", at: ist("2026-12-26T20:00"), accounts: [ig, { id: "yt", label: "YouTube Rishi" }, { id: "fb", label: "Facebook Rishi" }] },
    { id: "b", title: "Behind the scenes", at: ist("2026-12-26T22:00"), accounts: [ig] },
  ];

  test("names the day, the account, the titles and the times, and says a multi-platform post is one post", () => {
    const r = answerSchedule(posts, { tz: TZ, label: "today", limit: null, video: true });
    expect(r.say).toContain("2 reels are scheduled today, going to 4 destinations.");
    expect(r.say).toContain("one reel on 3 accounts, not a clash");
    expect(r.say).toContain("1 day goes over one reel a day:");
    expect(r.say).toContain("Sat 26 Dec on Instagram @rishi: “Launch reel” at 8:00 PM and “Behind the scenes” at 10:00 PM.");
    expect(r.say).toContain("spread them out, one reel a day");
    expect(r.conflictIds.sort()).toEqual(["a", "b"]);
    expect(r.days).toBe(1);
  });

  test("under two a day the same calendar is fine", () => {
    const r = answerSchedule(posts, { tz: TZ, label: "today", limit: f({ perDay: 2 }), video: false });
    expect(r.say).toContain("No account goes over two posts a day");
    expect(r.conflictIds).toEqual([]);
  });

  test("an empty window is said plainly", () => {
    expect(answerSchedule([], { tz: TZ, label: "tomorrow", limit: null, video: true }).say).toBe("No reels are scheduled tomorrow.");
  });

  test("an exact clash is named as one", () => {
    const r = answerSchedule([{ id: "a", title: "One", at: ist("2026-12-27T09:00"), accounts: [ig] }, { id: "c", title: "Two", at: ist("2026-12-27T09:05"), accounts: [ig] }], { tz: TZ, label: "tomorrow", limit: null, video: false });
    expect(r.say).toContain("go out within 10 minutes of each other on Instagram @rishi");
  });
});
