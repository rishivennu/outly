/**
 * R1605 batch availability per selected account (lib/schedule/availability-core, pure):
 *  - each account's room is its own: Instagram full on a day leaves YouTube open ("partial"), never the whole date;
 *  - content items and destinations are counted apart (one video on two accounts is one post, two destinations);
 *  - cells keep booked, new and conflict counts apart and say them in words; the first conflict day opens;
 *  - free times respect the gap, the hours and the clock; finding and moving only ever touch new posts.
 */
import { describe, expect, test } from "bun:test";
import type { ConflictSummary, GridDay } from "../lib/schedule/calendar-core";
import { availabilityDays, cellAria, contentLine, dayCells, dayKeyCivil, selectionKey, stillSelected, findFreeDates, focusDayOf, freeSlots, landingFor, moveRowTo, nextOpenDay, unitAccounts, type AvailabilityJson, type AvItem, type AvRules } from "../lib/schedule/availability-core";

const TZ = "Asia/Kolkata";
const IG = "acct-ig";
const YT = "acct-yt";
const FB = "acct-fb";
const ist = (day: string, hm: string) => new Date(`${day}T${hm}:00+05:30`).toISOString();
const item = (id: string, at: string, accounts: string[], extra: Partial<AvItem> = {}): AvItem => ({ id, content: id, title: `Post ${id}`, thumb: null, at, status: "scheduled", format: "video", dest: accounts.map((a) => ({ account: a, platform: a === IG ? "instagram" : a === YT ? "youtube" : "facebook" })), ...extra });
const FROM = { y: 2027, m: 1, d: 4 };
const NOW = new Date("2027-01-01T00:00:00Z");
const RULES: AvRules = { intervalMin: 60, range: { from: "09:00", to: "12:00" }, maxPerDay: null, platformTimes: {} };
const grid = (keys: string[], extra: Record<string, Partial<GridDay>> = {}): GridDay[] =>
  keys.map((key) => {
    const [y, m, d] = key.split("-").map(Number) as [number, number, number];
    return { key, civil: { y, m, d }, existing: [], proposed: [], state: "available", left: 1, ...extra[key] };
  });

describe("per account days", () => {
  const items = [item("a", ist("2027-01-05", "08:00"), [IG]), item("b", ist("2027-01-05", "12:00"), [IG])];
  const days = availabilityDays({ items, accounts: [IG, YT], freq: { perDay: 2 }, scope: "account", tz: TZ, from: FROM, span: 7 });
  const d5 = days.find((d) => d.key === "2027-01-05")!;

  test("Instagram busy twice is full for Instagram only; YouTube keeps its room", () => {
    expect(d5.accounts[IG]).toMatchObject({ posts: 2, left: 0, room: false });
    expect(d5.accounts[YT]).toMatchObject({ posts: 0, left: 2, room: true });
    expect(d5.state).toBe("partial");
    expect(days.find((d) => d.key === "2027-01-04")!.state).toBe("free");
  });

  test("one video on two accounts at one minute is one post and two destinations", () => {
    const one = availabilityDays({ items: [item("x", ist("2027-01-06", "10:00"), [IG, YT], { content: "c1" })], accounts: [IG, YT], freq: { perDay: 2 }, scope: "account", tz: TZ, from: FROM, span: 7 });
    const d = one.find((x) => x.key === "2027-01-06")!;
    expect(d.posts).toBe(1);
    expect(d.destinations).toBe(2);
    expect(d.state).toBe("room");
    expect(contentLine(d.posts, d.destinations)).toBe("1 post · 2 destinations");
    expect(contentLine(3, 3)).toBe("3 posts");
  });

  test("the day edge is the creator's zone: 23:30 IST is that day, 00:30 IST the next", () => {
    const edge = availabilityDays({ items: [item("late", ist("2027-01-04", "23:30"), [IG]), item("early", ist("2027-01-06", "00:30"), [IG])], accounts: [IG], freq: null, scope: "account", tz: TZ, from: FROM, span: 3 });
    expect(edge.map((d) => d.accounts[IG]!.posts)).toEqual([1, 0, 1]);
  });

  test("a weekdays rhythm rests on weekends; span is capped", () => {
    const wk = availabilityDays({ items: [], accounts: [IG], freq: { perDay: 1, days: "weekdays" }, scope: "account", tz: TZ, from: FROM, span: 7 });
    expect(wk.filter((d) => d.state === "off").map((d) => d.key)).toEqual(["2027-01-09", "2027-01-10"]);
    expect(availabilityDays({ items: [], accounts: [IG], freq: null, scope: "account", tz: TZ, from: FROM, span: 500 })).toHaveLength(62);
  });
});

describe("cells", () => {
  const items = [item("a", ist("2027-01-05", "08:00"), [IG]), item("b", ist("2027-01-05", "12:00"), [IG])];
  const av = { tz: TZ, accounts: [{ id: IG }, { id: YT }], days: availabilityDays({ items, accounts: [IG, YT], freq: { perDay: 2 }, scope: "account", tz: TZ, from: FROM, span: 7 }) } as unknown as AvailabilityJson;
  const g = grid(["2027-01-04", "2027-01-05", "2027-01-06"], { "2027-01-05": { existing: ["a", "b"], proposed: ["1"] } });
  const conflicts: ConflictSummary = { days: [{ day: "2027-01-05", civil: { y: 2027, m: 1, d: 5 }, kinds: [], existing: ["a", "b"], proposed: ["1"] }], items: ["1"], withExisting: 1 };

  test("booked, new and conflict counts stay apart and are spoken", () => {
    const c = dayCells({ grid: g, conflicts, av, proposals: [{ id: "1", at: ist("2027-01-05", "10:00"), accounts: [IG] }], tz: TZ }).get("2027-01-05")!;
    expect(c).toMatchObject({ booked: 2, proposed: 1, conflicts: 1, state: "conflict" });
    expect(c.aria).toBe("Tuesday 5 January: 2 booked, 1 new, 1 conflict");
  });

  test("a YouTube-only new post on Instagram's busy day is no conflict, the day is partly full", () => {
    const c = dayCells({ grid: g, conflicts: null, av, proposals: [{ id: "1", at: ist("2027-01-05", "10:00"), accounts: [YT] }], tz: TZ }).get("2027-01-05")!;
    expect(c.state).toBe("partial");
    expect(c.conflicts).toBe(0);
    expect(cellAria(c)).toContain("partly full");
  });

  test("a day holding only the batch's own new post reads free, as Find free dates says", () => {
    const c = dayCells({ grid: grid(["2027-01-04"], { "2027-01-04": { proposed: ["1"] } }), conflicts: null, av, proposals: [{ id: "1", at: ist("2027-01-04", "10:00"), accounts: [IG, YT] }], tz: TZ }).get("2027-01-04")!;
    expect(c.state).toBe("free");
    expect(c.aria).toBe("Monday 4 January: 1 new, free");
    const one = { tz: TZ, accounts: [{ id: IG }], days: availabilityDays({ items: [], accounts: [IG], freq: { perDay: 1 }, scope: "account", tz: TZ, from: FROM, span: 7 }) } as unknown as AvailabilityJson;
    const own = dayCells({ grid: grid(["2027-01-04"], { "2027-01-04": { proposed: ["1"] } }), conflicts: null, av: one, proposals: [{ id: "1", at: ist("2027-01-04", "10:00"), accounts: [IG] }], tz: TZ }).get("2027-01-04")!;
    expect(own.state).toBe("free");
    const two = dayCells({ grid: grid(["2027-01-04"], { "2027-01-04": { proposed: ["1", "2"] } }), conflicts: null, av: one, proposals: [{ id: "1", at: ist("2027-01-04", "10:00"), accounts: [IG] }, { id: "2", at: ist("2027-01-04", "12:00"), accounts: [IG] }], tz: TZ }).get("2027-01-04")!;
    expect(two.state).toBe("full");
  });

  test("the first conflict day opens, unless the creator tapped another", () => {
    expect(focusDayOf(conflicts, null)).toBe("2027-01-05");
    expect(focusDayOf(conflicts, "2027-01-06")).toBe("2027-01-06");
    expect(focusDayOf(null, null)).toBeNull();
  });
});

describe("finding room", () => {
  const items = [item("a", ist("2027-01-04", "10:00"), [IG])];
  const days = availabilityDays({ items, accounts: [IG, YT], freq: null, scope: "account", tz: TZ, from: FROM, span: 14 });
  const av = { tz: TZ, items, days, rules: RULES, accounts: [{ id: IG, platform: "instagram" }, { id: YT, platform: "youtube" }] } as unknown as AvailabilityJson;

  test("free dates skip Instagram's booked day and say free or room left", () => {
    const r = findFreeDates({ av, accounts: [IG], freq: null, scope: "account", now: NOW, start: FROM, span: 14, count: 3 });
    expect(r.dates.map((d) => d.day)).toEqual(["2027-01-05", "2027-01-06", "2027-01-07"]);
    expect(r.dates.every((d) => d.state === "free")).toBe(true);
    const yt = findFreeDates({ av, accounts: [YT], freq: null, scope: "account", now: NOW, start: FROM, span: 14, count: 1 });
    expect(yt.dates[0]!.day).toBe("2027-01-04");
  });

  test("next open day counts the batch's other new posts", () => {
    const proposals = [{ id: "1", at: ist("2027-01-04", "11:00"), accounts: [IG] }, { id: "2", at: ist("2027-01-05", "11:00"), accounts: [IG] }];
    expect(nextOpenDay({ av, accounts: [IG], after: "2027-01-04", proposals, skip: "1", tz: TZ })).toBe("2027-01-06");
    expect(nextOpenDay({ av, accounts: [YT], after: "2027-01-04", proposals, skip: "1", tz: TZ })).toBe("2027-01-05");
  });

  test("free times keep the gap from booked and new posts, inside the hours, never past", () => {
    const slots = freeSlots({ day: "2027-01-04", accounts: [{ account: IG, platform: "instagram" }], items, proposals: [{ id: "2", at: ist("2027-01-04", "12:00"), accounts: [IG] }], rules: RULES, tz: TZ, now: NOW });
    expect(slots).toEqual([ist("2027-01-04", "09:00"), ist("2027-01-04", "11:00")]);
    const yt = freeSlots({ day: "2027-01-04", accounts: [{ account: YT, platform: "youtube" }], items, rules: RULES, tz: TZ, now: NOW });
    expect(yt).toHaveLength(7);
    expect(freeSlots({ day: "2027-01-04", accounts: [{ account: YT, platform: "youtube" }], items, rules: RULES, tz: TZ, now: new Date(ist("2027-01-04", "11:10")) })).toEqual([ist("2027-01-04", "11:30"), ist("2027-01-04", "12:00")]);
  });

  test("moving to a day keeps the post's clock when free, else takes the first free time", () => {
    const unit = { id: "1", at: ist("2027-01-07", "10:00"), accounts: [IG] };
    expect(landingFor({ av, unit, day: "2027-01-05", proposals: [unit], tz: TZ, now: NOW })).toBe(ist("2027-01-05", "10:00"));
    expect(landingFor({ av, unit, day: "2027-01-04", proposals: [unit], tz: TZ, now: NOW })).toBe(ist("2027-01-04", "09:00"));
  });
});

describe("rows", () => {
  type R = { at: string | null; pinned: boolean; times?: Partial<Record<string, string>>; name: string };
  const rows: R[] = [{ at: "A", pinned: false, name: "one" }, { at: "B", pinned: false, name: "two", times: { instagram: "B", youtube: "C" } }];

  test("only the moved row changes, and it becomes hand-picked", () => {
    const next = moveRowTo(rows, "1", "Z");
    expect(next[0]).toEqual({ at: "Z", pinned: true, name: "one" });
    expect(next[1]).toBe(rows[1]!);
  });

  test("own time per place moves only the named places", () => {
    const next = moveRowTo(rows, "2:youtube", "Z");
    expect(next[1]!.times).toEqual({ instagram: "B", youtube: "Z" });
    expect(next[1]!.at).toBe("B");
    expect(moveRowTo(rows, "2", "Z")[1]!.times).toEqual({ instagram: "Z", youtube: "C" });
  });

  test("a unit's accounts are its own places, else every selected account", () => {
    const accts = [{ id: IG, platform: "instagram" }, { id: YT, platform: "youtube" }, { id: FB, platform: "facebook" }];
    expect(unitAccounts(accts, ["youtube"])).toEqual([YT]);
    expect(unitAccounts(accts, null)).toEqual([IG, YT, FB]);
  });
});

describe("selection and dates (R1605 verify)", () => {
  test("an answer for other accounts is not this selection's; dropped accounts are never listed", () => {
    expect(selectionKey([IG, YT], [])).not.toBe(selectionKey([IG], []));
    expect(selectionKey(null, ["instagram"])).not.toBe(selectionKey(null, ["youtube"]));
    const accts = [{ id: IG, platform: "instagram" }, { id: YT, platform: "youtube" }];
    expect(stillSelected(accts, [YT], []).map((a) => a.id)).toEqual([YT]);
    expect(stillSelected(accts, null, ["instagram"]).map((a) => a.id)).toEqual([IG]);
  });

  test("only real calendar days pass as a first day", () => {
    expect(dayKeyCivil("2027-01-05")).toEqual({ y: 2027, m: 1, d: 5 });
    expect(dayKeyCivil("2028-02-29")).toEqual({ y: 2028, m: 2, d: 29 });
    for (const bad of ["2026-13-45", "2027-02-30", "2027-00-10", "9999-01-01", "2027-1-5", "", null]) expect(dayKeyCivil(bad)).toBeNull();
  });
});
