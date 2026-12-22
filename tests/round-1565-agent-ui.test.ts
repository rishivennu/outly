/**
 * R1565 Outlly Agent 2.0: what the task card and the admin page decide, with no React and no database. The card's
 * rules are pure functions (components/agent/task-card-core.ts, lib/agent/admin-core.ts); the routes and the two
 * components are read as source for the few things that must never regress (an empty plan is never drawn as
 * "0 of 0", progress is read with GET, a change that can't be undone sends the second yes).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGE_TABS, PREVIEW_TABS, TASK_POLL_MS, cardKind, changeStatus, countRows, excerpt, fieldLabel, isTaskFinal, isTaskLive, mergeTask, progressOf, statusWord, taskAnchors, taskTone, undoLabel } from "../components/agent/task-card-core";
import { avgSeconds, fmtSeconds, rate, toolsOfPlan } from "../lib/agent/admin-core";
import { TASK_STATUSES } from "../lib/agent/task-core";
import type { OperationCounts, OperationView, TaskView } from "../lib/agent/views";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const counts = (o: Partial<OperationCounts> = {}) => ({ posts: 0, total: 0, done: 0, pending: 0, changed: 0, already: 0, flagged: 0, skipped: 0, failed: 0, ...o }) as OperationCounts;
const op = (status: string, c: Partial<OperationCounts> = {}) => ({ status, counts: counts(c) }) as unknown as OperationView;
const card = (status: string, o: { operation?: OperationView | null; list?: TaskView["list"]; replies?: string[]; error?: string | null } = {}) => cardKind({ status, operation: o.operation ?? null, list: o.list ?? null, replies: o.replies ?? [], error: o.error ?? null });

describe("R1565 task card: which card a task shows", () => {
  test("a question with quick replies is an ask card; without them the agent's words are enough", () => {
    expect(card("awaiting_clarification", { replies: ["This week", "All scheduled posts"] })).toBe("ask");
    expect(card("awaiting_clarification")).toBeNull();
  });
  test("a preview waits, a running change shows progress, a stopped one says paused, a finished one reports", () => {
    expect(card("awaiting_approval", { operation: op("preview", { posts: 6, total: 10, pending: 5 }) })).toBe("preview");
    for (const s of ["queued", "executing", "verifying"]) expect(card(s, { operation: op("executing", { total: 10, done: 3 }) })).toBe("progress");
    expect(card("paused", { operation: op("executing", { total: 10, done: 3 }) })).toBe("paused");
    for (const s of ["completed", "partial", "failed"]) expect(card(s, { operation: op(s, { total: 10, done: 10, changed: 5 }) })).toBe("result");
  });
  test("a change that was replaced or cancelled before it wrote anything draws no card; one cancelled midway reports", () => {
    expect(card("awaiting_approval", { operation: op("superseded") })).toBeNull();
    expect(card("cancelled", { operation: op("cancelled", { total: 10, done: 0 }) })).toBeNull();
    expect(card("cancelled", { operation: op("cancelled", { total: 10, done: 4, changed: 4 }) })).toBe("result");
  });
  test("a list of posts is a list card; an empty list is not; an error with nothing else is a note", () => {
    const line = { id: "p1" } as unknown as NonNullable<TaskView["list"]>["lines"][number];
    expect(card("completed", { list: { lines: [line], total: 1 } })).toBe("list");
    expect(card("unsupported", { list: { lines: [line], total: 1 } })).toBe("list");
    expect(card("completed", { list: { lines: [], total: 0 } })).toBeNull();
    expect(card("failed", { error: "Something went wrong." })).toBe("note");
    expect(card("unsupported")).toBeNull();
  });
  test("every task status has a tone, and live and final never overlap", () => {
    for (const s of TASK_STATUSES) {
      expect(["busy", "warn", "ok", "bad", "idle"]).toContain(taskTone(s));
      expect(isTaskLive(s) && isTaskFinal(s)).toBe(false);
    }
    expect(isTaskLive("executing")).toBe(true);
    expect(isTaskFinal("awaiting_approval")).toBe(false);
    expect(taskTone("made-up")).toBe("idle");
    expect(TASK_POLL_MS).toBeGreaterThanOrEqual(1_000);
  });
});

describe("R1565 task card: numbers and words", () => {
  test("progress comes from the counts and is never 0 of 0", () => {
    expect(progressOf({ done: 0, total: 0 })).toBeNull();
    expect(progressOf({ done: 3, total: 10 })).toEqual({ done: 3, total: 10, pct: 30 });
    expect(progressOf({ done: 12, total: 10 })).toEqual({ done: 10, total: 10, pct: 100 });
    expect(progressOf({ done: -1, total: 4 })).toEqual({ done: 0, total: 4, pct: 0 });
  });
  test("count rows: matched is always there, zeros are left out, and the preview says will change", () => {
    const preview = countRows(counts({ posts: 6, total: 10, pending: 5, already: 1 }), "preview");
    expect(preview.map((r) => [r.key, r.value])).toEqual([["posts", 6], ["pending", 5], ["already", 1]]);
    expect(preview.find((r) => r.key === "pending")!.label).toBe("Will change");
    const result = countRows(counts({ posts: 6, total: 10, done: 9, pending: 1, changed: 4, already: 1, failed: 1 }), "result");
    expect(result.map((r) => r.key)).toEqual(["posts", "changed", "already", "failed", "pending"]);
    expect(result.find((r) => r.key === "pending")!.label).toBe("Not done");
    expect(countRows(counts(), "result").map((r) => r.key)).toEqual(["posts"]);
  });
  test("row statuses, fields and post statuses read as plain words", () => {
    expect(changeStatus("applied")).toEqual({ label: "Updated", tone: "ok" });
    expect(changeStatus("undo_conflict").tone).toBe("warn");
    expect(changeStatus("something_new")).toEqual({ label: "something_new", tone: "idle" });
    expect(fieldLabel("scheduledAt")).toBe("Time");
    expect(fieldLabel("unknown")).toBe("Post");
    expect(statusWord("scheduled")).toBe("Scheduled");
    expect(undoLabel([], ["instagram", "youtube"])).toBe("Undo all");
    expect(undoLabel(["instagram", "youtube"], ["instagram", "youtube"])).toBe("Undo all");
    expect(undoLabel(["instagram"], ["instagram", "youtube"])).toBe("Undo on 1 platform");
    expect(CHANGE_TABS.map((t) => t.id)).toEqual(["all", "changed", "problems"]);
    expect(PREVIEW_TABS.map((t) => t.id)).toEqual(["all", "pending", "problems"]);
    for (const t of [...CHANGE_TABS, ...PREVIEW_TABS]) expect(t.label).not.toMatch(/[\u2014\u{1F300}-\u{1FAFF}]/u);
  });
  test("a long caption is cut around the change, so words added at the end are shown", () => {
    const before = "word ".repeat(200).trim();
    const after = `${before}\n\nTry it free at outlly.com`;
    const x = excerpt(before, after);
    expect(x.after.endsWith("Try it free at outlly.com")).toBe(true);
    expect(x.after.startsWith("…")).toBe(true);
    expect(x.after.length).toBeLessThanOrEqual(242);
    expect(x.before.length).toBeLessThanOrEqual(242);
    expect(excerpt("short", "short and sweet")).toEqual({ before: "short", after: "short and sweet" });
    expect(excerpt("", "x".repeat(400)).before).toBe("");
    // The cut never lands in the middle of an emoji.
    const emoji = `${"🙂".repeat(200)} end`;
    const cut = excerpt(emoji, `${emoji} more`);
    for (const side of [cut.before, cut.after]) {
      const body = side.replace(/^…/, "");
      const first = body.charCodeAt(0);
      expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
    }
  });
});

describe("R1565 task card: where it sits in the chat", () => {
  test("a task's card is under its latest agent message, once", () => {
    const msgs = [
      { id: "m1", role: "user", taskId: "t1" },
      { id: "m2", role: "agent", taskId: "t1" },
      { id: "m3", role: "user", taskId: "t1" },
      { id: "m4", role: "agent", taskId: "t1" },
      { id: "m5", role: "user", taskId: null },
      { id: "m6", role: "agent", taskId: "t2" },
    ];
    const a = taskAnchors(msgs);
    expect([...a]).toEqual([["m4", "t1"], ["m6", "t2"]]);
    // A task whose agent message is not loaded yet still gets its card, on the creator's message.
    expect([...taskAnchors([{ id: "m1", role: "user", taskId: "t9" }])]).toEqual([["m1", "t9"]]);
    expect(taskAnchors([{ id: "m1", role: "user" }]).size).toBe(0);
  });
  test("a fresh answer replaces the task in place or is added at the end", () => {
    const t = (id: string, status: string) => ({ id, status }) as unknown as TaskView;
    expect(mergeTask(undefined, t("a", "awaiting_approval")).map((x) => x.id)).toEqual(["a"]);
    const merged = mergeTask([t("a", "awaiting_approval"), t("b", "completed")], t("a", "completed"));
    expect(merged.map((x) => [x.id, x.status])).toEqual([["a", "completed"], ["b", "completed"]]);
    expect(mergeTask([t("a", "completed")], t("c", "queued")).map((x) => x.id)).toEqual(["a", "c"]);
  });
});

describe("R1565 admin numbers", () => {
  test("a rate with nothing to divide by is no data, never 0% or NaN", () => {
    expect(rate(0, 0)).toBeNull();
    expect(rate(1, 3)).toBe(33.3);
    expect(rate(5, 5)).toBe(100);
    expect(rate(-2, 4)).toBe(0);
  });
  test("average duration counts finished rows only", () => {
    const at = new Date("2026-01-01T00:00:00Z");
    expect(avgSeconds([])).toBeNull();
    expect(avgSeconds([{ createdAt: at, finishedAt: null }])).toBeNull();
    expect(avgSeconds([{ createdAt: at, finishedAt: new Date(at.getTime() + 2_000) }, { createdAt: at, finishedAt: new Date(at.getTime() + 5_000) }, { createdAt: at, finishedAt: null }])).toBe(3.5);
    expect(fmtSeconds(null)).toBe("No data");
    expect(fmtSeconds(42)).toBe("42 s");
    expect(fmtSeconds(125)).toBe("2 min 5 s");
  });
  test("a stored plan gives tool names only; anything that isn't a name is dropped", () => {
    expect(toolsOfPlan('["bulk_append_caption_text","approve","apply","verify"]')).toEqual(["bulk_append_caption_text", "approve", "apply", "verify"]);
    expect(toolsOfPlan('["list_failed_posts", 7, "Try it free at outlly.com", {"x":1}]')).toEqual(["list_failed_posts"]);
    expect(toolsOfPlan("not json")).toEqual([]);
    expect(toolsOfPlan(null)).toEqual([]);
    expect(toolsOfPlan('{"a":1}')).toEqual([]);
  });
});

describe("R1565 source: routes and components", () => {
  const routes = ["", "/approve", "/cancel", "/undo", "/retry", "/continue", "/changes"];
  test("every task route exists, is signed-in only through route(), and is never cached", () => {
    for (const r of routes) {
      const p = `app/api/agent/tasks/[id]${r}/route.ts`;
      expect(existsSync(join(root, p)), p).toBe(true);
      const src = read(p);
      expect(src, p).toContain("route<");
      expect(src, p).toContain("NO_STORE");
      expect(src, p).toMatch(/limit: \[\d+, 60_000\]/);
      expect(src, p).toMatch(r === "" || r === "/changes" ? /export const GET/ : /export const POST/);
      // The owner comes from the session, never from the request.
      expect(src, p).not.toMatch(/ownerId\s*[:=]\s*(body|req|params)/);
    }
  });
  test("the card reads progress with GET, sends the second yes for a change that can't be undone, and tells the calendar once", () => {
    const src = read("components/agent/TaskCard.tsx");
    expect(src.startsWith('"use client"')).toBe(true);
    expect(src).toContain("/api/agent/tasks/");
    expect(src).toContain('{ confirmed: true }');
    expect(src).toContain("announcePostsChanged()");
    expect(src).toContain("progressOf(");
    expect(src).not.toMatch(/0 of 0/);
    expect(src).not.toMatch(/\u2014/);
  });
  test("a run with no steps is never drawn as 0 of 0 steps", () => {
    const src = read("components/agent/RunCard.tsx");
    expect(src).toContain("run.stepsTotal > 0 ?");
    expect(src).toContain('"Started "');
  });
  test("the pure card file has no React and no client marker, so a server page may read it", () => {
    const src = read("components/agent/task-card-core.ts");
    expect(src).not.toContain("use client");
    expect(src).not.toMatch(/from "react"/);
  });
});
