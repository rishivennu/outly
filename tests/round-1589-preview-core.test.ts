/**
 * R1589 the scheduling screens' shared helpers (lib/schedule/preview-core, pure and client-safe):
 *  - rhythm presets round-trip to the query and body fields the server reads, and an odd limit reads as "custom";
 *  - moving a proposed post to another day keeps its wall-clock time, across a daylight-saving change;
 *  - the month grid lays out Monday first, and each day cell's spoken name says its state in words;
 *  - the booking body and the two 409 answers (one post, a batch) read the way the dialogs expect.
 */
import { describe, expect, test } from "bun:test";
import { ApiError } from "../lib/client/api";
import type { GridDay } from "../lib/schedule/calendar-core";
import { batchConflictOf, clockLabel, clockOf, conflictDayKeys, dayAria, FREQ_PRESETS, freqBody, freqParams, moveToDay, placementBody, presetId, rhythmLabel, roomConflictOf, shiftDays, slotMap, TIME_CHOICES, weeksOf, withClock } from "../lib/schedule/preview-core";

const day = (y: number, m: number, d: number, extra: Partial<GridDay> = {}): GridDay => ({ key: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, civil: { y, m, d }, existing: [], proposed: [], state: "available", left: 1, ...extra });

describe("rhythm", () => {
  test("presets are found back, null reads as one a day, anything else is custom", () => {
    expect(presetId(null)).toBe("d1");
    expect(presetId({ perDay: 2 })).toBe("d2");
    expect(presetId({ perDay: 1, everyDays: 3 })).toBe("e3");
    expect(presetId({ perDay: 1, days: "weekdays" })).toBe("wd");
    expect(presetId({ perDay: 4 })).toBe("custom");
    expect(new Set(FREQ_PRESETS.map((p) => p.id)).size).toBe(FREQ_PRESETS.length);
  });

  test("labels start with a capital and name the noun", () => {
    expect(rhythmLabel(null)).toBe("One post a day");
    expect(rhythmLabel({ perDay: 1, everyDays: 2 }, "video")).toBe("One video every two days");
    expect(rhythmLabel({ perDay: 1, perWeek: 3 }, "photo")).toBe("Three photos a week");
  });

  test("query and body fields: every-few-days drops the weekly count, weekday rules stay", () => {
    expect(freqParams(null)).toEqual({ perDay: "1" });
    expect(freqParams({ perDay: 1, perWeek: 5 })).toEqual({ perDay: "1", perWeek: "5" });
    expect(freqParams({ perDay: 1, everyDays: 3, perWeek: 2 })).toEqual({ everyDays: "3" });
    expect(freqBody({ perDay: 3, everyDays: 2, perWeek: 4, days: "weekends" })).toEqual({ perDay: 1, everyDays: 2, days: "weekends" });
    expect(freqBody({ perDay: 2, perWeek: 4 })).toEqual({ perDay: 2, perWeek: 4 });
  });
});

describe("time of day", () => {
  test("choices start with best times, then every half hour 5 AM to 11:30 PM", () => {
    expect(TIME_CHOICES[0]).toBe("");
    expect(TIME_CHOICES[1]).toBe("05:00");
    expect(TIME_CHOICES.at(-1)).toBe("23:30");
    expect(TIME_CHOICES.length).toBe(39);
  });

  test("12-hour labels", () => {
    expect(clockLabel("00:00")).toBe("12:00 AM");
    expect(clockLabel("12:30")).toBe("12:30 PM");
    expect(clockLabel("18:05")).toBe("6:05 PM");
    expect(clockLabel("")).toBe("Your best times");
  });

  test("moving to another day keeps the wall-clock time across daylight saving", () => {
    const tz = "America/New_York";
    const before = "2027-03-13T19:30:00.000Z"; // Sat 13 Mar, 2:30 PM EST
    const after = moveToDay(before, "2027-03-15", tz); // Mon 15 Mar is EDT
    expect(after).toBe("2027-03-15T18:30:00.000Z");
    expect(clockOf(after, tz)).toBe("14:30");
  });

  test("another time on the same day, and a whole batch a day later", () => {
    const tz = "Asia/Kolkata";
    expect(withClock("2027-01-05T03:30:00.000Z", "18:30", tz)).toBe("2027-01-05T13:00:00.000Z");
    expect(withClock("2027-01-05T03:30:00.000Z", "nope", tz)).toBe("2027-01-05T03:30:00.000Z");
    expect(shiftDays(["2027-01-05T03:30:00.000Z", "2027-01-31T15:00:00.000Z"], 1, tz)).toEqual(["2027-01-06T03:30:00.000Z", "2027-02-01T15:00:00.000Z"]);
  });
});

describe("the grid", () => {
  test("weeks are Monday first, padded before the first day and after the last", () => {
    // Wednesday 6 January 2027, ten days.
    const grid = Array.from({ length: 10 }, (_, i) => day(2027, 1, 6 + i));
    const weeks = weeksOf(grid);
    expect(weeks.length).toBe(2);
    expect(weeks[0]!.slice(0, 2)).toEqual([null, null]);
    expect(weeks[0]![2]!.key).toBe("2027-01-06");
    expect(weeks[1]![0]!.key).toBe("2027-01-11");
    expect(weeks[1]!.slice(5)).toEqual([null, null]);
    expect(weeksOf([])).toEqual([]);
  });

  test("a day's spoken name says its state in words, never colour alone", () => {
    expect(dayAria(day(2027, 1, 6, { state: "conflict", existing: ["p1"], proposed: ["1"] }))).toBe("Wednesday 6 January: conflict, 1 already booked, 1 new");
    expect(dayAria(day(2027, 1, 9, { state: "off" }))).toBe("Saturday 9 January: rest day");
  });
});

describe("booking and refusals", () => {
  test("the placement body leaves out empty confirmations and keeps a hold", () => {
    expect(placementBody({ policy: "find", freq: null })).toEqual({ policy: "find", frequency: { perDay: 1 } });
    expect(placementBody({ policy: "keep", freq: { perDay: 1 }, confirmedDays: ["2027-01-06"], holdId: "hold_12345678" })).toEqual({ policy: "keep", frequency: { perDay: 1 }, confirmedDays: ["2027-01-06"], holdId: "hold_12345678" });
  });

  test("conflict days and slot times as the dialog takes them", () => {
    expect(conflictDayKeys({ days: [{ day: "2027-01-06" }, { day: "2027-01-08" }] } as never)).toEqual(["2027-01-06", "2027-01-08"]);
    expect(conflictDayKeys(null)).toEqual([]);
    expect(slotMap({ slots: [{ id: "1", at: "a" }, { id: "2", at: "b" }] }).get("2")).toBe("b");
  });

  test("a one-post 409 and a batch 409 are told apart; other errors are neither", () => {
    const one = new ApiError(409, "Wednesday is full.", "calendar_conflict", { single: true, next: "2027-01-07T03:30:00.000Z", limit: { perDay: 1 } });
    const batch = new ApiError(409, "Your calendar changed.", "calendar_conflict", { plan: { slots: [] }, unconfirmed: ["2027-01-06"] });
    expect(roomConflictOf(one)).toEqual({ message: "Wednesday is full.", next: "2027-01-07T03:30:00.000Z", limit: { perDay: 1 } });
    expect(batchConflictOf(one)).toBeNull();
    expect(batchConflictOf(batch)).toEqual({ message: "Your calendar changed.", plan: { slots: [] } as never, unconfirmed: ["2027-01-06"] });
    expect(roomConflictOf(batch)).toBeNull();
    expect(roomConflictOf(new ApiError(400, "Bad", "calendar_conflict", { single: true }))).toBeNull();
    expect(batchConflictOf(new ApiError(409, "Taken", "DUPLICATE"))).toBeNull();
    expect(batchConflictOf(null)).toBeNull();
  });
});
