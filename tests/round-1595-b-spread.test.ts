import { describe, expect, test } from "bun:test";
import { planRedistribution, validatePlan, type PlanInput } from "../lib/agent/schedule-core";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TODAY = Date.UTC(2027, 2, 10);
const EIGHT = { h: 8, min: 0 };
const reels = (n: number, accounts = ["ig"]) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, at: new Date(TODAY + 2 * DAY + 9 * HOUR + i * HOUR), accounts }));
const input = (now: number, more: Partial<PlanInput> = {}): PlanInput => ({ items: reels(4), fixed: [], freq: { perDay: 1, everyDays: null, perWeek: null, days: null }, time: EIGHT, tz: "UTC", now: new Date(now), ...more });
const iso = (d: number, h = 8) => new Date(TODAY + d * DAY + h * HOUR).toISOString();
const tos = (i: PlanInput) => {
  const plan = planRedistribution(i);
  expect(validatePlan(i, plan).ok).toBe(true);
  return plan.moves.map((m) => m.to.toISOString()).sort();
};

describe("R1595 spread at an asked time, whatever the clock says", () => {
  test("before 08:00 the first reel goes today at 08:00", () => {
    expect(tos(input(TODAY + 7 * HOUR))).toEqual([iso(0), iso(1), iso(2), iso(3)]);
  });

  test("after 08:00 today's slot is gone: tomorrow at 08:00, never 12:00 today", () => {
    expect(tos(input(TODAY + 8.5 * HOUR))).toEqual([iso(1), iso(2), iso(3), iso(4)]);
  });

  test("a slot taken by the creator's own two-a-day still uses the same-day alternative", () => {
    const two = { perDay: 2, everyDays: null, perWeek: null, days: null };
    expect(tos(input(TODAY + 7 * HOUR, { items: reels(2), freq: two }))).toEqual([iso(0), iso(0, 12)]);
    expect(tos(input(TODAY + 8.5 * HOUR, { items: reels(2), freq: two }))).toEqual([iso(1), iso(1, 12)]);
  });

  test("with no asked time each reel keeps its own time of day; an hour already gone moves to a later one", () => {
    const kept = tos(input(TODAY + 10 * HOUR, { time: null }));
    expect(kept[0]).toBe(iso(0, 13));
  });
});
