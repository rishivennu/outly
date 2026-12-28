/**
 * R1603 spec 5: the Calendar quick bar (pure). Disconnected accounts are never offered; one tap on a profile shows
 * only it, more taps add or take away; every profile picked one by one is the whole platform; the pick rides on the
 * existing platform + account filters (a comma list).
 */
import { describe, expect, test } from "bun:test";
import { barGroups, cleanPick, NO_PICK, pickLine, pickOf, samePick, tapPlatform, tapProfile, withPick, type BarAccount } from "../lib/calendar/quick-bar-core";
import { ACCOUNTS_MAX, accountIdsOf, accountParam, parseFilters } from "../lib/calendar/filters";

const acc = (id: string, platform: string, status = "connected"): BarAccount => ({ id, platform, status, name: `me_${platform}_${id}` });
const ACCOUNTS = [acc("ig1", "instagram"), acc("ig2", "instagram"), acc("ig3", "instagram", "needs_reconnect"), acc("yt1", "youtube"), acc("fb1", "facebook", "disconnected"), acc("tt1", "tiktok")];

describe("bar groups", () => {
  test("spec order first, disconnected never offered, empty platforms gone", () => {
    const g = barGroups(ACCOUNTS);
    expect(g.map((x) => x.platform)).toEqual(["instagram", "youtube", "tiktok"]);
    expect(g[0]!.accounts.map((a) => a.id)).toEqual(["ig1", "ig2", "ig3"]);
  });
});

describe("taps", () => {
  test("platform pill picks the whole platform, again goes back to all", () => {
    const p = tapPlatform(NO_PICK, "instagram", ACCOUNTS);
    expect(p).toEqual({ platform: "instagram", accounts: [] });
    expect(tapPlatform(p, "instagram", ACCOUNTS)).toEqual(NO_PICK);
  });
  test("one tap on a profile = only it; more taps add and remove", () => {
    let p = tapProfile(NO_PICK, "ig2", ACCOUNTS);
    expect(p).toEqual({ platform: "instagram", accounts: ["ig2"] });
    p = tapProfile(p, "ig1", ACCOUNTS);
    expect(p).toEqual({ platform: "instagram", accounts: ["ig1", "ig2"] });
    p = tapProfile(p, "ig2", ACCOUNTS);
    expect(p).toEqual({ platform: "instagram", accounts: ["ig1"] });
  });
  test("every profile picked one by one is the whole platform", () => {
    let p = tapProfile(NO_PICK, "ig1", ACCOUNTS);
    p = tapProfile(p, "ig2", ACCOUNTS);
    p = tapProfile(p, "ig3", ACCOUNTS);
    expect(p).toEqual({ platform: "instagram", accounts: [] });
  });
  test("a profile of another platform starts a new pick", () => {
    expect(tapProfile({ platform: "instagram", accounts: ["ig1"] }, "yt1", ACCOUNTS)).toEqual({ platform: "youtube", accounts: [] });
  });
  test("a disconnected or unknown profile changes nothing", () => {
    const p = { platform: "instagram" as const, accounts: ["ig1"] };
    expect(tapProfile(p, "fb1", ACCOUNTS)).toBe(p);
    expect(tapProfile(p, "nope", ACCOUNTS)).toBe(p);
  });
});

describe("clean pick", () => {
  test("drops gone ids and platforms with nothing left", () => {
    expect(cleanPick({ platform: "facebook", accounts: ["fb1"] }, ACCOUNTS)).toEqual(NO_PICK);
    expect(cleanPick({ platform: "instagram", accounts: ["ig1", "gone", "yt1"] }, ACCOUNTS)).toEqual({ platform: "instagram", accounts: ["ig1"] });
  });
  test("ids alone on one platform find their platform; on several, nothing", () => {
    expect(cleanPick({ platform: null, accounts: ["ig2"] }, ACCOUNTS)).toEqual({ platform: "instagram", accounts: ["ig2"] });
    expect(cleanPick({ platform: null, accounts: ["ig2", "yt1"] }, ACCOUNTS)).toEqual(NO_PICK);
  });
  test("samePick compares platform and ids", () => {
    expect(samePick({ platform: "instagram", accounts: ["ig1"] }, { platform: "instagram", accounts: ["ig1"] })).toBe(true);
    expect(samePick(NO_PICK, { platform: "instagram", accounts: [] })).toBe(false);
  });
});

describe("filters carry the pick", () => {
  test("withPick writes platform + a comma account list; pickOf reads it back", () => {
    const f = withPick(parseFilters(new URLSearchParams()), { platform: "instagram", accounts: ["ig1", "ig2"] });
    expect(f.platform).toBe("instagram");
    expect(f.account).toBe("ig1,ig2");
    expect(pickOf(f, [...ACCOUNTS, acc("ig4", "instagram")])).toEqual({ platform: "instagram", accounts: ["ig1", "ig2"] });
    const none = withPick(f, NO_PICK);
    expect(none.platform).toBeNull();
    expect(none.account).toBeNull();
  });
  test("the address accepts a list, keeps one id valid, refuses junk", () => {
    expect(parseFilters(new URLSearchParams("account=ig1,ig2")).account).toBe("ig1,ig2");
    expect(parseFilters(new URLSearchParams("account=ig1")).account).toBe("ig1");
    expect(parseFilters(new URLSearchParams("account=ig1,<x>")).account).toBeNull();
  });
  test("lists are de-duplicated and capped", () => {
    const many = Array.from({ length: ACCOUNTS_MAX + 5 }, (_, i) => `a${i}`);
    expect(accountIdsOf(many.join(","))).toHaveLength(ACCOUNTS_MAX);
    expect(accountParam(["a", "a", "b"])).toBe("a,b");
    expect(accountParam([])).toBeNull();
  });
});

describe("status line", () => {
  test("says what is shown in words", () => {
    expect(pickLine(NO_PICK, ACCOUNTS)).toBe("Showing all 5 accounts");
    expect(pickLine({ platform: "instagram", accounts: [] }, ACCOUNTS)).toBe("Showing all 3 Instagram accounts");
    expect(pickLine({ platform: "instagram", accounts: ["ig1"] }, ACCOUNTS)).toBe("Showing 1 of 3 Instagram accounts");
    expect(pickLine({ platform: "youtube", accounts: [] }, ACCOUNTS)).toBe("Showing your YouTube account");
  });
});
