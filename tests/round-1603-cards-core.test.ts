/**
 * R1603 spec 4 + L1: what a Calendar card shows. Split parts are one item (earliest leads, every destination shown);
 * the conflict mark appears only on booked posts that break the creator's own limit or gap; avatars follow targets.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { avatarsOf, conflictMarks, conflictWord, groupSplits, itemConflict, menuSpot, menuStep, partIds, shortTitle, type CardPost } from "../lib/calendar/cards-core";

const tz = "Asia/Kolkata";
const NOW = Date.parse("2026-12-28T00:00:00Z");
const post = (id: string, at: string | null, o: Partial<CardPost> = {}): CardPost => ({
  id,
  status: "scheduled",
  scheduledAt: at,
  publishedAt: null,
  targets: [{ id: `t_${id}`, platform: "instagram" }],
  accountIds: { [`t_${id}`]: "acc_ig" },
  ...o,
});

describe("split parts", () => {
  test("parts of one group are one item led by the earliest", () => {
    const a = post("a", "2026-12-30T10:00:00Z", { splitGroup: "g1", targets: [{ id: "ta", platform: "youtube" }], accountIds: { ta: "acc_yt" } });
    const b = post("b", "2026-12-30T08:00:00Z", { splitGroup: "g1" });
    const c = post("c", "2026-12-31T08:00:00Z");
    const out = groupSplits([a, b, c]);
    expect(out.map((x) => x.id)).toEqual(["b", "c"]);
    expect(out[0]!.parts!.map((p) => p.id)).toEqual(["b", "a"]);
    expect(out[0]!.targets.map((t) => t.platform)).toEqual(["instagram", "youtube"]);
    expect(out[0]!.accountIds).toEqual({ t_b: "acc_ig", ta: "acc_yt" });
    expect(partIds(out[0]!)).toEqual(["b", "a"]);
    expect(partIds(out[1]!)).toEqual(["c"]);
  });
  test("a part that already went out stays its own card; a lone part is not grouped", () => {
    const a = post("a", "2026-12-30T10:00:00Z", { splitGroup: "g1", status: "published", publishedAt: "2026-12-30T10:00:00Z" });
    const b = post("b", "2026-12-30T08:00:00Z", { splitGroup: "g1" });
    const out = groupSplits([a, b]);
    expect(out.map((x) => x.id)).toEqual(["a", "b"]);
    expect(out.every((x) => !x.parts)).toBe(true);
  });
});

describe("conflict marks", () => {
  const two = [post("a", "2026-12-30T04:00:00Z"), post("b", "2026-12-30T05:00:00Z"), post("c", "2026-12-31T05:00:00Z")];
  test("nothing set = nothing marked", () => {
    expect(conflictMarks(two, null, tz, NOW).size).toBe(0);
    expect(conflictMarks(two, { limit: null, scope: "account", intervalMin: null }, tz, NOW).size).toBe(0);
  });
  test("a day over the limit marks only that day's posts", () => {
    const m = conflictMarks(two, { limit: { perDay: 1, everyDays: null, perWeek: null, days: null }, scope: "account", intervalMin: null }, tz, NOW);
    expect([...m.keys()].sort()).toEqual(["a", "b"]);
    expect(conflictWord(m.get("a"))).toBe("Over your posting limit");
  });
  test("a gap shorter than the creator's marks the later post as too close (the server's rule)", () => {
    const m = conflictMarks(two, { limit: null, scope: "account", intervalMin: 120 }, tz, NOW);
    expect([...m.keys()]).toEqual(["b"]);
    expect(conflictWord(m.get("b"))).toBe("Too close to another post");
  });
  test("past, draft and other accounts never count", () => {
    const list = [post("a", "2026-12-30T04:00:00Z"), post("b", "2026-12-30T05:00:00Z", { accountIds: { t_b: "acc_other" } }), post("d", "2026-12-30T06:00:00Z", { status: "draft" }), post("p", "2026-12-20T05:00:00Z")];
    expect(conflictMarks(list, { limit: { perDay: 1, everyDays: null, perWeek: null, days: null }, scope: "account", intervalMin: null }, tz, NOW).size).toBe(0);
  });
  test("an item shows any part's mark", () => {
    const marks = new Map([["x", ["interval" as const]]]);
    expect(itemConflict(marks, { id: "lead", parts: [{ id: "lead", at: null, platforms: [], status: "scheduled" }, { id: "x", at: null, platforms: [], status: "scheduled" }] })).toEqual(["interval"]);
    expect(itemConflict(marks, { id: "lead" })).toBeUndefined();
  });
});

describe("card bits", () => {
  test("avatars follow target order, once each, capped", () => {
    const accounts = ["a1", "a2", "a3", "a4"].map((id) => ({ id, platform: "instagram", name: id }));
    const p = { targets: ["t1", "t2", "t3", "t4", "t5"].map((id) => ({ id, platform: "instagram" })), accountIds: { t1: "a2", t2: "a2", t3: "a1", t4: "a3", t5: "a4" } };
    expect(avatarsOf(p, accounts).map((a) => a.id)).toEqual(["a2", "a1", "a3"]);
  });
  test("short titles cut on whole words", () => {
    expect(shortTitle("A short one")).toBe("A short one");
    const t = shortTitle("Five habits that changed how I plan every single week of the year", 30);
    expect(t.endsWith("\u2026")).toBe(true);
    expect(t.length).toBeLessThanOrEqual(30);
    expect(t).toBe("Five habits that changed how\u2026");
  });
});

describe("card overflow menu (QA)", () => {
  const view = { w: 1360, h: 900 };
  const size = { w: 192, h: 240 };
  const btn = (top: number, right: number) => ({ top, bottom: top + 32, left: right - 32, right });
  test("opens under the button with right edges lined up", () => {
    expect(menuSpot(btn(400, 600), size, view)).toEqual({ top: 438, left: 408, up: false });
  });
  test("flips above the button when the space below runs out", () => {
    const s = menuSpot(btn(800, 600), size, view);
    expect(s.up).toBe(true);
    expect(s.top).toBe(800 - 6 - 240);
  });
  test("stays inside the viewport at the left edge and on a short screen", () => {
    expect(menuSpot(btn(400, 100), size, view).left).toBe(8);
    const s = menuSpot(btn(100, 600), size, { w: 390, h: 300 });
    expect(s.top).toBeGreaterThanOrEqual(8);
    expect(s.top + size.h).toBeLessThanOrEqual(292);
    expect(s.left + size.w).toBeLessThanOrEqual(382);
  });
  test("arrow keys wrap, Home and End jump, other keys are left alone", () => {
    expect(menuStep(0, 5, "ArrowDown")).toBe(1);
    expect(menuStep(4, 5, "ArrowDown")).toBe(0);
    expect(menuStep(0, 5, "ArrowUp")).toBe(4);
    expect(menuStep(-1, 5, "ArrowDown")).toBe(0);
    expect(menuStep(2, 5, "Home")).toBe(0);
    expect(menuStep(2, 5, "End")).toBe(4);
    expect(menuStep(2, 5, "a")).toBeNull();
    expect(menuStep(0, 0, "ArrowDown")).toBeNull();
  });
  test("the menu is a real menu on document.body, and the tile keeps its rows apart", () => {
    const cb = readFileSync("components/calendar/CardBits.tsx", "utf8");
    expect(cb).toContain('role="menu"');
    expect(cb).toContain('role="menuitem"');
    expect(cb).toContain('aria-haspopup="menu"');
    expect(cb).toContain("document.body,");
    expect(cb).toContain('if (e.key === "Escape" || e.key === "Tab")');
    expect(cb).toContain("entries()[0]?.focus({ preventScroll: true })");
    expect(cb).not.toContain('from "./Popover"');
    const pc = readFileSync("components/calendar/PostCard.tsx", "utf8");
    expect(pc).toContain('<span className="relative flex min-h-8 min-w-0 items-center pr-9">');
    expect(pc).toContain("[&_[data-thumb-state]>*]:hidden");
    expect(pc).not.toContain("absolute inset-x-0 bottom-0 p-2.5");
    expect(pc).not.toContain("absolute left-2 top-8");
  });
  test("phone toolbar: the Dates group wraps to a full row, labels never squeeze", () => {
    const ls = readFileSync("components/calendar/LayoutSwitch.tsx", "utf8");
    expect(ls).toContain('className="flex min-w-0 max-w-full flex-wrap items-center gap-2 max-sm:w-full sm:grow"');
    expect(ls).toContain("inline-flex max-w-full rounded-full bg-secondary/70 p-1 hairline max-sm:order-last max-sm:basis-full");
    expect(ls).toContain("relative min-h-11 flex-1 whitespace-nowrap rounded-full");
    expect(ls).not.toContain("min-w-0 flex-1 rounded-full");
    expect(ls).toContain('{children && <div className="flex shrink-0 items-center gap-2 max-sm:ml-auto sm:grow">{children}</div>}');
    const cv = readFileSync("components/calendar/CalendarView.tsx", "utf8");
    expect(cv).toContain("actions={null}");
    expect(cv).toMatch(/onSpan=\{\(s\) => pickLayout\(switchSpan\(lay, s\)\)\}>\s*<Button variant=\{selecting/);
  });
});
