/**
 * R1603 spec 2 + 3: drag and drop as plans. A plan lists only posts that change; a day drop keeps the time of day;
 * an hour drop keeps the minutes; reordering deals the day's own times out again; split parts and a selection move
 * by the same shift; a single clean move saves at once, anything bigger is shown first.
 */
import { describe, expect, test } from "bun:test";
import { carried, indexBefore, moveBody, movedLine, needsConfirm, planDay, planHour, planOrder, planProblem, planStep, toggle, type DragItem } from "../lib/calendar/dnd-core";

const tz = "Asia/Kolkata";
const it = (id: string, at: string, parts?: DragItem["parts"]): DragItem => ({ id, at, ...(parts ? { parts } : {}) });

describe("day and hour drops", () => {
  test("a day drop keeps the time of day in the creator's zone", () => {
    const a = it("a", "2026-12-30T04:30:00Z");
    expect(planDay(a, [a], "2027-01-02", tz).moves).toEqual([{ postId: "a", from: a.at, to: "2027-01-02T04:30:00.000Z" }]);
    expect(planDay(a, [a], "2026-12-30", tz).moves).toEqual([]);
  });
  test("carried items move the same number of days", () => {
    const a = it("a", "2026-12-30T04:30:00Z");
    const b = it("b", "2026-12-31T10:00:00Z");
    const moves = planDay(a, [a, b], "2027-01-01", tz).moves;
    expect(moves.map((m) => [m.postId, m.to])).toEqual([["a", "2027-01-01T04:30:00.000Z"], ["b", "2027-01-02T10:00:00.000Z"]]);
  });
  test("split parts shift together", () => {
    const lead = it("a", "2026-12-30T04:30:00Z", [{ id: "a", at: "2026-12-30T04:30:00Z" }, { id: "a2", at: "2026-12-30T06:30:00Z" }]);
    expect(planDay(lead, [lead], "2026-12-31", tz).moves.map((m) => m.postId)).toEqual(["a", "a2"]);
  });
  test("an hour drop keeps the minutes", () => {
    const a = it("a", "2026-12-30T04:45:00Z");
    expect(planHour(a, [a], "2026-12-30", 15, tz).moves[0]!.to).toBe("2026-12-30T09:45:00.000Z");
  });
});

describe("reorder", () => {
  const day = [it("a", "2026-12-30T04:00:00Z"), it("b", "2026-12-30T06:00:00Z"), it("c", "2026-12-30T08:00:00Z")];
  test("the day's times are dealt out again; others untouched", () => {
    const moves = planOrder(day, "c", 0).moves;
    expect(moves).toEqual([
      { postId: "c", from: "2026-12-30T08:00:00Z", to: "2026-12-30T04:00:00.000Z" },
      { postId: "a", from: "2026-12-30T04:00:00Z", to: "2026-12-30T06:00:00.000Z" },
      { postId: "b", from: "2026-12-30T06:00:00Z", to: "2026-12-30T08:00:00.000Z" },
    ]);
  });
  test("move up / down swap neighbours only; at an edge nothing changes", () => {
    expect(planStep(day, "b", -1).moves.map((m) => m.postId).sort()).toEqual(["a", "b"]);
    expect(planStep(day, "a", -1).moves).toEqual([]);
    expect(planStep(day, "c", 1).moves).toEqual([]);
  });
  test("drop index is before the card under the pointer", () => {
    expect(indexBefore(day, "b", "c")).toBe(1);
    expect(indexBefore(day, null, "a")).toBe(2);
    expect(indexBefore(day, "zz", "a")).toBe(2);
  });
});

describe("selection and saving", () => {
  test("carried = dragged plus the selection it is part of", () => {
    const all = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(carried(all[0]!, new Set(["a", "c"]), all).map((x) => x.id)).toEqual(["a", "c"]);
    expect(carried(all[1]!, new Set(["a", "c"]), all).map((x) => x.id)).toEqual(["b"]);
    expect([...toggle(new Set(["a"]), "a")]).toEqual([]);
    expect([...toggle(new Set(["a"]), "b")]).toEqual(["a", "b"]);
  });
  test("a time gone is refused before sending", () => {
    const now = Date.parse("2026-12-30T05:00:00Z");
    expect(planProblem({ kind: "day", moves: [{ postId: "a", from: "x", to: "2026-12-30T04:00:00Z" }] }, now)).toBe("That time has already passed. Pick a later one.");
    expect(planProblem({ kind: "day", moves: [{ postId: "a", from: "x", to: "2026-12-31T04:00:00Z" }] }, now)).toBeNull();
  });
  test("only one clean move saves without a proposal", () => {
    const one = { kind: "day" as const, moves: [{ postId: "a", from: "x", to: "y" }] };
    const two = { kind: "day" as const, moves: [...one.moves, { postId: "b", from: "x", to: "y" }] };
    expect(needsConfirm(one, { moved: [] })).toBe(false);
    expect(needsConfirm(one, null)).toBe(true);
    expect(needsConfirm(one, { moved: [], unconfirmed: ["2026-12-30"] })).toBe(true);
    expect(needsConfirm(one, { moved: [], conflicts: { days: [{ day: "2026-12-30" }] } })).toBe(true);
    expect(needsConfirm(two, { moved: [] })).toBe(true);
  });
  test("the move body carries dry run, confirmed days and versions only when given", () => {
    const plan = { kind: "day" as const, moves: [{ postId: "a", from: "x", to: "2026-12-31T04:00:00Z" }] };
    expect(moveBody(plan)).toEqual({ moves: [{ postId: "a", scheduledAt: "2026-12-31T04:00:00Z" }] });
    expect(moveBody(plan, { dryRun: true, confirmedDays: ["2026-12-31"], updatedAt: () => "v1" })).toEqual({ moves: [{ postId: "a", scheduledAt: "2026-12-31T04:00:00Z", expectedUpdatedAt: "v1" }], confirmedDays: ["2026-12-31"], dryRun: true });
    expect(movedLine(1, "Thu 9:00 AM")).toBe("Moved to Thu 9:00 AM.");
    expect(movedLine(3, null)).toBe("Moved 3 posts.");
  });
});

describe("touch and picker wiring (source)", () => {
  const read = (f: string) => require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "..", f), "utf8") as string;
  test("each card registers a non-passive touchmove blocker from the start, cancelling only while held", () => {
    const s = read("components/calendar/useTouchDrag.ts");
    expect(s).toContain('el.addEventListener("touchmove", block, { passive: false })');
    expect(s).toContain("if (heldRef.current && e.cancelable) e.preventDefault();");
    expect(s).toContain("ref: cardRef(id),");
    expect(read("components/calendar/CardBits.tsx")).toContain("ref: (el: HTMLElement | null) => void;");
  });
  test("without showPicker the selection bar shows a real date field", () => {
    const s = read("components/calendar/CalendarView.tsx");
    expect(s).toContain('useEffect(() => setCanShowPicker("showPicker" in HTMLInputElement.prototype), []);');
    expect(s).toContain('<input type="date" aria-label="Move to a day" disabled={!selected.size || planBusy} className="h-11');
  });
});
