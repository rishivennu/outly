/**
 * R1361 cycle 4: moments from the real end-to-end run (tests/fixtures/clip-e2e-transcript.json, the transcript of
 * job cmx7p9r7s000kanudg3rhkkrs). A moment's title and reason must describe the words inside its own range, a clip
 * opens on a clean start, and the stored copy has no dashes.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Cue } from "../lib/captions/cues";
import type { Word } from "../lib/captions/subtitle-engine";
import {
  NO_HINTS,
  SENTENCE_GAP,
  START_PAUSE,
  cleanStart,
  copyFits,
  copyWords,
  fitSentences,
  fromHighlights,
  momentPrompt,
  momentWindows,
  parseMoments,
  plainCopy,
  rankCandidates,
  scoreCandidate,
  textOf,
} from "../lib/clipper/candidates-core";
import type { ClipSettings } from "../lib/clipper/settings-core";

/** Local-only fixture (a third-party podcast transcript, never pushed to the public repo): without it these tests skip. */
const FIXTURE = join(import.meta.dir, "fixtures", "clip-e2e-transcript.json");
const HAVE_FIXTURE = existsSync(FIXTURE);
const fx = (HAVE_FIXTURE ? JSON.parse(readFileSync(FIXTURE, "utf8")) : { durationSec: 0, cues: [], words: [] }) as { durationSec: number; cues: Cue[]; words: Word[] };
const { cues, words, durationSec } = fx;
const H = { count: 8, minSec: 15, maxSec: 60 };
const settings: ClipSettings = { target: 5, minSec: 15, maxSec: 60, platforms: ["instagram", "youtube", "tiktok"], aspect: "9:16", subtitle: { style: "pop", pos: "bottom", burn: true }, language: "" };
const ctx = { cues, words, settings, hints: NO_HINTS, duration: durationSec };
const detectFrom = (answer: unknown) => rankCandidates(fromHighlights(parseMoments(answer, cues, durationSec, H)), ctx);

// What the real run stored: the model's picks in seconds, every title 30 to 100 s before the talk it names.
const STORED = {
  clips: [
    { start: 218.76, end: 256.86, title: "Synchronicities Are the Side Effect", why: "Reframes 'luck' as evidence of creation: when you invest in pre-sleep practice, opportunities arrive without chasing \u2014 confirmation you're the creator." },
    { start: 157.08, end: 192.02, title: "People Ask: What Drug Are You On?", why: "Shares real community feedback \u2014 friends noticing visible change, asking about medication or secrets \u2014 proving internal work creates external proof." },
    { start: 99.24, end: 134.12, title: "Evening Review Rewires Tomorrow", why: "Gives a step-by-step nightly audit \u2014 reactions, patience, blame, balance \u2014 that turns self-reflection into a rehearsal for better behavior the next day." },
    { start: 57.06, end: 89.98, title: "Brain Waves Open the Door to Change", why: "Breaks down the neurochemistry of sleep onset \u2014 serotonin to melatonin, beta to delta \u2014 framing the pre-sleep window as a programmable gateway to the subconscious." },
    { start: 192.02, end: 218.76, title: "Morning and Evening: The Two Open Doors", why: "Maps the exact brainwave transitions at sleep and wake (beta\u2194delta) as the only two daily windows to program the subconscious deliberately." },
    { start: 127.68, end: 165.8, title: "Two Weeks to Surprise Yourself", why: "Promises measurable transformation in 14\u201321 days with vivid examples: not reacting to triggers, staying calm, noticing the change before others do." },
  ],
};
// The same picks answered the way momentPrompt asks: line numbers and the opening words.
const BY_LINE = {
  clips: [
    { from: 170, to: 191, quote: "And as a side effect,", title: "Synchronicities Are the Side Effect", why: "Opportunities and synchronicities arrive as a side effect \u2014 proof that you are the creator of your life." },
    { from: 135, to: 145, quote: "One of the common things people", title: "People Ask: What Drug Are You On?", why: "People ask what happened to you, are you on a new drug, because you look different." },
    { from: 98, to: 114, quote: "Remember to feel that way.", title: "Evening Review Rewires Tomorrow", why: "A nightly review: when did I react, when did I lose my patience, did I blame the person." },
    // The number is off by two; the quote finds the line.
    { from: 43, to: 52, quote: "So a person who understands that", title: "Brain Waves Open the Door to Change", why: "Serotonin changes to melatonin at night, beta drops to alpha, theta and delta, and that is when the door opens." },
    { from: 148, to: 157, quote: "The evening and the morning are", title: "Morning and Evening: The Two Open Doors", why: "The evening and the morning are the two times the door between the conscious and subconscious mind opens." },
    { from: 122, to: 131, quote: "I promise you, if you're sincere", title: "Two Weeks to Surprise Yourself", why: "Two or three weeks of this and you surprise yourself: you did not react, you were calm." },
  ],
};
// Each example from the clip-ui report, with the words that must be spoken inside the range that carries its title.
const NAMED: [string, string[]][] = [
  ["Brain Waves Open the Door to Change", ["serotonin", "melatonin", "delta"]],
  ["Evening Review Rewires Tomorrow", ["react", "patience", "blame"]],
  ["Morning and Evening: The Two Open Doors", ["evening", "morning", "door"]],
  ["People Ask: What Drug Are You On?", ["drug", "what happened to you"]],
  ["Synchronicities Are the Side Effect", ["synchronicities", "side effect"]],
];
const said = (r: { start: number; end: number }) => textOf(words, r).toLowerCase();
const whyShare = (why: string, text: string) => {
  const own = copyWords(text);
  const set = copyWords(why);
  let n = 0;
  for (const w of set) if (own.has(w)) n++;
  return set.size ? n / set.size : 1;
};
const titles = new Set(STORED.clips.map((c) => c.title));

/** A start is clean after a sentence end, or a pause (a sentence-long one before a connective), never before "right". */
function startIsClean(start: number) {
  const ws = words.slice().sort((a, b) => a.s - b.s);
  const i = ws.findIndex((w) => (w.s + w.e) / 2 >= start);
  if (i <= 0) return true;
  const prev = ws[i - 1];
  if (/[.!?\u2026]["')\]]*$/.test(prev.w)) return true;
  if (/^right\W*$/i.test(ws[i].w)) return false;
  return ws[i].s - prev.e >= (/^(and|so|but|because|or)\W*$/i.test(ws[i].w) ? SENTENCE_GAP : START_PAUSE);
}

describe.skipIf(!HAVE_FIXTURE)("R1361 cycle 4 moments on the real transcript (skipped: tests/fixtures/clip-e2e-transcript.json is local-only)", () => {
describe("R1361 cycle 4: a moment's words stay on its own range", () => {
  test("the prompt numbers the lines and gives plain seconds; the answer is read by line number", () => {
    const { prompt } = momentPrompt(cues, H);
    expect(prompt).toContain("41 | 90.00-93.72 | So a person who understands that when they");
    expect(prompt).not.toContain("-->");
    const hs = parseMoments({ clips: [{ from: 41, to: 50, quote: "So a person who", title: "T", why: "W" }] }, cues, durationSec, H);
    expect(hs).toEqual([{ start: 90, end: 107.12, title: "T", why: "W" }]);
    // Old answers in seconds still parse.
    expect(parseMoments({ clips: [{ start: 90, end: 107.12, title: "T", why: "W" }] }, cues, durationSec, H)[0].start).toBe(90);
  });

  test("the real run's stored picks: no title or reason lands on a range that does not say it", () => {
    const out = detectFrom(STORED);
    expect(out.length).toBeGreaterThan(0);
    for (const c of out) expect(titles.has(c.title)).toBe(false); // every stored title described talk outside its range
    for (const c of out) expect(c.reason).not.toMatch(/[\u2013\u2014]/);
  });

  test("answered by line: every title is on the range that says it, the five named examples included", () => {
    const out = detectFrom(BY_LINE);
    expect(out.length).toBeGreaterThanOrEqual(5);
    for (const [title, must] of NAMED) {
      const c = out.find((x) => x.title === title);
      expect(c, title).toBeDefined();
      for (const w of must) expect(said(c!), `${title}: ${w}`).toContain(w);
    }
    for (const c of out) {
      const pick = BY_LINE.clips.find((p) => p.title === c.title);
      if (pick) expect(whyShare(pick.why, said(c))).toBeGreaterThanOrEqual(0.5);
    }
  });

  test("copy travels with its range through the re-snap, the re-order and the drops", () => {
    const picks = [...BY_LINE.clips].reverse(); // answer order is not the final order
    const out = detectFrom({ clips: picks });
    const byTitle = new Map(picks.map((p) => [p.title, p]));
    for (const c of out) {
      const p = byTitle.get(c.title);
      if (!p) continue;
      const s = cues[p.from - 1]?.start ?? 0;
      expect(Math.min(c.end, cues[p.to - 1].end) - Math.max(c.start, s)).toBeGreaterThan(0.5 * (cues[p.to - 1].end - s) - 1); // the range it came with
    }
    // The order is by score, not by the answer: still every title sits on its own words.
    for (const [title, must] of NAMED) {
      const c = out.find((x) => x.title === title);
      if (c) expect(said(c)).toContain(must[0]);
    }
  });

  test("a fit that leaves less than half of the detector's range drops its words; the window's own words title it", () => {
    const c: Cue[] = [
      { start: 0, end: 5, text: "so this long thought starts here and" },
      { start: 5, end: 10, text: "it runs on through the middle and" },
      { start: 10, end: 17.9, text: "it only ends right about here." },
      { start: 18, end: 26, text: "Dogs need a walk every morning." },
      { start: 26, end: 34, text: "Cats prefer a quiet sunny window." },
    ];
    const r = rankCandidates([{ start: 10.5, end: 19, title: "Dogs need walks", why: "Dogs need a walk every morning.", source: "ai" }], { cues: c, words: [], settings: { ...settings, minSec: 10, maxSec: 30 }, hints: NO_HINTS });
    expect(r).toHaveLength(1);
    expect(r[0].start).toBeGreaterThanOrEqual(17.9);
    expect(r[0].title).not.toBe("Dogs need walks"); // overlap 1 s of 8.5 s: not the detector's range any more
    expect(r[0].reason).not.toContain("Dogs need a walk");
    // copyFits on its own: reason words decide, a summary title alone does not.
    expect(copyFits({ title: "Evening Review Rewires Tomorrow", why: "When did I react, did I lose my patience" }, "When did I react? When did I lose my patience?")).toBe(true);
    expect(copyFits({ title: "People Ask: What Drug Are You On?", why: "friends ask about medication" }, "people to become dependent very on it")).toBe(false);
  });
});

describe("R1361 cycle 4: clean starts", () => {
  test("the real clip 1 (57.06 s, 'right and that's the most') never opens mid-sentence", () => {
    const f = fitSentences({ start: 57.06, end: 89.98 }, cues, 15, 60, durationSec);
    const g = f && cleanStart(f, words, 60);
    if (g) {
      expect(g.start).not.toBeCloseTo(57.06, 1);
      expect(startIsClean(g.start)).toBe(true);
    }
    // No clean start within 60 s of that end: the walk back would pass maxSec, so the moment is dropped.
    expect(cleanStart({ start: 57.06, end: 89.98 }, words, 60)).toBeNull();
  });

  test("every produced clip of the real transcript starts clean, AI picks and the no-AI detector alike", () => {
    const runs = [detectFrom(STORED), detectFrom(BY_LINE), rankCandidates(fromHighlights(momentWindows(cues, settings)), ctx)];
    for (const out of runs) for (const c of out) expect(startIsClean(c.start), `${c.start} ${said(c).slice(0, 40)}`).toBe(true);
    expect(runs.flat().length).toBeGreaterThan(5);
  });

  test("'right' needs a sentence end before it, a connective a sentence-long pause, and the start walks back or drops", () => {
    const w = (list: [string, number, number][]): Word[] => list.map(([x, s, e]) => ({ w: x, s, e }));
    const ws = w([["Sleep", 0, 0.5], ["matters.", 0.5, 1], ["It", 1.1, 1.3], ["resets", 1.3, 1.8], ["you", 1.8, 2], ["right", 2.05, 2.3], ["and", 2.3, 2.5], ["then", 2.5, 2.8], ["more", 2.8, 30]]);
    expect(cleanStart({ start: 2.05, end: 30 }, ws, 60)).toEqual({ start: 1, end: 30 }); // back to "It", after "matters."
    expect(cleanStart({ start: 2.05, end: 30 }, ws, 28.5)).toBeNull(); // the walk back would pass maxSec
    const paused = w([["one", 0, 1], ["two", 1, 2], ["and", 2.5, 3], ["three", 3, 20]]);
    expect(cleanStart({ start: 2.5, end: 20 }, paused, 60)!.start).toBe(0); // 0.5 s is a pause, not enough before "and"
    const after = w([["one", 0, 1], ["two", 1, 2], ["three", 2.5, 3], ["four", 3, 20]]);
    expect(cleanStart({ start: 2.5, end: 20 }, after, 60)).toEqual({ start: 2.5, end: 20 }); // a real pause before a plain word
    expect(cleanStart({ start: 5, end: 20 }, [], 60)).toEqual({ start: 5, end: 20 });
  });
});

describe("R1361 cycle 4: reason copy", () => {
  test("no em or en dash reaches the stored copy, and the scorer's phrase starts a new sentence with a capital", () => {
    expect(plainCopy("Promises change in 14\u201321 days \u2014 with vivid examples \u2014 for you")).toBe("Promises change in 14 to 21 days, with vivid examples, for you");
    expect(plainCopy("A point \u2014.")).toBe("A point.");
    const c = scoreCandidate({ start: 90, end: 107.12, title: "Brain \u2014 Waves", why: "Serotonin to melatonin \u2014 beta to delta \u2014 the door opens." }, "ai", ctx);
    expect(c.reason).not.toMatch(/[\u2013\u2014]/);
    expect(c.title).not.toMatch(/[\u2013\u2014]/);
    expect(c.reason).toMatch(/^Serotonin to melatonin, beta to delta, the door opens\. [A-Z]/);
    for (const x of detectFrom(STORED).concat(detectFrom(BY_LINE))) {
      expect(x.reason).not.toMatch(/[\u2013\u2014]/);
      expect(x.reason).not.toMatch(/\. [a-z]/);
    }
  });
});
});
