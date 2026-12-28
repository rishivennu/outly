/**
 * R1601: the batch board's rules: reorder deals the batch's slots out again in the new order, move slot changes one
 * item's time, undo and reset order, and the input helpers (touch long press vs scroll, edge scroll, drop index,
 * keyboard moves, what a screen reader hears).
 */
import { describe, expect, test } from "bun:test";
import { boardOf, canUndo, dropIndex, edgeSpeed, historyOf, HISTORY_MAX, keyStep, LONG_PRESS_MS, moveIndex, moveSay, moveSlot, orderChanged, pressIntent, push, reorder, resetOrder, slotSequence, undo } from "../lib/schedule/board-core";

const t = (d: number) => `2027-01-0${d}T13:30:00.000Z`;
const five = () => boardOf(["r1", "r2", "r3", "r4", "r5"].map((id, i) => ({ id, at: t(i + 1) })));

describe("reorder", () => {
  test("the fifth reel dragged to the top takes the first slot; the other four shift down one", () => {
    const s = five();
    const next = reorder(s, moveIndex(s.order, 4, 0));
    expect(next.order).toEqual(["r5", "r1", "r2", "r3", "r4"]);
    expect(next.at).toEqual({ r5: t(1), r1: t(2), r2: t(3), r3: t(4), r4: t(5) });
    expect(slotSequence(next)).toEqual(slotSequence(s));
  });

  test("a different set of items is refused (nothing lost)", () => {
    const s = five();
    expect(reorder(s, ["r1", "r2"])).toBe(s);
    expect(reorder(s, ["r1", "r2", "r3", "r4", "zz"])).toBe(s);
  });

  test("items without a time go last in the slot sequence", () => {
    const s = boardOf([{ id: "a", at: null }, { id: "b", at: t(2) }]);
    expect(slotSequence(s)).toEqual([t(2), null]);
  });

  test("moveIndex clamps and keeps every item", () => {
    expect(moveIndex(["a", "b", "c"], 0, 9)).toEqual(["b", "c", "a"]);
    expect(moveIndex(["a", "b", "c"], 2, -3)).toEqual(["c", "a", "b"]);
    expect(moveIndex(["a", "b"], 5, 0)).toEqual(["a", "b"]);
  });
});

describe("move slot", () => {
  test("one item to another day: pinned, the board reads in time order, the others keep their times", () => {
    const s = five();
    const next = moveSlot(s, "r1", "2027-01-09T13:30:00.000Z");
    expect(next.order).toEqual(["r2", "r3", "r4", "r5", "r1"]);
    expect(next.pinned.r1).toBe(true);
    expect(next.at.r2).toBe(t(2));
    expect(moveSlot(s, "nope", t(3))).toBe(s);
    expect(moveSlot(s, "r1", "not a date")).toBe(s);
  });
});

describe("undo and reset order", () => {
  test("undo walks back whole states; a no-op change adds nothing; reset order is undoable", () => {
    let h = historyOf(five());
    expect(canUndo(h)).toBe(false);
    h = push(h, reorder(h.present, moveIndex(h.present.order, 4, 0)));
    h = push(h, h.present);
    expect(h.past).toHaveLength(1);
    expect(orderChanged(h)).toBe(true);
    h = resetOrder(h);
    expect(h.present.order).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    expect(h.present.at.r1).toBe(t(1));
    expect(orderChanged(h)).toBe(false);
    h = undo(h);
    expect(h.present.order[0]).toBe("r5");
    h = undo(undo(h));
    expect(h.present).toEqual(five());
  });

  test("history is capped", () => {
    let h = historyOf(five());
    for (let i = 0; i < HISTORY_MAX + 10; i++) h = push(h, moveSlot(h.present, "r1", `2027-02-01T${String(i % 24).padStart(2, "0")}:${String(i).padStart(2, "0").slice(-2)}:00.000Z`));
    expect(h.past.length).toBeLessThanOrEqual(HISTORY_MAX);
  });
});

describe("input", () => {
  test("touch: a still long press is a drag, moving first is a scroll", () => {
    expect(pressIntent(100, 0, 2)).toBe("wait");
    expect(pressIntent(LONG_PRESS_MS, 0, 0)).toBe("drag");
    expect(pressIntent(120, 0, 30)).toBe("scroll");
  });

  test("edge auto-scroll speeds up toward the edge, zero in the middle", () => {
    expect(edgeSpeed(400, 0, 800)).toBe(0);
    expect(edgeSpeed(0, 0, 800)).toBe(-18);
    expect(edgeSpeed(790, 0, 800)).toBeGreaterThan(0);
  });

  test("dropIndex by card middles", () => {
    expect(dropIndex(10, [50, 150, 250])).toBe(0);
    expect(dropIndex(160, [50, 150, 250])).toBe(2);
    expect(dropIndex(999, [50, 150, 250])).toBe(3);
  });

  test("keyboard: Space picks up, arrows move within bounds, Enter drops, Escape returns to the origin", () => {
    let st = keyStep(" ", { picked: null, index: 2, origin: null, count: 5 });
    expect(st.picked).toBe(2);
    st = keyStep("ArrowUp", { picked: 2, index: 2, origin: 2, count: 5 });
    expect(st.picked).toBe(1);
    expect(keyStep("ArrowUp", { picked: 0, index: 0, origin: 2, count: 5 }).picked).toBe(0);
    expect(keyStep("End", { picked: 1, index: 1, origin: 2, count: 5 }).picked).toBe(4);
    expect(keyStep("Enter", { picked: 1, index: 1, origin: 2, count: 5 })).toEqual({ picked: null, index: 1, done: "drop" });
    expect(keyStep("Escape", { picked: 1, index: 1, origin: 2, count: 5 })).toEqual({ picked: null, index: 2, done: "cancel" });
    expect(keyStep("ArrowDown", { picked: null, index: 1, origin: null, count: 5 }).picked).toBeNull();
  });

  test("what a screen reader hears", () => {
    expect(moveSay("Reel 5", 0, 5, "Mon 4 Jan, 7:00 PM")).toBe("Reel 5 moved to position 1 of 5. It now goes out Mon 4 Jan, 7:00 PM.");
    expect(moveSay("Reel 5", 1, 5, null)).toBe("Reel 5 moved to position 2 of 5.");
  });
});
