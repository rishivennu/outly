/** R1475: the day-1 feedback rules (who is asked and when), the body limits and the saved card state. */
import { describe, expect, test } from "bun:test";
import { FEEDBACK_AFTER_MS, FEEDBACK_COMMENT_MAX, FEEDBACK_RATINGS, FEEDBACK_TAGS, FeedbackBody, parseTags, ratingLabel, shouldAsk, tagLabel } from "../lib/feedback-core";
import { parseUiPrefs, serializeUiPrefs, type UiPrefs } from "../lib/nav-config";

const now = Date.parse("2026-12-12T12:00:00.000Z");
const ago = (ms: number) => new Date(now - ms);
const at = "2026-12-12T00:00:00.000Z";
const ask = (o: Partial<Parameters<typeof shouldAsk>[0]> = {}) => shouldAsk({ joinedAt: ago(FEEDBACK_AFTER_MS), now, prefs: { v: 1 }, ...o });

describe("R1475 shouldAsk", () => {
  test("a day old to the millisecond: asked", () => {
    expect(ask()).toBe(true);
    expect(ask({ joinedAt: ago(30 * FEEDBACK_AFTER_MS) })).toBe(true);
  });
  test("younger than a day: not yet", () => {
    expect(ask({ joinedAt: ago(FEEDBACK_AFTER_MS - 1) })).toBe(false);
    expect(ask({ joinedAt: ago(0) })).toBe(false);
  });
  test("accepts an ISO string for joinedAt", () => {
    expect(ask({ joinedAt: ago(FEEDBACK_AFTER_MS + 1).toISOString() })).toBe(true);
  });
  test("a missing or broken join date never asks", () => {
    expect(ask({ joinedAt: null })).toBe(false);
    expect(ask({ joinedAt: "not a date" })).toBe(false);
  });
  test("answered or closed before: never again", () => {
    expect(ask({ prefs: { v: 1, feedback: { state: "done", at } } })).toBe(false);
    expect(ask({ prefs: { v: 1, feedback: { state: "dismissed", at } } })).toBe(false);
  });
  test("an admin viewing as the person, or a team member: never", () => {
    expect(ask({ viewing: { adminId: "a" } })).toBe(false);
    expect(ask({ actor: { id: "m" } })).toBe(false);
    expect(ask({ viewing: null, actor: null })).toBe(true);
  });
  test("the 24 hour rule is exactly a day", () => {
    expect(FEEDBACK_AFTER_MS).toBe(86_400_000);
  });
});

describe("R1475 FeedbackBody", () => {
  test("a rating alone is enough; defaults fill in", () => {
    expect(FeedbackBody.parse({ rating: 4 })).toEqual({ rating: 4, tags: [], comment: "", source: "web" });
  });
  test("rating must be a whole number from 1 to 5", () => {
    for (const rating of [0, 6, 2.5, -1, "3", null]) expect(FeedbackBody.safeParse({ rating }).success).toBe(false);
    for (const rating of [1, 2, 3, 4, 5]) expect(FeedbackBody.safeParse({ rating }).success).toBe(true);
    expect(FeedbackBody.safeParse({}).success).toBe(false);
  });
  test("tags come from the allowlist only, at most six", () => {
    expect(FeedbackBody.safeParse({ rating: 3, tags: ["more-platforms", "faster-uploads"] }).success).toBe(true);
    expect(FeedbackBody.safeParse({ rating: 3, tags: ["free-money"] }).success).toBe(false);
    expect(FeedbackBody.safeParse({ rating: 3, tags: FEEDBACK_TAGS.map((t) => t.id) }).success).toBe(true);
    expect(FeedbackBody.safeParse({ rating: 3, tags: [...FEEDBACK_TAGS.map((t) => t.id), "more-platforms"] }).success).toBe(false);
  });
  test("six presets, each with a label", () => {
    expect(FEEDBACK_TAGS.length).toBe(6);
    for (const t of FEEDBACK_TAGS) expect(t.label.length).toBeGreaterThan(3);
  });
  test("comment is trimmed and capped at 500 characters", () => {
    expect(FeedbackBody.parse({ rating: 5, comment: "  love it  " }).comment).toBe("love it");
    expect(FeedbackBody.safeParse({ rating: 5, comment: "x".repeat(FEEDBACK_COMMENT_MAX) }).success).toBe(true);
    const long = FeedbackBody.safeParse({ rating: 5, comment: "x".repeat(FEEDBACK_COMMENT_MAX + 1) });
    expect(long.success).toBe(false);
    expect(long.error?.issues[0]?.message).toContain("500");
    expect(FeedbackBody.parse({ rating: 5, comment: ` ${"x".repeat(FEEDBACK_COMMENT_MAX)} ` }).comment.length).toBe(FEEDBACK_COMMENT_MAX);
  });
  test("unknown keys and a bad source are refused", () => {
    expect(FeedbackBody.safeParse({ rating: 3, userId: "someone-else" }).success).toBe(false);
    expect(FeedbackBody.safeParse({ rating: 3, source: "email" }).success).toBe(false);
    expect(FeedbackBody.parse({ rating: 3, source: "app" }).source).toBe("app");
  });
});

describe("R1475 labels and stored tags", () => {
  test("five ratings with words for screen readers", () => {
    expect(FEEDBACK_RATINGS.map((r) => r.label)).toEqual(["Very poor", "Poor", "Okay", "Good", "Great"]);
    expect(ratingLabel(5)).toBe("Great");
    expect(tagLabel("clearer-pricing")).toBe("Clearer pricing");
  });
  test("parseTags keeps known ids only and survives junk", () => {
    expect(parseTags('["more-platforms","nope",3]')).toEqual(["more-platforms"]);
    for (const raw of [null, undefined, "", "{", '{"a":1}']) expect(parseTags(raw)).toEqual([]);
  });
});

describe("R1475 UiPrefs.feedback", () => {
  test("keeps a done or dismissed state", () => {
    expect(parseUiPrefs(JSON.stringify({ v: 1, feedback: { state: "done", at } })).feedback).toEqual({ state: "done", at });
    expect(parseUiPrefs(JSON.stringify({ v: 1, feedback: { state: "dismissed" } })).feedback).toEqual({ state: "dismissed", at: "" });
  });
  test("drops an unknown state", () => {
    expect(parseUiPrefs(JSON.stringify({ v: 1, feedback: { state: "maybe", at } }))).toEqual({ v: 1 });
    expect(parseUiPrefs(JSON.stringify({ v: 1, feedback: "done" }))).toEqual({ v: 1 });
  });
  test("round-trips alongside the nav prefs", () => {
    const p: UiPrefs = { v: 1, nav: "dock", navTried: true, feedback: { state: "done", at } };
    expect(parseUiPrefs(serializeUiPrefs(p))).toEqual(p);
  });
});
