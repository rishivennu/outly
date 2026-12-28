/**
 * R1589 calendar-aware scheduling, the shared engine (pure: no database).
 *  - A post at 8 AM and a new one at 10 PM on the same date is a daily-frequency conflict under one a day.
 *  - One video to Instagram + YouTube + Facebook is ONE content item for the workspace count, while each account
 *    keeps its own count; two different accounts at the same minute is no exact clash on the workspace.
 *  - "Find available dates" skips booked days, keeps the order (Part 01 before Part 02), keeps the rhythm, never
 *    moves an existing post, and holds (reservations) use up their days.
 *  - The commit check refuses conflicts nobody confirmed; "keep" passes only the confirmed days.
 */
import { describe, expect, test } from "bun:test";
import { WORKSPACE_KEY, violations } from "../lib/agent/schedule-core";
import { atLocal, civilAt, civilKey, timeAt } from "../lib/agent/dates-core";
import {
  batchConflicts,
  batchSummary,
  calendarGrid,
  commitCheck,
  conflictLine,
  dayTimes,
  findAvailable,
  frequencyOf,
  hmOf,
  keysFor,
  nextFree,
  prefsOf,
  type CalEntry,
  type Proposal,
} from "../lib/schedule/calendar-core";

const tz = "Asia/Kolkata";
// Sat 26 Dec 2026, 09:00 IST
const now = atLocal({ y: 2026, m: 12, d: 26 }, { h: 9, min: 0 }, tz);
const at = (d: number, h: number, min = 0) => atLocal({ y: 2026, m: 12, d }, { h, min }, tz);
const day = (x: Date) => civilKey(civilAt(x, tz));
const ONE = { perDay: 1, everyDays: null, perWeek: null, days: null };

describe("conflicts", () => {
  test("8 AM existing + 10 PM new on the same date is a frequency conflict at one a day", () => {
    const existing: CalEntry[] = [{ id: "old", at: at(28, 8), accounts: ["ig1"], kind: "scheduled" }];
    const proposed: Proposal[] = [{ id: "new", at: at(28, 22), accounts: ["yt1"] }];
    const c = batchConflicts(existing, proposed, { freq: ONE, scope: "workspace", tz });
    expect(c.days.length).toBe(1);
    expect(c.days[0]!.day).toBe("2026-12-28");
    expect(c.days[0]!.kinds).toContain("frequency");
    expect(c.days[0]!.existing).toEqual(["old"]);
    expect(c.days[0]!.proposed).toEqual(["new"]);
    expect(c.withExisting).toBe(1);
    // Counted per account, the two accounts don't share a day.
    expect(batchConflicts(existing, proposed, { freq: ONE, scope: "account", tz }).days.length).toBe(0);
  });

  test("one item going to three accounts is one content item", () => {
    const existing: CalEntry[] = [{ id: "x", at: at(29, 10), accounts: ["ig1", "yt1", "fb1"], kind: "scheduled" }];
    expect(batchConflicts(existing, [{ id: "n", at: at(30, 10), accounts: ["ig1", "yt1", "fb1"] }], { freq: ONE, scope: "workspace", tz }).days.length).toBe(0);
    // Two per day: the cross-post counts once, so a second item fits.
    const two = { ...ONE, perDay: 2 };
    expect(batchConflicts(existing, [{ id: "n", at: at(29, 20), accounts: ["ig1"] }], { freq: two, scope: "workspace", tz }).days.length).toBe(0);
  });

  test("destination limit still holds inside a workspace limit: same account twice at one minute is an exact clash", () => {
    const two = { ...ONE, perDay: 3 };
    const existing: CalEntry[] = [{ id: "a", at: at(29, 10), accounts: ["ig1"], kind: "scheduled" }];
    const c = batchConflicts(existing, [{ id: "b", at: at(29, 10, 5), accounts: ["ig1"] }], { freq: two, scope: "workspace", tz });
    expect(c.days[0]?.kinds).toEqual(["exact"]);
    // Different accounts at the same minute: no clash on the workspace key.
    expect(batchConflicts(existing, [{ id: "b", at: at(29, 10, 5), accounts: ["yt1"] }], { freq: two, scope: "workspace", tz }).days.length).toBe(0);
  });

  test("the workspace key never makes an exact clash by itself", () => {
    const v = violations([{ id: "a", at: at(29, 10), accounts: [WORKSPACE_KEY, "ig1"] }, { id: "b", at: at(29, 10, 1), accounts: [WORKSPACE_KEY, "yt1"] }], { ...ONE, perDay: 5 }, tz);
    expect(v.length).toBe(0);
  });

  test("older overlaps among existing posts are not this batch's conflicts", () => {
    const existing: CalEntry[] = [
      { id: "a", at: at(29, 9), accounts: ["ig1"], kind: "scheduled" },
      { id: "b", at: at(29, 18), accounts: ["ig1"], kind: "scheduled" },
    ];
    expect(batchConflicts(existing, [{ id: "n", at: at(30, 9), accounts: ["ig1"] }], { freq: ONE, scope: "workspace", tz }).days.length).toBe(0);
  });

  test("published earlier today counts for today", () => {
    const existing: CalEntry[] = [{ id: "out", at: at(26, 7), accounts: ["ig1"], kind: "published" }];
    expect(batchConflicts(existing, [{ id: "n", at: at(26, 21), accounts: ["ig1"] }], { freq: ONE, scope: "workspace", tz }).days.length).toBe(1);
  });
});

describe("find available dates", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ id: `p${String(i + 1).padStart(2, "0")}`, accounts: ["ig1", "yt1"] }));

  test("skips booked days, keeps the order and one a day, never touches existing posts", () => {
    const existing: CalEntry[] = [
      { id: "e1", at: at(27, 8), accounts: ["ig1"], kind: "scheduled" },
      { id: "e2", at: at(29, 22), accounts: ["fb1"], kind: "scheduled" },
      { id: "h1", at: at(30, 12), accounts: ["yt1"], kind: "hold" },
    ];
    const r = findAvailable({ existing, items, freq: ONE, scope: "workspace", tz, now, times: [{ h: 19, min: 0 }] });
    expect(r.noSlot).toEqual([]);
    expect(r.slots.map((s) => s.id)).toEqual(items.map((i) => i.id));
    const days = r.slots.map((s) => day(s.at));
    expect(new Set(days).size).toBe(10);
    for (const booked of ["2026-12-27", "2026-12-29", "2026-12-30"]) expect(days).not.toContain(booked);
    // Today (26th, 09:00) still has 19:00 free.
    expect(days[0]).toBe("2026-12-26");
    for (let i = 1; i < r.slots.length; i++) expect(r.slots[i]!.at.getTime()).toBeGreaterThan(r.slots[i - 1]!.at.getTime());
    for (const s of r.slots) expect(timeAt(s.at, tz)).toEqual({ h: 19, min: 0 });
    // The result passes its own conflict check.
    const c = batchConflicts(existing, r.slots.map((s) => ({ ...s, accounts: ["ig1", "yt1"] })), { freq: ONE, scope: "workspace", tz });
    expect(c.days.length).toBe(0);
  });

  test("two a day: morning then evening, in order", () => {
    const r = findAvailable({ existing: [], items: items.slice(0, 4), freq: { ...ONE, perDay: 2 }, scope: "workspace", tz, now, start: { y: 2026, m: 12, d: 28 }, times: [{ h: 19, min: 0 }, { h: 10, min: 0 }] });
    expect(r.slots.map((s) => `${day(s.at)} ${timeAt(s.at, tz).h}`)).toEqual(["2026-12-28 10", "2026-12-28 19", "2026-12-29 10", "2026-12-29 19"]);
  });

  test("every other day and weekdays only", () => {
    const r = findAvailable({ existing: [], items: items.slice(0, 3), freq: { perDay: 1, everyDays: 2, perWeek: null, days: null }, scope: "workspace", tz, now, start: { y: 2026, m: 12, d: 28 }, times: [{ h: 9, min: 0 }] });
    expect(r.slots.map((s) => day(s.at))).toEqual(["2026-12-28", "2026-12-30", "2027-01-01"]);
    const w = findAvailable({ existing: [], items: items.slice(0, 3), freq: { ...ONE, days: "weekdays" }, scope: "workspace", tz, now, start: { y: 2027, m: 1, d: 1 }, times: [{ h: 9, min: 0 }] });
    // Fri 1 Jan, then Mon 4, Tue 5 (the weekend is skipped).
    expect(w.slots.map((s) => day(s.at))).toEqual(["2027-01-01", "2027-01-04", "2027-01-05"]);
  });

  test("today is skipped once its time has passed", () => {
    const late = at(26, 21);
    const r = findAvailable({ existing: [], items: items.slice(0, 1), freq: ONE, scope: "workspace", tz, now: late, times: [{ h: 19, min: 0 }] });
    expect(day(r.slots[0]!.at)).toBe("2026-12-27");
  });

  test("next free day for one post keeps its time", () => {
    const existing: CalEntry[] = [{ id: "e", at: at(28, 8), accounts: ["ig1"], kind: "scheduled" }];
    const n = nextFree(existing, { id: "me", accounts: ["ig1"], at: at(28, 22) }, { freq: ONE, scope: "workspace", tz, now });
    expect(n && day(n)).toBe("2026-12-29");
    expect(n && timeAt(n, tz)).toEqual({ h: 22, min: 0 });
  });
});

describe("preview and commit", () => {
  test("grid marks existing, proposed, conflict and available days", () => {
    const existing: CalEntry[] = [{ id: "e", at: at(27, 8), accounts: ["ig1"], kind: "scheduled" }];
    const proposed: Proposal[] = [
      { id: "a", at: at(27, 20), accounts: ["ig1"] },
      { id: "b", at: at(28, 20), accounts: ["ig1"] },
    ];
    const c = batchConflicts(existing, proposed, { freq: ONE, scope: "workspace", tz });
    const g = calendarGrid({ existing, proposed, conflicts: c, freq: ONE, scope: "workspace", tz, from: { y: 2026, m: 12, d: 26 }, days: 4, accounts: ["ig1"] });
    expect(g.map((d) => d.state)).toEqual(["available", "conflict", "proposed", "available"]);
    const s = batchSummary(proposed, c, { freq: ONE, time: { h: 20, min: 0 }, tz });
    expect(s).toMatchObject({ posts: 2, conflicts: 1, conflictDays: 1, existingConflictDays: 1, first: "Sun 27 Dec", last: "Mon 28 Dec" });
    expect(conflictLine(c, 2, ONE)).toContain("1 of your 2 new posts lands on days that are already booked");
  });

  test("commit check: find refuses any conflict, keep passes only confirmed days", () => {
    const existing: CalEntry[] = [{ id: "e", at: at(27, 8), accounts: ["ig1"], kind: "scheduled" }];
    const proposed: Proposal[] = [{ id: "a", at: at(27, 20), accounts: ["ig1"] }];
    const o = { freq: ONE, scope: "workspace" as const, tz };
    expect(commitCheck(existing, proposed, { ...o, policy: "find" }).ok).toBe(false);
    expect(commitCheck(existing, proposed, { ...o, policy: "keep" }).ok).toBe(false);
    expect(commitCheck(existing, proposed, { ...o, policy: "keep", confirmed: ["2026-12-27"] }).ok).toBe(true);
    // A day that became a conflict after the preview (another tab booked the 28th) is not confirmed.
    const raced = [...existing, { id: "late", at: at(28, 9), accounts: ["ig1"], kind: "scheduled" as const }];
    const r = commitCheck(raced, [...proposed, { id: "b", at: at(28, 20), accounts: ["ig1"] }], { ...o, policy: "keep", confirmed: ["2026-12-27"] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.unconfirmed).toEqual(["2026-12-28"]);
  });
});

describe("parsing", () => {
  test("prefs and rhythms are clamped and cleaned", () => {
    expect(frequencyOf({ perDay: 40 })).toEqual({ perDay: 10, everyDays: null, perWeek: null, days: null });
    expect(frequencyOf({ everyDays: 3, perDay: 2 })).toEqual({ perDay: 1, everyDays: 3, perWeek: null, days: null });
    expect(frequencyOf({})).toBeNull();
    expect(frequencyOf({ days: "weekends" })).toEqual({ perDay: 1, everyDays: null, perWeek: null, days: "weekends" });
    expect(hmOf("18:30")).toEqual({ h: 18, min: 30 });
    expect(hmOf("25:00")).toBeNull();
    // R1601: counted per account unless saved as workspace-wide since (prefs v2), and the time rules empty.
    expect(prefsOf({ limit: { perDay: 1 }, scope: "nope", time: "07:05" })).toEqual({ limit: { perDay: 1, everyDays: null, perWeek: null, days: null }, scope: "account", time: { h: 7, min: 5 }, intervalMin: null, range: null, platformTimes: {} });
    expect(keysFor(["a", "a", "b"], "workspace")).toEqual([WORKSPACE_KEY, "a", "b"]);
    expect(keysFor(["a", WORKSPACE_KEY], "account")).toEqual(["a"]);
  });

  test("day times hand out the preferred times in clock order", () => {
    expect(dayTimes([{ h: 19, min: 0 }, { h: 12, min: 0 }], 2).slice(0, 2)).toEqual([{ h: 12, min: 0 }, { h: 19, min: 0 }]);
    // One chosen time and two a day: a second slot four hours away.
    expect(dayTimes([{ h: 10, min: 0 }], 2).slice(0, 2)).toEqual([{ h: 10, min: 0 }, { h: 14, min: 0 }]);
  });
});
