/**
 * R1582 (Phase 4 of the Editor brief): Clipper clips made on the device. The clip, its source and its words become
 * checked instructions (device-plan-core), the instructions become an editor timeline the R1581 render worker
 * already makes, and the Clip editor offers "Make on this device" with the tab recorder and Outlly's servers behind it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import * as doc from "../lib/editor/doc-core";
import { frameAt } from "../lib/editor/frame-core";
import * as plan from "../lib/clipper/device-plan-core";
import { drawFor, splitWindow } from "../lib/clipper/reframe-core";
import { splitDraw, stateWords, tabExportProblem } from "../components/clipper/view-core";
import { soundParts } from "../lib/render/mix-core";
import { usedMedia } from "../lib/render/job-core";

const US = doc.US;
const wide = { width: 1920, height: 1080, duration: 120, hasAudio: true };
const clipOf = (o: Partial<plan.PlanInput["clip"]> = {}): plan.PlanInput["clip"] => ({ start: 10, end: 40, aspect: "9:16", reframe: { mode: "crop", x: 0.5, y: 0.5 }, ...o });
const make = (o: Partial<plan.PlanInput> = {}) => {
  const r = plan.clipInstructions({ clip: clipOf(), source: wide, cues: null, style: "pop", pos: "bottom", ...o });
  if (!r.ok) throw new Error(r.error);
  return r.plan;
};
const sizes = (s: { width: number; height: number }, bands: Record<string, { w: number; h: number }> = {}) => (id: string) => (id === plan.SOURCE_ID ? s : bands[id] ? { width: bands[id].w, height: bands[id].h } : null);
const near = (a: number, b: number, tol = 1.5) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

describe("R1582 clip instructions", () => {
  test("a clip and its source become checked instructions", () => {
    const p = make();
    expect(p.aspect).toBe("9:16");
    expect(p.start).toBe(10);
    expect(p.end).toBe(40);
    expect(p.source).toEqual({ width: 1920, height: 1080, duration: 120, hasAudio: true });
    expect(p.captions).toEqual([]);
    expect(plan.ClipInstructions.safeParse(p).success).toBe(true);
  });

  test("source-time lines become clip-time lines, trimmed to the clip, blanks dropped", () => {
    const p = make({ cues: [{ start: 5, end: 11, text: "before" }, { start: 12, end: 14, text: "  hello  " }, { start: 15, end: 16, text: "   " }, { start: 39, end: 45, text: "end" }] });
    expect(p.captions).toEqual([
      { start: 0, end: 1, text: "before" },
      { start: 2, end: 4, text: "hello" },
      { start: 29, end: 30, text: "end" },
    ]);
  });

  test("what can't be made says why", () => {
    const bad = (o: Partial<plan.PlanInput>) => plan.clipInstructions({ clip: clipOf(), source: wide, cues: null, style: "pop", pos: "bottom", ...o });
    expect(bad({ clip: clipOf({ start: 10, end: 10.5 }) })).toEqual({ ok: false, error: "The clip is shorter than a second." });
    expect(bad({ clip: clipOf({ start: 0, end: 200 }) }).ok).toBe(false);
    expect(bad({ clip: clipOf({ start: 100, end: 130 }) })).toEqual({ ok: false, error: "The clip runs past the end of the video." });
    expect(bad({ source: { ...wide, width: 0 } }).ok).toBe(false);
  });

  test("split keeps its two speaker positions; other modes carry none", () => {
    expect(make({ clip: clipOf({ reframe: { mode: "split", x: 0.5, y: 0.5 } }) }).reframe).toEqual({ mode: "split", x: 0.5, y: 0.5, a: 0.25, b: 0.75 });
    expect(make({ clip: clipOf({ reframe: { mode: "crop", x: 0.2, y: 0.5, a: 0.1 } }) }).reframe).toEqual({ mode: "crop", x: 0.2, y: 0.5 });
  });
});

describe("R1582 the instructions as a timeline", () => {
  const valid = (d: doc.ProjectDoc) => {
    const r = doc.ProjectDoc.safeParse(d);
    if (!r.success) throw new Error(r.error.issues[0]?.message);
  };

  for (const aspect of ["9:16", "1:1", "16:9"] as const)
    for (const mode of ["auto", "crop", "pillarbox", "split"] as const)
      test(`${aspect} ${mode} is a valid one-file timeline on the clip's canvas`, () => {
        const p = make({ clip: clipOf({ aspect, reframe: { mode, x: 0.3, y: 0.5 } }) });
        const d = plan.planDoc(p, []);
        valid(d);
        expect(d.canvas).toMatchObject({ aspect, width: doc.ASPECT_INFO[aspect].width, height: doc.ASPECT_INFO[aspect].height, fps: 30 });
        expect(usedMedia(d)).toEqual([plan.SOURCE_ID]);
        // Sound comes from one clip only, never doubled by the backdrop or the second speaker.
        expect(soundParts(d, () => true).length).toBe(1);
        expect(doc.docDurationUs(d)).toBe(30 * US);
        for (const t of d.tracks) for (const c of t.clips) if (c.kind === "video") expect(c.in).toBe(10 * US);
      });

  test("a crop fills the canvas with exactly the window drawFor reads", () => {
    const p = make({ clip: clipOf({ reframe: { mode: "crop", x: 0.3, y: 0.5 } }) });
    const d = plan.planDoc(p, []);
    const w = drawFor(1920, 1080, p.reframe, "9:16");
    const c = d.tracks[0]!.clips[0]!;
    near(c.crop!.l * 1920, w.sx, 0.01);
    near((1 - c.crop!.l - c.crop!.r) * 1920, w.sw, 0.01);
    const [l] = frameAt(d, 0, sizes(wide));
    near(l!.w, 1080);
    near(l!.h, 1920);
    near(l!.cx, 540);
    near(l!.cy, 960);
  });

  test("whole picture: the full frame fitted over a blurred, darker copy that fills the canvas and has no sound", () => {
    const d = plan.planDoc(make({ clip: clipOf({ reframe: { mode: "pillarbox", x: 0.5, y: 0.5 } }) }), []);
    expect(d.tracks.length).toBe(2);
    const back = d.tracks[0]!.clips[0]!;
    expect(back).toMatchObject({ id: "backdrop", fit: "cover", volume: 0, adjust: { blur: plan.BACKDROP_BLUR, brightness: plan.BACKDROP_DIM } });
    const [b, f] = frameAt(d, US, sizes(wide));
    expect(b!.w).toBeGreaterThanOrEqual(1080);
    expect(b!.h).toBeGreaterThanOrEqual(1920);
    near(f!.w, 1080);
    near(f!.h, 607.5, 1);
    near(f!.cy, 960);
  });

  test("split: two speaker windows, stacked on a tall frame and side by side on a wide one", () => {
    const tall = plan.planDoc(make({ clip: clipOf({ reframe: { mode: "split", x: 0.5, y: 0.5, a: 0.2, b: 0.8 } }) }), []);
    const [a, b] = frameAt(tall, 0, sizes(wide));
    near(a!.w, 1080);
    near(a!.h, 960);
    near(a!.cy, 480);
    near(b!.cy, 1440);
    const wa = splitWindow(1920, 1080, "9:16", 0.2);
    near(tall.tracks[0]!.clips[0]!.crop!.l * 1920, wa.sx, 0.01);
    const side = plan.planDoc(make({ clip: clipOf({ aspect: "16:9", reframe: { mode: "split", x: 0.5, y: 0.5 } }) }), []);
    const [c, e] = frameAt(side, 0, sizes(wide));
    near(c!.w, 960);
    near(c!.h, 1080);
    near(c!.cx, 480);
    near(e!.cx, 1440);
  });

  test("a tall source on a wide frame slides its window down", () => {
    const tallSrc = { width: 1080, height: 1920, duration: 60, hasAudio: false };
    const d = plan.planDoc(make({ source: tallSrc, clip: clipOf({ aspect: "16:9", reframe: { mode: "crop", x: 0.5, y: 0.2 } }) }), []);
    valid(d);
    const [l] = frameAt(d, 0, sizes(tallSrc));
    near(l!.w, 1920);
    near(l!.h, 1080);
    // No sound in the file: nothing to mix.
    expect(soundParts(d, () => true).length).toBe(0);
  });

  test("a window that keeps almost nothing is refused, not drawn wrong", () => {
    const strip = { width: 8000, height: 200, duration: 60, hasAudio: true };
    expect(() => plan.planDoc(make({ source: strip, clip: clipOf({ reframe: { mode: "crop", x: 0.5, y: 0.5 } }) }), [])).toThrow(plan.PlanProblem);
  });

  test("captions: one picture per line on the top track, one line at a time, placed on its band", () => {
    const p = make({ cues: [{ start: 12, end: 15, text: "one" }, { start: 14, end: 16, text: "two" }, { start: 20, end: 21, text: "three" }] });
    const d = plan.planDoc(p, [{ top: 1400, height: 200 }, null, { top: 100, height: 120 }]);
    valid(d);
    const words = d.tracks[d.tracks.length - 1]!;
    expect(words.id).toBe("words");
    expect(words.clips.map((c) => [c.id, c.start, c.dur])).toEqual([
      // The next line starts at 4 s, so this one ends there (a line that drew nothing still takes its turn).
      ["cue-0", 2 * US, 2 * US],
      ["cue-2", 10 * US, 1 * US],
    ]);
    const bands = { "cue-0": { w: 1080, h: 200 }, "cue-2": { w: 1080, h: 120 } };
    const at = frameAt(d, 2.5 * US, sizes(wide, bands));
    const cap = at[at.length - 1]!;
    expect(cap.kind).toBe("image");
    near(cap.w, 1080);
    near(cap.h, 200);
    near(cap.cy, 1500);
    // A line that overlaps the next ends where the next starts.
    const q = plan.planDoc(make({ cues: [{ start: 12, end: 15, text: "one" }, { start: 14, end: 16, text: "two" }] }), [{ top: 0, height: 10 }, { top: 0, height: 10 }]);
    const qc = q.tracks[q.tracks.length - 1]!.clips;
    expect(qc[0]!.start + qc[0]!.dur).toBe(qc[1]!.start);
  });

  test("every file the timeline uses has a ref: the source and each drawn line (R1582 QA: cue-0 had none)", () => {
    const p = make({ cues: [{ start: 12, end: 15, text: "one" }, { start: 16, end: 18, text: "two" }] });
    const d = plan.planDoc(p, [{ top: 1400, height: 200 }, { top: 1400, height: 180 }]);
    const refs = { [plan.SOURCE_ID]: { id: plan.SOURCE_ID }, ...plan.stillRefs({ "cue-0": { width: 1080, height: 200 }, "cue-1": { width: 1080, height: 180 } }) };
    expect(usedMedia(d).sort()).toEqual([plan.SOURCE_ID, "cue-0", "cue-1"].sort());
    for (const id of usedMedia(d)) expect(refs[id]).toBeDefined();
    expect(plan.stillRefs({ "cue-1": { width: 1080, height: 180 } })["cue-1"]).toEqual({ id: "cue-1", kind: "image", url: "", name: "a subtitle line", width: 1080, height: 180, hasAudio: false });
    const src = readFileSync(new URL("../lib/client/clipper-device.ts", import.meta.url), "utf8");
    expect(src).toContain("...stillRefs(stills)");
  });

  test("bandOf finds the rows a caption covers, with room for the stroke", () => {
    const rows = new Set([50, 51, 52, 80]);
    expect(plan.bandOf((y) => rows.has(y), 100)).toEqual({ top: 46, height: 39 });
    expect(plan.bandOf(() => false, 100)).toBeNull();
    expect(plan.bandOf((y) => y === 0 || y === 99, 100)).toEqual({ top: 0, height: 100 });
  });

  test("the preview's split windows are the device render's", () => {
    expect(splitDraw).toBe(splitWindow);
    expect(splitDraw(1920, 1080, "9:16", 0.25)).toEqual(splitWindow(1920, 1080, "9:16", 0.25));
  });
});

describe("R1582 wiring", () => {
  const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

  test("the tab recorder is still refused split and non-vertical; the device is not", () => {
    expect(tabExportProblem({ aspect: "16:9", reframe: { mode: "crop" } })).not.toBeNull();
    expect(tabExportProblem({ aspect: "9:16", reframe: { mode: "split" } })).not.toBeNull();
    expect(tabExportProblem({ aspect: "16:9", reframe: { mode: "crop" } }, true)).toBeNull();
    expect(tabExportProblem({ aspect: "9:16", reframe: { mode: "split" } }, true)).toBeNull();
  });

  test("device clip render: the plan, drawCue pictures, the R1581 worker, then the tab recorder as a fallback", () => {
    const s = src("lib/client/clipper-device.ts");
    expect(s).toContain("clipInstructions(");
    expect(s).toContain("planDoc(");
    expect(s).toContain("drawCue(");
    expect(s).toContain("deviceRenderer.render(");
    expect(s).toContain("deviceCaps(");
    const c = src("lib/client/clipper.ts");
    expect(c).toContain("renderClipOnDevice");
    expect(c).toMatch(/executor: "device"|executor: "browser"/);
  });

  test("the worker takes ready pictures for image files (caption lines) instead of fetching them", () => {
    const w = src("lib/client/render/render.worker.ts");
    expect(w).toContain("stills");
    const j = src("lib/render/job-core.ts");
    expect(j).toMatch(/type: "render"; spec: RenderSpec; texts: TextPics; stills\?: TextPics/);
  });

  test("the Clip editor offers the device and says where it is made", () => {
    const e = src("components/clipper/ClipEditor.tsx");
    expect(e).toContain("Make on this device");
    expect(e).toContain("uses no server time");
    expect(e).toContain('data-testid="clip-device-export"');
  });

  test("a clip the server will not render points to Edit when this browser can make it, and keeps the old words when it cannot", () => {
    expect(stateWords({ kind: "not_rendered" }, "none", true)).toBe("Not made yet. Open Edit to make it on this device.");
    expect(stateWords({ kind: "queued" }, "none", true)).toBe("Not made yet. Open Edit to make it on this device.");
    expect(stateWords({ kind: "missing" }, "none", true)).toBe("The clip file is missing. Make it again from Edit.");
    expect(stateWords({ kind: "not_rendered" }, "none")).toBe("Not exported yet. Open Edit to export it in this tab.");
    // A server-rendered job keeps the server words; the device is a second way, not the main one.
    expect(stateWords({ kind: "not_rendered" }, "server", true)).toBe("Not rendered yet");
    expect(stateWords({ kind: "queued" }, "server", true)).toBe("Queued to render");
    expect(src("components/clipper/ReviewScreen.tsx")).toContain("stateWords(state, renderer, device)");
    expect(src("components/clipper/ClipEditor.tsx")).toContain("stateWords(live, renderer, device)");
  });
});
