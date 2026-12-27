/** R1598: the pure pieces behind the four live turns (lib/agent/intent-core, router-core, caption-state-core, empty-core, task-card-core). */
import { describe, expect, test } from "bun:test";
import { isPartsQuery, parseTurn, partsIn } from "../lib/agent/intent-core";
import { normalizeTypos, turnFromRouter, typedAccount } from "../lib/agent/router/router-core";
import { seriesCaption, seriesTagFrom } from "../lib/agent/captions/caption-state-core";
import { heldListText, outsidePickText, previewSummaryText } from "../lib/agent/outcome/empty-core";
import { restrictedLines } from "../components/agent/task-card-core";

const O = { tz: "UTC", now: new Date("2026-12-27T04:30:00.000Z") };
const turn = (t: string) => parseTurn(normalizeTypos(t), O) as any;

describe("R1598 reading the turns", () => {
  test("review 2: explicit edits and other asks are never taken for 'write captions'", () => {
    const cases: [string, string | undefined][] = [
      ['add the caption "Link in bio" to tomorrow\'s posts', "append_caption"],
      ['rewrite the caption on my scheduled posts to "Hello"', "set_caption"],
      ['fix the caption on my posts: replace "teh" with "the"', "replace_caption"],
    ];
    for (const [text, action] of cases) expect([text, turn(text).action]).toEqual([text, action]);
    for (const text of ["fix all the hashtags on my posts", "redo all my posts for next week"]) expect([text, turn(text).action]).not.toEqual([text, "generate_captions"]);
  });
  test("review 2: a lone language is a patch; with the parts it keeps both; other words are not a language patch", () => {
    expect(turn("part 2 in Telugu")).toMatchObject({ kind: "patch", patch: { query: "Part 2", language: "te" } });
    expect(turn("Write them in Hindi")).toMatchObject({ kind: "patch", patch: { language: "hi" } });
    expect(turn("show my posts in Telugu").patch?.language).toBeUndefined();
  });
  test("bug 1: 'no captions … wirte captions for them and fix' writes captions on scheduled posts", () => {
    const t = turn("scheduled posts so in the attached accounts there was no captions for schduled post so wirte captions for them and fix");
    expect(t.kind).toBe("request");
    expect(t.action).toBe("generate_captions");
    expect(t.entities.statuses).toEqual(["scheduled"]);
    expect(t.entities.missingCaption).toBe(true);
  });
  test("bug 3: 'posts with part 1, part2 so rewite them' rewrites the captions of those parts", () => {
    const t = turn("there ae smoe posr with part 1 ,part2 so rewite them");
    expect(t.action).toBe("generate_captions");
    expect(t.entities.query).toBe("Part 1, 2");
    expect(t.entities.limit ?? null).toBeNull();
  });
  test("bug 4: a lone 'part 2' is a filter on the part, never an account", () => {
    for (const [text, q] of [["part 2", "Part 2"], ["only part 3 and 4", "Part 3, 4"], ["Part 02", "Part 2"], ["all parts", "Part"]] as const) {
      const t = turn(text);
      expect(t.kind).toBe("patch");
      expect(t.patch).toEqual({ query: q });
      expect(isPartsQuery(t.patch.query)).toBe(true);
    }
  });
  test("(d) a list 'with part 1, part 2 in the title' filters by part", () => {
    const t = turn("show my scheduled posts with part 1, part 2 in the title");
    expect(t.action).toBe("list");
    expect(t.entities.query).toBe("Part 1, 2 in the title");
    expect(t.entities.statuses).toEqual(["scheduled"]);
  });
  test("partsIn reads lists and leading zeros, and nothing else", () => {
    expect(partsIn("part 1 ,part2 and part 03")).toEqual([1, 2, 3]);
    expect(partsIn("parts 4, 5 & 6")).toEqual([4, 5, 6]);
    expect(partsIn("a party for my partner")).toEqual([]);
  });
  test("existing caption asks still read the same", () => {
    expect(turn("write captions for my scheduled posts that have no caption").action).toBe("generate_captions");
    expect(turn('add "Follow for more" to all scheduled captions').action).toBe("append_caption");
    expect(turn("remove the captions from tomorrow's posts").action).toBe("remove_caption");
  });
});

describe("R1598 the model never adds an account nobody typed", () => {
  test("typedAccount: typed handles and spaced display names only", () => {
    expect(typedAccount("cafe_reels", "write captions for @cafe_reels")).toBe(true);
    expect(typedAccount("annqexample", "posts on Ann Q Example please")).toBe(true);
    expect(typedAccount("annqexample", "part 2")).toBe(false);
    expect(typedAccount("cornerfinds", "part 2")).toBe(false);
  });
  test("turnFromRouter drops the model's invented accounts", () => {
    const m = { objective: "update_captions", kind: "followup", accounts: ["annqexample", "@cornerfinds"], confidence: 0.7 } as any;
    const { turn: t } = turnFromRouter(m, O, "part 2");
    const names = t.kind === "patch" ? t.patch.accountNames : t.kind === "request" ? t.entities.accountNames : undefined;
    expect(names ?? []).toEqual([]);
    const kept = turnFromRouter({ ...m, objective: "generate_missing_captions", kind: "request", accounts: ["cafe_reels"] }, O, "captions for cafe_reels").turn as any;
    expect(kept.patch?.accountNames ?? kept.entities?.accountNames).toEqual(["cafe_reels"]);
  });
});

describe("R1598 series captions", () => {
  test("Part N of M stays first and points to the next part; the last part points back to Part 1", () => {
    expect(seriesCaption("Night market tour.", "Part 2 of 10")).toBe("Part 2 of 10\n\nNight market tour.\n\nPart 3 is next. Follow so you don't miss it.");
    expect(seriesCaption("Night market tour.", "Part 10 of 10")).toBe("Part 10 of 10\n\nNight market tour.\n\nThat's the last part. Start from Part 1 on the profile.");
    expect(seriesCaption("Night market tour. Part 3 drops tomorrow.", "Part 2 of 10")).toBe("Part 2 of 10\n\nNight market tour. Part 3 drops tomorrow.");
    expect(seriesCaption("Night market tour.", null)).toBe("Night market tour.");
  });
  test("a tag from the title and the batch when the words have none", () => {
    expect(seriesTagFrom("Part 02", "Series · street-food.mp4 · 10 parts")).toBe("Part 2 of 10");
    expect(seriesTagFrom("Part 02", null)).toBeNull();
    expect(seriesTagFrom("Street food", "Series · 10 parts")).toBeNull();
  });
});

describe("R1598 held posts are said, never 'found none'", () => {
  test("unlinked destinations are named as such, with the accounts their other copies go to", () => {
    const s = previewSummaryText("Write captions", "Scheduled posts", { posts: 10, toChange: 0, blocked: 10, unlinked: { posts: 10, platforms: ["instagram"] }, restrictedNames: ["@cafetube (YouTube)"] });
    expect(s).toContain("10 posts have an Instagram destination that isn't linked to any connected account");
    expect(s).toContain("They also go to @cafetube (YouTube), which the agent doesn't have permission to manage");
    expect(s).not.toMatch(/found none/);
  });
  test("outside the chat's accounts: pickable vs barred accounts", () => {
    const s = outsidePickText("Scheduled posts", { posts: 3, picked: ["@a"], elsewhere: [{ label: "@b (Instagram)", allowed: true }, { label: "@c (YouTube)", allowed: false }] });
    expect(s).toContain("none of them go to the accounts this chat is set to (@a)");
    expect(s).toContain("They go to @b (Instagram): pick that account");
    expect(s).toContain("Some also go to @c (YouTube), which the agent isn't allowed to use yet");
  });
  test("(a) a list leads with the matching posts", () => {
    expect(heldListText("Scheduled posts", { posts: 10, outside: false, picked: [], accounts: [{ name: "@h", platform: "instagram", allowed: false }], unlinked: { posts: 0, platforms: [] } })).toBe(
      "10 posts match (scheduled posts), but they are on @h (Instagram), which the agent isn't allowed to use yet. Grant access in Review permissions to include them.",
    );
  });
  test("(b) the scheduled card: 'not selected for this chat' vs not allowed, with the platform", () => {
    const lines = restrictedLines({
      restricted: [
        { accountId: "1", handle: "@h", count: 37, platform: "instagram", reason: "not_selected" },
        { accountId: "2", handle: "@h", count: 37, platform: "youtube", reason: "not_selected" },
        { accountId: "3", handle: "@s", count: 10, platform: "instagram", reason: "not_allowed" },
      ],
      unlinked: 0,
    });
    expect(lines[0]).toBe("37 more scheduled posts are on @h (Instagram), which isn't selected for this chat.");
    expect(lines[1]).toBe("37 more scheduled posts are on @h (YouTube), which isn't selected for this chat.");
    expect(lines[2]).toBe("10 more scheduled posts are on @s (Instagram), which the agent isn't allowed to use yet.");
  });
});
