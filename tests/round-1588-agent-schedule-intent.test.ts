/**
 * R1588 scheduling assistant, reading the creator and keeping the thread (pure: no database, no model).
 *  - "Spread them one reel per day at 10 PM" is a spread over days, never "set every post to 10 PM".
 *  - Calendar questions are read-only checks; misspelt and chatty asks are understood.
 *  - Follow-ups ("At 10 PM", "Make it 8 AM instead", "two per day", "weekdays only") adjust the plan in play:
 *    the task never starts over, never asks for post IDs, and a day rule never drops the count.
 *  - What the agent says and the card shows: found, conflicts, moves, rhythm, time zone, blocked, verified.
 */
import { describe, expect, test } from "bun:test";
import { parseTurn, type Entities, type Turn } from "../lib/agent/intent-core";
import { mergeFrequency, type Frequency } from "../lib/agent/schedule-core";
import { decide, planChange, readEntities, spreadLabel, spreadText, verifyText, type TaskCtx, type TaskStatus } from "../lib/agent/task-core";
import type { ScheduleSummary, ScheduleVerify } from "../lib/agent/views";
import { ANY_DAY_CHOICE, FREQ_CHOICES, planRows, timeSay, verifyRows } from "../components/agent/task-card-core";

// Saturday 26 December 2026, 5:30 PM in Kolkata.
const o = { tz: "Asia/Kolkata", now: new Date("2026-12-26T12:00:00Z") };
const read = (s: string): Turn => parseTurn(s, o);
const f = (x: Partial<Frequency>): Frequency => ({ perDay: null, everyDays: null, perWeek: null, days: null, ...x });
const request = (s: string) => {
  const t = read(s);
  if (t.kind !== "request") throw new Error(`"${s}" was read as ${t.kind}`);
  return t;
};
const E = (more: Partial<Entities>): Entities => ({ ...readEntities({}), ...more });
const ctx = (more: Partial<TaskCtx> = {}): TaskCtx => ({ open: null, lastOp: null, lastList: null, ...more });
const openTask = (entities: Entities, status: TaskStatus = "awaiting_approval"): TaskCtx => ctx({ open: { id: "task-1", status, entities, operationId: "op-1" } });
/** One turn of the conversation: the decision and the entities it leaves behind. */
const turn = (c: TaskCtx, s: string) => decide(read(s), c, s);
const plan = (more: Partial<Entities> = {}) => E({ action: "redistribute", statuses: ["scheduled"], allDates: true, format: "video", frequency: f({ perDay: 1 }), ...more });

describe("R1588 the acceptance sentence and its cousins", () => {
  test("Check my calendar and spread all scheduled reels across one reel per day at 10 PM.", () => {
    const t = request("Check my calendar and spread all scheduled reels across one reel per day at 10 PM.");
    expect(t.action).toBe("redistribute");
    expect(t.entities).toMatchObject({ statuses: ["scheduled"], allDates: true, format: "video", frequency: f({ perDay: 1 }), toTime: { h: 22, min: 0 } });
    const d = decide(t, ctx(), "Check my calendar and spread all scheduled reels across one reel per day at 10 PM.");
    expect(d.do).toBe("start");
    if (d.do === "start") expect(d.entities.fromOperationId).toBeNull();
  });

  test("the brief's example is a spread of dates, not one time for every post", () => {
    const t = request("There are multiple reels scheduled on the same day. Spread them across the days, one reel per day at 10 PM.");
    expect(t.action).toBe("redistribute");
    expect(t.entities.frequency).toEqual(f({ perDay: 1 }));
    expect(t.entities.toTime).toMatchObject({ h: 22, min: 0 });
  });

  test("misspelt, chatty and verb-less asks are still spreads", () => {
    for (const s of ["sprad my reels one reel a dya at 10pm", "pls spred all reels 1/day 10pm", "can u spread my reels out one a day @ 10 pm", "too many reels on same day, put each on its own day", "reels r all on one day, one per day plz"]) {
      const t = read(s);
      expect([s, t.kind === "request" ? t.action : t.kind]).toEqual([s, "redistribute"]);
    }
  });

  test("one time for everything stays a time change", () => {
    expect(request("move all scheduled posts to 8 AM").action).toBe("reschedule");
  });

  test("only the clashing posts, a platform, a start day and a weekly rhythm", () => {
    expect(request("fix the conflicts on instagram").entities).toMatchObject({ onlyConflicts: true, platforms: ["instagram"] });
    expect(request("spread my instagram reels starting monday, 3 per week").entities).toMatchObject({ frequency: f({ perWeek: 3 }), toDay: { y: 2026, m: 12, d: 28 } });
    expect(request("keep their times but spread them one per day").entities.keepTime).toBe(true);
  });
});

describe("R1588 calendar questions read the calendar and need no approval", () => {
  test("questions become a read-only check, with the window they name", () => {
    for (const s of ["Do I have two posts scheduled today?", "Are there any overlapping scheduled posts?", "Is my calendar overcrowded?", "How many reels are going out tomorrow?", "Are there multiple posts scheduled on the same day?", "check my calendar", "do i have 2 posts tmrw?", "whats going out today", "is anything overlapping"]) {
      const t = read(s);
      expect([s, t.kind === "request" ? t.action : t.kind]).toEqual([s, "check_schedule"]);
    }
    expect(request("How many reels are going out tomorrow?").entities).toMatchObject({ format: "video", range: { label: "Tomorrow (Sun 27 Dec 2026)" } });
    expect(request("Do I have two posts scheduled today?").entities.limit ?? null).toBeNull();
  });

  test("a check is started straight away, it is not a write", () => {
    const s = "Is my calendar overcrowded?";
    expect(decide(read(s), ctx(), s).do).toBe("start");
  });
});

describe("R1588 the conversation from the brief keeps one plan", () => {
  test("spread, then 'At 10 PM', then 'Make it 8 AM instead': the same task, updated twice", () => {
    const s1 = "Spread all my scheduled reels across one post per day.";
    const d1 = decide(read(s1), ctx(), s1);
    expect(d1.do).toBe("start");
    if (d1.do !== "start") return;
    expect(d1.entities).toMatchObject({ action: "redistribute", frequency: f({ perDay: 1 }), format: "video" });
    expect(d1.entities.toTime).toBeNull();

    const d2 = turn(openTask(d1.entities), "At 10 PM.");
    expect(d2.do).toBe("update");
    if (d2.do !== "update") return;
    expect(d2.entities).toMatchObject({ action: "redistribute", frequency: f({ perDay: 1 }), toTime: { h: 22, min: 0 }, keepTime: false });
    expect(planChange(d1.entities, d2.entities)).toBe("Updated the plan: 10:00 PM.");

    const d3 = turn(openTask(d2.entities), "Make it 8 AM instead");
    expect(d3.do).toBe("update");
    if (d3.do !== "update") return;
    expect(d3.entities).toMatchObject({ action: "redistribute", frequency: f({ perDay: 1 }), toTime: { h: 8, min: 0 }, format: "video" });
    expect(planChange(d2.entities, d3.entities)).toBe("Updated the plan: 8:00 AM instead of 10:00 PM.");
  });

  test("a follow-up while the agent still asks something is folded in too", () => {
    const d = turn(openTask(plan(), "awaiting_clarification"), "At 10 PM.");
    expect(d.do).toBe("update");
  });

  test("a new rhythm adjusts the plan; a day rule keeps the count and counts keep the day rule", () => {
    const d1 = turn(openTask(plan({ toTime: { h: 22, min: 0 } })), "two per day instead");
    expect(d1.do).toBe("update");
    if (d1.do !== "update") return;
    expect(d1.entities.frequency).toEqual(f({ perDay: 2 }));
    expect(d1.entities.toTime).toMatchObject({ h: 22, min: 0 });

    const d2 = turn(openTask(d1.entities), "weekdays only");
    expect(d2.do).toBe("update");
    if (d2.do !== "update") return;
    expect(d2.entities.frequency).toEqual(f({ perDay: 2, days: "weekdays" }));

    const d3 = turn(openTask(d2.entities), "Every other day instead");
    expect(d3.do).toBe("update");
    if (d3.do !== "update") return;
    expect(d3.entities.frequency).toEqual(f({ everyDays: 2, days: "weekdays" }));

    const d4 = turn(openTask(d3.entities), "include weekends");
    expect(d4.do).toBe("update");
    if (d4.do !== "update") return;
    expect(d4.entities.frequency).toEqual(f({ everyDays: 2 }));
    expect(planChange(d3.entities, d4.entities)).toContain("one reel every two days");
  });

  test("'spread them every other day' while a spread is open adjusts it", () => {
    const d = turn(openTask(plan({ toTime: { h: 22, min: 0 } })), "spread them every other day");
    expect(d.do).toBe("update");
    if (d.do === "update") expect(d.entities).toMatchObject({ frequency: f({ everyDays: 2 }), toTime: { h: 22, min: 0 }, allDates: true });
  });

  test("yes, and the card's words typed, approve the whole plan in one go", () => {
    for (const s of ["yes", "Apply schedule", "apply the plan", "ok apply it"]) expect([s, turn(openTask(plan()), s).do]).toEqual([s, "approve"]);
  });

  test("after a spread ran, a new rhythm plans the same posts again", () => {
    const was = plan({ toTime: { h: 22, min: 0 }, frequency: f({ perDay: 1, days: "weekdays" }) });
    const d = turn(ctx({ lastOp: { id: "op-9", entities: was, status: "completed", undoable: true, hasFailed: false, unfinished: false } }), "two per day instead");
    expect(d.do).toBe("start");
    if (d.do === "start") expect(d.entities).toMatchObject({ action: "redistribute", fromOperationId: "op-9", frequency: f({ perDay: 2, days: "weekdays" }) });
  });

  test("after a calendar check, 'spread them out' plans the posts it showed", () => {
    const shown = E({ action: "check_schedule", statuses: ["scheduled"], platforms: ["instagram"], format: "video", allDates: true });
    const s = "spread them out, one reel a day";
    const d = decide(read(s), ctx({ lastList: shown }), s);
    expect(d.do).toBe("start");
    if (d.do === "start") expect(d.entities).toMatchObject({ action: "redistribute", platforms: ["instagram"], format: "video", frequency: f({ perDay: 1 }) });
  });

  test("no question ever asks for a post ID", () => {
    const d = turn(openTask(plan()), "At 10 PM.");
    expect(JSON.stringify(d)).not.toMatch(/post id|postId|ID of/i);
  });
});

describe("R1588 merging a rhythm", () => {
  test("day rule alone, counts alone, any day again", () => {
    expect(mergeFrequency(f({ perDay: 2 }), f({ days: "weekends" }))).toEqual(f({ perDay: 2, days: "weekends" }));
    expect(mergeFrequency(f({ perDay: 1, days: "weekdays" }), f({ perWeek: 3 }))).toEqual(f({ perWeek: 3, days: "weekdays" }));
    expect(mergeFrequency(f({ perDay: 1, days: "weekdays" }), f({}), "include weekends")).toEqual(f({ perDay: 1 }));
    expect(mergeFrequency(null, f({ days: "weekdays" }))).toEqual(f({ perDay: 1, days: "weekdays" }));
  });
});

const summary = (more: Partial<ScheduleSummary> = {}): ScheduleSummary => ({
  total: 30,
  destinations: 30,
  conflictDays: 10,
  conflictPosts: 30,
  moving: 30,
  already: 0,
  blocked: 0,
  noSlot: 0,
  range: "Sat 26 Dec 2026 to Sun 24 Jan 2027",
  first: "2026-12-26",
  last: "2027-01-24",
  frequency: "one reel a day",
  time: "10:00 PM",
  timeSource: "asked",
  tz: "Asia/Kolkata",
  start: "today",
  order: "original",
  fixed: 0,
  accounts: ["@studio"],
  ...more,
});
const verified = (more: Partial<ScheduleVerify> = {}): ScheduleVerify => ({ rescheduled: 30, already: 0, blocked: 0, failed: 0, remainingConflicts: 0, lost: 0, duplicated: 0, queued: 30, checkedAt: "2026-12-26T12:01:00.000Z", ...more });

describe("R1588 what the agent says about a plan", () => {
  test("the preview line: found, conflicts, the move, time and zone, order, and that nothing moves before approval", () => {
    const s = spreadText(summary());
    expect(s).toContain("I found 30 upcoming reels on @studio.");
    expect(s).toContain("10 days go over one reel a day right now.");
    expect(s).toContain("I'll move all 30 to one reel a day at 10:00 PM (Asia/Kolkata), starting today (Sat 26 Dec 2026 to Sun 24 Jan 2027), in their original order.");
    expect(s).toContain("nothing is published, copied or deleted");
    expect(s).toContain("Nothing moves until you approve.");
    expect(s).not.toMatch(/\bID\b/);
  });

  test("a reel going to three platforms is counted once", () => {
    expect(spreadText(summary({ total: 10, destinations: 30, moving: 10 }))).toContain("I found 10 upcoming reels on @studio (30 destinations: a reel that goes to several accounts counts once).");
  });

  test("under Autopilot the line says what was done", () => {
    const s = spreadText(summary(), { auto: true });
    expect(s).toContain("I moved all 30");
    expect(s).not.toContain("until you approve");
  });

  test("blocked posts are never 'nothing needs to move'", () => {
    const s = spreadText(summary({ moving: 0, blocked: 2, total: 2, destinations: 2, conflictDays: 1 }));
    expect(s).toContain("2 reels can't be moved yet");
    expect(s).not.toContain("nothing needs to move");
  });

  test("an empty calendar and a calendar that already fits", () => {
    expect(spreadText(summary({ total: 0 }))).toBe("I looked at your calendar and found no upcoming scheduled reels to spread out.");
    expect(spreadText(summary({ moving: 0, already: 30, conflictDays: 0 }))).toContain("Every reel already fits one reel a day, so nothing needs to move.");
  });

  test("keeping each post's time is said", () => {
    expect(spreadText(summary({ time: null, timeSource: "kept" }))).toContain("each keeping its time of day");
  });

  test("the task title says spread, the rhythm and the time", () => {
    expect(spreadLabel(plan({ toTime: { h: 22, min: 0 } }))).toBe("Spread out: one reel a day at 10:00 PM");
    expect(spreadLabel(plan({ onlyConflicts: true }))).toContain("Move only the posts that break one reel a day");
  });
});

describe("R1588 what the agent says after checking the calendar", () => {
  test("separate counts, and the rhythm confirmed", () => {
    expect(verifyText(verified({ rescheduled: 28, blocked: 2 }), "one reel a day")).toBe("I checked the calendar: 28 posts moved and confirmed on the calendar, 2 blocked by permissions. No day goes over one reel a day on these accounts.");
  });

  test("a day still over the rhythm, a failure and a lost post are each said", () => {
    const s = verifyText(verified({ rescheduled: 27, failed: 1, remainingConflicts: 1, lost: 1 }), "one reel a day");
    expect(s).toContain("1 failed to update");
    expect(s).toContain("1 day still goes over one reel a day");
    expect(s).toContain("1 post from this change is no longer on the calendar.");
  });
});

describe("R1588 the card", () => {
  test("the compact plan rows", () => {
    const rows = planRows(summary({ destinations: 45, blocked: 1, timeSource: "saved" }));
    const by = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(rows.map((r) => r.key)).toEqual(["found", "conflicts", "moving", "range", "frequency", "time", "accounts", "blocked"]);
    expect(by.found).toBe("30 (45 destinations)");
    expect(by.frequency).toBe("One reel a day");
    expect(by.time).toBe("10:00 PM (Asia/Kolkata), your saved time");
    expect(by.blocked).toBe("1");
  });

  test("the verify rows keep blocked, failed and still-over apart", () => {
    const rows = verifyRows(verified({ rescheduled: 28, blocked: 1, failed: 1, remainingConflicts: 1 }));
    expect(rows.map((r) => [r.key, r.value, r.tone])).toEqual([
      ["rescheduled", 28, "ok"],
      ["blocked", 1, "warn"],
      ["failed", 1, "bad"],
      ["conflicts", 1, "warn"],
    ]);
    expect(verifyRows(verified()).map((r) => r.key)).toEqual(["rescheduled", "conflicts"]);
  });

  test("Change time says a time the chat reads as an update", () => {
    expect(timeSay("20:00")).toBe("At 8:00 PM instead");
    expect(timeSay("00:30")).toBe("At 12:30 AM instead");
    expect(timeSay("")).toBeNull();
    const d = turn(openTask(plan({ toTime: { h: 22, min: 0 } })), timeSay("08:15")!);
    expect(d.do).toBe("update");
    if (d.do === "update") expect(d.entities.toTime).toMatchObject({ h: 8, min: 15 });
  });

  test("every Change frequency choice adjusts the plan in play", () => {
    for (const c of [...FREQ_CHOICES, ANY_DAY_CHOICE]) {
      const d = turn(openTask(plan({ frequency: f({ perDay: 2, days: "weekdays" }) })), c.say);
      expect([c.say, d.do]).toEqual([c.say, "update"]);
    }
    const weekends = turn(openTask(plan({ frequency: f({ perDay: 2 }) })), FREQ_CHOICES.find((c) => c.label === "Weekends only")!.say);
    if (weekends.do === "update") expect(weekends.entities.frequency).toEqual(f({ perDay: 2, days: "weekends" }));
  });
});
