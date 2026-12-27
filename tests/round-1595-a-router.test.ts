/**
 * R1595 lane A, pure: the router rules, the account resolver, the chat's TaskState, the evaluator and the routed
 * turn's helpers. No database, no model. Handles are made up.
 */
import { describe, expect, test } from "bun:test";
import { emptyTaskState, type OutcomeSummary, type Resolution, type TaskState } from "../lib/agent/contract";
import { EMPTY } from "../lib/agent/intent-core";
import { editDistance, matchHandle, readyIds, resolutionText, resolveRefs, typoLimit, type AccountRow } from "../lib/agent/accounts/resolver-core";
import { asksPerformance, loneRefine, normalizeTypos, routeModel, routeRules, RouterModelOut, yieldsScope, type RulesInput } from "../lib/agent/router/router-core";
import { connectionsOf, connectionsText } from "../lib/agent/accounts/resolver-core";
import { unreadAboutPosts } from "../lib/agent/router/execute-core";
import { applyPatch, nextState, serializeState, parseTaskState, withResult } from "../lib/agent/state/task-state-core";
import { evaluate } from "../lib/agent/router/evaluate-core";
import { applyResolution, isCid, newCorrelationId, outcomeOf, scheduledCard } from "../lib/agent/router/execute-core";
import { keywordPlan } from "../lib/agent/planner-core";
import { previewText } from "../lib/agent/task-core";

const ROWS: AccountRow[] = [
  { id: "a1", platform: "instagram", username: "brand_main", displayName: null, status: "connected" },
  { id: "a2", platform: "instagram", username: "mytestchannel", displayName: null, status: "connected" },
  { id: "a3", platform: "youtube", username: "mytestchannel", displayName: "My Test", status: "connected" },
  { id: "a4", platform: "instagram", username: "gone_acct", displayName: null, status: "disconnected" },
];
const now = new Date("2026-12-27T06:00:00Z");
const o = { tz: "Asia/Kolkata", now };
const noCtx = (): RulesInput["ctx"] => ({ open: null, lastOp: null, lastList: null });

function chat() {
  let state: TaskState | null = null;
  return (text: string) => {
    const r = routeRules({ text, ctx: noCtx(), state, rows: ROWS, o });
    const d = r.plan?.decision;
    const e = d && (d.do === "start" || d.do === "update") ? d.entities : null;
    if (r.plan && e) state = nextState(state, { objective: r.plan.objective, patch: r.plan.route.patch, kind: r.plan.route.kind }, e, now);
    return { r, e, state };
  };
}

describe("R1595 router rules", () => {
  test("three turns narrow one retrieval: scheduled, then Instagram, then the account", () => {
    const say = chat();
    const a = say("Give me the scheduled posts");
    expect([a.r.plan?.objective, a.e?.action, a.e?.statuses]).toEqual(["retrieve_scheduled", "list", ["scheduled"]]);
    const b = say("On Instagram");
    expect([b.r.plan?.objective, b.r.plan?.route.kind, b.e?.platforms]).toEqual(["retrieve_scheduled", "refine", ["instagram"]]);
    const c = say("On mytestchanel");
    expect([c.r.plan?.objective, c.e?.platforms, c.e?.accountNames]).toEqual(["retrieve_scheduled", ["instagram"], ["mytestchanel"]]);
    expect(c.state?.turn).toBe(3);
    expect(c.state?.objective).toBe("retrieve_scheduled");
  });

  test("typos in the vocabulary are fixed; real words and handles are not", () => {
    expect(normalizeTypos("give me the schduled post of attached acccounts")).toContain("scheduled");
    expect(normalizeTypos("Unschedule all my scheduled posts")).toBe("Unschedule all my scheduled posts");
    expect(normalizeTypos("republish them")).toBe("republish them");
    expect(normalizeTypos("on mytestchannel", ["mytestchannel"])).toBe("on mytestchannel");
  });

  test("unschedule stays unschedule (R1569 regression)", () => {
    const r = routeRules({ text: "Unschedule all my scheduled posts on all dates", ctx: noCtx(), state: null, rows: ROWS, o });
    const d = r.plan?.decision;
    expect(d?.do === "start" ? d.entities.action : null).toBe("unschedule");
  });

  test("objectives the old rules misread", () => {
    const e = (t: string) => {
      const d = routeRules({ text: t, ctx: noCtx(), state: null, rows: ROWS, o }).plan?.decision;
      return d && d.do === "start" ? d.entities : null;
    };
    expect(e("Generate hashtags for all scheduled Instagram reels")?.action).toBe("generate_hashtags");
    expect(e("Generate hashtags for my scheduled reels")?.action).toBe("generate_hashtags");
    // R1568: "my hashtags" are the saved ones.
    expect(e("Add my hashtags to tomorrow's Instagram posts")?.action).toBe("add_hashtags");
    const cta = e("Add a website CTA to all scheduled posts this week");
    expect([cta?.action, cta?.text, cta?.brief]).toEqual(["append_caption", null, "website CTA"]);
    expect(e("Change all scheduled posts to 8 AM")?.action).toBe("reschedule");
    expect(e("Spread all scheduled reels across one reel per day")?.action).toBe("redistribute");
    expect(e("Check whether two posts are scheduled on the same day")?.action).toBe("check_schedule");
  });

  test("open questions and new content are left to the model or the planner", () => {
    for (const t of ["write a reel script about coffee", "Make drafts from my best performing posts"]) {
      const r = routeRules({ text: t, ctx: noCtx(), state: null, rows: ROWS, o });
      expect([t, r.plan?.answer ?? null]).toEqual([t, null]);
    }
  });

  test("REVIEW2 S2: performance questions are analytics, account questions manage_connections; never a list", () => {
    for (const t of ["Explain why my videos are underperforming", "Which of my posts are underperforming?"]) {
      const r = routeRules({ text: t, ctx: noCtx(), state: null, rows: ROWS, o });
      expect([t, r.plan?.answer, r.plan?.objective]).toEqual([t, "analytics", "analytics"]);
    }
    for (const t of ["Reconnect my Instagram", "Which accounts are connected?"]) expect([t, routeRules({ text: t, ctx: noCtx(), state: null, rows: ROWS, o }).plan?.answer]).toEqual([t, "manage_connections"]);
    for (const t of ["Show my best performing posts", "Make drafts from my best performing posts", "Add hashtags to my weakest posts"]) expect([t, asksPerformance(t)]).toEqual([t, false]);
    const m = RouterModelOut.parse({ objective: "analytics", kind: "request" });
    expect(routeModel({ text: "how are my reels doing", ctx: noCtx(), state: null, rows: ROWS, o }, m)?.answer).toBe("analytics");
    expect(routeModel({ text: "make drafts from what did best", ctx: noCtx(), state: null, rows: ROWS, o }, m)?.answer).toBeUndefined();
    expect(routeModel({ text: "reconnect it", ctx: noCtx(), state: null, rows: ROWS, o }, RouterModelOut.parse({ objective: "manage_connections", kind: "request" }))?.answer).toBe("manage_connections");
  });

  test("REVIEW2 B1: quoted text, #tags, links and @handles are never typo-fixed; slots keep the typed words", () => {
    expect(normalizeTypos("Add 'Watch the full video' to my schduled posts")).toBe("Add 'Watch the full video' to my scheduled posts");
    expect(normalizeTypos("add #video #draft to scheduled reels")).toBe("add #video #draft to scheduled reels");
    expect(normalizeTypos("Change the caption to 'Final draft of the video'")).toBe("Change the caption to 'Final draft of the video'");
    expect(normalizeTypos("add https://site.com/video to captions")).toBe("add https://site.com/video to captions");
    expect(normalizeTypos("add the video to my drafts")).toBe("add the video to my drafts");
    const text = (t: string) => {
      const d = routeRules({ text: t, ctx: noCtx(), state: null, rows: ROWS, o }).plan?.decision;
      return d && (d.do === "start" || d.do === "update") ? d.entities : null;
    };
    expect(text("Add 'Watch the full video' to my scheduled posts")?.text).toBe("Watch the full video");
    expect(text('Add "Final draft of the video" to my schduled captions')?.text).toBe("Final draft of the video");
    expect(text("add #video #draft to scheduled reels")?.tags).toEqual(["#video", "#draft"]);
    // The answer to "what should it say?" is kept exactly as typed.
    const open = { id: "t1", status: "awaiting_clarification", entities: { ...EMPTY, action: "append_caption", statuses: ["scheduled"], allDates: true }, operationId: null } as unknown as NonNullable<RulesInput["ctx"]["open"]>;
    const ans = routeRules({ text: "Watch the full video, captions in bio", ctx: { ...noCtx(), open }, state: null, rows: ROWS, o }).plan?.decision;
    expect(ans && (ans.do === "update" || ans.do === "start") ? ans.entities.text : null).toBe("Watch the full video, captions in bio");
  });

  test("REVIEW2 N4: inside a request a bare word is an account only when exact and not an everyday word", () => {
    const rows: AccountRow[] = [...ROWS, { id: "w1", platform: "instagram", username: "week", displayName: null, status: "connected" }];
    const d = routeRules({ text: "Change all scheduled posts this week to 8 AM", ctx: noCtx(), state: null, rows, o }).plan?.decision;
    expect(d && d.do === "start" ? d.entities.accountNames ?? null : "x").toBeNull();
    const t = routeRules({ text: "Give me scheduled posts for brand_mian", ctx: noCtx(), state: null, rows, o }).plan?.decision;
    expect(t && t.do === "start" ? t.entities.accountNames : null).toEqual(["brand_mian"]);
  });

  test("a lone account or platform is a refinement", () => {
    expect(loneRefine("On Instagram", ROWS)).toEqual({ handles: [], platforms: ["instagram"] });
    expect(loneRefine("on @mytestchannel", ROWS)?.handles).toEqual(["mytestchannel"]);
    expect(loneRefine("on tomorrow", ROWS)).toBeNull();
  });

  test("'only Instagram' narrows posts work; 'use only' still moves the chat's accounts", () => {
    expect(yieldsScope("only instagram", "retrieve_scheduled")).toBe(true);
    expect(yieldsScope("use only instagram", "retrieve_scheduled")).toBe(false);
    expect(yieldsScope("only instagram", null)).toBe(false);
    expect(yieldsScope("only instagram", "create_content")).toBe(false);
  });
});

describe("R1595 account resolver", () => {
  const limits = { accounts: ["a1", "a3"], platforms: [] } as never;
  const scope = { limits, pick: null };

  test("edit distance and the typo limit", () => {
    expect(editDistance("mytestchanel", "mytestchannel")).toBe(1);
    expect(editDistance("ab", "ba")).toBe(1);
    expect([typoLimit("abcde"), typoLimit("abcdef")]).toEqual([1, 2]);
    expect(matchHandle("brand_mian", ROWS).kind).toBe("typo");
    expect(matchHandle("zzzzzzzz", ROWS).kind).toBe("none");
  });

  test("a typo on a ready account says what it matched", () => {
    const r = resolveRefs(ROWS, [{ kind: "handle", text: "brand_mian" }], scope);
    expect([r.status, readyIds(r)]).toEqual(["resolved", ["a1"]]);
    expect(resolutionText(r)).toBe("Showing @brand_main (closest match to 'brand_mian').");
  });

  test("one handle on two platforms is one account name: both come back, an explicit handle never broadens", () => {
    const r = resolveRefs(ROWS, [{ kind: "handle", text: "mytestchannel" }], scope);
    expect(r.accounts.map((a) => [a.id, a.state])).toEqual([["a2", "not_selected"], ["a3", "ready"]]);
    expect(r.restricted).toBeUndefined();
    const ig = resolveRefs(ROWS, [{ kind: "handle", text: "mytestchannel" }, { kind: "platform", platform: "instagram" }], scope);
    expect(ig.accounts.map((a) => a.id)).toEqual(["a2"]);
  });

  test("REVIEW2 N1/N2/N13: the shorter name sets the typo limit, two close names ask, a missing name is still said", () => {
    expect(typoLimit("brandm", "brand")).toBe(1);
    const rows: AccountRow[] = [
      { id: "c1", platform: "instagram", username: "sunset_cafe", displayName: null, status: "connected" },
      { id: "c2", platform: "instagram", username: "sunset_cafes", displayName: null, status: "connected" },
    ];
    const s = { limits: null, pick: null };
    const r = resolveRefs(rows, [{ kind: "handle", text: "sunset_caf" }], s);
    expect([r.status, r.candidates?.map((a) => a.id).sort()]).toEqual(["ambiguous", ["c1", "c2"]]);
    const both = resolveRefs(rows, [{ kind: "handle", text: "sunset_caf" }, { kind: "handle", text: "zzqqxxyy" }], s);
    expect(both.status).toBe("ambiguous");
    expect(resolutionText(both)).toContain("Which account did you mean");
    expect(resolutionText(both)).toContain("@zzqqxxyy");
  });

  test("REVIEW2 S2: connections list every named account with its fix, disconnected included", () => {
    const r = connectionsOf(ROWS, [{ kind: "platform", platform: "instagram" }], { limits: null, pick: null });
    expect(r.accounts.map((a) => [a.id, a.state])).toEqual([["a1", "ready"], ["a2", "ready"], ["a4", "not_connected"]]);
    expect(connectionsText(r, ["instagram"])).toContain("@gone_acct is disconnected");
  });

  test("not found names the nearest; a disconnected account is said as such", () => {
    const none = resolveRefs(ROWS, [{ kind: "handle", text: "qqqqqqqq" }], scope);
    expect(none.status).toBe("unresolved");
    expect(resolutionText(none)).toContain("I couldn't find a connected account called @qqqqqqqq");
    const gone = resolveRefs(ROWS, [{ kind: "handle", text: "gone_acct" }], scope);
    expect(gone.accounts[0]?.state).toBe("not_connected");
    expect(resolutionText(gone)).toContain("disconnected");
  });

  test("no handle: the agent-permitted set, the rest restricted, never auto-granted", () => {
    const r = resolveRefs(ROWS, [{ kind: "selected" }], scope);
    expect(readyIds(r)).toEqual(["a1", "a3"]);
    expect(r.restricted?.map((a) => a.id)).toEqual(["a2"]);
    const picked = resolveRefs(ROWS, [{ kind: "selected" }], { limits, pick: ["a3"] });
    expect(readyIds(picked)).toEqual(["a3"]);
  });

  test("applyResolution: a held account stops the turn, a typo is replaced by the real handle", () => {
    const held = applyResolution({ ...EMPTY, action: "list", accountNames: ["mytestchannel"], platforms: ["instagram"] }, resolveRefs(ROWS, [{ kind: "handle", text: "mytestchannel", platform: "instagram" }], scope));
    expect(held.hold?.accounts.map((a) => [a.id, a.action])).toEqual([["a2", "grant_access"]]);
    expect(held.hold?.text).toContain("isn't allowed");
    const typo = applyResolution({ ...EMPTY, action: "list", accountNames: ["brand_mian"] }, resolveRefs(ROWS, [{ kind: "handle", text: "brand_mian" }], scope));
    expect([typo.hold, typo.e.accountNames, typo.note]).toEqual([null, ["brand_main"], "Showing @brand_main (closest match to 'brand_mian')."]);
    const plain = applyResolution({ ...EMPTY, action: "list" }, resolveRefs(ROWS, [{ kind: "selected" }], scope));
    expect([plain.hold, plain.note]).toEqual([null, ""]);
  });
});

describe("R1595 task state", () => {
  test("a field set to null clears it, an absent one keeps it", () => {
    const s: TaskState = { ...emptyTaskState(now), platforms: ["instagram"], statuses: ["pending"] };
    const out = applyPatch(s, { platforms: null });
    expect([out.platforms, out.statuses]).toEqual([undefined, ["pending"]]);
  });

  test("a new objective drops the last retrieval; a refinement keeps the objective", () => {
    const first = withResult(nextState(null, { objective: "retrieve_scheduled", patch: {}, kind: "new" }, { ...EMPTY, action: "list", statuses: ["scheduled"] }, now), outcome("retrieve_scheduled"), { targetIds: ["t1"] });
    expect(first.targetIds).toEqual(["t1"]);
    const refined = nextState(first, { objective: "retrieve_scheduled", patch: { platforms: ["instagram"] }, kind: "refine" }, { ...EMPTY, action: "list", statuses: ["scheduled"], platforms: ["instagram"] }, now, "abcdef123456");
    expect([refined.objective, refined.platforms, refined.targetIds, refined.turn, refined.correlationId]).toEqual(["retrieve_scheduled", ["instagram"], undefined, 2, "abcdef123456"]);
    const other = nextState(refined, { objective: "generate_hashtags", patch: {}, kind: "new" }, null, now);
    expect([other.objective, other.platforms, other.lastResult]).toEqual(["generate_hashtags", undefined, undefined]);
  });

  test("what is stored always parses back; bad JSON is a fresh chat", () => {
    const s = nextState(null, { objective: "retrieve_scheduled", patch: {}, kind: "new" }, { ...EMPTY, action: "list" }, now);
    expect(parseTaskState(serializeState(s))).toEqual(s);
    expect(parseTaskState("{nope")).toBeNull();
    expect(parseTaskState(JSON.stringify({ v: 2 }))).toBeNull();
  });
});

const outcome = (objective: OutcomeSummary["objective"], p: Partial<OutcomeSummary> = {}): OutcomeSummary => ({ objective, status: "done", empty: null, inspected: 1, changed: 0, preserved: 0, blocked: 0, failed: 0, operationId: null, at: now.toISOString(), ...p });

describe("R1595 evaluator and outcomes", () => {
  const s = emptyTaskState(now);
  test("a failed read is retried at most twice; a mutation never", () => {
    expect(evaluate(s, outcome("retrieve_scheduled"), 0)).toEqual({ ok: true });
    expect(evaluate(s, outcome("retrieve_scheduled", { status: "failed", empty: "query_failed" }), 0).retry).toBe("read");
    expect(evaluate(s, outcome("retrieve_scheduled", { status: "failed", empty: "query_failed" }), 2).retry).toBe("none");
    expect(evaluate(s, outcome("reschedule", { status: "failed", changed: 3, operationId: "op" }), 0)).toMatchObject({ ok: false, retry: "none", reason: "mutation_not_retried" });
  });

  test("outcomeOf maps task statuses and never says 'nothing to change' over held posts", () => {
    expect(outcomeOf("update_captions", { status: "awaiting_approval", inspected: 4, operationId: "op" }, now).status).toBe("waiting_approval");
    const held = outcomeOf("update_captions", { status: "needs_permission", inspected: 4, blocked: 4 }, now);
    expect([held.status, held.empty]).toEqual(["blocked", "access_restricted"]);
    expect(outcomeOf("retrieve_scheduled", { status: "completed", inspected: 0 }, now)).toMatchObject({ status: "empty", empty: "no_posts" });
    expect(outcomeOf("retrieve_scheduled", { status: "completed", inspected: 5 }, now)).toMatchObject({ status: "done", empty: null });
  });

  test("REVIEW2 S8: failed and unreadable rows are never 'all captioned'", () => {
    const at = new Date();
    expect(outcomeOf("generate_missing_captions", { status: "completed", inspected: 4, failed: 4 }, at).empty).toBe("generation_failed");
    expect(outcomeOf("generate_missing_captions", { status: "completed", inspected: 3, cannot: 3 }, at).empty).toBe("cannot_analyze");
    expect(outcomeOf("generate_missing_captions", { status: "completed", inspected: 3 }, at).empty).toBe("all_captioned");
  });

  test("a scheduled card for a named account lists no other account", () => {
    const page = { rows: [], total: 0, nextCursor: null, restricted: [{ accountId: "a2", handle: "mytestchannel", count: 3 }], unlinked: 2 };
    const named: Resolution = { status: "resolved", accounts: [], refs: [{ kind: "handle", text: "brand_main" }] };
    const any: Resolution = { status: "resolved", accounts: [], refs: [{ kind: "selected" }] };
    expect([scheduledCard(page, named).restricted, scheduledCard(page, named).unlinked]).toEqual([[], 0]);
    expect(scheduledCard(page, any).restricted).toHaveLength(1);
  });

  test("correlation ids fit the log pattern", () => {
    const id = newCorrelationId();
    expect(isCid(id)).toBe(true);
    expect(/^[A-Za-z0-9_-]{8,64}$/.test(id)).toBe(true);
    expect(isCid("bad id")).toBe(false);
  });
});

describe("R1595 planner and preview", () => {
  test("with no file, words about posts already made never ask for an upload", () => {
    const ctx = { media: [], accounts: [], tz: "UTC", now } as never;
    expect(keywordPlan("you can schedule them from the calendar", ctx).questions).not.toContain("Attach the video or photo you want to post, then send this again.");
    expect(keywordPlan("post this to instagram now", ctx).questions).toContain("Attach the video or photo you want to post, then send this again.");
  });

  test("REVIEW2 S1: unread posts wording is answered, making something new is the planner's", () => {
    expect(unreadAboutPosts("fix the words on my upcoming reels pls")).toBe(true);
    expect(unreadAboutPosts("Attach the video to my scheduled posts")).toBe(true);
    expect(unreadAboutPosts("create a new reel about coffee")).toBe(false);
  });

  test("previewText keeps its signature and B's counting", () => {
    expect(previewText("Add the CTA", "Scheduled posts", 4, 0)).toContain("none of them needs this change");
    expect(previewText("Move them", "Scheduled posts", 6, 0, { blocked: 6, moves: true, restrictedNames: ["@mytestchannel"] })).toContain("(@mytestchannel)");
  });
});
