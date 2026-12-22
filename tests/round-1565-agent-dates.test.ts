/**
 * R1565 (12-22): the agent's date resolver (lib/agent/dates-core.ts). Pure. Every range is worked out on the
 * creator's wall clock and returned as UTC bounds with the label shown before a bulk operation. Covers the calendar
 * week by week start, midnight edges, both DST changes (a 23 hour and a 25 hour day), month and year ends, weekdays,
 * explicit dates, "between X and Y", and times of day.
 */
import { describe, expect, test } from "bun:test";
import * as d from "../lib/agent/dates-core";

const iso = (x: Date) => x.toISOString();
const at = (s: string) => new Date(s);
const IST = "Asia/Kolkata";
const NY = "America/New_York";
/** Tuesday 22 Dec 2026, 10:00 in India. */
const NOW = at("2026-12-22T04:30:00.000Z");
const o = (tz = IST, now = NOW, weekStart: d.WeekStart = 1) => ({ tz, now, weekStart });
const r = (text: string, opts = o()) => {
  const x = d.resolveRange(text, opts);
  return x ? { from: iso(x.from), to: iso(x.to), label: x.label, kind: x.kind, days: x.days } : null;
};

describe("R1565 calendar weeks", () => {
  test("this week is Monday to Sunday on the creator's clock, as UTC bounds", () => {
    expect(r("all scheduled posts of this week")).toEqual({ from: "2026-12-20T18:30:00.000Z", to: "2026-12-27T18:30:00.000Z", label: "This week (Mon 21 Dec to Sun 27 Dec 2026)", kind: "week", days: 7 });
  });
  test("the week start is a setting: Sunday and Saturday weeks", () => {
    expect(r("this week", o(IST, NOW, 0))?.label).toBe("This week (Sun 20 Dec to Sat 26 Dec 2026)");
    expect(r("this week", o(IST, NOW, 6))?.label).toBe("This week (Sat 19 Dec to Fri 25 Dec 2026)");
  });
  test("next week and last week, and a week that crosses the year", () => {
    expect(r("next week")?.label).toBe("Next week (Mon 28 Dec 2026 to Sun 3 Jan 2027)");
    expect(r("posts from last week")?.label).toBe("Last week (Mon 14 Dec to Sun 20 Dec 2026)");
  });
  test("on a Sunday the week that is ending is still this week; a minute later it is the next one", () => {
    const sunLate = at("2026-12-27T18:29:00.000Z"); // Sun 23:59 IST
    expect(r("this week", o(IST, sunLate))?.label).toBe("This week (Mon 21 Dec to Sun 27 Dec 2026)");
    const monEarly = at("2026-12-27T18:30:00.000Z"); // Mon 00:00 IST
    expect(r("this week", o(IST, monEarly))?.label).toBe("This week (Mon 28 Dec 2026 to Sun 3 Jan 2027)");
  });
  test("the same instant is a different day in another zone", () => {
    // 04:30 UTC on the 22nd is still Monday 21 Dec, 23:30 in New York.
    expect(r("today", o(NY))?.label).toBe("Today (Mon 21 Dec 2026)");
    expect(r("today", o(IST))?.label).toBe("Today (Tue 22 Dec 2026)");
    expect(r("tomorrow", o(NY))).toMatchObject({ from: "2026-12-22T05:00:00.000Z", to: "2026-12-23T05:00:00.000Z" });
  });
  test("rest of this week starts now, not at Monday", () => {
    expect(r("the rest of this week")).toMatchObject({ from: iso(NOW), to: "2026-12-27T18:30:00.000Z", label: "The rest of this week (Tue 22 Dec to Sun 27 Dec 2026)", kind: "rest" });
  });
});

describe("R1565 daylight saving", () => {
  test("the spring-forward day is 23 hours long and still one day", () => {
    const now = at("2026-03-07T15:00:00.000Z"); // Sat 7 Mar, New York
    const x = d.resolveRange("tomorrow", o(NY, now))!;
    expect(iso(x.from)).toBe("2026-03-08T05:00:00.000Z");
    expect(iso(x.to)).toBe("2026-03-09T04:00:00.000Z");
    expect((x.to.getTime() - x.from.getTime()) / 3_600_000).toBe(23);
    expect(x.label).toBe("Tomorrow (Sun 8 Mar 2026)");
  });
  test("the fall-back day is 25 hours long", () => {
    const now = at("2026-10-31T15:00:00.000Z"); // Sat 31 Oct, New York
    const x = d.resolveRange("tomorrow", o(NY, now))!;
    expect((x.to.getTime() - x.from.getTime()) / 3_600_000).toBe(25);
  });
  test("a week with a DST change has seven days and the right bounds", () => {
    const now = at("2026-03-10T15:00:00.000Z");
    expect(r("this week", o(NY, now))).toMatchObject({ from: "2026-03-09T04:00:00.000Z", to: "2026-03-16T04:00:00.000Z", days: 7 });
    const before = at("2026-03-05T15:00:00.000Z");
    const w = d.resolveRange("this week", o(NY, before))!;
    expect((w.to.getTime() - w.from.getTime()) / 3_600_000).toBe(7 * 24 - 1);
  });
  test("a time skipped by the clocks moves forward by the gap; 8 PM stays 8 PM across the change", () => {
    const day = { y: 2026, m: 3, d: 8 };
    expect(iso(d.atLocal(day, { h: 2, min: 30 }, NY))).toBe("2026-03-08T07:30:00.000Z"); // 03:30 EDT
    expect(iso(d.atLocal(day, { h: 20, min: 0 }, NY))).toBe("2026-03-09T00:00:00.000Z");
    expect(iso(d.atLocal({ y: 2026, m: 3, d: 7 }, { h: 20, min: 0 }, NY))).toBe("2026-03-08T01:00:00.000Z");
  });
});

describe("R1565 days, weekends, months", () => {
  test("today, tomorrow, yesterday, the day after tomorrow", () => {
    expect(r("today")).toMatchObject({ from: "2026-12-21T18:30:00.000Z", to: "2026-12-22T18:30:00.000Z", kind: "day" });
    expect(r("tomorrow's Instagram posts")?.label).toBe("Tomorrow (Wed 23 Dec 2026)");
    expect(r("yesterday")?.label).toBe("Yesterday (Mon 21 Dec 2026)");
    expect(r("the day after tomorrow")?.label).toBe("The day after tomorrow (Thu 24 Dec 2026)");
  });
  test("a weekday is the next one, today included; next and last move a week", () => {
    expect(r("all Friday posts")?.label).toBe("Friday (Fri 25 Dec 2026)");
    expect(r("Tuesday")?.label).toBe("Tuesday (Tue 22 Dec 2026)");
    expect(r("next Tuesday")?.label).toBe("Next Tuesday (Tue 29 Dec 2026)");
    expect(r("next Monday")?.label).toBe("Next Monday (Mon 28 Dec 2026)");
    expect(r("last Friday")?.label).toBe("Last Friday (Fri 18 Dec 2026)");
  });
  test("this weekend is the Saturday and Sunday coming up, or the one that is on", () => {
    expect(r("this weekend")).toMatchObject({ label: "This weekend (Sat 26 Dec to Sun 27 Dec 2026)", days: 2 });
    const sunday = at("2026-12-27T06:00:00.000Z");
    expect(r("this weekend", o(IST, sunday))?.label).toBe("This weekend (Sat 26 Dec to Sun 27 Dec 2026)");
    expect(r("next weekend")?.label).toBe("Next weekend (Sat 2 Jan to Sun 3 Jan 2027)");
  });
  test("months, with December rolling into the next year", () => {
    expect(r("this month")).toMatchObject({ label: "This month (Tue 1 Dec to Thu 31 Dec 2026)", days: 31 });
    expect(r("next month")?.label).toBe("Next month (Fri 1 Jan to Sun 31 Jan 2027)");
    expect(r("rest of this month")).toMatchObject({ from: iso(NOW), to: "2026-12-31T18:30:00.000Z" });
    const feb = at("2028-02-10T06:00:00.000Z");
    expect(r("this month", o(IST, feb))?.days).toBe(29);
  });
  test("next N days and last N days", () => {
    expect(r("the next 3 days")).toMatchObject({ from: iso(NOW), to: "2026-12-25T18:30:00.000Z", label: "The next 3 days (Tue 22 Dec to Fri 25 Dec 2026)" });
    expect(r("next two weeks")?.label).toBe("The next 14 days (Tue 22 Dec 2026 to Tue 5 Jan 2027)");
    expect(r("past 7 days")).toMatchObject({ from: "2026-12-14T18:30:00.000Z", to: "2026-12-22T18:30:00.000Z" });
  });
  test("explicit dates: a date with no year is the next time it comes round", () => {
    expect(r("on 25 Dec")?.label).toBe("Fri 25 Dec 2026");
    expect(r("January 5")?.label).toBe("Tue 5 Jan 2027");
    expect(r("2026-12-31")).toMatchObject({ from: "2026-12-30T18:30:00.000Z", to: "2026-12-31T18:30:00.000Z" });
    expect(r("31 February")).toBeNull();
  });
  test("between X and Y covers both ends", () => {
    expect(r("between tomorrow and Friday")).toMatchObject({ from: "2026-12-22T18:30:00.000Z", to: "2026-12-25T18:30:00.000Z", days: 3 });
    expect(r("from 24 Dec to 2 Jan")).toMatchObject({ label: "Thu 24 Dec 2026 to Sat 2 Jan 2027", days: 10 });
    expect(r("from Monday to Wednesday", o(IST, at("2026-12-23T06:00:00.000Z")))?.days).toBe(3);
  });
  test("words with no date in them resolve to nothing", () => {
    expect(r("add the CTA to all scheduled posts")).toBeNull();
    expect(r("No")).toBeNull();
    expect(r("")).toBeNull();
  });
  test("a broken time zone falls back to UTC instead of throwing", () => {
    expect(r("today", o("Not/AZone"))).toMatchObject({ from: "2026-12-22T00:00:00.000Z", to: "2026-12-23T00:00:00.000Z" });
  });
});

describe("R1565 times of day", () => {
  test("12 hour, 24 hour and named times", () => {
    expect(d.parseTime("to Saturday at 8 PM")).toEqual({ h: 20, min: 0 });
    expect(d.parseTime("7pm")).toEqual({ h: 19, min: 0 });
    expect(d.parseTime("at 7:30 a.m.")).toEqual({ h: 7, min: 30 });
    expect(d.parseTime("12 am")).toEqual({ h: 0, min: 0 });
    expect(d.parseTime("12:15 pm")).toEqual({ h: 12, min: 15 });
    expect(d.parseTime("at 20:45")).toEqual({ h: 20, min: 45 });
    expect(d.parseTime("at noon")).toEqual({ h: 12, min: 0 });
    expect(d.parseTime("8 in the evening")).toEqual({ h: 20, min: 0 });
    expect(d.parseTime("9 in the morning")).toEqual({ h: 9, min: 0 });
  });
  test("a bare hour is flagged, never guessed; non-times are null", () => {
    expect(d.parseTime("change it to 8")).toEqual({ h: 8, min: 0, ambiguous: true });
    expect(d.parseTime("at 17")).toEqual({ h: 17, min: 0 });
    expect(d.parseTime("add it to 5 posts")).toBeNull();
    expect(d.parseTime("13 pm")).toBeNull();
    expect(d.parseTime("this week")).toBeNull();
  });
  test("labels", () => {
    expect(d.timeLabel({ h: 20, min: 0 })).toBe("8:00 PM");
    expect(d.timeLabel({ h: 0, min: 5 })).toBe("12:05 AM");
    expect(d.whenLabel(at("2026-12-26T14:30:00.000Z"), IST)).toBe("Sat 26 Dec 2026, 8:00 PM");
    expect(d.boundsLabel(at("2026-12-20T18:30:00.000Z"), at("2026-12-27T18:30:00.000Z"), IST)).toBe("Mon 21 Dec to Sun 27 Dec 2026");
  });
});
