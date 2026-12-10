/**
 * R1366 lead fixes, all found by the browser run on the production build.
 * 1. A clip job could not be created right after an upload: the server probe puts the Media row back to "processing"
 *    for a moment and the source check refused everything except ready and uploaded.
 * 2. The admin plan editor could not save Creator: the browser's own step rule refused real values (X limit 40 with
 *    min -1 step 10, analytics 365 with step 30), so the new "Clip minutes a month" field could never be saved.
 * 3. "Export in this tab" was disabled on every new clip: new clips start on Auto framing and the tab export refused it.
 * 4. A clip made shorter in the editor could not be saved or rendered: the editor took every clip's lines for
 *    hand-written ones (the server's times are not rounded, the editor's are), kept them through the trim, and the last
 *    line then ended after the clip. Hand-written lines now move with the trim and are sent with every subtitle change.
 *    Whether a clip has lines of its own is the server's word (`ownLines`), never a comparison with the transcript:
 *    with no transcript in hand the comparison called every clip unedited and a trim then dropped the lines.
 * 5. The upload screen showed a solid black poster for a 1080p video whose frame was not black: the picture was taken
 *    the moment the seek ended, before the browser had a frame to paint. A black grab is now looked at again.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sourceProblem, subtitleOf } from "../lib/clipper/settings-core";
import { DEFAULT_REFRAME, drawFor } from "../lib/clipper/reframe-core";
import { cuesWithin } from "../lib/clipper/executor-core";
import { blankFrame, laterPosterTime, POSTER_LOOKS } from "../components/create/frame";
import { clipCues, cueProblems, moveLines, sameLines, tabExportProblem } from "../components/clipper/view-core";

const src = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");

describe("R1366 lead fixes", () => {
  test("a fully uploaded video is a valid clip source while the probe still runs", () => {
    const ok = { mimeType: "video/mp4", size: 74_752_871, duration: 367.39 };
    expect(sourceProblem({ ...ok, status: "processing" })).toBeNull();
    expect(sourceProblem({ ...ok, status: "ready" })).toBeNull();
    expect(sourceProblem({ ...ok, status: "uploaded" })).toBeNull();
  });

  test("a video that is still uploading, or failed, is still refused", () => {
    for (const status of ["uploading", "failed", "anything-else"]) {
      expect(sourceProblem({ mimeType: "video/mp4", size: 1000, duration: 600, status })).toContain("still uploading or failed");
    }
  });

  test("the other source rules still apply to a processing video", () => {
    expect(sourceProblem({ mimeType: "image/jpeg", status: "processing" })).toContain("needs a video");
    expect(sourceProblem({ mimeType: "video/mp4", status: "processing", duration: 2 })).toContain("already a short");
  });

  test("both upload routes only reach processing after the whole file is stored", () => {
    // The fix leans on this: "processing" must never mean a partly uploaded file.
    // R1433: both pipelines live in lib/media/upload-server.ts now (storeVideoStream, completeDirectUpload).
    expect(src("lib/media/upload-server.ts")).toMatch(/where: \{ id: held\.id, status: "uploading" \}, data: \{ \.\.\.sizeColumns\(size\), status: "processing" \}/);
    expect(src("lib/media/upload-server.ts")).toMatch(/where: \{ id: m\.id, status: "uploading" \}, data: \{ status: "processing"/);
  });

  test("a new clip can be exported in the tab without touching Framing first", () => {
    // 3. Every new clip starts on Auto (main started on Crop). The tab export refused Auto, so with no server renderer
    //    (Free, or the mode off) "Export in this tab" was disabled on every new clip until Framing was changed.
    expect(DEFAULT_REFRAME.mode).toBe("auto");
    expect(tabExportProblem({ aspect: "9:16", reframe: DEFAULT_REFRAME })).toBeNull();
    // The tab draws Auto exactly as the centre crop.
    expect(drawFor(1920, 1080, DEFAULT_REFRAME)).toEqual(drawFor(1920, 1080, { mode: "crop", x: 0.5, y: 0.5 }));
    expect(tabExportProblem({ aspect: "9:16", reframe: { mode: "split" } })).toContain("split screen");
    expect(tabExportProblem({ aspect: "1:1", reframe: DEFAULT_REFRAME })).toContain("9:16 only");
    const editor = src("components/clipper/ClipEditor.tsx");
    expect(editor).toContain("Exporting in this tab keeps the centre of the picture, as shown here. Pick Crop to move it.");
  });

  test("the plan editor does not let the browser's step rule block a save", () => {
    const s = src("components/admin/PricingEditor.tsx");
    const form = s.split("\n").find((l) => l.includes('aria-label={current ? `Edit ${current.name}` : "New plan"}')) ?? "";
    expect(form).toContain("<form noValidate onSubmit=");
    // save() still checks what matters before any request.
    expect(s).toContain('if (!parsed.name) return setError("Give the plan a name.");');
    expect(s).toContain("Price must be a number");
  });

  test("a shorter trim leaves the editor usable: the server's unrounded lines are not hand-written ones", () => {
    // The real numbers from the run: clip 272.7 to 293.52 of the test video.
    const transcript = [
      { start: 272.7, end: 275.78, text: "The evening and the morning are two times" },
      { start: 275.78, end: 279.38, text: "in the day where the door opens up." },
      { start: 291.44, end: 293.52, text: "and the subconscious mind opens." },
    ];
    const clip = { start: 272.7, end: 293.52 };
    // What the server sends for a clip nobody edited: the same lines from a plain subtraction (3.0799999999999841).
    const sent = cuesWithin(transcript, clip);
    expect(sent.some((x) => x.start !== Math.round(x.start * 100) / 100 || x.end !== Math.round(x.end * 100) / 100)).toBe(true);
    const shown = clipCues({ ...clip, cues: sent }, transcript);
    const derived = clipCues({ ...clip, cues: [] }, transcript);
    expect(shown[0].end).toBe(3.08); // the time boxes no longer show 3.0799999999999841
    expect(JSON.stringify(sent)).not.toBe(JSON.stringify(derived)); // the old exact test said "hand-written" here
    expect(sameLines(derived, shown)).toBe(true);
    // So a trim re-reads the transcript for the new range and nothing is in the way of Save or Render preview.
    for (const r of [{ start: 273.2, end: 293.52 }, { start: 272.7, end: 293.02 }, { start: 276.7, end: 290 }]) {
      expect(cueProblems(clipCues({ ...r, cues: [] }, transcript), Math.round((r.end - r.start) * 100) / 100)).toEqual([]);
    }
    // What the run hit: the old lines kept through "Start 0.5 s later".
    expect(cueProblems(shown, 20.32).map((x) => x.message)).toEqual(["Ends after the clip (20.3 s)."]);
    // A line somebody did change is hand-written, whatever the rounding.
    expect(sameLines(derived, [{ ...derived[0], text: "QA EDITED LINE 1366" }, ...derived.slice(1)])).toBe(false);
    expect(sameLines(derived, [{ ...derived[0], end: derived[0].end + 0.2 }, ...derived.slice(1)])).toBe(false);
    expect(sameLines(derived, derived.slice(1))).toBe(false);
  });

  test("hand-written lines move with a trim, are cut at the new ends, and go when nothing of them is left", () => {
    const mine = [
      { start: 0, end: 3.08, text: "one" },
      { start: 3.08, end: 6.68, text: "two" },
      { start: 18.74, end: 20.82, text: "three" },
    ];
    // Start 0.5 s later: every line half a second earlier, the first one cut at 0.
    const later = moveLines(mine, 0.5, 20.32);
    expect(later).toEqual([{ start: 0, end: 2.58, text: "one" }, { start: 2.58, end: 6.18, text: "two" }, { start: 18.24, end: 20.32, text: "three" }]);
    expect(cueProblems(later, 20.32)).toEqual([]);
    // End 0.5 s earlier: only the last line is cut.
    expect(moveLines(mine, 0, 20.32)).toEqual([mine[0], mine[1], { start: 18.74, end: 20.32, text: "three" }]);
    // A start past the whole first line drops it; an end before the last line drops that one.
    expect(moveLines(mine, 4, 16.82).map((x) => x.text)).toEqual(["two", "three"]);
    expect(moveLines(mine, 0, 17.82).map((x) => x.text)).toEqual(["one", "two"]);
    // Start earlier moves them later, back where they were said.
    expect(moveLines(later, -0.5, 20.82)[1]).toEqual({ start: 3.08, end: 6.68, text: "two" });
    // A line still being typed stays, so its own message shows.
    expect(moveLines([{ start: NaN, end: 2, text: "typing" }], 0.5, 10)).toHaveLength(1);

    const editor = src("components/clipper/ClipEditor.tsx");
    // The server says whether the clip has lines of its own; the editor no longer guesses from the transcript.
    expect(editor).toContain("const handLines = clip.ownLines;");
    expect(editor).not.toContain("sameLines(");
    expect(src("lib/clipper/jobs.ts")).toContain("ownLines: !!plan.cues,");
    expect(editor).toContain("cuesTouched ? moveLines(d.cues, r.start - d.start, rl) : handLines ? moveLines(base.cues, r.start - base.start, rl) : clipCues({ ...r, cues: [] }, cues)");
    // A subtitle change sent without lines would put the transcript's lines back over hand-written ones.
    expect(editor).toContain("b.subtitle = cuesChanged || handLines ? { ...draft.subtitle, cues: draft.cues } : draft.subtitle;");
  });

  test("no line of your own left means the transcript's lines, in the editor and in the render alike", () => {
    const plan = { style: "bold", pos: "bottom", burn: true };
    // Every line removed by hand.
    expect(subtitleOf({ ...plan, cues: [] }, 20).cues).toBeUndefined();
    expect("cues" in subtitleOf({ ...plan, cues: [] }, 20)).toBe(false);
    // Every line cut away by a trim, or emptied.
    expect(subtitleOf({ ...plan, cues: [{ start: 25, end: 30, text: "past the end" }] }, 20).cues).toBeUndefined();
    expect(subtitleOf({ ...plan, cues: [{ start: 1, end: 2, text: "   " }] }, 20).cues).toBeUndefined();
    // One real line is still a list of its own.
    expect(subtitleOf({ ...plan, cues: [{ start: 1, end: 2, text: "mine" }] }, 20).cues).toEqual([{ start: 1, end: 2, text: "mine" }]);
    // The style, place and on/off choice are kept either way.
    expect(subtitleOf({ ...plan, burn: false, cues: [] }, 20).burn).toBe(false);
    // The editor says what will happen instead of leaving an empty list that renders with words.
    expect(src("components/clipper/ClipEditor.tsx")).toContain("With no lines of your own, the clip uses the words said in the video.");
  });

  test("a black poster grab is looked at again, then taken from a later moment, before it is kept", () => {
    const W = 720;
    const H = 405;
    const black = new Uint8ClampedArray(W * H * 4);
    for (let i = 3; i < black.length; i += 4) black[i] = 255;
    expect(blankFrame(black)).toBe(true);
    expect(blankFrame(new Uint8ClampedArray(W * H * 4))).toBe(true); // nothing painted at all
    // Near-black video noise is still black.
    expect(blankFrame(black.map((v, i) => (i % 4 === 3 ? 255 : 12)))).toBe(true);
    // The test video's first frame: a dark slide with thin white words. One 40 by 8 block of them is enough.
    const slide = black.slice();
    for (let y = 200; y < 208; y++) for (let x = 300; x < 340; x++) slide.fill(255, (y * W + x) * 4, (y * W + x) * 4 + 3);
    expect(blankFrame(slide)).toBe(false);
    // A grey picture is a picture.
    expect(blankFrame(black.map((v, i) => (i % 4 === 3 ? 255 : 60)))).toBe(false);

    // The second moment: the middle of a short video, 8 s into a long one, never where it already looked.
    expect(laterPosterTime(367.39, 1.2)).toBe(8);
    expect(laterPosterTime(9, 1.2)).toBe(4.5);
    expect(laterPosterTime(3, 1)).toBeNull();
    expect(laterPosterTime(NaN, 0)).toBeNull();
    expect(laterPosterTime(0, 0)).toBeNull();

    const f = src("components/create/frame.ts");
    expect(POSTER_LOOKS).toBeGreaterThanOrEqual(3);
    expect(f).toContain("if (!blankFrame(ctx.getImageData(0, 0, c.width, c.height).data)) return keep();");
    expect(f).toContain("if (tries++ < POSTER_LOOKS) return void (look = setTimeout(grab, 120));");
    // One look at a time: a second "seeked" while a look is running, or after the poster is kept, does nothing.
    expect(f).toContain('if (phase !== "seeking") return;');
    expect(f).toContain('if (phase === "done") return;');
    // The second seek cannot hang the read: the grab in hand is kept after 4 s.
    expect(f).toContain("giveUp = setTimeout(keep, 4000);");
    expect(f).toContain("if (moved || later === null) return keep();");
  });
});
