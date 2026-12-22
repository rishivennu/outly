/**
 * R1571 smart buttons, live validation and inline fixes: the one engine (lib/client/validation-core), what Create,
 * a batch and an agent card turn into issues, the fix popup's bookkeeping, the note that survives a connect round
 * trip, and the server's authoritative check with its revision guard, against the test database.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { PLATFORMS, type Platform } from "../lib/domain";
import { actionLabel, actionState, barView, byArea, groupIssues, makeIssue, mergeIssues, NO_TRACK, resolverProgress, fixStatus, stepCounts, summarize, type Issue } from "../lib/client/validation-core";
import { createIssues, freshServerIssues, issuesFor, serverIssues, serverStamp, withServerIssues } from "../components/create/create-validation";
import { bulkChecking, bulkIssues, type BulkRowView } from "../components/create/bulk-validation";
import { commitPatches, withEdits } from "../components/create/CreateResolver";
import { resolverLine, resolverTitle } from "../components/shared/validation/SmartErrorResolutionModal";
import { stepFlag, stepStates } from "../components/create/step-states";
import { destinations, type Picks } from "../components/create/publish";
import { emptyDraft, type Draft, type Step } from "../components/create/types";
import { connectOutcome, stashResolve, takeResolve } from "../lib/client/resolve-stash";
import { approveMiss, approveView, CHANGED_TEXT, emptyFieldIssues, MISS_OFFLINE, missFor, missMoved, NOTHING_TEXT } from "../components/agent/task-card-core";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const issue = (severity: Issue["severity"], kind: string, o: Partial<Issue> = {}) => makeIssue({ severity, kind, area: "caption", message: `${kind} message`, ...o } as Parameters<typeof makeIssue>[0]);
const LABELS = { ready: "Publish to 2 accounts", processing: "Publishing…", done: "Sent" };

/* ================================================================== 1. the engine */

describe("R1571 one state per button, picked in a fixed order", () => {
  test("processing > done > locked > failed > incomplete > error > pending > approval > ready", () => {
    const all = [issue("blocking", "a"), issue("approval", "b", { area: "review" })];
    expect(actionState({ issues: all, busy: true, done: true, locked: "Plan", failed: "x", incomplete: "y" }).state).toBe("processing");
    expect(actionState({ issues: all, done: true, locked: "Plan" }).state).toBe("done");
    expect(actionState({ issues: all, locked: "Plan", failed: "x" }).state).toBe("locked");
    expect(actionState({ issues: all, failed: "x", incomplete: "y" }).state).toBe("failed");
    expect(actionState({ issues: all, incomplete: "Add a video first." }).state).toBe("incomplete");
    expect(actionState({ issues: all }).state).toBe("error");
    expect(actionState({ issues: [issue("pending", "w"), issue("approval", "b", { area: "review" })] }).state).toBe("incomplete");
    expect(actionState({ issues: [issue("approval", "b", { area: "review" })] }).state).toBe("approval");
    expect(actionState({ issues: [] }).state).toBe("ready");
  });

  test("a warning never blocks, and an optional field is never an issue", () => {
    const v = actionState({ issues: [issue("warning", "long_ish")] });
    expect(v.state).toBe("ready");
    expect(v.summary).toEqual({ blocking: 0, warnings: 1, pending: 0, approvals: 0, toResolve: 0 });
  });

  test("an error is still pressable and opens the fixes; processing and done never run again", () => {
    const err = actionState({ issues: [issue("blocking", "a"), issue("blocking", "b")] });
    expect(err).toMatchObject({ state: "error", actionable: true, resolves: true, reason: "2 issues to fix first." });
    expect(actionState({ issues: [issue("blocking", "a")] }).reason).toBe("a message");
    expect(actionState({ issues: [], busy: true })).toMatchObject({ actionable: false });
    expect(actionState({ issues: [], done: true })).toMatchObject({ actionable: false });
    expect(actionState({ issues: [], failed: "Network" })).toMatchObject({ state: "failed", actionable: true, resolves: false, reason: "Network" });
  });

  test("the words on the button come from the state, never from a colour", () => {
    const say = (v: ReturnType<typeof actionState>) => actionLabel(v, LABELS);
    expect(say(actionState({ issues: [issue("blocking", "a"), issue("blocking", "b")] }))).toBe("Fix 2 issues");
    expect(say(actionState({ issues: [issue("blocking", "a")] }))).toBe("Fix 1 issue");
    expect(say(actionState({ issues: [issue("approval", "r", { area: "review" })] }))).toBe("Review & approve");
    expect(say(actionState({ issues: [], busy: true }))).toBe("Publishing…");
    expect(say(actionState({ issues: [], done: true }))).toBe("Sent");
    expect(say(actionState({ issues: [], failed: "x" }))).toBe("Try again");
    expect(say(actionState({ issues: [issue("blocking", "a")], failed: "x" }))).toBe("Fix 1 issue");
    // A failed try with only an approval left says Try again (pressing it opens the review), never "Fix 1 issue".
    expect(say(actionState({ issues: [issue("approval", "r", { area: "review" })], failed: "x" }))).toBe("Try again");
    expect(say(actionState({ issues: [], locked: "No posts left" }))).toBe("Unlock");
    expect(actionLabel(actionState({ issues: [], locked: "x" }), { ...LABELS, locked: "See plans" })).toBe("See plans");
    expect(say(actionState({ issues: [] }))).toBe("Publish to 2 accounts");
  });

  test("barView: a gate with nothing to show stays neutral with its words; open issues decide; a hard stop beats a stale failure", () => {
    expect(barView({ disabled: true, hint: "Add a video first." }, [])).toMatchObject({ state: "incomplete", reason: "Add a video first." });
    expect(barView({ disabled: true, hint: null }, []).reason).toBe("Not ready yet.");
    expect(barView({ disabled: true, hint: "x" }, [issue("blocking", "a")]).state).toBe("error");
    expect(barView({ disabled: false, hint: null }, [issue("warning", "w")]).state).toBe("ready");
    expect(barView({ disabled: false, hint: null }, [], { hard: "You're offline.", failed: "Network" })).toMatchObject({ state: "incomplete", reason: "You're offline." });
    expect(barView({ disabled: false, hint: null }, [], { failed: "Network" }).state).toBe("failed");
    expect(barView({ disabled: true, hint: "x" }, [], { busy: true }).state).toBe("processing");
  });

  test("issue ids are stable, the server wins a clash, and duplicates collapse", () => {
    const a = issue("blocking", "caption_missing", { platform: "x", postId: "p" });
    const b = issue("blocking", "caption_missing", { platform: "x", postId: "p", message: "server words", source: "server" });
    expect(a.id).toBe("caption:caption_missing:x::p");
    expect(mergeIssues([a], [b])).toEqual([b]);
    expect(summarize(mergeIssues([a, a]))).toMatchObject({ blocking: 1 });
  });
});

describe("R1571 grouping, the popup's live status and the step counts", () => {
  test("a batch reads as groups: 8 posts missing captions, blocking first", () => {
    const xs = [...Array.from({ length: 8 }, (_, i) => issue("blocking", "caption_missing", { postId: `v${i}` })), issue("approval", "review", { area: "review", platform: "x" }), issue("blocking", "account_expired", { area: "account", platform: "x", accountId: "a" })];
    const g = groupIssues(xs);
    expect(g.map((x) => x.label)).toEqual(["8 posts missing captions", "1 account needs reconnecting", "1 caption to approve"]);
    expect(g[0]!.count).toBe(8);
    expect(byArea(xs).map((x) => x.area)).toEqual(["account", "caption", "review"]);
  });

  test("each fix moves unresolved, editing, validating, then resolved or failed, and only the checks clear it", () => {
    const a = issue("blocking", "a");
    const live = [a];
    expect(fixStatus(a.id, live, NO_TRACK)).toBe("unresolved");
    expect(fixStatus(a.id, live, { ...NO_TRACK, touched: new Set([a.id]) })).toBe("editing");
    expect(fixStatus(a.id, live, { ...NO_TRACK, checking: new Set([a.id]) })).toBe("validating");
    expect(fixStatus(a.id, live, { ...NO_TRACK, failed: new Map([[a.id, "Pip couldn't"]]) })).toBe("failed");
    expect(fixStatus(a.id, [], { ...NO_TRACK, touched: new Set([a.id]) })).toBe("resolved");
  });

  test("Resolve 3 issues: a live count, Save only when every inline one checks out and nothing is still being checked", () => {
    const a = issue("blocking", "a", { platform: "x" });
    const b = issue("blocking", "b", { platform: "instagram" });
    const c = issue("blocking", "video", { area: "media", inline: false });
    const opened = [a, b, c];
    expect(resolverProgress(opened, opened)).toEqual({ total: 3, resolved: 0, remaining: 2, elsewhere: 1, approvals: 0, canSave: false });
    expect(resolverProgress(opened, [b, c])).toMatchObject({ resolved: 1, remaining: 1, canSave: false });
    expect(resolverProgress(opened, [c])).toMatchObject({ resolved: 2, remaining: 0, elsewhere: 1, canSave: true });
    expect(resolverProgress(opened, [c], { ...NO_TRACK, checking: new Set([a.id]) }).canSave).toBe(false);
    // A new problem that turns up while it is open (a fix made a caption too long) counts too.
    const n = issue("blocking", "caption_long", { platform: "x" });
    expect(resolverProgress(opened, [c, n])).toMatchObject({ remaining: 1, canSave: false });
    // Smoke 12-22: "0 of 3 issues fixed. 2 left." added up wrong; an approval is counted on its own.
    const ap = issue("approval", "caption_review", { platform: "instagram" });
    const p3 = resolverProgress([a, b, ap], [a, b, ap]);
    expect(p3).toMatchObject({ total: 3, remaining: 2, approvals: 1 });
    expect(resolverLine(p3)).toBe("0 of 3 done. 2 to fix, 1 to approve.");
    expect(resolverTitle(p3)).toBe("Resolve 2 issues");
    const onlyAp = resolverProgress([a, ap], [ap]);
    expect(resolverLine(onlyAp)).toBe("1 of 2 done. 1 to approve.");
    expect(resolverTitle(onlyAp)).toBe("Approve 1 caption");
    expect(resolverLine(resolverProgress([a], []))).toBe("1 of 1 done.");
  });

  test("step counts, and a step reached with something open never shows a tick", () => {
    const xs = [issue("blocking", "a", { step: "everywhere" }), issue("approval", "r", { step: "everywhere", area: "review" }), issue("pending", "w", { step: "launch" }), issue("warning", "x", { step: "launch" })];
    const c = stepCounts(xs, ["video", "everywhere", "launch"] as const);
    expect(c).toEqual({ video: { blocking: 0, approvals: 0, pending: 0 }, everywhere: { blocking: 1, approvals: 1, pending: 0 }, launch: { blocking: 0, approvals: 0, pending: 1 } });
    expect(stepFlag(c.everywhere)).toBe("error");
    expect(stepFlag({ blocking: 0, approvals: 2, pending: 0 })).toBe("approval");
    expect(stepFlag(c.launch)).toBe("pending");
    expect(stepFlag(c.video)).toBeNull();
    const reach = { video: true, everywhere: true, captions: true, launch: true } as unknown as Record<Step, boolean>;
    const s = stepStates("launch" as Step, "launch" as Step, reach, false, c as never);
    const every = s.find((x) => x.id === "everywhere")!;
    expect(every.state).toBe("done");
    expect(every.flag).toBe("error");
    expect(every.issues).toBe(1);
    // Nothing is flagged on a step not reached yet, nor once the post has gone.
    const early = stepStates("video" as Step, "video" as Step, reach, false, c as never);
    expect(early.find((x) => x.id === "everywhere")!.flag).toBeNull();
    expect(stepStates("launch" as Step, "launch" as Step, reach, true, c as never).every((x) => x.flag === null)).toBe(true);
    // The three- and four-argument calls the older screens make still work.
    expect(stepStates("video" as Step, undefined, reach).length).toBe(s.length);
  });
});

/* ================================================================== 2. Create */

const drafts = (o: Partial<Record<Platform, Partial<Draft>>> = {}) => {
  const d = Object.fromEntries(PLATFORMS.map((p) => [p, emptyDraft(false)])) as Record<Platform, Draft>;
  for (const p of Object.keys(o) as Platform[]) d[p] = { ...emptyDraft(true), ...o[p] };
  return d;
};
const MEDIA = { duration: 20, width: 1080, height: 1920 };
const acc = (id: string, platform: Platform, o: object = {}) => ({ id, platform, status: "connected", username: "maya", ...o });
const picks = (o: Partial<Record<Platform, object[]>>): Picks => Object.fromEntries(Object.entries(o).map(([p, a]) => [p, { accounts: a, gone: 0 }])) as Picks;
const run = (d: ReturnType<typeof drafts>, pk: Picks, o: Partial<Parameters<typeof createIssues>[0]> = {}) => createIssues({ drafts: d, dests: destinations(d, pk, MEDIA), media: MEDIA, mode: "now", postId: "p1", ...o });
const kinds = (xs: Issue[]) => xs.map((i) => `${i.severity}:${i.kind}${i.platform ? `:${i.platform}` : ""}`);

describe("R1571 Create's issues come from the checks Launch already runs", () => {
  test("a clean post is ready: one place, its words approved, its account connected", () => {
    const xs = run(drafts({ instagram: { caption: "Doors open at nine.", reviewed: true } }), picks({ instagram: [acc("a1", "instagram")] }));
    expect(xs.filter((i) => i.severity !== "warning")).toEqual([]);
    expect(barView({ disabled: false, hint: null }, xs).state).toBe("ready");
  });

  test("nothing picked: one issue that sends you to the places", () => {
    const xs = run(drafts(), {});
    expect(kinds(xs)).toEqual(["blocking:no_destinations"]);
    expect(xs[0]).toMatchObject({ inline: false, step: "everywhere", area: "destinations" });
  });

  test("only what is switched on is checked; an optional field left empty is not an issue", () => {
    const xs = run(drafts({ instagram: { caption: "Hi", reviewed: true } }), picks({ instagram: [acc("a1", "instagram")] }));
    // YouTube is off: its empty title adds nothing. No first comment, no hashtags: nothing either.
    expect(xs.some((i) => i.platform === "youtube")).toBe(false);
    expect(xs.some((i) => i.kind === "hashtags" || i.kind === "first_comment_long")).toBe(false);
  });

  test("every problem at once, each with its place, account and step", () => {
    const d = drafts({ instagram: { caption: "Hello", reviewed: false }, x: { caption: "" }, youtube: { title: "" } });
    const xs = run(d, picks({ instagram: [acc("a1", "instagram")], x: [acc("a2", "x", { status: "expired" })] }), { mode: "schedule", scheduleIssue: "Pick a time at least a minute in the future." });
    expect(kinds(xs)).toEqual(["approval:review:instagram", "blocking:title_missing:youtube", "blocking:caption_missing:x", "blocking:account_missing:youtube", "blocking:account_expired:x", "blocking:schedule_past"]);
    const by = Object.fromEntries(xs.map((i) => [i.kind, i]));
    expect(by.caption_missing).toMatchObject({ step: "everywhere", inline: true, field: "body" });
    expect(by.account_expired).toMatchObject({ step: "launch", accountId: "a2", message: "X (@maya) needs reconnecting." });
    expect(by.schedule_past!.step).toBe("launch");
    const v = barView({ disabled: false, hint: null }, xs);
    expect(actionLabel(v, LABELS)).toBe("Fix 5 issues");
    // Everywhere's Continue waits on the words only; Publish on everything.
    expect(new Set(issuesFor(xs, "everywhere" as Step).map((i) => i.kind))).toEqual(new Set(["title_missing", "caption_missing", "review"]));
    expect(issuesFor(xs, "launch" as Step).length).toBe(xs.length);
  });

  test("an account without permission to post, and one with nothing connected, are told apart", () => {
    const xs = run(drafts({ instagram: { caption: "Hi", reviewed: true }, threads: { caption: "Hi", reviewed: true } }), picks({ instagram: [acc("a1", "instagram", { noPublish: true })] }));
    expect(kinds(xs)).toEqual(["blocking:account_permission:instagram", "blocking:account_missing:threads"]);
    expect(xs[0]!.message).toBe("Instagram (@maya) hasn't given Outlly permission to post.");
  });

  test("Pip writing is pending, never a guess; a failed write says so instead of 'Add a caption'", () => {
    const d = drafts({ x: { caption: "" }, threads: { caption: "" } });
    const pk = picks({ x: [acc("a2", "x")], threads: [acc("a3", "threads")] });
    const xs = run(d, pk, { writing: ["x"], aiFailed: ["threads"] });
    expect(kinds(xs)).toEqual(["pending:caption_writing:x", "blocking:caption_ai_failed:threads"]);
    // Pending with nothing blocking keeps the button neutral and says why.
    const wait = run(d, pk, { writing: ["x", "threads"] });
    expect(barView({ disabled: false, hint: null }, wait)).toMatchObject({ state: "incomplete", reason: "Pip is still writing the X caption." });
  });

  test("a suggestion waiting is an approval, not an error", () => {
    const xs = run(drafts({ x: { caption: "Hi", reviewed: true } }), picks({ x: [acc("a2", "x")] }), { proposed: ["x"] });
    expect(kinds(xs)).toEqual(["approval:suggestion:x"]);
    expect(barView({ disabled: false, hint: null }, xs).state).toBe("approval");
  });

  test("the time: past, missing, a clash, or still being checked; Send now ignores it", () => {
    const d = drafts({ x: { caption: "Hi", reviewed: true } });
    const pk = picks({ x: [acc("a2", "x")] });
    const at = (scheduleIssue: string | null, scheduleChecking = false, mode: "now" | "schedule" = "schedule") => kinds(run(d, pk, { mode, scheduleIssue, scheduleChecking }));
    expect(at("Pick a time at least a minute in the future.")).toEqual(["blocking:schedule_past"]);
    expect(at("Pick a date and time.")).toEqual(["blocking:schedule_missing"]);
    expect(at("Another post goes to X at that time.")).toEqual(["blocking:schedule_conflict"]);
    expect(at(null, true)).toEqual(["pending:schedule_checking"]);
    expect(at("Pick a date and time.", false, "now")).toEqual([]);
  });
});

describe("R1571 the server's answer, and when it stops counting", () => {
  const server = serverIssues(
    [
      { code: "token_expired", message: "X signed Outlly out.", area: "account", platform: "x", accountId: "a2" },
      { code: "missing_permission", message: "No posting.", area: "account", platform: "instagram", accountId: "a1" },
      { code: "platform_limit", message: "Too long for X.", area: "copy", platform: "x" },
      { code: "platform_limit", message: "Video too long.", area: "media", platform: "x" },
      { code: "schedule_conflict", message: "Clash.", area: "schedule" },
      { code: "needs_approval", message: "A teammate must approve it.", area: "approval" },
      { code: "x_new_rule", message: "Something new.", area: "post", platform: "nowhere" },
    ],
    "p1",
  );

  test("each server problem lands where it is fixed", () => {
    expect(server.map((i) => [i.kind, i.area, i.step, i.inline, i.source])).toEqual([
      ["account_expired", "account", "launch", true, "server"],
      ["account_permission", "account", "launch", true, "server"],
      ["caption_long", "caption", "everywhere", true, "server"],
      ["media", "media", "video", false, "server"],
      ["schedule_conflict", "schedule", "launch", true, "server"],
      ["needs_approval", "other", "launch", false, "server"],
      ["x_new_rule", "other", "launch", false, "server"],
    ]);
    expect(server.at(-1)!.platform).toBeUndefined();
    expect(serverIssues([{ code: "too_soon", message: "Too soon.", severity: "warning" }])[0]).toMatchObject({ kind: "schedule_past", severity: "warning" });
  });

  test("a server issue stands until what it was about changes, place by place", () => {
    const d = drafts({ x: { caption: "Hi", accountId: "a2" } as Partial<Draft>, instagram: { caption: "Hey" } });
    const when = new Date("2026-12-30T10:00:00Z");
    const at = serverStamp(d, "schedule", when, "m1");
    const same = freshServerIssues(server, at, serverStamp(d, "schedule", when, "m1"));
    expect(same.length).toBe(server.length);
    expect(freshServerIssues(server, null, at)).toEqual([]);
    // X's words changed: only X's caption issue goes. Instagram's words changing leaves X's alone.
    const xWords = freshServerIssues(server, at, serverStamp({ ...d, x: { ...d.x, caption: "Shorter" } }, "schedule", when, "m1"));
    expect(server.filter((i) => !xWords.includes(i)).map((i) => i.kind)).toEqual(["caption_long"]);
    expect(freshServerIssues(server, at, serverStamp({ ...d, instagram: { ...d.instagram, caption: "New" } }, "schedule", when, "m1")).length).toBe(server.length);
    // The account picked on X changed: X's account issue goes, Instagram's stays.
    const xAcc = freshServerIssues(server, at, serverStamp({ ...d, x: { ...d.x, accountId: "a9" } as Draft }, "schedule", when, "m1"));
    expect(server.filter((i) => !xAcc.includes(i)).map((i) => `${i.kind}:${i.platform}`)).toEqual(["account_expired:x"]);
    // A new time drops the time issue; a new video drops the video issue; "other" waits for the next check.
    const t = freshServerIssues(server, at, serverStamp(d, "schedule", new Date(when.getTime() + 3600_000), "m1"));
    expect(server.filter((i) => !t.includes(i)).map((i) => i.kind)).toEqual(["schedule_conflict"]);
    const m = freshServerIssues(server, at, serverStamp(d, "schedule", when, "m2"));
    expect(server.filter((i) => !m.includes(i)).map((i) => i.kind)).toEqual(["media"]);
  });

  test("createIssues merges the server's answer over its own", () => {
    const d = drafts({ x: { caption: "Hi", reviewed: true } });
    const xs = run(d, picks({ x: [acc("a2", "x")] }), { server: server.slice(0, 1) });
    expect(kinds(xs)).toEqual(["blocking:account_expired:x"]);
    expect(xs[0]!.source).toBe("server");
  });

  test("the server's account issue takes the id of the page's own, so the popup shows one reconnect, not two", () => {
    const acct = (kind: string, platform: Platform, accountId: string | null) => makeIssue({ severity: "blocking", kind, area: "account", platform, accountId, postId: "p1", message: `${platform} ${kind}` } as Parameters<typeof makeIssue>[0]);
    const xAcct = server.filter((i) => i.area === "account" && i.platform === "x");
    // The page called it a permission problem, the server says signed out: still one issue, the server's words.
    const page = acct("account_permission", "x", "a2");
    const one = withServerIssues([page], xAcct);
    expect(one.length).toBe(1);
    expect(one[0]).toMatchObject({ id: page.id, kind: "account_expired", source: "server", accountId: "a2" });
    // The page didn't know which account yet: the server's names it.
    const loose = acct("account_expired", "x", null);
    expect(withServerIssues([loose], xAcct)).toEqual([expect.objectContaining({ id: loose.id, accountId: "a2" })]);
    // Another account, or another platform, stays its own issue.
    expect(withServerIssues([acct("account_expired", "x", "a9")], xAcct).length).toBe(2);
    expect(withServerIssues([acct("account_expired", "instagram", "a2")], xAcct).length).toBe(2);
    // Anything that isn't about an account keeps its own id.
    const copy = server.filter((i) => i.area === "caption");
    expect(withServerIssues([], copy).map((i) => i.id)).toEqual(copy.map((i) => i.id));
  });
});

describe("R1571 the popup's edits and what Save fixes writes", () => {
  test("edits lay over the drafts without touching them", () => {
    const d = drafts({ x: { caption: "Old" } });
    const w = withEdits(d, { x: { caption: "New" } });
    expect(w.x.caption).toBe("New");
    expect(d.x.caption).toBe("Old");
    expect(w.instagram).toBe(d.instagram);
  });

  test("a fixed caption is approved on Save only when its own checks pass", () => {
    const d = drafts({ x: { caption: "Old" }, threads: { caption: "" } });
    const clean = commitPatches(d, { x: { caption: "New words" } }, []);
    expect(clean.x).toEqual({ caption: "New words", reviewed: true, edited: false, reopened: false });
    const stillBad = commitPatches(d, { threads: { caption: "", reviewed: true } }, [issue("blocking", "caption_missing", { platform: "threads" })]);
    expect(stillBad.threads).toEqual({ caption: "" });
    // Approved as it is: no words changed, the person pressed Approve.
    expect(commitPatches(d, { x: { reviewed: true } }, []).x).toMatchObject({ reviewed: true });
    // Another place's problem doesn't hold this one back.
    expect(commitPatches(d, { x: { caption: "New" } }, [issue("blocking", "caption_missing", { platform: "threads" })]).x!.reviewed).toBe(true);
    // An account or video problem on the same place is fixed on its own; it doesn't stop the words being approved.
    const elsewhere = [issue("blocking", "account_expired", { platform: "x", area: "account" }), issue("blocking", "video_long", { platform: "x", area: "media" })];
    expect(commitPatches(d, { x: { caption: "New words" } }, elsewhere).x).toMatchObject({ caption: "New words", reviewed: true });
  });
});

describe("R1571 a connect round trip keeps where you were", () => {
  const fake = () => {
    const m = new Map<string, string>();
    return { m, s: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } };
  };
  test("the note is read once, for its own workflow, and not after half an hour", () => {
    const { m, s } = fake();
    stashResolve({ scope: "create:p1", at: "launch", platform: "x", data: { mode: "schedule", when: 1 } }, s, 1000);
    expect(takeResolve("create:p2", s, 2000)).toBeNull();
    expect(m.size).toBe(1);
    expect(takeResolve("create:p1", s, 2000)).toEqual({ scope: "create:p1", at: "launch", platform: "x", data: { mode: "schedule", when: 1 }, savedAt: 1000 });
    expect(takeResolve("create:p1", s, 2000)).toBeNull();
    stashResolve({ scope: "bulk" }, s, 0);
    expect(takeResolve("bulk", s, 31 * 60_000)).toBeNull();
  });
  test("broken or missing storage never throws", () => {
    const bad = { getItem: () => "{nope", setItem: () => { throw new Error("full"); }, removeItem: () => {} };
    expect(() => stashResolve({ scope: "x" }, bad)).not.toThrow();
    expect(takeResolve("x", bad)).toBeNull();
    expect(takeResolve("x", null)).toBeNull();
  });
  test("closing the platform's window is never 'connected'", () => {
    expect(connectOutcome({ platform: "x" }, { connected: "x" })).toBe("connected");
    expect(connectOutcome({ platform: "x" }, { connectError: "x" })).toBe("failed");
    expect(connectOutcome({ platform: "x" }, {})).toBe("unknown");
    expect(connectOutcome({ platform: "x" }, { connected: "instagram" })).toBe("unknown");
    expect(connectOutcome(null, { connected: "x" })).toBe("unknown");
  });
});

/* ================================================================== 3. a batch */

describe("R1571 a batch's issues, grouped, followed through each fix", () => {
  const NOW = Date.parse("2026-12-22T10:00:00Z");
  const row = (key: string, o: Partial<BulkRowView> = {}): BulkRowView => ({ key, label: `Video ${key}`, state: "ready", gen: "ready", words: true, at: "2026-12-23T10:00:00Z", ...o });

  test("a clean batch is ready", () => {
    const xs = bulkIssues({ rows: [row("1"), row("2")], now: NOW, nowhere: false, gap: null });
    expect(xs).toEqual([]);
    expect(barView({ disabled: false, hint: null }, xs).state).toBe("ready");
  });

  test("posts missing captions read as one group; uploads, writes and times each say what they are", () => {
    const rows = [...Array.from({ length: 8 }, (_, i) => row(`m${i}`, { words: false, gen: "idle" })), row("f", { state: "failed" }), row("u", { state: "uploading" }), row("w", { gen: "working", words: false }), row("g", { gen: "failed", words: false, genError: "Pip is busy." }), row("t", { at: null }), row("p", { at: "2026-12-22T10:00:30Z" })];
    const xs = bulkIssues({ rows, now: NOW, nowhere: false, gap: null });
    const g = groupIssues(xs);
    expect(g.map((x) => x.label)).toEqual(["9 posts missing captions", "1 video that didn't upload", "1 time in the past", "Video u is still uploading.", "Pip is writing the captions for Video w.", "Finding times."]);
    expect(xs.find((i) => i.postId === "g")!.message).toBe("Video g: Pip is busy.");
    // Being written is pending, never "missing".
    expect(xs.filter((i) => i.postId === "w").map((i) => i.kind)).toEqual(["caption_writing"]);
    expect(actionLabel(barView({ disabled: false, hint: null }, xs), LABELS)).toBe("Fix 11 issues");
  });

  test("bulk caption writing touches only the open ones, and each keeps its id while it is checked", () => {
    const rows = [row("a", { words: false, gen: "idle" }), row("b"), row("c", { words: false, gen: "queued" })];
    const xs = bulkIssues({ rows, now: NOW, nowhere: false, gap: null });
    expect(xs.filter((i) => i.kind === "caption_missing").map((i) => i.postId)).toEqual(["a"]);
    const checking = bulkChecking(rows);
    // The caption being written again keeps the id of its "missing" issue, so the popup shows it as Checking.
    expect([...checking]).toEqual(["caption:caption_missing:::c"]);
    const opened = bulkIssues({ rows: [row("c", { words: false, gen: "idle" })], now: NOW, nowhere: false, gap: null });
    expect(fixStatus(opened[0]!.id, xs, { ...NO_TRACK, checking })).toBe("validating");
  });

  test("no place, or a place with no account, is one issue for the whole batch, fixed on the page", () => {
    const xs = bulkIssues({ rows: [row("1")], now: NOW, nowhere: true, gap: "Pick an account for X." });
    expect(xs.map((i) => [i.kind, i.inline])).toEqual([["no_destinations", false], ["account_missing", false]]);
  });
});

/* ================================================================== 4. agent cards */

describe("R1571 an agent Approve uses the same states", () => {
  const api = (status: number, code: string, message = "Server words.") => Object.assign(new Error(message), { status, code });

  test("a refusal is sorted by what the button can do about it", () => {
    expect(approveMiss(api(409, "CONFIRM_NEEDED"), "op1").kind).toBe("confirm");
    expect(approveMiss(api(409, "STALE_PREVIEW"), "op1")).toEqual({ kind: "stale", text: "Server words.", on: "op1" });
    for (const c of ["APPROVAL_CHANGED", "APPROVAL_EXPIRED", "NOT_PENDING", "NOT_ACTIVE", "NO_OPERATION", "NOTHING_TO_DO"]) expect(approveMiss(api(409, c), null).kind).toBe("stale");
    expect(approveMiss(api(402, "AGENT_RUNS_USED_UP"), null).kind).toBe("plan");
    expect(approveMiss(api(402, "SOMETHING_ELSE"), null).kind).toBe("plan");
    expect(approveMiss(api(403, "ROLE"), null).kind).toBe("role");
    expect(approveMiss(api(500, "INTERNAL"), null).kind).toBe("retry");
    expect(approveMiss(new TypeError("Failed to fetch"), null)).toEqual({ kind: "retry", text: MISS_OFFLINE, on: null });
    expect(approveMiss(null, null).text).toBe(MISS_OFFLINE);
  });

  test("a refusal about an older preview is dropped, and the card asks for a fresh look", () => {
    const m = approveMiss(api(409, "STALE_PREVIEW"), "op1");
    expect(missFor(m, "op1")).toBe(m);
    expect(missFor(m, "op2")).toBeNull();
    expect(missMoved(m, "op2")).toBe(true);
    expect(missMoved(m, "op1")).toBe(false);
    expect(missMoved(approveMiss(api(500, "X"), "op1"), "op2")).toBe(false);
    expect(CHANGED_TEXT).toContain("approve it again");
  });

  test("the button's state for each case", () => {
    const st = (o: Partial<Parameters<typeof approveView>[0]>) => approveView({ busy: false, pending: 3, miss: null, ...o });
    expect(st({}).state).toBe("ready");
    expect(st({ busy: true }).state).toBe("processing");
    expect(st({ pending: 0 })).toMatchObject({ state: "incomplete", reason: NOTHING_TEXT });
    expect(st({ pending: null }).state).toBe("ready");
    const high = st({ risk: "high" });
    expect(high).toMatchObject({ state: "approval", resolves: true });
    expect(actionLabel(high, { ready: "Approve 3 posts", approval: "Review & approve 3 posts", processing: "Starting…", done: "Started" })).toBe("Review & approve 3 posts");
    expect(st({ miss: approveMiss(api(402, "AGENT_RUNS_USED_UP", "No agent tasks left."), null) })).toMatchObject({ state: "locked", reason: "No agent tasks left." });
    expect(st({ miss: approveMiss(api(409, "STALE_PREVIEW"), null) })).toMatchObject({ state: "incomplete", reason: "Server words." });
    const failed = st({ miss: approveMiss(new Error("x"), null) });
    expect(failed).toMatchObject({ state: "failed", resolves: false, reason: MISS_OFFLINE });
    // A failed high-risk try opens the one more yes again and says Try again.
    const again = st({ risk: "high", miss: approveMiss(new Error("x"), null) });
    expect(again).toMatchObject({ state: "failed", resolves: true });
    expect(actionLabel(again, { ready: "a", processing: "b", done: "c" })).toBe("Try again");
  });

  test("an edited request can't go out with an empty field: Fix 1 issue, which goes to the field", () => {
    const fields = [{ path: ["targets", 0, "caption"], label: "Instagram · Caption" }, { path: ["text"], label: "Text" }];
    expect(emptyFieldIssues(fields, ["Hi", "Thanks"])).toEqual([]);
    const xs = emptyFieldIssues(fields, ["  ", "Thanks"]);
    expect(xs).toHaveLength(1);
    expect(xs[0]).toMatchObject({ severity: "blocking", field: "targets.0.caption", message: "Instagram · Caption is empty. Write it, or press Cancel to keep the original." });
    const v = approveView({ busy: false, pending: null, miss: null, issues: xs });
    expect(v).toMatchObject({ state: "error", resolves: true });
    expect(actionLabel(v, { ready: "Save and approve", processing: "Saving…", done: "Approved" })).toBe("Fix 1 issue");
  });
});

/* ================================================================== 5. the screens use it */

describe("R1571 the screens are wired to the engine, not to colours", () => {
  test("Create: Publish runs the server check first, names the revision, and opens the fixes on a refusal", () => {
    const w = read("components/create/CreateWorkspace.tsx");
    expect(w).toContain("if (toFix(issues).length) return void resolve(issues)");
    expect(w).toContain("revision: ready.revision");
    expect(w).toContain("NOT_READY");
    expect(w).toContain("STALE_REVISION");
    expect(w).toContain("<ValidationStateProvider");
    expect(w).toContain("<CreateResolver");
    expect(w).toContain("<ReturnToApprovalAction");
    expect(w).toContain("takeResolve(`create:${initialPost.id}`)");
    expect(w).toContain('if (step === "launch") return void oneAtATime(launchLock, launch)(mode);');
    expect(read("components/create/ActionBar.tsx")).toContain("<SmartActionButton");
    expect(read("components/create/StepProgress.tsx")).toContain("ErrorCountIndicator");
  });

  test("a batch: Schedule all is a smart button with the grouped fixes", () => {
    const b = read("components/create/BulkPlanner.tsx");
    expect(b).toContain("<SmartActionButton");
    expect(b).toContain("<BatchErrorResolver");
    expect(b).toContain("bulkIssues(");
  });

  test("agent cards: Approve is a smart button, and a refusal is answered on the card", () => {
    const t = read("components/agent/TaskCard.tsx");
    expect(t).toContain('approveView({ busy: busy === "approve", pending: op.counts.pending, risk: op.risk, miss: shown })');
    expect(t).toContain('if (name === "approve") {');
    expect(t).toContain('act("approve", "/approve", {})');
    expect(t).toContain("{ confirmed: true }");
    const a = read("components/agent/ApprovalCard.tsx");
    expect(a).toContain("<SmartActionButton");
    expect(a).toContain("emptyFieldIssues(fields, edits)");
    expect(a).not.toContain("edits.some((x) => !x.trim())");
  });

  test("the server: a validate route, and a launch that names a revision is checked again right before it goes", () => {
    expect(existsSync(join(root, "app/api/posts/[id]/validate/route.ts"))).toBe(true);
    expect(read("app/api/posts/[id]/validate/route.ts")).toContain("launchReadiness(user.id, params.id, mode, at)");
    const c = read("lib/posts/compose.ts");
    expect(c).toContain("await assertRevision(user.id, postId, body.revision);");
    expect(c).toContain("await assertReady(user.id, postId, body.mode,");
    expect(c).toContain("if (body.revision || body.check)");
    expect(read("lib/validation.ts")).toMatch(/revision:\s*z\./);
    expect(read("lib/validation.ts")).toMatch(/check:\s*z\.boolean\(\)\.optional\(\)/);
    // When the page's own check couldn't reach the server, the launch still asks for one.
    expect(read("components/create/CreateWorkspace.tsx")).toContain("{ check: true }");
    // The agent asks the same account check before it asks for approval, and again right before it sends.
    const pub = read("lib/agent/tools/publishing.ts");
    expect(pub).toContain("(await accountBlock(ctx, snap.id)) ?? (await planBlock(ctx, snap.id))");
    expect(pub.indexOf("const held = inApprovedState(snap, approved, mode) ? null : await accountBlock(ctx, snap.id);")).toBeLessThan(pub.indexOf("const claim = await claimLaunch(key);"));
  });

  test("the engine files are pure, and the new UI has no dashes or emoji", () => {
    for (const f of ["lib/client/validation-core.ts", "components/create/create-validation.ts", "components/create/bulk-validation.ts", "lib/client/resolve-stash.ts", "components/agent/task-card-core.ts"]) {
      const s = read(f);
      expect({ f, client: s.includes("use client") }).toEqual({ f, client: false });
      expect({ f, react: /from "react"/.test(s) }).toEqual({ f, react: false });
    }
    const ui = ["ValidationState", "SmartActionButton", "SmartErrorResolutionModal", "InlineCaptionEditor", "AccountReconnectPanel", "InlineScheduleEditor", "BatchErrorResolver"].map((n) => `components/shared/validation/${n}.tsx`);
    for (const f of [...ui, "components/create/CreateResolver.tsx", "lib/client/validation-core.ts", "lib/posts/readiness-server.ts", "components/agent/TaskCard.tsx", "components/agent/ApprovalCard.tsx"]) {
      const s = read(f);
      expect({ f, bad: /[\u2013\u2014\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(s) }).toEqual({ f, bad: false });
      expect({ f, studio: /\bStudio\b/.test(s.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, "")) }).toEqual({ f, studio: false });
    }
  });

  test("every state has an icon and words; processing and done keep focus and ignore presses", () => {
    const s = read("components/shared/validation/SmartActionButton.tsx");
    expect(s).toContain("data-state={s}");
    expect(s).toContain('aria-busy={s === "processing" || undefined}');
    expect(s).toContain("if (inert || off) return;");
    expect(s).toContain("const ICON = { approval: ClipboardCheck, error: AlertCircle, processing: Loader2, done: CheckCircle2, failed: RotateCcw, locked: Lock }");
  });
});

/* ================================================================== 6. the authoritative check, on the test database */

const jar = new Map<string, string>();
mock.module("next/headers", () => ({ cookies: () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined), getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
let current: unknown = null;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => current }));
const g = globalThis as unknown as { __queueBackend?: unknown };
let previousBackend: unknown;

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let compose: typeof import("../lib/posts/compose");
let registry: typeof import("../lib/agent/registry");
let agentTypes: typeof import("../lib/agent/types");
let readiness: typeof import("../lib/posts/readiness-server");
let validateRoute: typeof import("../app/api/posts/[id]/validate/route");

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async () => undefined };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  compose = await import("../lib/posts/compose");
  readiness = await import("../lib/posts/readiness-server");
  validateRoute = await import("../app/api/posts/[id]/validate/route");
  registry = await import("../lib/agent/registry");
  agentTypes = await import("../lib/agent/types");
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
});

const DAY = 86_400_000;
let n = 0;
const tag = () => `${Date.now()}-${++n}`;
const inHours = (h: number) => new Date(Date.now() + h * 3600_000);

async function person() {
  const t = tag();
  const user = await db.user.create({ data: { name: `T${t}`, email: `r1571-${t}@example.test`, passwordHash: "x" } });
  const p = await db.plan.create({ data: { slug: `r1571-${t}`, name: "Creator", priceMinor: 100, state: "hidden" } });
  await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "threads", platformUserId: `mock-threads-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  const session = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null } as unknown as Parameters<typeof compose.savePost>[0];
  return { user, acct, session };
}
const textPost = (caption: string, postId?: string) => ({ format: "text", title: caption.slice(0, 40), targets: [{ platform: "threads", caption }], ...(postId ? { postId } : {}) });

describe("R1571 the server's readiness check and the revision guard", () => {
  test("a clean post is ready, with its revision; nothing changes", async () => {
    const { user, session } = await person();
    const { post } = await compose.savePost(session, textPost("Doors open at nine."));
    const r = await readiness.launchReadiness(user.id, post.id, "schedule", inHours(24));
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    const row = await db.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(r.revision).toBe(row.updatedAt.toISOString());
    expect(row.status).toBe("draft");
  }, 30_000);

  test("an account that needs reconnecting is named with its platform and account, and maps to the popup's reconnect", async () => {
    const { user, acct, session } = await person();
    const { post } = await compose.savePost(session, textPost("Doors open at nine."));
    await db.socialAccount.update({ where: { id: acct.id }, data: { status: "expired" } });
    const r = await readiness.launchReadiness(user.id, post.id, "now", null);
    expect(r.ok).toBe(false);
    expect(r.issues).toEqual([expect.objectContaining({ code: "not_connected", area: "account", platform: "threads", accountId: acct.id, severity: "blocking" })]);
    expect(serverIssues(r.issues, post.id)[0]).toMatchObject({ kind: "account_expired", area: "account", inline: true, source: "server" });
  }, 30_000);

  test("words over the platform's limit are a caption issue on that platform", async () => {
    const { user, session } = await person();
    const { post } = await compose.savePost(session, textPost("a".repeat(600)));
    const r = await readiness.launchReadiness(user.id, post.id, "now", null);
    expect(r.issues.find((i) => i.area === "copy")).toMatchObject({ code: "platform_limit", platform: "threads" });
    expect(serverIssues(r.issues, post.id).find((i) => i.area === "caption")).toMatchObject({ kind: "caption_long", platform: "threads", step: "everywhere" });
  }, 30_000);

  test("GET /validate answers the same check for the signed-in owner, and a bad time is refused", async () => {
    const { user, session } = await person();
    const { post } = await compose.savePost(session, textPost("Doors open at nine."));
    current = session;
    try {
      const at = inHours(24).toISOString();
      const res = await validateRoute.GET(new NextRequest(`http://localhost/api/posts/${post.id}/validate?mode=schedule&at=${encodeURIComponent(at)}`), { params: { id: post.id } } as never);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; issues: unknown[]; revision: string };
      expect(body.ok).toBe(true);
      expect(body.revision).toBe((await readiness.launchReadiness(user.id, post.id, "schedule", new Date(at))).revision);
      const bad = await validateRoute.GET(new NextRequest(`http://localhost/api/posts/${post.id}/validate?mode=schedule&at=nope`), { params: { id: post.id } } as never);
      expect(bad.status).toBe(400);
    } finally {
      current = null;
    }
  }, 30_000);

  test("a launch that names an old revision is refused (409) and nothing is booked", async () => {
    const { user, session } = await person();
    const { post } = await compose.savePost(session, textPost("Doors open at nine."));
    const r = await readiness.launchReadiness(user.id, post.id, "schedule", inHours(24));
    await Bun.sleep(5);
    await compose.savePost(session, textPost("Doors open at ten.", post.id));
    await expect(compose.schedulePost(session, post.id, { mode: "schedule", scheduledAt: inHours(24).toISOString(), confirmed: true, revision: r.revision }, "smooth")).rejects.toMatchObject({ status: 409, code: "STALE_REVISION" });
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe("draft");
    void user;
  }, 30_000);

  test("a launch whose account went bad since is refused with every issue (422), then goes once it is fixed", async () => {
    const { user, acct, session } = await person();
    const { post } = await compose.savePost(session, textPost("Doors open at nine."));
    await db.socialAccount.update({ where: { id: acct.id }, data: { status: "expired" } });
    const at = inHours(24).toISOString();
    const r = await readiness.launchReadiness(user.id, post.id, "schedule", new Date(at));
    const refused = await compose.schedulePost(session, post.id, { mode: "schedule", scheduledAt: at, confirmed: true, revision: r.revision }, "smooth").catch((e) => e);
    expect(refused).toMatchObject({ status: 422, code: "NOT_READY" });
    expect((refused.extra as { issues: { code: string }[] }).issues.map((i) => i.code)).toEqual(["not_connected"]);
    expect((refused.extra as { revision: string }).revision).toBe(r.revision);
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe("draft");
    // Reconnected: the same revision checks out now and the booking goes through, once.
    await db.socialAccount.update({ where: { id: acct.id }, data: { status: "connected" } });
    const ok = await readiness.launchReadiness(user.id, post.id, "schedule", new Date(at));
    expect(ok.ok).toBe(true);
    await compose.schedulePost(session, post.id, { mode: "schedule", scheduledAt: at, confirmed: true, revision: ok.revision }, "smooth");
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe("scheduled");
  }, 30_000);

  test("a launch the page couldn't check first asks for the same check in that request (check: true)", async () => {
    const { acct, session } = await person();
    const { post } = await compose.savePost(session, textPost("Doors open at nine."));
    await db.socialAccount.update({ where: { id: acct.id }, data: { status: "expired" } });
    const at = inHours(24).toISOString();
    const refused = await compose.schedulePost(session, post.id, { mode: "schedule", scheduledAt: at, confirmed: true, check: true }, "smooth").catch((e) => e);
    expect(refused).toMatchObject({ status: 422, code: "NOT_READY" });
    expect((refused.extra as { issues: { code: string }[] }).issues.map((i) => i.code)).toEqual(["not_connected"]);
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe("draft");
    await db.socialAccount.update({ where: { id: acct.id }, data: { status: "connected" } });
    await compose.schedulePost(session, post.id, { mode: "schedule", scheduledAt: at, confirmed: true, check: true }, "smooth");
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe("scheduled");
  }, 30_000);

  test("the agent never asks to approve, or sends, a post whose account signed Outlly out", async () => {
    const { user, acct, session } = await person();
    const { post } = await compose.savePost(session, textPost("Doors open at nine."));
    const ctx = {
      ownerId: user.id,
      actorId: user.id,
      scope: null,
      tz: "UTC",
      now: new Date(),
      runId: "",
      stepId: `step${tag().replace(/-/g, "")}`,
      idemKey: "k",
      settings: { enabled: true, replyMode: "approval", permissions: { ...agentTypes.DEFAULT_PERMISSIONS }, hours: null, maxActionsDay: 50, maxRepliesDay: 50, stoppedAt: null, stopReason: null },
      deps: {},
      log: async () => {},
    } as unknown as import("../lib/agent/types").ToolCtx;
    const publish = registry.getTool("publish_approved_post")!;
    const asked = await publish.run(ctx, { postId: post.id });
    expect(asked.outcome).toBe("needs_approval");
    // The creator approves, then the token runs out with nothing to refresh it.
    await db.socialAccount.update({ where: { id: acct.id }, data: { tokenExpiresAt: new Date(Date.now() - 60_000), refreshToken: null } });
    const approved = { approvalId: `ap${tag()}`.replace(/-/g, ""), version: 1, payload: asked.approval!.payload };
    const held = await publish.run({ ...ctx, approved }, { postId: post.id });
    expect(held).toMatchObject({ outcome: "permission_required", output: { postId: post.id, reconnect: "/accounts" } });
    expect((held.output as { issues: { code: string }[] }).issues.map((i) => i.code)).toEqual(["token_expired"]);
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe("draft");
    // Asked afresh while it is still signed out: it says so instead of asking for an approval.
    expect((await publish.run(ctx, { postId: post.id })).outcome).toBe("permission_required");
    void session;
  }, 30_000);
});
