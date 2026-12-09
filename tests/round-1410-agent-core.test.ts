/**
 * R1410 Outlly Agent core: the run/step state machine and approval binding.
 * - A run's status follows its steps; paused/cancelled stay put.
 * - Retries back off 30 s, 2 m, 10 m and respect Retry-After; external side effects with an unknown outcome
 *   reconcile instead of retrying blind.
 * - An approval only covers the exact action it was made for.
 */
import { describe, expect, test } from "bun:test";
import {
  backoffMs,
  canRunMove,
  canStepMove,
  dependencyMoves,
  deriveRunStatus,
  leaseFree,
  stepAfter,
  type StepLite,
} from "../lib/agent/state-core";
import { actionHash, approvalExpiresAt, canDecide, canonicalJson, checkDecision } from "../lib/agent/approval-core";
import { TOOL_NAMES } from "../lib/agent/types";

const s = (key: string, status: StepLite["status"], dependsOn: string[] = [], outcome?: string): StepLite => ({ key, status, dependsOn, outcome });

describe("deriveRunStatus", () => {
  test("anything runnable means running", () => {
    expect(deriveRunStatus([s("a", "done"), s("b", "ready", ["a"])], "queued")).toBe("running");
    expect(deriveRunStatus([s("a", "running")], "queued")).toBe("running");
  });
  test("approval needed and nothing runnable", () => {
    expect(deriveRunStatus([s("a", "done"), s("b", "waiting_approval", ["a"]), s("c", "pending", ["b"])], "running")).toBe("awaiting_approval");
  });
  test("needs_info wins over approvals", () => {
    expect(deriveRunStatus([s("a", "waiting", [], "needs_info"), s("b", "waiting_approval")], "running")).toBe("awaiting_info");
  });
  test("waiting on the outside world stays running", () => {
    expect(deriveRunStatus([s("a", "done"), s("b", "waiting", ["a"], "waiting")], "running")).toBe("running");
  });
  test("final mixes", () => {
    // A skipped step did not happen (turned down, expired, or behind a failure): never "completed".
    expect(deriveRunStatus([s("a", "done"), s("b", "skipped")], "running")).toBe("partial");
    expect(deriveRunStatus([s("a", "done"), s("b", "done")], "running")).toBe("completed");
    expect(deriveRunStatus([s("a", "failed"), s("b", "skipped", ["a"])], "running")).toBe("failed");
    expect(deriveRunStatus([s("a", "skipped"), s("b", "skipped", ["a"])], "running")).toBe("cancelled");
    expect(deriveRunStatus([s("a", "skipped"), s("b", "cancelled")], "running")).toBe("cancelled");
    expect(deriveRunStatus([s("a", "done"), s("b", "failed")], "running")).toBe("partial");
    expect(deriveRunStatus([s("a", "done"), s("b", "blocked")], "running")).toBe("partial");
    expect(deriveRunStatus([s("a", "failed"), s("b", "blocked")], "running")).toBe("failed");
    expect(deriveRunStatus([s("a", "cancelled"), s("b", "cancelled")], "running")).toBe("cancelled");
  });
  test("paused and cancelled are explicit", () => {
    expect(deriveRunStatus([s("a", "ready")], "paused")).toBe("paused");
    expect(deriveRunStatus([s("a", "ready")], "cancelled")).toBe("cancelled");
  });
});

describe("dependencyMoves", () => {
  test("ready only when every dependency is done", () => {
    const r = dependencyMoves([s("a", "done"), s("b", "done"), s("c", "pending", ["a", "b"]), s("d", "pending", ["c"])]);
    expect(r.ready).toEqual(["c"]);
    expect(r.skip).toEqual([]);
  });
  test("a skipped dependency is not satisfied: the chain behind it is skipped, pass by pass", () => {
    const first = dependencyMoves([s("a", "failed"), s("b", "pending", ["a"]), s("c", "pending", ["b"])]);
    expect(first).toEqual({ ready: [], skip: [{ key: "b", because: "a" }] });
    const second = dependencyMoves([s("a", "failed"), s("b", "skipped", ["a"]), s("c", "pending", ["b"])]);
    expect(second).toEqual({ ready: [], skip: [{ key: "c", because: "b" }] });
    const mixed = dependencyMoves([s("a", "done"), s("b", "skipped"), s("c", "pending", ["a", "b"])]);
    expect(mixed).toEqual({ ready: [], skip: [{ key: "c", because: "b" }] });
  });
  test("skipped when a dependency failed, was blocked, cancelled or is missing", () => {
    const r = dependencyMoves([s("a", "failed"), s("b", "pending", ["a"]), s("c", "pending", ["zz"]), s("d", "blocked"), s("e", "pending", ["d"])]);
    expect(r.skip).toEqual([
      { key: "b", because: "a" },
      { key: "c", because: "missing" },
      { key: "e", because: "d" },
    ]);
  });
});

describe("transitions", () => {
  test("final steps never move except retry", () => {
    expect(canStepMove("done", "ready")).toBe(false);
    expect(canStepMove("cancelled", "ready")).toBe(false);
    expect(canStepMove("failed", "ready")).toBe(true);
    expect(canStepMove("blocked", "ready")).toBe(true);
    expect(canStepMove("pending", "running")).toBe(false);
  });
  test("runs", () => {
    expect(canRunMove("completed", "running")).toBe(false);
    expect(canRunMove("cancelled", "queued")).toBe(false);
    expect(canRunMove("paused", "queued")).toBe(true);
    expect(canRunMove("running", "running")).toBe(true);
  });
});

describe("retries", () => {
  const now = new Date("2026-12-09T10:00:00Z");
  test("backoff ladder and Retry-After", () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(120_000);
    expect(backoffMs(3)).toBe(600_000);
    expect(backoffMs(9)).toBe(600_000);
    expect(backoffMs(1, 300_000)).toBe(300_000);
    expect(backoffMs(1, 10 * 3_600_000)).toBe(3_600_000);
  });
  test("rate limited retries until attempts run out", () => {
    const v = stepAfter({ outcome: "rate_limited", attempts: 1, maxAttempts: 3, sideEffect: "external", now });
    expect(v.status).toBe("ready");
    expect(v.nextAt?.getTime()).toBe(now.getTime() + 30_000);
    expect(stepAfter({ outcome: "rate_limited", attempts: 3, maxAttempts: 3, sideEffect: "none", now }).status).toBe("failed");
  });
  test("unknown external outcome reconciles, never retries blind", () => {
    const v = stepAfter({ outcome: "unknown", attempts: 1, maxAttempts: 3, sideEffect: "external", now });
    expect(v).toMatchObject({ status: "waiting", reconcile: true });
    expect(stepAfter({ outcome: "unknown", attempts: 1, maxAttempts: 3, sideEffect: "none", now })).toMatchObject({ status: "ready", reconcile: false });
  });
  test("outcomes map to honest statuses", () => {
    expect(stepAfter({ outcome: "ok", attempts: 1, maxAttempts: 1, sideEffect: "none", now }).status).toBe("done");
    expect(stepAfter({ outcome: "not_supported", attempts: 1, maxAttempts: 3, sideEffect: "none", now }).status).toBe("blocked");
    expect(stepAfter({ outcome: "out_of_credits", attempts: 1, maxAttempts: 3, sideEffect: "external", now }).status).toBe("blocked");
    expect(stepAfter({ outcome: "needs_approval", attempts: 1, maxAttempts: 3, sideEffect: "external", now }).status).toBe("waiting_approval");
    expect(stepAfter({ outcome: "needs_client", attempts: 1, maxAttempts: 3, sideEffect: "none", now }).status).toBe("waiting");
    expect(stepAfter({ outcome: "failed", attempts: 1, maxAttempts: 3, sideEffect: "none", now }).status).toBe("failed");
  });
  test("leases", () => {
    expect(leaseFree(null, now)).toBe(true);
    expect(leaseFree(new Date(now.getTime() + 1), now)).toBe(false);
    expect(leaseFree(new Date(now.getTime() - 1), now)).toBe(true);
  });
});

describe("approvals", () => {
  const now = new Date("2026-12-09T10:00:00Z");
  const action = { kind: "comment_reply" as const, accountId: "acc1", platform: "instagram", payload: { commentId: "c1", text: "Thanks!" } };
  test("canonical JSON ignores key order and undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [1, undefined] } })).toBe('{"a":{"c":[1,null]},"b":1}');
    expect(actionHash(action)).toBe(actionHash({ platform: "instagram", payload: { text: "Thanks!", commentId: "c1" }, accountId: "acc1", kind: "comment_reply" }));
  });
  test("any change breaks the binding", () => {
    const h = actionHash(action);
    expect(actionHash({ ...action, payload: { commentId: "c1", text: "Thanks!!" } })).not.toBe(h);
    expect(actionHash({ ...action, accountId: "acc2" })).not.toBe(h);
    expect(actionHash({ ...action, payload: { commentId: "c2", text: "Thanks!" } })).not.toBe(h);
  });
  test("checkDecision", () => {
    const approval = { status: "pending", actionHash: actionHash(action), expiresAt: new Date(now.getTime() + 1000) };
    expect(checkDecision({ approval, current: action, role: "owner", now, decision: "approve" })).toEqual({ ok: true });
    expect(checkDecision({ approval, current: action, role: "manager", now, decision: "approve" }).ok).toBe(true);
    expect(checkDecision({ approval, current: action, role: "editor", now, decision: "approve" })).toMatchObject({ code: "forbidden" });
    expect(checkDecision({ approval, current: { ...action, payload: { commentId: "c1", text: "x" } }, role: "owner", now, decision: "approve" })).toMatchObject({ code: "changed" });
    expect(checkDecision({ approval, current: null, role: "owner", now, decision: "approve" })).toMatchObject({ code: "changed" });
    expect(checkDecision({ approval: { ...approval, status: "approved" }, current: action, role: "owner", now, decision: "approve" })).toMatchObject({ code: "not_pending" });
    expect(checkDecision({ approval: { ...approval, expiresAt: now }, current: action, role: "owner", now, decision: "reject" })).toMatchObject({ code: "expired" });
    expect(checkDecision({ approval, current: null, role: "owner", now, decision: "reject" })).toEqual({ ok: true });
    expect(canDecide("editor")).toBe(false);
  });
  test("expiry takes the earliest end", () => {
    const when = new Date(now.getTime() + 3_600_000);
    expect(approvalExpiresAt("schedule", now, { when }).getTime()).toBe(when.getTime());
    const windowEndsAt = new Date(now.getTime() + 600_000);
    expect(approvalExpiresAt("dm_reply", now, { windowEndsAt }).getTime()).toBe(windowEndsAt.getTime());
    expect(approvalExpiresAt("comment_reply", now).getTime()).toBe(now.getTime() + 72 * 3_600_000);
  });
});

test("tool names are unique", () => {
  expect(new Set(TOOL_NAMES).size).toBe(TOOL_NAMES.length);
});
