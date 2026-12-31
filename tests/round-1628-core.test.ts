/**
 * R1628: the parts of the agent core that need no database: what a message asks for, what a kind of change may write,
 * who may do it on which account, how a model's answer is read, and what the cards show.
 */
import { describe, expect, test } from "bun:test";
import { accessText, deniedIn, needOf, readOnce } from "../lib/agent/access-need-core";
import { matchHandle, resolveRefs, stateOf, type AccountRow } from "../lib/agent/accounts/resolver-core";
import { fits, languageOfWord, rewriteAsk, targetLanguageIn, wants } from "../lib/agent/captions/rewrite-ask-core";
import { ACTIONS, EMPTY, type Entities } from "../lib/agent/intent-core";
import { agentMayDo, mayWrite, permOf } from "../lib/agent/operations-core";
import { readRouterOut, routeModel, routeRules } from "../lib/agent/router/router-core";
import { parsePermissions } from "../lib/agent/settings-core";
import { ChangesQuery, TaskAccessBody, TaskEditBody } from "../lib/agent/route-core";
import type { AccessNeed, ChangeLine, OperationView, TaskView } from "../lib/agent/views";
import { accessFixed, accessRows, approveMiss, approveView, canAllow, cardKind, changeStatus, countRows, futureLabel, headerStatus, isTaskMoving, missMoved, pressedOn, reviewGroups, unsavedIssues, untouchedLine, writingOf } from "../components/agent/task-card-core";
import { activeWork, stoppableTask, taskShape, taskSummary } from "../components/agent/workspace-core";

const o = { tz: "Asia/Kolkata", now: new Date("2026-12-30T12:45:00Z") };
const rows: AccountRow[] = [
  { id: "ig1", platform: "instagram", username: "@brightmindstelugu", displayName: null, status: "connected" },
  { id: "yt1", platform: "youtube", username: "@brightmindstelugu", displayName: "Bright Minds Telugu", status: "connected" },
  { id: "ig2", platform: "instagram", username: "@studio_one", displayName: "Studio One", status: "connected" },
];
const ctx = { open: null, lastOp: null, lastList: null, prefs: null } as never;
const route = (text: string) => routeRules({ text, ctx, state: null, rows, o } as never);
const startOf = (text: string): Entities | null => {
  const d = route(text).plan?.decision as { do: string; entities?: Entities } | undefined;
  return d?.do === "start" ? d.entities! : null;
};

describe("R1628 what the message asks for", () => {
  test("captions in Tenglish, however it is typed, is a caption rewrite and never a move or a list", () => {
    for (const t of [
      "change all schdeule captions int o tenglsih",
      "no change captions of schduled post to tenglish",
      "change captions of schduled posts to tenglish",
      "Change scheduled captions to Tenglish",
      "Convert my scheduled captions into Tenglish",
      "translate all scheduled captions to tenglish",
    ]) {
      const e = startOf(t);
      expect([t, e?.action, e?.into, e?.statuses]).toEqual([t, "rewrite_captions", "te-Latn", ["scheduled"]]);
    }
    const all = startOf("edit all captions to tenglsih using the caption engine");
    expect([all?.action, all?.into]).toEqual(["rewrite_captions", "te-Latn"]);
  });
  test("a style is a rewrite too, and other requests stay what they were", () => {
    expect(startOf("make the captions funnier")?.action).toBe("rewrite_captions");
    expect(startOf("Move all my scheduled posts to 8 AM")?.action).toBe("reschedule");
    expect(startOf("Add \"Link in bio\" to my scheduled captions")?.action).toBe("append_caption");
    expect(startOf("Show my scheduled posts")?.action).toBe("list");
    expect(rewriteAsk("show my tenglish captions")).toBe(null);
  });
  test("a language survives a typo; an ordinary word is not one", () => {
    for (const w of ["tenglish", "tenglsih", "Telugu", "hinglish"]) expect(languageOfWord(w)).toBeTruthy();
    for (const w of ["english-ish-post", "tonight", "captions", "schedule"]) expect(languageOfWord(w)).toBe(null);
    expect(targetLanguageIn("change the captions from english to tenglish")).toBe("te-Latn");
  });
  test("a multi-word account name is one account, on the platforms that have it", () => {
    const e = startOf("Show posts on Bright Minds Telugu");
    expect(e?.action).toBe("list");
    expect(e?.accountNames).toEqual(["brightmindstelugu"]);
  });
  test("a wrong tool can't be picked for a message: the gate is the same for rules and model", () => {
    const caption = wants("change captions of scheduled posts to tenglish");
    for (const a of ["reschedule", "redistribute", "unschedule", "retry_failed", "list", "check_schedule"] as const) expect([a, fits(a, caption)]).toEqual([a, false]);
    expect(fits("rewrite_captions", caption)).toBe(true);
    const move = wants("move all scheduled posts to 8 AM");
    for (const a of ["rewrite_captions", "append_caption", "generate_captions"] as const) expect([a, fits(a, move)]).toEqual([a, false]);
    expect(fits("reschedule", move)).toBe(true);
  });
  test("the model can't add hashtags or a style nobody asked for", () => {
    const said = (text: string, x: object) => {
      const m = readRouterOut({ objective: "rewrite_captions", kind: "request", action: "rewrite_captions", confidence: 1, ...x })!;
      const p = routeModel({ text, ctx: { open: null, lastOp: null, lastList: null }, state: null, rows: [], o: { tz: "UTC", now: new Date() } } as never, m);
      const d = p?.decision as { entities?: Entities } | undefined;
      return [d?.entities?.into ?? null, d?.entities?.style ?? null, !!d?.entities?.withTags];
    };
    expect(said("change all schdeule captions int o tenglsih", { language: "Tenglish", style: "as typed", withTags: true })).toEqual(["te-Latn", null, false]);
    expect(said("edit all captions to tenglsih using the caption engine", { language: "Tenglish", style: "using the caption engine" })).toEqual(["te-Latn", null, false]);
    expect(said("make the scheduled captions sound warmer, hashtags too", { style: "warmer", withTags: true })).toEqual([null, "warmer", true]);
  });

  test("one bad field in the model's answer no longer throws the rest away", () => {
    const r = readRouterOut({ kind: "request", objective: "rewrite_captions", action: "rewrite_captions", statuses: "scheduled", platforms: "null", accountNames: "", language: "tenglish", confidence: "high" });
    expect(r?.action).toBe("rewrite_captions");
    expect(r?.statuses).toEqual(["scheduled"]);
    expect(r?.platforms ?? null).toBe(null);
    expect(readRouterOut({ note: "hello" })).toBe(null);
    expect(readRouterOut("change it")).toBe(null);
  });
});

describe("R1628 each kind of change writes its own fields and nothing else", () => {
  test("a caption change can never touch a time, a status, publishing or an account", () => {
    for (const a of ["rewrite_captions", "append_caption", "set_caption", "generate_captions", "add_hashtags", "set_title"] as const) {
      for (const f of ["scheduledAt", "status", "publish", "socialAccountId", "mediaId"]) expect([a, f, mayWrite(a, f)]).toEqual([a, f, false]);
      expect(permOf(a)).toBe("edit_captions");
    }
    for (const a of ["reschedule", "redistribute", "unschedule"] as const) {
      expect(mayWrite(a, "caption")).toBe(false);
      expect(permOf(a)).toBe("schedule");
    }
    expect(permOf("retry_failed")).toBe("publish");
    expect(permOf("list")).toBe("read");
  });
  test("a rewrite touches hashtags only when they were asked for", () => {
    expect(mayWrite("rewrite_captions", "caption")).toBe(true);
    expect(mayWrite("rewrite_captions", "hashtags")).toBe(false);
    expect(mayWrite("rewrite_captions", "hashtags", { withTags: true })).toBe(true);
    expect(mayWrite("rewrite_captions", "scheduledAt", { withTags: true })).toBe(false);
  });
  test("an action nobody described may write nothing", () => {
    expect(mayWrite("drop_table", "caption")).toBe(false);
    expect(mayWrite("toString", "caption")).toBe(false);
    for (const a of ACTIONS) expect(typeof permOf(a)).toBe("string");
  });
});

describe("R1628 permission per kind of change, per account", () => {
  const limits = { accounts: ["ig1"], platforms: [], grants: { yt1: ["edit_captions" as const] } };
  const yt = { id: "yt1", platform: "youtube" };
  test("allowed for captions is not allowed for times, publishing or anything else", () => {
    expect(agentMayDo(null, limits, yt, "edit_captions")).toBe(true);
    expect(agentMayDo(null, limits, yt, "read")).toBe(true);
    for (const op of ["schedule", "publish", "delete", "reply"] as const) expect([op, agentMayDo(null, limits, yt, op)]).toEqual([op, false]);
    expect(agentMayDo(null, limits, { id: "ig1", platform: "instagram" }, "schedule")).toBe(true);
    expect(agentMayDo(null, limits, { id: "ig2", platform: "instagram" }, "edit_captions")).toBe(false);
  });
  test("a one-time yes is for its accounts and its kind of change", () => {
    const once = { op: "edit_captions" as const, accounts: ["ig2"] };
    expect(agentMayDo(null, limits, { id: "ig2", platform: "instagram" }, "edit_captions", once)).toBe(true);
    expect(agentMayDo(null, limits, { id: "ig2", platform: "instagram" }, "schedule", once)).toBe(false);
    expect(readOnce({ _once: once }, "edit_captions")).toEqual(once);
    expect(readOnce({ _once: once }, "schedule")).toBe(null);
    expect(readOnce({ _once: { op: "edit_captions" } }, "edit_captions")).toBe(null);
  });
  test("a member's own scope comes before any grant", () => {
    expect(agentMayDo(["ig1"], limits, yt, "edit_captions")).toBe(false);
    expect(agentMayDo(["ig1"], limits, yt, "edit_captions", { op: "edit_captions", accounts: ["yt1"] })).toBe(false);
  });
  test("stored grants are read, and rubbish in them grants nothing", () => {
    expect(parsePermissions(JSON.stringify({ grants: { a: ["edit_captions"] } })).grants).toEqual({ a: ["edit_captions"] });
    expect(parsePermissions(JSON.stringify({ grants: { a: ["everything"] } })).grants?.a ?? null).toBe(null);
  });
});

describe("R1628 connected without permission is not the same as not selected, expired or disconnected", () => {
  const scope = { limits: { accounts: ["ig2"], platforms: [] }, pick: null, op: "edit_captions" } as never;
  test("each state has its own next step", () => {
    expect(stateOf(rows[0]!, scope)).toMatchObject({ state: "agent_denied", action: "grant_access" });
    expect(stateOf({ ...rows[2]!, status: "needs_reconnect" }, scope)).toMatchObject({ state: "needs_reconnect", action: "reconnect" });
    expect(stateOf({ ...rows[2]!, status: "disconnected" }, scope)).toMatchObject({ state: "not_connected", action: "connect" });
    expect(stateOf(rows[2]!, scope).state).toBe("ready");
  });
  test("one name on two platforms is both of them; the platform picks one", () => {
    expect(matchHandle("@brightmindstelugu", rows)).toMatchObject({ kind: "exact" });
    const both = resolveRefs(rows, [{ kind: "handle", text: "brightmindstelugu" }] as never, scope);
    expect(both.accounts.map((a) => a.id).sort()).toEqual(["ig1", "yt1"]);
    const one = resolveRefs(rows, [{ kind: "handle", text: "brightmindstelugu", platform: "youtube" }] as never, scope);
    expect(one.accounts.map((a) => a.id)).toEqual(["yt1"]);
  });
  test("only the accounts of the request are asked for, in the words of the request", () => {
    const r = resolveRefs(rows, [{ kind: "handle", text: "brightmindstelugu", platform: "instagram" }] as never, scope);
    const e = { ...EMPTY, action: "rewrite_captions", into: "te-Latn", statuses: ["scheduled"] } as Entities;
    const need = needOf(e, "x", deniedIn(r, true))!;
    expect(need.accounts.map((a) => a.id)).toEqual(["ig1"]);
    expect(need.op).toBe("edit_captions");
    expect(need.what).toBe("Rewrite scheduled captions in Tenglish");
    expect(need.unchanged).toEqual(["publishing dates", "media"]);
    expect(needOf(e, "x", [])).toBe(null);
    const text = accessText(need);
    expect(text).toContain("permission to edit captions on @brightmindstelugu");
    expect(accessText(need, { canGrant: false })).toContain("Ask the owner or a manager");
    expect(accessText({ ...need, accounts: [{ ...need.accounts[0]!, state: "expired" }] })).toContain("needs reconnecting");
  });
});

describe("R1628 the route bodies", () => {
  test("access: one task, future tasks, or look again; nothing else", () => {
    expect(TaskAccessBody.safeParse({ mode: "once", accountIds: ["a"] }).success).toBe(true);
    expect(TaskAccessBody.safeParse({ mode: "recheck" }).success).toBe(true);
    expect(TaskAccessBody.safeParse({ mode: "always" }).success).toBe(false);
  });
  test("an edit names one caption or one post", () => {
    expect(TaskEditBody.safeParse({ rowId: "r", after: "hi" }).success).toBe(true);
    expect(TaskEditBody.safeParse({ postId: "p", selected: false }).success).toBe(true);
    expect(TaskEditBody.safeParse({ after: "hi" }).success).toBe(false);
    expect(ChangesQuery.safeParse({ platform: "youtube", take: "20" }).success).toBe(true);
    expect(ChangesQuery.safeParse({ platform: "myspace" }).success).toBe(false);
  });
});

/* ------------------------------------------------------------------ the cards */

const need: AccessNeed = {
  op: "edit_captions",
  action: "rewrite_captions",
  what: "Rewrite scheduled captions in Tenglish",
  unchanged: ["publishing dates", "media"],
  accounts: [
    { id: "ig1", platform: "instagram", handle: "@brightmindstelugu", name: null, state: "agent_denied", required: true },
    { id: "yt1", platform: "youtube", handle: "@brightmindstelugu", name: null, state: "expired", required: true },
  ],
};
const op = (x: Partial<OperationView> = {}): OperationView =>
  ({ id: "op1", kind: "rewrite_captions", what: "Rewrite scheduled captions in Tenglish", scope: "", risk: "reversible", status: "preview", counts: { posts: 4, total: 4, done: 0, pending: 4, changed: 0, already: 0, flagged: 0, skipped: 0, failed: 0 }, platforms: ["instagram"], accounts: [], unchanged: [], examples: [], canUndo: false, canRetry: false, undo: null, truncated: false, rev: "2026-12-30T00:00:00.000Z", createdAt: "", finishedAt: null, ...x }) as OperationView;
const task = (x: Partial<TaskView> = {}): TaskView => ({ id: "t1", conversationId: "c1", status: "needs_permission", statusLabel: "Waiting for permissions", action: "rewrite_captions", objective: "", question: null, replies: [], scope: null, operation: null, list: null, note: null, error: null, createdAt: "", updatedAt: "", ...x }) as TaskView;

describe("R1628 the access card", () => {
  test("a task that waits for access draws the access card; a preview keeps its preview", () => {
    expect(cardKind(task({ access: need }))).toBe("access");
    expect(cardKind(task({ access: need, operation: op() }))).toBe("preview");
    expect(cardKind(task({ access: need, status: "completed", note: null }))).toBe(null);
    expect(taskShape("phone", "access")).toBe("full");
    expect(taskSummary(task({ access: need })).line).toBe(need.what);
    expect(activeWork({ run: null, conversationId: "c1", tasks: [task({ access: need })] })).toMatchObject({ label: "Waiting for permissions", needsYou: true });
  });
  test("only a denied account can be allowed; the others say what fixes them", () => {
    const r = accessRows(need);
    expect(r.map((x) => [x.state, x.allow, x.fix?.label ?? null])).toEqual([["Permission required", true, null], ["Needs reconnecting", false, "Reconnect"]]);
    expect(r[1]!.fix!.href).toContain("/api/accounts/youtube/connect");
    expect(canAllow(need)).toBe(true);
    expect(canAllow({ accounts: [need.accounts[1]!] })).toBe(false);
    expect(futureLabel(need)).toBe("Allow future caption-editing tasks");
    expect(futureLabel({ ...need, flag: "editCaptions" })).toContain("on every account the agent manages");
    expect(untouchedLine(need.unchanged)).toBe("No changes to publishing dates or media.");
    expect(untouchedLine([])).toBe(null);
  });
  test("an account that works again is noticed once it is connected", () => {
    const acct = (status: string, state: string) => [{ accountId: "yt1", status, caps: { schedule: { state, reason: "" } } }] as never;
    expect(accessFixed(need, acct("needs_reconnect", "reconnect"))).toBe(false);
    expect(accessFixed(need, acct("connected", "reconnect"))).toBe(false);
    expect(accessFixed(need, acct("connected", "enabled"))).toBe(true);
    expect(accessFixed({ accounts: [need.accounts[0]!] }, [{ accountId: "ig1", status: "connected", caps: {} }] as never)).toBe(false);
  });
});

describe("R1628 writing, then the caption review", () => {
  test("while the words are written the card keeps reading, and Stop reaches it", () => {
    const w = task({ status: "planning", statusLabel: "Generating changes", operation: op({ status: "preparing", counts: { ...op().counts, posts: 10, writing: 7 } }) });
    expect(cardKind(w)).toBe("writing");
    expect(isTaskMoving(w)).toBe(true);
    expect(isTaskMoving(task({ status: "awaiting_approval", operation: op() }))).toBe(false);
    expect(headerStatus(w, w.operation, "writing").label).toBe("Writing captions");
    expect(writingOf(w.operation!.counts)).toEqual({ done: 3, total: 10, pct: 30 });
    expect(writingOf({ posts: 0 })).toBe(null);
    expect(stoppableTask([w])?.id).toBe("t1");
    expect(taskSummary(w).line).toBe("3 of 10 posts ready");
  });
  test("a finished task that was once waiting never draws the access or review card", () => {
    expect(cardKind(task({ status: "cancelled", access: null, operation: op({ status: "cancelled" }) }))).toBe(null);
    expect(cardKind(task({ status: "completed", operation: op({ status: "superseded" }) }))).toBe(null);
  });
  test("destinations of one post are one entry; left out means every one of them", () => {
    const l = (id: string, postId: string, status: string): ChangeLine => ({ id, postId, title: `P ${postId}`, platform: "instagram", account: null, field: "caption", before: "a", after: "b", status, reason: null, at: null });
    const g = reviewGroups([l("1", "p1", "pending"), l("2", "p2", "deselected"), l("3", "p1", "flagged"), l("4", "p3", "skipped")]);
    expect(g.map((x) => [x.postId, x.lines.length, x.editable, x.included])).toEqual([["p1", 2, true, true], ["p2", 1, true, false], ["p3", 1, false, false]]);
    expect(changeStatus("deselected").label).toBe("Left out");
    expect(countRows({ ...op().counts, deselected: 2 }, "preview").find((r) => r.key === "deselected")).toMatchObject({ value: 2 });
  });
  test("an unsaved edit stops the approval, and an older version's refusal asks for a fresh look", () => {
    expect(approveView({ busy: false, pending: 4, miss: null }).state).toBe("ready");
    const v = approveView({ busy: false, pending: 4, miss: null, issues: unsavedIssues(["r1"]) });
    expect(v.state).toBe("error");
    expect(v.reason).toBe("Save your edit or discard it first.");
    const before = task({ status: "awaiting_approval", operation: op() });
    const miss = approveMiss({ status: 409, code: "CHANGED", message: "These changes were edited." }, pressedOn(before));
    expect(miss.kind).toBe("stale");
    expect(missMoved(miss, pressedOn(task({ operation: op({ rev: "2026-12-30T00:01:00.000Z" }) })))).toBe(true);
    // Any other kind of change is still bound to its operation, so progress reads never clear a refusal.
    expect(pressedOn(task({ operation: op({ kind: "reschedule" }) }))).toBe("op1");
  });
});
