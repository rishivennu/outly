/**
 * R1601: "keep dates, adjust times" (suggestTimes and the time rules), the rules every policy is checked by, the prefs
 * that hold them (unversioned prefs count per account), the dialog's first choice and a batch's units when each place
 * has its own time.
 */
import { describe, expect, test } from "bun:test";
import { addDays, atLocal, civilAt, civilKey } from "../lib/agent/dates-core";
import { commitCheck, DEFAULT_RANGE, DEFAULT_SCHEDULE_PREFS, intervalConflicts, prefsOf, PREFS_VERSION, rulesOf, suggestTimes, timesConflicts, type CalEntry, type TimeRules } from "../lib/schedule/calendar-core";
import { batchUnits, firstChoice, gapLabel, placementBody, unitTimes } from "../lib/schedule/preview-core";

const TZ = "Asia/Kolkata";
const now = new Date();
const day = addDays(civilAt(now, TZ), 3);
const at = (h: number, min = 0, d = day) => atLocal(d, { h, min }, TZ);
const clock = (d: Date) => d.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const rules = (o: Partial<TimeRules> = {}): TimeRules => ({ ...rulesOf({ ...DEFAULT_SCHEDULE_PREFS, limit: null }), maxPerDay: 3, ...o });
const reel: CalEntry = { id: "e1", at: at(8), accounts: ["ig"], kind: "scheduled" };

describe("suggestTimes", () => {
  test("the spec's example: a reel at 8 AM, two new reels the same day go at 4 PM and 10 PM", () => {
    const r = suggestTimes({ existing: [reel], items: [{ id: "1", day, accounts: ["ig"] }, { id: "2", day, accounts: ["ig"] }], rules: rules(), scope: "account", tz: TZ, now });
    expect(r.unfit).toEqual([]);
    expect(r.message).toBeNull();
    expect(r.slots.map((s) => clock(s.at))).toEqual(["16:00", "22:00"]);
    for (const s of r.slots) expect(civilKey(civilAt(s.at, TZ))).toBe(civilKey(day));
  });

  test("every time keeps the minimum gap and stays inside the time range", () => {
    const r = suggestTimes({ existing: [reel], items: [{ id: "1", day, accounts: ["ig"] }, { id: "2", day, accounts: ["ig"] }], rules: rules({ intervalMin: 120 }), scope: "account", tz: TZ, now });
    const all = [reel.at, ...r.slots.map((s) => s.at)].sort((a, b) => a.getTime() - b.getTime());
    for (let i = 1; i < all.length; i++) expect(all[i]!.getTime() - all[i - 1]!.getTime()).toBeGreaterThanOrEqual(120 * 60_000);
    for (const s of r.slots) {
      expect(s.at.getTime()).toBeGreaterThanOrEqual(at(DEFAULT_RANGE.from.h).getTime());
      expect(s.at.getTime()).toBeLessThanOrEqual(at(DEFAULT_RANGE.to.h).getTime());
    }
  });

  test("another account's post is no reason to move anything (platform and account level)", () => {
    const r = suggestTimes({ existing: [reel], items: [{ id: "1", day, accounts: ["yt"] }], rules: rules({ maxPerDay: 1 }), scope: "account", tz: TZ, now });
    expect(r.unfit).toEqual([]);
    expect(civilKey(civilAt(r.slots[0]!.at, TZ))).toBe(civilKey(day));
  });

  test("more than the day allows: says why and offers ways out, never a silent move", () => {
    const r = suggestTimes({ existing: [reel], items: ["1", "2", "3", "4"].map((id) => ({ id, day, accounts: ["ig"] })), rules: rules({ maxPerDay: 2 }), scope: "account", tz: TZ, now });
    expect(r.slots).toHaveLength(1);
    expect(r.unfit).toEqual(["2", "3", "4"]);
    expect(r.message).toContain("Only 1 of 4");
    expect(r.days[0]!.blocks).toContain("max");
    const kinds = r.alternatives.map((a) => a.kind);
    expect(kinds).toContain("find");
    expect(kinds).toContain("keep");
    expect(r.alternatives.find((a) => a.kind === "max")).toMatchObject({ perDay: 5 });
  });

  test("a place's own time is used when it is free", () => {
    const r = suggestTimes({ existing: [], items: [{ id: "1", day, accounts: ["yt"], platforms: ["youtube"] }], rules: rules({ platformTimes: { youtube: [{ h: 18, min: 30 }] } }), scope: "account", tz: TZ, now });
    expect(clock(r.slots[0]!.at)).toBe("18:30");
  });

  test("never in the past: today's items only get times still ahead", () => {
    const today = civilAt(now, TZ);
    const r = suggestTimes({ existing: [], items: [{ id: "1", day: today, accounts: ["ig"] }], rules: rules({ range: { from: { h: 0, min: 0 }, to: { h: 23, min: 55 } }, intervalMin: 15 }), scope: "account", tz: TZ, now });
    for (const s of r.slots) expect(s.at.getTime()).toBeGreaterThan(now.getTime());
    if (!r.slots.length) expect(r.unfit).toEqual(["1"]);
  });

  test("the timezone decides the day: 11:30 PM in Kolkata is still that day", () => {
    const r = suggestTimes({ existing: [], items: [{ id: "1", day, accounts: ["ig"] }], rules: rules({ range: { from: { h: 23, min: 0 }, to: { h: 23, min: 45 } } }), scope: "account", tz: TZ, now });
    expect(civilKey(civilAt(r.slots[0]!.at, TZ))).toBe(civilKey(day));
  });
});

describe("the rules every booking is checked by", () => {
  test("timesConflicts: too close to a booked post on the same account is a conflict, on another account it isn't", () => {
    const near = [{ id: "n", at: at(9), accounts: ["ig"] }];
    expect(timesConflicts([reel], near, { rules: rules(), scope: "account", tz: TZ }).days).toHaveLength(1);
    expect(timesConflicts([reel], [{ ...near[0]!, accounts: ["yt"] }], { rules: rules(), scope: "account", tz: TZ }).days).toHaveLength(0);
    expect(timesConflicts([reel], [{ id: "n", at: at(16), accounts: ["ig"] }], { rules: rules(), scope: "account", tz: TZ }).days).toHaveLength(0);
  });

  test("intervalConflicts: the creator's gap applies to any policy", () => {
    const c = intervalConflicts([reel], [{ id: "n", at: at(8, 30), accounts: ["ig"] }], { minutes: 60, tz: TZ });
    expect(c.days[0]!.kinds).toContain("interval");
  });

  test("commitCheck 'times' checks the time rules and cannot be confirmed past them; 'keep' can", () => {
    const close = [{ id: "n", at: at(8, 30), accounts: ["ig"] }];
    const t = commitCheck([reel], close, { freq: null, scope: "account", tz: TZ, policy: "times", rules: rules(), confirmed: [civilKey(day)] });
    expect(t.ok).toBe(false);
    const k = commitCheck([reel], close, { freq: null, scope: "account", tz: TZ, policy: "keep", interval: 60, confirmed: [civilKey(day)] });
    expect(k.ok).toBe(true);
    const k2 = commitCheck([reel], close, { freq: null, scope: "account", tz: TZ, policy: "keep", interval: 60 });
    expect(k2.ok).toBe(false);
  });
});

describe("prefs", () => {
  test("unversioned prefs count per account (R1601 behaviour change); versioned keep workspace", () => {
    expect(prefsOf({ limit: { perDay: 1 }, scope: "workspace" }).scope).toBe("account");
    expect(prefsOf({ v: PREFS_VERSION, limit: { perDay: 1 }, scope: "workspace" }).scope).toBe("workspace");
    expect(prefsOf(null)).toEqual(DEFAULT_SCHEDULE_PREFS);
  });

  test("time rules read back: a gap is kept in bounds, a backwards range and bad keys dropped", () => {
    const p = prefsOf({ v: PREFS_VERSION, intervalMin: 90, range: { from: "09:00", to: "21:00" }, platformTimes: { youtube: ["18:30"], "Bad Key": ["10:00"] } });
    expect(p.intervalMin).toBe(90);
    expect(p.range).toEqual({ from: { h: 9, min: 0 }, to: { h: 21, min: 0 } });
    expect(p.platformTimes).toEqual({ youtube: [{ h: 18, min: 30 }] });
    expect(prefsOf({ v: PREFS_VERSION, intervalMin: 5, range: { from: "21:00", to: "09:00" } })).toMatchObject({ intervalMin: 15, range: null });
  });
});

describe("screens", () => {
  test("firstChoice: adjust times when everything fits, else find dates", () => {
    expect(firstChoice({ times: { unfit: [], message: null, alternatives: [], days: [] }, noSlot: [] })).toBe("times");
    expect(firstChoice({ times: { unfit: ["2"], message: "x", alternatives: [], days: [] }, noSlot: [] })).toBe("find");
    expect(firstChoice(null)).toBe("find");
    expect(gapLabel(120)).toBe("2 hours");
    expect(gapLabel(90)).toBe("1 h 30 min");
  });

  test("placementBody sends timing only when separate", () => {
    expect(placementBody({ policy: "times", freq: null })).not.toHaveProperty("timing");
    expect(placementBody({ policy: "times", freq: null, timing: "separate" }).timing).toBe("separate");
  });

  test("batchUnits: same time is one item; own times are one item per distinct time; unitTimes maps back", () => {
    const a = "2027-01-04T10:00:00.000Z";
    const b = "2027-01-04T14:00:00.000Z";
    const same = batchUnits([{ title: "One", at: a, parts: [{ platform: "instagram", at: a }, { platform: "youtube", at: a }] }]);
    expect(same).toEqual([{ id: "1", index: 0, title: "One", at: a }]);
    const split = batchUnits([{ title: "One", at: a, parts: [{ platform: "instagram", at: a }, { platform: "youtube", at: b }, { platform: "x", at: b }] }, { title: "Two", at: b }], (p) => p.toUpperCase());
    expect(split.map((u) => u.id)).toEqual(["1", "1:youtube_x", "2"]);
    expect(split[1]).toMatchObject({ title: "One · YOUTUBE, X", platforms: ["youtube", "x"] });
    const c = "2027-01-05T14:00:00.000Z";
    const back = unitTimes(split, { "1:youtube_x": c }, 2);
    expect(back[0]!.at).toBe(a);
    expect(back[0]!.parts).toEqual([{ platform: "instagram", at: a }, { platform: "youtube", at: c }, { platform: "x", at: c }]);
    expect(back[1]).toEqual({ at: b, parts: null });
  });
});
