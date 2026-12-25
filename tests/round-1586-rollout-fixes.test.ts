/**
 * R1586: what an independent read of R1585 found. The admin route takes only the five shares the card offers, the
 * line about a partial share says where the rest really make their videos, a device export that is running keeps its
 * battery reading when the choice is taken away, and the card and the doc say what the numbers leave out.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";

import * as r from "../lib/render/rollout-core";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("the share an admin can save", () => {
  test("only 5, 10, 25, 50 and 100 are steps", () => {
    for (const n of r.ROLLOUT_STEPS) expect(r.isRolloutStep(n)).toBe(true);
    for (const n of [0, 1, 7, 37, 99, 101, 140, -5, 12.5, Number.NaN, "50", null, undefined, true]) expect(r.isRolloutStep(n)).toBe(false);
  });
  test("the route's body is built on that check and refuses the rest", () => {
    const route = read("app/api/admin/rendering/route.ts");
    expect(route).toContain('percent: z.number().refine(isRolloutStep, "Choose 5, 10, 25, 50 or 100.").optional() }).strict();');
    expect(route).not.toContain(".min(0).max(100)");
    // The same shape as the route's, so the refusals are exercised and not only read.
    const Body = z.object({ editor: z.boolean().optional(), clipper: z.boolean().optional(), percent: z.number().refine(r.isRolloutStep, "Choose 5, 10, 25, 50 or 100.").optional() }).strict();
    for (const n of r.ROLLOUT_STEPS) expect(Body.safeParse({ percent: n }).success).toBe(true);
    for (const bad of [{ percent: 0 }, { percent: 7 }, { percent: 37 }, { percent: 140 }, { percent: "50" }, { percent: 12.5 }, { share: 50 }, { editor: "yes" }]) expect(Body.safeParse(bad).success).toBe(false);
    expect(Body.safeParse({ editor: false }).success).toBe(true);
    expect(Body.safeParse({}).success).toBe(true);
  });
  test("a stored share that isn't a step is still read without throwing", () => {
    expect(r.normalizeRollout({ percent: 37 }).percent).toBe(37);
    expect(r.offerFor(r.normalizeRollout({ percent: 0 }), "any-studio")).toEqual(r.OFFER_CLOSED);
  });
});

describe("what the admin is told", () => {
  test("a partial share says where the rest make their videos", () => {
    expect(r.rolloutLine({ editor: true, clipper: false, percent: 25 })).toBe("Offered to about 25 in 100 studios in the Editor. The rest make videos on Outlly's servers.");
    expect(r.rolloutLine({ editor: false, clipper: true, percent: 25 })).toBe("Offered to about 25 in 100 studios in Shorts Clipper. The rest make videos in the tab.");
    expect(r.rolloutLine({ editor: true, clipper: true, percent: 50 })).toBe("Offered to about 50 in 100 studios in the Editor and Shorts Clipper. The rest make videos on Outlly's servers or in the tab.");
    expect(r.rolloutLine(r.ROLLOUT_DEFAULT)).toBe("Offered to every studio in the Editor and Shorts Clipper.");
  });
  test("the card and the doc say what the numbers leave out", () => {
    const card = read("components/admin/DeviceRenderCard.tsx");
    expect(card).toContain("The servers' time adds up finished videos only");
    expect(card).toContain("Clips made on a device include those made in the tab.");
    expect(card).not.toMatch(/[\u2013\u2014]/);
    const doc = read("docs/editor-rollout.md");
    expect(doc).toContain("any other share is refused (R1586)");
    expect(doc).toContain('In Shorts Clipper the\nclip is made in the tab ("Export in this tab")');
    expect(doc).toContain("Only finished ones are counted.");
    expect(doc).toContain("neither table has an index made for this question");
    expect(doc).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("a device export that is running when the choice is taken away", () => {
  test("the battery is watched while a run exists, whatever the offer says", () => {
    const modal = read("components/editor/export/ExportModal.tsx");
    expect(modal).toContain("const watching = (open && !!files) || !!run;");
    expect(modal).toContain("if (!watching) return;\n    return watchPower(setPower);\n  }, [watching]);");
    expect(modal).not.toContain("if (!watching || !files) return;");
    // Still left alone: the choice goes back to the servers only when nothing is running or finished.
    expect(modal).toContain('if (!offered && where === "device" && !run && !result) setWhere("server");');
  });
});
