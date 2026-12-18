/**
 * R1508: every Short is 45 to 55 s (about 50), made of whole sentences, with no filler and no near-duplicates. A source
 * under 45 s is never stretched: it gets no clip and a plain line saying why. A long talk gives many clips. Old jobs keep
 * the window they were made with. Synthetic talk only (no real transcript in this public repo).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Cue } from "../lib/captions/cues";
import type { Word } from "../lib/captions/subtitle-engine";
import {
  NO_HINTS,
  PICK_SLACK_MAX,
  PICK_SLACK_MIN,
  REFIT_REACH_SEC,
  SHARED_MAX,
  TAIL_ROOM,
  HEAD_ROOM,
  fitMoment,
  fitWindow,
  fromHighlights,
  momentPrompt,
  momentWindows,
  parseMoments,
  rankCandidates,
  sweetSpot,
} from "../lib/clipper/candidates-core";
import { DEFAULT_SETTINGS, MIN_SOURCE_SEC, SHORT_MAX_SEC, SHORT_MIN_SEC, SHORT_TARGET_SEC, settingsOf, shortSourceLine, sourceProblem, type ClipSettings } from "../lib/clipper/settings-core";
import { shortfallLine } from "../components/clipper/view-core";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ------------------------------------------------------------------ fixture */

/** A seeded talk: topics of 4 to 9 sentences, each sentence 9 to 22 words at 0.38 s a word, lines of up to 7 words. */
function talk(seconds: number, seed = 7): { cues: Cue[]; words: Word[]; duration: number; sentences: { start: number; end: number }[] } {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const words: Word[] = [];
  const cues: Cue[] = [];
  const sentences: { start: number; end: number }[] = [];
  let t = 0.5;
  let topic = 0;
  outer: while (true) {
    topic++;
    // Each topic has its own words, so the detector can hear where one point stops and the next starts.
    const vocab = Array.from({ length: 14 }, (_, k) => `t${topic}word${k}`);
    const n = pick(4, 9);
    for (let s = 0; s < n; s++) {
      const len = pick(9, 22);
      const sw: Word[] = [];
      for (let k = 0; k < len; k++) {
        const w = vocab[pick(0, vocab.length - 1)] + (k === len - 1 ? "." : "");
        sw.push({ w, s: Math.round(t * 100) / 100, e: Math.round((t + 0.32) * 100) / 100 });
        t += 0.38;
      }
      if (sw[sw.length - 1].e > seconds - 0.5) break outer;
      words.push(...sw);
      sentences.push({ start: sw[0].s, end: sw[sw.length - 1].e });
      for (let k = 0; k < sw.length; k += 7) {
        const line = sw.slice(k, k + 7);
        cues.push({ start: line[0].s, end: line[line.length - 1].e, text: line.map((w) => w.w).join(" ") });
      }
      t += 0.25;
    }
    t += 1.8;
  }
  return { cues, words, duration: seconds, sentences };
}

const settings = settingsOf({});
const rules = (f: ReturnType<typeof talk>, s: ClipSettings = settings) => rankCandidates(fromHighlights(momentWindows(f.cues, s, 60)), { cues: f.cues, words: f.words, settings: s, hints: NO_HINTS, duration: f.duration });
const len = (r: { start: number; end: number }) => r.end - r.start;
const shared = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) / Math.min(len(a), len(b));
/** A clip opens at most HEAD_ROOM before a sentence starts and closes at most TAIL_ROOM after one ends. */
const onSentences = (r: { start: number; end: number }, f: ReturnType<typeof talk>) =>
  f.sentences.some((s) => s.start >= r.start - 1e-6 && s.start - r.start <= HEAD_ROOM + 1e-6) && f.sentences.some((s) => r.end >= s.end - 1e-6 && r.end - s.end <= TAIL_ROOM + 1e-6);

/* ------------------------------------------------------------------ tests */

describe("R1508 the Short window", () => {
  test("new jobs default to 45 to 55 s, aimed at about 50", () => {
    expect([SHORT_MIN_SEC, SHORT_MAX_SEC, SHORT_TARGET_SEC]).toEqual([45, 55, 50]);
    expect([DEFAULT_SETTINGS.minSec, DEFAULT_SETTINGS.maxSec]).toEqual([45, 55]);
    expect(sweetSpot(DEFAULT_SETTINGS)).toBe(50);
    // A window the platforms' own spot fits keeps it (the older 15 to 60 window, YouTube only).
    expect(sweetSpot({ platforms: ["youtube"], minSec: 15, maxSec: 60 })).toBe(45);
    expect(sweetSpot({ platforms: ["instagram"], minSec: 45, maxSec: 55 })).toBe(50);
  });

  test("a job made before keeps the window it was made with", () => {
    const old = settingsOf({ minSec: 15, maxSec: 60, target: 5 });
    expect([old.minSec, old.maxSec]).toEqual([15, 60]);
    const f = talk(300);
    for (const c of rules(f, old)) {
      expect(len(c)).toBeGreaterThanOrEqual(15 - 1e-6);
      expect(len(c)).toBeLessThanOrEqual(60 + 1e-6);
    }
  });

  test("a source under 45 s is refused with its own length and never stretched", () => {
    expect(MIN_SOURCE_SEC).toBe(45);
    expect(sourceProblem({ duration: 38.6, mimeType: "video/mp4", status: "ready", size: 1000 })).toBe(shortSourceLine(38.6));
    expect(shortSourceLine(38.6)).toContain("38 seconds");
    expect(shortSourceLine(38.6)).toContain("45 seconds");
    expect(sourceProblem({ duration: 45, mimeType: "video/mp4", status: "ready", size: 1000 })).toBeNull();
    const f = talk(40);
    expect(rules(f)).toEqual([]);
  });

  test("a source just over 45 s gives at most one clip, inside the window, or none", () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const f = talk(48, seed);
      const out = rules(f);
      expect(out.length).toBeLessThanOrEqual(1);
      for (const c of out) {
        expect(len(c)).toBeGreaterThanOrEqual(45 - 1e-6);
        expect(len(c)).toBeLessThanOrEqual(55 + 1e-6);
        expect(c.end).toBeLessThanOrEqual(f.duration);
      }
    }
  });

  test("a long talk gives many clips, each 45 to 55 s, whole sentences, sharing at most 15% with another", () => {
    for (const seed of [7, 11, 23]) {
      const f = talk(900, seed);
      const out = rules(f);
      expect(out.length).toBeGreaterThanOrEqual(5);
      for (const c of out) {
        expect(len(c)).toBeGreaterThanOrEqual(45 - 1e-6);
        expect(len(c)).toBeLessThanOrEqual(55 + 1e-6);
        expect(onSentences(c, f)).toBe(true);
      }
      for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) expect(shared(out[i], out[j])).toBeLessThanOrEqual(SHARED_MAX + 1e-6);
      const avg = out.reduce((a, c) => a + len(c), 0) / out.length;
      expect(Math.abs(avg - 50)).toBeLessThan(4);
    }
  });

  test("a detector pick a little short or long is refitted to whole sentences inside the window", () => {
    const f = talk(600, 9);
    const ctx = { cues: f.cues, words: f.words, duration: f.duration };
    const s = f.sentences.find((x) => x.start > 120)!;
    for (const want of [30, 40, 62, 75]) {
      const e = f.sentences.filter((x) => x.end <= s.start + want).at(-1)!;
      const got = fitMoment({ start: s.start, end: e.end }, ctx, 45, 55, 50);
      expect(got).not.toBeNull();
      expect(len(got!)).toBeGreaterThanOrEqual(45 - 1e-6);
      expect(len(got!)).toBeLessThanOrEqual(55 + 1e-6);
      expect(Math.abs(got!.start - s.start)).toBeLessThanOrEqual(REFIT_REACH_SEC + HEAD_ROOM);
      expect(onSentences(got!, f)).toBe(true);
    }
    // Every span fitWindow offers is inside the window too.
    for (const r of fitWindow({ start: s.start, end: s.start + 30 }, f.cues, 45, 55, f.duration)) {
      expect(len(r)).toBeGreaterThanOrEqual(45 - 1e-6);
      expect(len(r)).toBeLessThanOrEqual(55 + 1e-6);
    }
  });

  test("the model's picks: near the window kept and fitted, far off it dropped, never overlapping", () => {
    const f = talk(600, 13);
    const h = { count: 8, minSec: 45, maxSec: 55 };
    expect(Math.floor(45 * PICK_SLACK_MIN)).toBe(27);
    expect(Math.ceil(55 * PICK_SLACK_MAX)).toBe(83);
    const line = (t: number) => f.cues.findIndex((c) => c.start >= t) + 1;
    const lineEnd = (t: number) => f.cues.filter((c) => c.end <= t).length;
    const answer = {
      clips: [
        { from: line(60), to: lineEnd(60 + 38), quote: "", title: "A", why: "a" }, // 38 s: refitted
        { from: line(200), to: lineEnd(200 + 50), quote: "", title: "B", why: "b" }, // in the window
        { from: line(330), to: lineEnd(330 + 8), quote: "", title: "C", why: "c" }, // 8 s: dropped
      ],
    };
    const picks = parseMoments(answer, f.cues, f.duration, h);
    expect(picks.length).toBe(2);
    const out = rankCandidates(fromHighlights(picks), { cues: f.cues, words: f.words, settings, hints: NO_HINTS, duration: f.duration });
    expect(out.length).toBe(2);
    for (const c of out) {
      expect(len(c)).toBeGreaterThanOrEqual(45 - 1e-6);
      expect(len(c)).toBeLessThanOrEqual(55 + 1e-6);
    }
    expect(shared(out[0], out[1])).toBeLessThanOrEqual(SHARED_MAX);
  });

  test("the prompt asks for the window, a whole thought, and fewer picks over padding", () => {
    const p = momentPrompt(talk(120).cues, { count: 5, minSec: 45, maxSec: 55 }).prompt;
    expect(p).toContain("45 to 55 seconds long, about 50");
    expect(p).toContain("beginning, a middle and a natural end");
    expect(p).toContain("never pad");
  });
});

describe("R1508 saying why there are fewer clips", () => {
  const job = (durationSec: number | null, status = "ready") => ({ status, durationSec, settings: { minSec: 45, maxSec: 55, target: 5 } });
  const ai = (n: number) => Array.from({ length: n }, () => ({ source: "ai" }));

  test("short source, nothing whole, fewer than asked, enough", () => {
    expect(shortfallLine({ job: job(31), candidates: [] })).toContain("31 seconds long");
    expect(shortfallLine({ job: job(400), candidates: [] })).toContain("Nothing was stretched");
    expect(shortfallLine({ job: job(400), candidates: ai(2) })).toContain("2 moments in this video hold a whole thought for 45 to 55 seconds");
    expect(shortfallLine({ job: job(400), candidates: ai(5) })).toBeNull();
    // Only the detector's own moments count, and only once the job is done.
    expect(shortfallLine({ job: job(400), candidates: [{ source: "text" }] })).toContain("No part of this video");
    expect(shortfallLine({ job: job(400, "running"), candidates: [] })).toBeNull();
  });
});

describe("R1508 wiring", () => {
  test("the detector, a regenerated moment and added text use the job's window; the review screen says the shortfall", () => {
    const jobs = read("lib/clipper/jobs.ts");
    expect(jobs).toContain("fitMoment(");
    expect(jobs).not.toMatch(/\bfitSentences\(/);
    expect(read("components/clipper/ReviewScreen.tsx")).toContain("shortfallLine(");
    expect(read("lib/clipper/executor-core.ts")).toContain("shortSourceLine(");
  });
});
