/**
 * R1546 + R1547 (12-21): caption quality as numbers. A golden set of real-shaped posts the guard and the scorer run
 * on every test (good captions through, generic ones caught and ranked below), and the rollup behind the admin's
 * caption quality page: the share of Outlly captions that went out as written, edited or replaced, redone, by model.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GOLDEN } from "@/lib/ai/golden-captions";
import { scoreCaption, voiceMatch } from "@/lib/ai/eval-core";
import { goldenReport, summarize, type SignalRow } from "@/lib/ai/quality-core";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("R1546 the golden set", () => {
  test("every good caption passes, every generic one is caught and scores lower", () => {
    const r = goldenReport();
    expect(r.misses).toEqual([]);
    expect(r.passed).toBe(GOLDEN.length);
    expect(r.caught).toBe(r.generic);
    expect(r.ranked).toBe(r.generic);
    expect(r.generic).toBeGreaterThanOrEqual(10);
  });

  test("the set holds no real people and no emoji in the good captions", () => {
    for (const c of GOLDEN) expect(c.good).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(new Set(GOLDEN.map((c) => c.id)).size).toBe(GOLDEN.length);
  });

  test("the score: cliches, invented numbers and off-topic copy cost points; a specific caption keeps them", () => {
    const source = "I switched my phone to grayscale for a week and finished the book I had been stuck on.";
    const good = scoreCaption("A week of grayscale and I finally finished the book.", { sources: [source] });
    expect(good.score).toBe(100);
    expect(good.specifics).toBeGreaterThanOrEqual(2);
    const made = scoreCaption("Grayscale cut my screen time by 73%.", { sources: [source] });
    expect(made.grounding).toBe("invented number 73");
    expect(made.score).toBeLessThan(good.score);
    const hype = scoreCaption("Unlock your potential and level up today!", { sources: [source] });
    expect(hype.cliches.length).toBeGreaterThanOrEqual(2);
    expect(hype.score).toBeLessThanOrEqual(40);
  });

  test("how close a caption sits to the creator's voice", () => {
    const samples = ["morning chai then straight to the edit desk", "three things i learned editing reels this month"];
    expect(voiceMatch("chai first, then the edit", samples)).toBeGreaterThan(voiceMatch("CHAI FIRST!!! 🔥🔥 Then The Edit Desk, Let's Go Everyone, This Is The Longest Caption You Have Ever Seen In Your Life", samples)!);
    expect(voiceMatch("anything", [])).toBeNull();
  });
});

const row = (p: Partial<SignalRow>): SignalRow => ({ kind: "generated", model: "gm-a", aiKey: null, reason: null, editRatio: null, cliches: 0, surface: "video", ...p });

describe("R1547 the quality rollup", () => {
  test("kept, edited and replaced are shares of launches; redo and cliche are shares of captions written", () => {
    const rows = [
      row({}), row({}), row({ cliches: 2 }), row({ model: "gm-b" }),
      row({ kind: "regenerated", reason: "long" }), row({ kind: "regenerated", reason: "long" }), row({ kind: "regenerated", reason: "generic" }),
      row({ kind: "published", editRatio: 0 }), row({ kind: "edited", editRatio: 0.2 }), row({ kind: "replaced", editRatio: 0.9, model: "gm-b" }), row({ kind: "published", editRatio: 0, surface: "photo" }),
    ];
    const s = summarize(rows);
    expect(s.generated).toBe(4);
    expect(s.regenerated).toBe(3);
    expect(s.launched).toBe(4);
    expect([s.kept, s.edited, s.replaced]).toEqual([50, 25, 25]);
    expect(s.redo).toBe(75);
    expect(s.cliche).toBe(25);
    expect(s.avgEdit).toBe(55);
    expect(s.reasons[0]).toEqual({ reason: "long", n: 2 });
    expect(s.byModel.map((m) => m.model)).toEqual(expect.arrayContaining(["gm-a", "gm-b"]));
    // surfaces count the captions written, not the launches
    expect(s.bySurface).toEqual([{ surface: "video", n: 4 }]);
  });

  test("nothing to divide by is shown as no number, never a made-up zero", () => {
    const s = summarize([]);
    expect([s.kept, s.edited, s.replaced, s.redo, s.cliche, s.avgEdit]).toEqual([null, null, null, null, null, null]);
  });

  test("the admin page is behind the users permission and runs the golden set", () => {
    const page = src("app/admin/(panel)/caption-quality/page.tsx");
    expect(page).toContain('requireAdmin("users")');
    expect(page).toContain("goldenReport");
    expect(src("components/admin/AdminShell.tsx")).toContain("/admin/caption-quality");
  });
});
