/**
 * R1603 spec 7: three layouts over one range. A switch keeps the range (Calendar has no Upcoming: week), old saved
 * views still load, a phone with nothing saved starts on the Stack of what's coming up.
 */
import { describe, expect, test } from "bun:test";
import { dataView, defaultLayout, fromView, layoutKey, parseLayout, restoreScroll, spansFor, switchLayout, switchSpan } from "../lib/calendar/layout-core";

describe("layouts", () => {
  test("each pair loads through one older view", () => {
    expect(dataView({ layout: "calendar", span: "week" })).toBe("week");
    expect(dataView({ layout: "calendar", span: "month" })).toBe("month");
    expect(dataView({ layout: "grid", span: "month" })).toBe("gallery");
    expect(dataView({ layout: "stack", span: "upcoming" })).toBe("upcoming");
    expect(dataView({ layout: "grid", span: "day" })).toBe("day");
  });
  test("old views map to a layout and back", () => {
    for (const v of ["day", "week", "month", "gallery", "upcoming"] as const) expect(dataView(fromView(v))).toBe(v);
  });
  test("switching keeps the range when it can", () => {
    expect(switchLayout({ layout: "calendar", span: "month" }, "grid")).toEqual({ layout: "grid", span: "month" });
    expect(switchLayout({ layout: "stack", span: "upcoming" }, "calendar")).toEqual({ layout: "calendar", span: "week" });
    expect(spansFor("calendar")).not.toContain("upcoming");
    expect(switchSpan({ layout: "calendar", span: "week" }, "upcoming")).toEqual({ layout: "calendar", span: "week" });
    expect(switchSpan({ layout: "grid", span: "week" }, "upcoming")).toEqual({ layout: "grid", span: "upcoming" });
  });
  test("saved keys parse, junk does not", () => {
    expect(parseLayout(layoutKey({ layout: "grid", span: "week" }))).toEqual({ layout: "grid", span: "week" });
    expect(parseLayout("gallery")).toEqual({ layout: "grid", span: "month" });
    expect(parseLayout("calendar:upcoming")).toBeNull();
    expect(parseLayout("x:y")).toBeNull();
    expect(parseLayout(3)).toBeNull();
  });
  test("defaults: phone = stack upcoming, wider = calendar week, saved wins", () => {
    expect(defaultLayout(390, null)).toEqual({ layout: "stack", span: "upcoming" });
    expect(defaultLayout(1280, null)).toEqual({ layout: "calendar", span: "week" });
    expect(defaultLayout(390, "grid:month")).toEqual({ layout: "grid", span: "month" });
  });
  test("scroll comes back, never past the end", () => {
    expect(restoreScroll(500, 2000, 800)).toBe(500);
    expect(restoreScroll(1800, 2000, 800)).toBe(1200);
    expect(restoreScroll(300, 600, 800)).toBe(0);
  });
});
