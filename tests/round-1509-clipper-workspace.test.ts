/**
 * R1509: the Clipper as a workspace. The processing panel shows the video (frame, name, length), the four steps with
 * their state in words, the elapsed clock and an estimate of the time left; Your videos shows each video's frame, name,
 * date, status and clip count. The helpers are pure; the wiring checks pin what the screen promises.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CLIP_STEPS, ETA_MIN_MS, STEP_WORD, clipCount, clockWords, etaSec, jobBadge, leftWords, stepStates } from "../components/clipper/view-core";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-18T10:00:00Z");
const fresh = new Date(NOW - 5_000).toISOString();

describe("R1509 steps", () => {
  test("four steps in the creator's words, each state said in words", () => {
    expect([...CLIP_STEPS]).toEqual(["Upload", "Listen", "Find moments", "Make clips"]);
    expect(STEP_WORD).toEqual({ done: "Done", active: "In progress", next: "Up next", stopped: "Stopped" });
  });
  test("where a video is: uploading, listening, finding moments, ready", () => {
    expect(stepStates({})).toEqual(["next", "next", "next", "next"]);
    expect(stepStates({ uploading: true })).toEqual(["active", "next", "next", "next"]);
    expect(stepStates({ job: { status: "running", stage: "transcribe" } })).toEqual(["done", "active", "next", "next"]);
    expect(stepStates({ job: { status: "running", stage: "detect" } })).toEqual(["done", "done", "active", "next"]);
    expect(stepStates({ job: { status: "running", stage: "render" } })).toEqual(["done", "done", "done", "active"]);
    expect(stepStates({ job: { status: "ready", stage: "review" } })).toEqual(["done", "done", "done", "done"]);
    expect(stepStates({ job: { status: "ready", stage: "done" } })).toEqual(["done", "done", "done", "done"]);
    expect(stepStates({ job: { status: "running", stage: "transcribe", phase: "uploading" } })[0]).toBe("active");
  });
  test("a stopped or cancelled job shows the step it stopped on", () => {
    expect(stepStates({ job: { status: "failed", stage: "detect" } })).toEqual(["done", "done", "stopped", "next"]);
    expect(stepStates({ job: { status: "cancelled", stage: "transcribe" } })).toEqual(["done", "stopped", "next", "next"]);
  });
});

describe("R1509 time", () => {
  test("no estimate from too little: not before ETA_MIN_MS, not before 1% has moved, never once done", () => {
    expect(etaSec(null, NOW, 0.5)).toBeNull();
    expect(etaSec({ at: NOW - ETA_MIN_MS + 1, p: 0.1 }, NOW, 0.5)).toBeNull();
    expect(etaSec({ at: NOW - 60_000, p: 0.3 }, NOW, 0.305)).toBeNull();
    expect(etaSec({ at: NOW - 60_000, p: 0.3 }, NOW, 1)).toBeNull();
    expect(etaSec({ at: NOW - 60_000, p: 0.3 }, NOW, Number.NaN)).toBeNull();
  });
  test("the average rate since the first reading: 20% a minute with 40% left is two minutes", () => {
    expect(etaSec({ at: NOW - 60_000, p: 0.4 }, NOW, 0.6)).toBeCloseTo(120, 6);
    expect(etaSec({ at: NOW - 10_000, p: 0 }, NOW, 0.000_01 + 0.01)).toBeLessThanOrEqual(24 * 3600);
  });
  test("time left in plain words, rounded the way people say it", () => {
    expect(leftWords(null)).toBeNull();
    expect(leftWords(undefined)).toBeNull();
    expect(leftWords(-1)).toBeNull();
    expect(leftWords(20)).toBe("Less than a minute left");
    expect(leftWords(20, "to upload")).toBe("Less than a minute left to upload");
    expect(leftWords(50)).toBe("About 1 min left");
    expect(leftWords(4 * 60 + 10)).toBe("About 4 min left");
    expect(leftWords(3600)).toBe("About 1 h left");
    expect(leftWords(3600 + 25 * 60, "to upload")).toBe("About 1 h 25 min left to upload");
  });
  test("the elapsed clock", () => {
    expect(clockWords(0)).toBe("0:00");
    expect(clockWords(42.9)).toBe("0:42");
    expect(clockWords(12 * 60 + 5)).toBe("12:05");
    expect(clockWords(3600 + 2 * 60 + 9)).toBe("1:02:09");
    expect(clockWords(-5)).toBe("0:00");
    expect(clockWords(Number.NaN)).toBe("0:00");
  });
});

describe("R1509 Your videos", () => {
  const job = (x: Partial<{ status: string; stage: string; executor: string; heartbeatAt: string | null; updatedAt: string }>) => ({ status: "ready", stage: "review", executor: "browser", heartbeatAt: fresh, updatedAt: fresh, ...x });
  test("a short status per row, with a tone the icon and colour follow", () => {
    expect(jobBadge(job({}), NOW)).toEqual({ label: "Ready to review", tone: "ready" });
    expect(jobBadge(job({ stage: "done" }), NOW)).toEqual({ label: "Reviewed", tone: "done" });
    expect(jobBadge(job({ status: "running", stage: "render" }), NOW)).toEqual({ label: "Making clips", tone: "busy" });
    expect(jobBadge(job({ status: "running", stage: "transcribe", executor: "worker" }), NOW)).toEqual({ label: "Processing", tone: "busy" });
    expect(jobBadge(job({ status: "failed", stage: "detect" }), NOW)).toEqual({ label: "Stopped", tone: "stopped" });
    expect(jobBadge(job({ status: "cancelled", stage: "transcribe" }), NOW)).toEqual({ label: "Cancelled", tone: "idle" });
    const old = new Date(NOW - 3 * 3600_000).toISOString();
    expect(jobBadge(job({ status: "running", stage: "transcribe", heartbeatAt: old, updatedAt: old }), NOW)).toEqual({ label: "Stalled", tone: "idle" });
  });
  test("clip counts", () => {
    expect(clipCount(0)).toBe("0 clips");
    expect(clipCount(1)).toBe("1 clip");
    expect(clipCount(5)).toBe("5 clips");
  });
});

describe("R1509 wiring", () => {
  const studio = read("components/clipper/ClipperStudio.tsx");
  const review = read("components/clipper/ReviewScreen.tsx");
  const jobs = read("lib/clipper/jobs.ts");
  test("the job read carries the source video's name and thumbnail", () => {
    expect(jobs).toContain("source?: { filename: string; thumbnailUrl: string | null } | null");
    expect(jobs).toContain('previewUrl(m, "thumb")');
    expect(jobs).toContain("source: x.source ?? null");
  });
  test("the upload's own estimate is kept, and the processing estimate comes from etaSec", () => {
    expect(studio).toContain('setRun((r) => (r.kind === "uploading" ? { ...r, p, eta } : r.kind === "series" && r.stage === "upload" ? { ...r, p } : r));'); // R1590: a series' upload too
    expect(studio).toContain("leftWords(eta !== undefined ? eta : etaSec(from, now, p), what)");
    expect(studio).toContain('{left ?? "Estimating time left"}');
    expect(studio).toContain("clockWords((now - since) / 1000)");
  });
  test("local dates and clocks wait for the browser, so the server HTML matches the first render", () => {
    expect(studio).toContain("useSyncExternalStore(never, () => true, () => false)");
    expect(studio).not.toContain("new Date(j.createdAt).toLocaleDateString");
    expect(studio).toContain("const day = inBrowser ? dayWords(j.createdAt) : j.createdAt.slice(0, 10);");
  });
  test("steps say their state in words; motion stops under reduced motion", () => {
    expect(studio).toContain("{STEP_WORD[s]}");
    expect(studio).toContain('aria-current={s === "active" ? "step" : undefined}');
    for (const m of studio.matchAll(/animate-(spin|shimmer|pulse-soft)[^"]*"/g)) expect(m[0]).toMatch(/motion-reduce:(animate-none|hidden)/);
  });
  test("header action, secondary Cancel, empty state", () => {
    expect(studio).toContain("<Plus className=\"h-4 w-4\" aria-hidden /> New video");
    expect(studio).toContain('<Button type="button" variant="outline" size="sm" onClick={cancel}>');
    expect(studio).toContain("No videos yet");
    expect(read("app/(studio)/clipper/page.tsx")).toContain("header={");
  });
  test("clip cards: length on the thumbnail, the reason with its glyph, delete labelled", () => {
    expect(review).toContain("badge={mmss(c.media.duration && c.media.duration > 0 ? c.media.duration : c.end - c.start)}");
    expect(review).toContain('<span className="sr-only">Why this clip: </span>{c.candidate.reason}');
    expect(review).toContain("motion-reduce:hover:translate-y-0");
  });
  test("no em dashes or emoji in the new screen", () => {
    for (const s of [studio, review]) {
      expect(s).not.toContain("\u2014");
      expect(s).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
