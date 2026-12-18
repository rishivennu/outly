/**
 * R1361: real clip renders. The pure render core (ffmpeg arguments, the filter graph for crop / blur / split shots,
 * the burned-in ASS subtitles, the checks on the finished file) and the service around it: detection queues the top
 * moments for a server render, a server without ffmpeg says so instead of promising clips, an edit makes a render
 * stale, the sweep picks up renders that lost their process, and the candidate ranges fall on whole sentences.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  ENCODE_DEFAULTS,
  buildAss,
  cropWindow,
  failureReason,
  fallbackShots,
  fpsNumber,
  judgeOutput,
  outFps,
  probeArgs,
  progressSeconds,
  renderArgs,
  renderTimeoutMs,
  safeArea,
  sameShape,
  sizeFloor,
  sourceInfo,
  thumbArgs,
  thumbAt,
  videoGraph,
  wrapText,
} from "../lib/clipper/render-core";
import { MB, MEM_KILL_MARGIN, MEM_WAIT_MAX_MS, OwnerLane, PROTOCOLS, cgroupV1, cgroupV2, memoryStep, overLimit, renderModeOf, roomToStart, scrubTail, stepDown, vmHwm } from "../lib/clipper/render-core";
import { runTool } from "../lib/clipper/ffmpeg-run";
import { withFfmpeg } from "../lib/media/ffmpeg-gate";
import { momentWindows, sentencesOf } from "../lib/clipper/candidates-core";
import { DEFAULT_REFRAME, SPLIT_Y, SPLIT_ZOOM, normalizeShots, reframeOf, splitStacked, type Shot } from "../lib/clipper/reframe-core";
import { RENDER_ATTEMPTS_MAX, RENDER_STALL_MS, aspectOf, nextState, outSize, overallProgress, phaseOf, subtitleOf } from "../lib/clipper/settings-core";
import { HEAD_ROOM, NO_HINTS, TAIL_ROOM, fitSentences, nearSame, rankCandidates } from "../lib/clipper/candidates-core";
import type { Cue } from "../lib/captions/cues";
import type { Word } from "../lib/captions/subtitle-engine";

mock.module("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

let db: typeof import("../lib/db").db;
let jobs: typeof import("../lib/clipper/jobs");
let sweep: typeof import("../lib/clipper/render-sweep");
/** What the queue was asked to run, instead of really spawning ffmpeg. */
const queued: { name: string; payload: unknown }[] = [];
/** Whether the fake server has ffmpeg this test. */
let hasFfmpeg = false;
/** R1366: what the owner's plan allows this test ("on" = minutes left). The real meter has its own tests (round-1366). */
let clipPlan: "on" | "plan" | "quota" = "on";
const allowanceNow = () => ({ limit: clipPlan === "plan" ? 0 : 600, used: clipPlan === "quota" ? 600 : 0, left: clipPlan === "on" ? 600 : 0, period: "2026-12", resetsAt: "2027-01-01T00:00:00.000Z", planSlug: clipPlan === "plan" ? "free" : "pro", planName: clipPlan === "plan" ? "Free" : "Pro", upgrade: null });

beforeAll(async () => {
  const realQueue = await import("../lib/queue");
  mock.module("../lib/queue", () => ({ ...realQueue, enqueue: async (name: string, payload: unknown) => void queued.push({ name, payload }) }));
  mock.module("../lib/clipper/tools", () => ({ renderer: async () => (hasFfmpeg ? "server" : "none") }));
  const { HttpError } = await import("../lib/http");
  const { minutesFor, serverClipsOf } = await import("../lib/clipper/allowance-core");
  type J = { id: string; durationSec: number | null; clipMinutes: number };
  mock.module("../lib/clipper/allowance", () => ({
    clipAllowance: async () => allowanceNow(),
    serverClipsFor: async (_o: string, rendererOn: boolean, job?: J) => serverClipsOf(allowanceNow(), { rendererOn, job }),
    reserveClipMinutes: async (ownerId: string, jobId: string) => {
      const job = (await db.clipJob.findFirst({ where: { id: jobId, ownerId } }))!;
      if (job.clipMinutes > 0) return { ok: true, minutes: job.clipMinutes, booked: false };
      if (clipPlan !== "on") return { ok: false, state: clipPlan, clips: serverClipsOf(allowanceNow(), { rendererOn: true, job }) };
      const minutes = minutesFor(job.durationSec);
      await db.clipJob.update({ where: { id: jobId }, data: { clipMinutes: minutes, clipPeriod: "2026-12" } });
      return { ok: true, minutes, booked: true };
    },
    releaseClipMinutes: async (ownerId: string, jobId: string) => {
      if (await db.generatedClip.count({ where: { jobId, OR: [{ renderStatus: "rendered" }, { renderedAt: { not: null } }] } })) return false;
      return (await db.clipJob.updateMany({ where: { id: jobId, ownerId, clipMinutes: { gt: 0 } }, data: { clipMinutes: 0, clipPeriod: null } })).count > 0;
    },
    clipLimitError: (clips: { line: string; state: string }) => new HttpError(402, clips.line, clips.state === "plan" ? "CLIP_PLAN" : "CLIP_QUOTA", { serverClips: clips }),
  }));
  ({ db } = await import("../lib/db"));
  jobs = await import("../lib/clipper/jobs");
  sweep = await import("../lib/clipper/render-sweep");
}, 60_000);

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** Local-only fixture (a third-party podcast transcript, never pushed): the tests that need it skip without it. */
const HAVE_FIXTURE = existsSync(new URL("./fixtures/clip-e2e-transcript.json", import.meta.url));
const realTest = test.skipIf(!HAVE_FIXTURE);
const has = (p: string) => existsSync(new URL(`../${p}`, import.meta.url));
const SRC = { width: 1920, height: 1080, fps: "30/1", hasAudio: true, duration: 600 } as const;
const shot = (layout: Shot["layout"], from = 0, to = 20): Shot => ({ from, to, layout });
const plan = (over: Partial<Parameters<typeof renderArgs>[0]> = {}) =>
  renderArgs({ input: "/src/talk.mp4", output: "clip.mp4", src: SRC, start: 45, end: 65, aspect: "9:16", shots: [shot({ kind: "crop", x: 0.5, y: 0.5 })], ass: null, fontsDir: "fonts", ...over });

/* ------------------------------------------------------------------ pure: ffmpeg arguments */

describe("R1361 render-core arguments", () => {
  test("input seeking, a bounded length, H.264 + AAC and a faststart MP4", () => {
    const p = plan();
    const args = p.args.join(" ");
    expect(p.args.indexOf("-ss")).toBeLessThan(p.args.indexOf("-i")); // accurate cut: seek before the input
    expect(p.args[p.args.indexOf("-ss") + 1]).toBe("45");
    expect(p.args[p.args.indexOf("-t") + 1]).toBe("20");
    expect(p.duration).toBe(20);
    expect(p.width).toBe(720);
    expect(p.height).toBe(1280);
    expect(args).toContain("-c:v libx264");
    expect(args).toContain("-pix_fmt yuv420p");
    expect(args).toContain("-c:a aac");
    expect(args).toContain("-movflags +faststart");
    expect(args).toContain("-progress pipe:1");
    expect(p.args[p.args.length - 1]).toBe("clip.mp4");
  });

  test("the long side is the encode option; every aspect comes out even and the right shape", () => {
    expect(outSize("9:16", 1280)).toEqual({ w: 720, h: 1280 });
    expect(outSize("1:1", 1280)).toEqual({ w: 720, h: 720 }); // square at the short side, so a 1:1 clip costs no more than 9:16
    expect(outSize("16:9", 1280)).toEqual({ w: 1280, h: 720 });
    const p = plan({ aspect: "16:9", encode: { long: 1920 } });
    expect([p.width, p.height]).toEqual([1920, 1080]);
    expect(ENCODE_DEFAULTS.long).toBe(1280);
    expect(ENCODE_DEFAULTS.threads).toBe(1); // measured: 241 MiB peak beside a 320 MB Node heap
  });

  test("constant 30 fps, or the source's own rate when it is lower", () => {
    expect(outFps("30000/1001")).toBe("30000/1001");
    expect(outFps("25/1")).toBe("25/1");
    expect(outFps(60)).toBe("30");
    expect(outFps("0/0")).toBe("30");
    expect(fpsNumber("30000/1001")).toBeCloseTo(29.97, 2);
    expect(plan({ src: { ...SRC, fps: "25/1" } }).fps).toBe("25/1");
    expect(plan().graph).toContain("fps=30");
  });

  test("a source with no sound gets a silent track, so every clip has audio", () => {
    const p = plan({ src: { ...SRC, hasAudio: false } });
    const args = p.args.join(" ");
    expect(args).toContain("anullsrc=r=48000:cl=stereo");
    expect(args).toContain("-map 1:a");
    expect(p.graph).not.toContain("[aout]");
    expect(plan().graph).toContain("[aout]");
  });

  test("a source read over HTTP reconnects and times out instead of hanging", () => {
    const p = plan({ input: "https://files.example.com/talk.mp4?sig=x" });
    const args = p.args.join(" ");
    expect(args).toContain("-reconnect 1");
    expect(args).toContain("-reconnect_on_network_error 1");
    expect(args).toContain("-rw_timeout 30000000");
    expect(plan().args.join(" ")).not.toContain("-reconnect");
    expect(probeArgs("https://x/y.mp4").join(" ")).toContain("-rw_timeout");
    expect(probeArgs("/src/talk.mp4").join(" ")).not.toContain("-rw_timeout");
  });
});

describe("R1361 render-core filter graph", () => {
  const g = (shots: Shot[], over: { aspect?: "9:16" | "1:1" | "16:9"; src?: typeof SRC; ass?: string | null } = {}) => {
    const { w, h } = outSize(over.aspect ?? "9:16", 1280);
    return videoGraph({ src: over.src ?? SRC, aspect: over.aspect ?? "9:16", shots, ass: over.ass ?? null, fontsDir: "fonts" }, w, h, "30", 20);
  };

  test("a crop shot cuts a window of the output's shape and scales it, with even pixels", () => {
    const out = g([shot({ kind: "crop", x: 0.5, y: 0.5 })]);
    const c = cropWindow(1920, 1080, 720, 1280, 0.5, 0.5);
    expect(c.cw / c.ch).toBeCloseTo(720 / 1280, 2);
    expect(out).toContain(`crop=${c.cw}:${c.ch}:${c.cx}:${c.cy}`);
    expect(out).toContain("scale=720:1280");
    for (const n of Object.values(cropWindow(1921, 1081, 720, 1280, 0.3, 0.7))) expect(n % 2).toBe(0);
  });

  test("crop shots at different places become one window that moves at the shot boundaries", () => {
    const out = g([shot({ kind: "crop", x: 0.2, y: 0.5 }, 0, 8), shot({ kind: "crop", x: 0.8, y: 0.5 }, 8, 20)]);
    expect(out).toContain("if(lt(t,8)");
    expect(out).not.toContain("concat="); // one crop, not two re-encoded stretches
    const a = cropWindow(1920, 1080, 720, 1280, 0.2, 0.5);
    const b = cropWindow(1920, 1080, 720, 1280, 0.8, 0.5);
    expect(out).toContain(String(a.cx));
    expect(out).toContain(String(b.cx));
  });

  test("blur puts the whole picture over a blurred, darkened copy of itself", () => {
    const out = g([shot({ kind: "blur" })]);
    expect(out).toContain("boxblur=");
    expect(out).toContain("eq=brightness=-0.12");
    expect(out).toContain("force_original_aspect_ratio=decrease"); // nothing of the picture is lost
    expect(out).toContain("overlay=(W-w)/2:(H-h)/2");
    expect(out).toContain("scale=180:320"); // the backdrop is blurred at a quarter size
  });

  test("split stacks two speaker crops for tall and square frames, side by side for wide ones", () => {
    expect(splitStacked(720, 1280)).toBe(true);
    expect(splitStacked(1280, 1280)).toBe(true);
    expect(splitStacked(1280, 720)).toBe(false);
    const tall = g([shot({ kind: "split", a: 0.25, b: 0.75 })]);
    expect(tall).toContain("vstack=inputs=2");
    expect(tall).toContain("scale=720:640");
    const wide = g([shot({ kind: "split", a: 0.25, b: 0.75 })], { aspect: "16:9", src: { ...SRC, width: 1080, height: 1920 } });
    expect(wide).toContain("hstack=inputs=2");
    expect(wide).toContain("scale=640:720"); // two half-width panels
    // The windows the preview draws: zoomed to 85% of the frame, a little above centre.
    expect(SPLIT_ZOOM).toBe(0.85);
    expect(SPLIT_Y).toBe(0.35);
    const w = cropWindow(1920, 1080, 720, 640, 0.25, SPLIT_Y, SPLIT_ZOOM);
    expect(tall).toContain(`crop=${w.cw}:${w.ch}:`);
  });

  test("a source already at the output's shape is only scaled, never cropped", () => {
    expect(sameShape(1080, 1920, 720, 1280)).toBe(true);
    const out = g([shot({ kind: "crop", x: 0.1, y: 0.9 })], { src: { ...SRC, width: 1080, height: 1920 } });
    expect(out).toContain("scale=720:1280");
    expect(out).not.toContain("crop=");
    expect(fallbackShots(1080, 1920, "9:16", 20).note).toContain("already has this shape");
    expect(fallbackShots(1920, 1080, "9:16", 20).shots[0].layout).toEqual({ kind: "blur" });
  });

  test("mixed layouts are cut into stretches and joined back in order; shots are made to cover the clip", () => {
    const out = g([shot({ kind: "crop", x: 0.3, y: 0.5 }, 0, 6), shot({ kind: "blur" }, 6, 14), shot({ kind: "crop", x: 0.7, y: 0.5 }, 14, 20)]);
    expect(out).toContain("split=3");
    expect(out).toContain("trim=start=0:end=6");
    expect(out).toContain("concat=n=3:v=1:a=0");
    expect(out.endsWith("format=yuv420p[vout]")).toBe(true);
    const fixed = normalizeShots([{ from: 3, to: 9, layout: { kind: "blur" } }], 20, { kind: "crop", x: 0.5, y: 0.5 });
    expect(fixed).toEqual([{ from: 0, to: 20, layout: { kind: "blur" } }]);
    expect(normalizeShots([], 20, { kind: "blur" })).toEqual([{ from: 0, to: 20, layout: { kind: "blur" } }]);
  });

  test("subtitles are burned from the .ass file with the repo's own fonts folder", () => {
    expect(g([shot({ kind: "blur" })], { ass: "subs.ass" })).toContain("ass=subs.ass:fontsdir=fonts");
    expect(g([shot({ kind: "blur" })])).not.toContain("ass=");
    expect(has("lib/clipper/fonts/Poppins-Bold.ttf")).toBe(true);
    expect(has("lib/clipper/fonts/NotoSansTelugu-Bold.ttf")).toBe(true);
  });
});

/* ------------------------------------------------------------------ pure: subtitles */

describe("R1361 burned-in subtitles", () => {
  const cues: Cue[] = [
    { start: 0.2, end: 2.4, text: "this is the part everybody misses" },
    { start: 2.6, end: 5, text: "and it is the one that actually matters." },
  ];

  test("nothing is burned when the creator turned subtitles off", () => {
    expect(buildAss({ style: "pop", pos: "bottom", burn: false }, cues, 720, 1280, "9:16", 20)).toBeNull();
    expect(buildAss({ style: "pop", pos: "bottom", burn: true }, [], 720, 1280, "9:16", 20)).toBeNull();
    expect(buildAss({ style: "pop", pos: "bottom", burn: true }, [{ start: 0, end: 2, text: "   " }], 720, 1280, "9:16", 20)).toBeNull();
  });

  test("pop shouts in lime, clean is a thin white line, box draws a dark card per line", () => {
    const pop = buildAss({ style: "pop", pos: "bottom", burn: true }, cues, 720, 1280, "9:16", 20)!;
    expect(pop).toContain("PlayResX: 720");
    expect(pop).toContain("PlayResY: 1280");
    expect(pop).toContain("Poppins");
    expect(pop).toContain("THIS IS THE PART"); // upper case, wrapped to the frame
    expect(pop).toContain("EVERYBODY MISSES");
    expect(pop).toContain("&H003DFFD9"); // the lime the Caption Studio draws
    expect(pop).not.toContain("\\p1"); // no box drawings
    const clean = buildAss({ style: "clean", pos: "bottom", burn: true }, cues, 720, 1280, "9:16", 20)!;
    expect(clean).toContain("&H00FFFFFF");
    expect(clean).toContain("this is the part"); // the creator's own case
    const box = buildAss({ style: "box", pos: "bottom", burn: true }, cues, 720, 1280, "9:16", 20)!;
    expect(box).toContain("\\p1"); // a rounded card behind each line
    expect(box.split("Dialogue:").length).toBeGreaterThan(pop.split("Dialogue:").length);
  });

  test("lines are wrapped to the frame and stay inside the platforms' safe area", () => {
    const long = [{ start: 0, end: 4, text: "the thing nobody tells you about planning your week is that energy runs out before time does" }];
    const safe = safeArea("9:16", 720, 1280);
    expect(safe.width).toBe(720 * 0.7); // clear of the right-hand button column
    expect(safe.top).toBe(128);
    expect(safe.bottom).toBe(1088);
    for (const line of wrapText(long[0].text, safe.width, 52, 3)) expect(line.length).toBeLessThan(long[0].text.length);
    const ys = (ass: string) => [...ass.matchAll(/\\pos\(\d+,(\d+)\)/g)].map((m) => Number(m[1]));
    for (const pos of ["bottom", "middle", "top"] as const) {
      const ass = buildAss({ style: "pop", pos, burn: true }, long, 720, 1280, "9:16", 20)!;
      for (const y of ys(ass)) {
        expect(y).toBeGreaterThan(safe.top - 60);
        expect(y).toBeLessThan(safe.bottom + 60);
      }
    }
    const top = ys(buildAss({ style: "pop", pos: "top", burn: true }, cues, 720, 1280, "9:16", 20)!)[0];
    const bottom = ys(buildAss({ style: "pop", pos: "bottom", burn: true }, cues, 720, 1280, "9:16", 20)!)[0];
    expect(top).toBeLessThan(bottom);
  });

  test("Telugu and Hindi lines get a font that has their letters, and cues are clipped to the clip", () => {
    const te = buildAss({ style: "clean", pos: "bottom", burn: true }, [{ start: 0, end: 3, text: "ఇది చాలా ముఖ్యమైన విషయం" }], 720, 1280, "9:16", 20)!;
    expect(te).toContain("Noto Sans Telugu");
    const hi = buildAss({ style: "clean", pos: "bottom", burn: true }, [{ start: 0, end: 3, text: "यह सबसे बड़ी गलती है" }], 720, 1280, "9:16", 20)!;
    expect(hi).toContain("यह");
    const clipped = buildAss({ style: "clean", pos: "bottom", burn: true }, [{ start: 1, end: 30, text: "over the end" }], 720, 1280, "9:16", 5)!;
    expect(clipped).toContain("0:00:05.00");
    expect(buildAss({ style: "clean", pos: "bottom", burn: true }, [{ start: 9, end: 12, text: "after the end" }], 720, 1280, "9:16", 5)).toBeNull();
  });
});

/* ------------------------------------------------------------------ pure: reading ffmpeg back */

describe("R1361 reading the renderer", () => {
  test("ffprobe JSON becomes what the render needs, sideways phone video included", () => {
    const j = { streams: [{ codec_type: "video", width: 1080, height: 1920, avg_frame_rate: "30/1" }, { codec_type: "audio" }], format: { duration: "612.4" } };
    expect(sourceInfo(j)).toEqual({ width: 1080, height: 1920, fps: "30/1", hasAudio: true, duration: 612.4 });
    const sideways = { streams: [{ codec_type: "video", width: 1920, height: 1080, avg_frame_rate: "30/1", side_data_list: [{ rotation: -90 }] }], format: { duration: "10" } };
    expect(sourceInfo(sideways)).toMatchObject({ width: 1080, height: 1920, hasAudio: false });
    expect(sourceInfo({ streams: [{ codec_type: "audio" }] })).toBeNull();
  });

  test("progress is read from -progress output", () => {
    expect(progressSeconds("frame=30\nout_time_us=1000000\nprogress=continue\n")).toBe(1);
    expect(progressSeconds("out_time_us=1000000\nout_time_us=4500000\n")).toBe(4.5);
    expect(progressSeconds("frame=30\nfps=29\n")).toBeNull();
  });

  test("a file that is not what was asked for is refused with a reason a creator can read", () => {
    const ok = { streams: [{ codec_type: "video", width: 720, height: 1280 }, { codec_type: "audio" }], format: { duration: "20.02", size: String(2_000_000) } };
    const want = { width: 720, height: 1280, duration: 20 };
    expect(judgeOutput(ok, want)).toBeNull();
    expect(judgeOutput({ ...ok, streams: [{ codec_type: "audio" }] }, want)).toContain("no video");
    expect(judgeOutput({ ...ok, streams: [{ codec_type: "video", width: 1080, height: 1920 }, { codec_type: "audio" }] }, want)).toContain("not 720x1280");
    expect(judgeOutput({ ...ok, streams: [{ codec_type: "video", width: 720, height: 1280 }] }, want)).toContain("no sound");
    expect(judgeOutput({ ...ok, format: { duration: "14", size: String(2_000_000) } }, want)).toContain("not 20.0 s");
    expect(judgeOutput({ ...ok, format: { duration: "20.02", size: "1000" } }, want)).toContain("empty");
    expect(sizeFloor(20)).toBe(60_000);
  });

  test("ffmpeg's stderr becomes one short line; the tail stays in the log", () => {
    expect(failureReason("", { timedOut: true })).toContain("too long");
    expect(failureReason("av_interleaved_write_frame(): No space left on device")).toContain("disk space");
    expect(failureReason("Server returned 404 Not Found")).toContain("gone or cannot be read");
    expect(failureReason("Connection refused")).toContain("over the network");
    expect(failureReason("moov atom not found")).toContain("format the renderer cannot read");
    expect(failureReason("Cannot allocate memory")).toContain("ran out of memory");
    expect(failureReason("something odd", { code: 1 })).toBe("The render failed.");
  });

  test("the thumbnail is taken from the rendered file, and the hard stop grows with the clip", () => {
    expect(thumbAt(20)).toBe(1);
    expect(thumbAt(2.4)).toBe(0.8);
    const args = thumbArgs("clip.mp4", "thumb.jpg", 20, "9:16");
    expect(args.join(" ")).toContain("-ss 1");
    expect(args.join(" ")).toContain("scale=360:640");
    expect(args[args.indexOf("-i") + 1]).toBe("clip.mp4");
    expect(renderTimeoutMs(30)).toBe(360_000);
    expect(renderTimeoutMs(90)).toBeGreaterThan(renderTimeoutMs(30));
  });
});

/* ------------------------------------------------------------------ pure: stored shapes, job states */

describe("R1361 stored plans and job states", () => {
  test("old stored reframes keep working; a split carries both speakers", () => {
    expect(reframeOf(null)).toEqual(DEFAULT_REFRAME);
    expect(DEFAULT_REFRAME.mode).toBe("auto");
    expect(reframeOf({ mode: "crop", x: 0.25, y: 0.75 })).toEqual({ mode: "crop", x: 0.25, y: 0.75 });
    expect(reframeOf({ mode: "pillarbox" })).toEqual({ mode: "pillarbox", x: 0.5, y: 0.5 });
    expect(reframeOf({ mode: "wobble", x: 0.4 })).toEqual({ mode: "auto", x: 0.4, y: 0.5 });
    expect(reframeOf({ mode: "split" })).toEqual({ mode: "split", x: 0.5, y: 0.5, a: 0.25, b: 0.75 });
    expect(reframeOf({ mode: "split", a: 2, b: -1 })).toMatchObject({ a: 1, b: 0 });
    expect(aspectOf("4:5")).toBe("9:16");
    expect(aspectOf("1:1")).toBe("1:1");
  });

  test("hand-edited subtitle cues are cleaned and kept inside the clip", () => {
    const s = subtitleOf({ style: "box", pos: "top", burn: true, cues: [{ start: 2, end: 1, text: "backwards" }, { start: 9, end: 40, text: "  past the end  " }, { start: 1, end: 3, text: "good" }] }, 20);
    expect(s.style).toBe("box");
    expect(s.cues).toEqual([{ start: 1, end: 3, text: "good" }, { start: 9, end: 20, text: "past the end" }]);
    expect(subtitleOf({ style: "pop", pos: "bottom", burn: true }, 20).cues).toBeUndefined();
  });

  test("the render stage sits between detection and review", () => {
    expect(nextState({ status: "running", stage: "detect" }, "render")).toEqual({ status: "running", stage: "render" });
    expect(nextState({ status: "running", stage: "render" }, "rendered")).toEqual({ status: "ready", stage: "review" });
    expect(nextState({ status: "ready", stage: "review" }, "render")).toBeNull();
    expect(nextState({ status: "running", stage: "transcribe" }, "rendered")).toBeNull();
    expect(phaseOf({ status: "running", stage: "render" }, { rendering: 1, pending: 2 })).toBe("rendering");
    expect(phaseOf({ status: "running", stage: "render" }, { rendering: 0, pending: 0, uploading: 1 })).toBe("uploading_clips");
    expect(phaseOf({ status: "ready", stage: "review" }, { rendering: 0, pending: 0 })).toBe("ready");
    expect(overallProgress("render", 0.5)).toBeGreaterThan(overallProgress("detect", 1));
    expect(overallProgress("review", 1)).toBe(1);
    expect(RENDER_STALL_MS).toBe(180_000);
    expect(RENDER_ATTEMPTS_MAX).toBe(3);
  });
});

/* ------------------------------------------------------------------ pure: whole moments */

describe("R1361 whole moments", () => {
  const lines = [
    "most people plan their week on monday morning.",
    "that is already too late to be honest.",
    "here is what i do every sunday night instead.",
    "i write down the three things that matter.",
    "not ten, not twenty, just three of them.",
    "because three is what you can actually finish.",
    "and then i block the time for them first.",
  ];
  const cues: Cue[] = lines.map((text, i) => ({ start: i * 4, end: i * 4 + 3.6, text }));
  const words: Word[] = [];
  lines.forEach((line, i) => line.split(" ").forEach((w, k, all) => words.push({ w, s: i * 4 + (k * 3.6) / all.length, e: i * 4 + ((k + 1) * 3.6) / all.length })));

  test("a range that opens or closes mid-sentence is snapped to whole sentences", () => {
    const fitted = fitSentences({ start: 9.5, end: 17.2 }, cues, 10, 60, 30)!;
    expect(fitted.start).toBeLessThanOrEqual(8); // back to the start of the sentence it fell in
    expect(fitted.start).toBeGreaterThanOrEqual(8 - HEAD_ROOM - 0.01);
    expect(fitted.end).toBeGreaterThanOrEqual(19.6); // forward to the end of the last sentence
    expect(fitted.end).toBeLessThanOrEqual(19.6 + TAIL_ROOM + 0.01); // with room for the last word, never into the next line
    // Shorter than minSec: it runs on to the next sentence end, still whole.
    const longer = fitSentences({ start: 9.5, end: 17.2 }, cues, 15, 60, 30)!;
    expect(longer.end).toBeGreaterThanOrEqual(23.6);
    expect(longer.end).toBeLessThanOrEqual(23.6 + TAIL_ROOM + 0.01);
    const capped = fitSentences({ start: 0.4, end: 27 }, cues, 15, 20, 30)!;
    expect(capped.end - capped.start).toBeLessThanOrEqual(20);
    expect(fitSentences({ start: 5, end: 9 }, [], 15, 60, 30)).toEqual({ start: 5, end: 9 });
  });

  test("ranking fits every detected moment, drops near-duplicates and keeps a hand-set range as set", () => {
    const ctx = { cues, words, settings: { target: 5, minSec: 10, maxSec: 30, platforms: ["youtube" as const], aspect: "9:16" as const, subtitle: { style: "pop" as const, pos: "bottom" as const, burn: true }, language: "" }, hints: NO_HINTS, duration: 28 };
    const ranked = rankCandidates([{ start: 9.5, end: 21.3, title: "Three things" }, { start: 3.2, end: 15.4, title: "Sunday night" }], ctx);
    expect(ranked.length).toBeGreaterThan(0);
    for (const c of ranked) {
      expect(cues.some((q) => Math.abs(q.start - c.start) <= HEAD_ROOM + 0.01)).toBe(true);
      expect(cues.some((q) => c.end >= q.end && c.end - q.end <= TAIL_ROOM + 0.01)).toBe(true);
    }
    // Two moments over nearly the same words: only the better one stays.
    const twice = rankCandidates([{ start: 9.5, end: 21.3, title: "Three things" }, { start: 10.2, end: 21.9, title: "The same point again" }], ctx);
    expect(twice).toHaveLength(1);
    const manual = rankCandidates([{ start: 9.5, end: 21.3, source: "manual" }], ctx);
    expect(manual[0].start).toBe(9.5);
    expect(nearSame(new Set(["three", "things", "that", "matter", "not", "ten", "twenty", "just"]), new Set(["three", "things", "that", "matter", "not", "ten", "twenty", "just", "again"]))).toBe(true);
    expect(nearSame(new Set(["monday", "morning", "plan", "week", "late", "honest", "people", "most"]), new Set(["three", "things", "that", "matter", "not", "ten", "twenty", "just"]))).toBe(false);
  });
});

/* ------------------------------------------------------------------ the service */

let seq = 0;
async function who() {
  seq++;
  const tag = `${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 7)}`;
  const user = await db.user.create({ data: { email: `r1361-${tag}@test.dev`, name: "Render Tester", passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "talk.mp4", storageKey: `r1361/${tag}.mp4`, mimeType: "video/mp4", size: 40_000_000, duration: 280, width: 1920, height: 1080, status: "ready" } });
  return { user, media, actor: { id: user.id, role: "user" as const } };
}

/** A 280 s talk whose lines end on full stops, so ranked moments land on sentences. */
function talk() {
  const cues: Cue[] = [];
  const words: Word[] = [];
  for (let i = 0; i < 70; i++) {
    const text = `point number ${i} is the one thing that changes how your whole week goes.`;
    cues.push({ start: i * 4, end: i * 4 + 3.6, text });
    text.split(" ").forEach((w, k, all) => words.push({ w, s: i * 4 + (k * 3.6) / all.length, e: i * 4 + ((k + 1) * 3.6) / all.length }));
  }
  return { cues, words };
}

async function toDetect(me: Awaited<ReturnType<typeof who>>) {
  const { job } = await jobs.createJob(me.user.id, { mediaId: me.media.id, settings: { target: 3, minSec: 15, maxSec: 45 } }, me.actor);
  await jobs.moveJob(me.user.id, job.id, "start", me.actor, { executor: "browser" });
  const { cues, words } = talk();
  await jobs.saveTranscript(me.user.id, job.id, { words, cues }, me.actor);
  return job;
}

/** The real 367 s podcast transcript of the end-to-end run: many distinct moments, unlike talk()'s repeated line. */
async function toDetectReal() {
  const fx = JSON.parse(read("tests/fixtures/clip-e2e-transcript.json")) as { durationSec: number; cues: Cue[]; words: Word[] };
  const me = await who();
  await db.media.update({ where: { id: me.media.id }, data: { duration: fx.durationSec } });
  const { job } = await jobs.createJob(me.user.id, { mediaId: me.media.id, settings: { target: 3, minSec: 15, maxSec: 45 } }, me.actor);
  await jobs.moveJob(me.user.id, job.id, "start", me.actor, { executor: "browser" });
  await jobs.saveTranscript(me.user.id, job.id, { words: fx.words, cues: fx.cues }, me.actor);
  await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
  return { me, job, fx };
}

describe("R1361 clipper service", () => {
  test("a server without ffmpeg promises nothing: detection ends at review and a render request says why", async () => {
    hasFfmpeg = false;
    const me = await who();
    const job = await toDetect(me);
    const d = await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    expect(d.job.stage).toBe("review");
    expect(d.job.status).toBe("ready");
    expect(d.job.renderer).toBe("none");
    const detail = await jobs.jobDetail(me.user.id, job.id);
    expect(detail.clips).toHaveLength(0); // nothing rendered, so nothing promised
    const { clip } = await jobs.approveCandidate(me.user.id, detail.candidates[0].id, me.actor);
    await expect(jobs.requestRender(me.user.id, clip.id, me.actor)).rejects.toMatchObject({ status: 503, code: "NO_RENDERER" });
    expect((await jobs.ownedClip(me.user.id, clip.id)).renderStatus).toBe("pending");
  }, 30_000);

  test("with a renderer, detection creates the top clips itself and queues each one", async () => {
    hasFfmpeg = true;
    queued.length = 0;
    const me = await who();
    const job = await toDetect(me);
    const d = await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    expect(d.job.stage).toBe("render");
    expect(d.job.status).toBe("running");
    expect(d.job.phase).toBe("rendering");
    const detail = await jobs.jobDetail(me.user.id, job.id);
    expect(detail.clips.length).toBeGreaterThan(0);
    expect(detail.clips.length).toBeLessThanOrEqual(3); // never more than the target, never invented
    for (const c of detail.clips) {
      expect(c.auto).toBe(true);
      expect(c.status).toBe("draft");
      expect(c.renderStatus).toBe("pending");
      expect(c.renderPhase).toBe("queued");
      expect(c.aspect).toBe("9:16");
      expect(c.title.length).toBeGreaterThan(0);
      expect(c.candidateId).not.toBeNull();
    }
    expect(queued.filter((q) => q.name === "CLIP_RENDER")).toHaveLength(detail.clips.length);
    expect(queued.map((q) => (q.payload as { clipId: string }).clipId).sort()).toEqual(detail.clips.map((c) => c.id).sort());
    expect(d.job.counts.pending).toBe(detail.clips.length);
  }, 30_000);

  test("Keep, an edit, a retry and the counts: the job leaves the render stage when every clip has settled", async () => {
    hasFfmpeg = true;
    const me = await who();
    const job = await toDetect(me);
    await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    const clips = (await jobs.jobDetail(me.user.id, job.id)).clips;
    // Keep says yes to a drafted clip (PATCH { status: "approved" } and keepClip are the same thing).
    const kept = await jobs.updateClip(me.user.id, clips[0].id, { status: "approved" }, me.actor);
    expect(kept.status).toBe("approved");
    expect((await jobs.keepClip(me.user.id, clips[0].id, false, me.actor)).status).toBe("draft");
    // A render that finished, then an edit to the frame: the clip is pending again and the old file is let go.
    const file = await db.media.create({ data: { userId: me.user.id, originalFilename: "clip.mp4", storageKey: `r1361/out-${clips[0].id}.mp4`, mimeType: "video/mp4", size: 2_000_000, duration: 20, width: 720, height: 1280, status: "ready" } });
    await db.generatedClip.update({ where: { id: clips[0].id }, data: { renderStatus: "rendering" } });
    const done = await jobs.reportRender(me.user.id, clips[0].id, { status: "rendered", mediaId: file.id }, me.actor);
    expect(done.renderStatus).toBe("rendered");
    expect((await jobs.clipDownload(me.user.id, clips[0].id)).media.filename.endsWith(".mp4")).toBe(true);
    const edited = await jobs.updateClip(me.user.id, clips[0].id, { aspect: "1:1", render: true }, me.actor);
    expect(edited.aspect).toBe("1:1");
    expect(edited.renderStatus).toBe("pending");
    expect(edited.mediaId).toBeNull();
    expect(await db.media.findUnique({ where: { id: file.id } })).toBeNull(); // cycle 3: a superseded render is deleted for good, not binned
    // A failed clip is retried for the whole job; the counts come from the rows.
    await db.generatedClip.updateMany({ where: { jobId: job.id }, data: { renderStatus: "failed", renderError: "The render failed.", renderPhase: null } });
    const retry = await jobs.retryFailedRenders(me.user.id, job.id, me.actor);
    expect(retry.queued).toBe(clips.length);
    expect(retry.job.counts.pending).toBe(clips.length);
    expect(retry.job.counts.failed).toBe(0);
    // Every auto clip settled: the job moves on to review by itself.
    await db.generatedClip.updateMany({ where: { jobId: job.id }, data: { renderStatus: "failed", renderPhase: null } });
    expect(await jobs.settleJob(me.user.id, job.id)).toBe(true);
    const after = await jobs.jobDetail(me.user.id, job.id);
    expect(after.job.stage).toBe("review");
    expect(after.job.status).toBe("ready");
    expect(after.job.counts.failed).toBe(clips.length);
  }, 30_000);

  realTest("regenerating a moment gives a different moment, on whole sentences, clear of every live clip, and renders it", async () => {
    hasFfmpeg = true;
    const { me, job, fx } = await toDetectReal();
    const before = (await jobs.jobDetail(me.user.id, job.id)).clips;
    expect(before.length).toBeGreaterThan(1);
    const clip = before[0];
    await db.generatedClip.update({ where: { id: clip.id }, data: { renderStatus: "failed", renderPhase: null } });
    const again = await jobs.regenerateMoment(me.user.id, clip.id, me.actor);
    const { cues } = fx;
    expect(again.start !== clip.start || again.end !== clip.end).toBe(true);
    const shared = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
    for (const c of before) expect(shared(again, c)).toBeLessThanOrEqual(0.5);
    expect(cues.some((q) => Math.abs(q.start - again.start) <= HEAD_ROOM + 0.01)).toBe(true);
    expect(cues.some((q) => again.end >= q.end && again.end - q.end <= TAIL_ROOM + 0.01)).toBe(true);
    expect(again.renderStatus).toBe("pending");
    expect(again.renderPhase).toBe("queued");
    // The clip took that moment's candidate (its reason now describes the new range) and fresh copy.
    expect(again.candidateId).not.toBe(clip.candidateId);
    const cand = await db.clipCandidate.findUnique({ where: { id: again.candidateId! } });
    expect(shared(cand!, again)).toBeGreaterThan(0.5 * (again.end - again.start));
    const old = await db.clipCandidate.findUnique({ where: { id: clip.candidateId! } });
    expect(old!.status).toBe("suggested");
  }, 30_000);

  test("regenerate with no other moment left says so (409 NO_OTHER_MOMENT) and leaves the clip as it was", async () => {
    hasFfmpeg = true;
    const me = await who();
    const job = await toDetect(me);
    await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    const clip = (await jobs.jobDetail(me.user.id, job.id)).clips[0];
    // Live clips over the whole talk: every moment the transcript has is taken.
    for (let t = 0; t < 280; t += 40) await db.generatedClip.create({ data: { jobId: job.id, ownerId: me.user.id, start: t, end: t + 40, title: `taken ${t}`, status: "draft" } });
    const err = await jobs.regenerateMoment(me.user.id, clip.id, me.actor).then(() => null, (e) => e);
    expect(err?.status).toBe(409);
    expect(err?.code).toBe("NO_OTHER_MOMENT");
    expect(err?.message).toBe("No other moment fits this video.");
    const same = await db.generatedClip.findUnique({ where: { id: clip.id } });
    expect([same!.start, same!.end, same!.candidateId]).toEqual([clip.start, clip.end, clip.candidateId]);
  }, 30_000);

  test("the sweep picks up renders that lost their process, and gives up after three tries", async () => {
    hasFfmpeg = true;
    const me = await who();
    const job = await toDetect(me);
    await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    const clips = (await jobs.jobDetail(me.user.id, job.id)).clips;
    const old = new Date(Date.now() - RENDER_STALL_MS - 60_000);
    await db.generatedClip.update({ where: { id: clips[0].id }, data: { renderStatus: "rendering", renderPhase: "rendering", renderHeartbeatAt: old, renderAttempts: 1 } });
    queued.length = 0;
    const r1 = await sweep.sweepRenders(new Date());
    expect(r1.requeued).toBeGreaterThanOrEqual(1);
    const back = await jobs.ownedClip(me.user.id, clips[0].id);
    expect(back.renderStatus).toBe("pending");
    expect(back.renderPhase).toBe("queued");
    expect(queued.some((q) => (q.payload as { clipId: string }).clipId === clips[0].id)).toBe(true);
    // The same clip failing over and over stops being retried, with a reason the creator reads.
    await db.generatedClip.update({ where: { id: clips[0].id }, data: { renderStatus: "rendering", renderPhase: "uploading", renderHeartbeatAt: old, renderAttempts: RENDER_ATTEMPTS_MAX } });
    const r2 = await sweep.sweepRenders(new Date());
    expect(r2.failed).toBeGreaterThanOrEqual(1);
    const gone = await jobs.ownedClip(me.user.id, clips[0].id);
    expect(gone.renderStatus).toBe("failed");
    expect(gone.renderError).toContain("Try it again");
  }, 30_000);

  test("another owner cannot start, retry or download a render", async () => {
    hasFfmpeg = true;
    const me = await who();
    const them = await who();
    const job = await toDetect(me);
    await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    const clip = (await jobs.jobDetail(me.user.id, job.id)).clips[0];
    await expect(jobs.requestRender(them.user.id, clip.id, them.actor)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.retryFailedRenders(them.user.id, job.id, them.actor)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.clipDownload(them.user.id, clip.id)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.clipFile(them.user.id, clip.id)).rejects.toMatchObject({ status: 404 });
  }, 30_000);
});

/* ------------------------------------------------------------------ wiring */

describe("R1361 wiring", () => {
  test("the render pipeline, the queue job, the sweep step and the health check are in place", () => {
    for (const f of ["lib/clipper/render-core.ts", "lib/clipper/render.ts", "lib/clipper/ffmpeg-run.ts", "lib/clipper/render-sweep.ts"]) expect(has(f)).toBe(true);
    expect(read("lib/queue/jobs.ts")).toContain("CLIP_RENDER");
    expect(read("lib/queue/handlers.ts")).toContain("CLIP_RENDER");
    expect(read("app/api/cron/sweep/route.ts")).toContain("m.sweepRenders(now)");
    expect(read("lib/health/checks.ts")).toContain("Shorts Clipper cannot render clips");
    expect(read("lib/env.ts")).toContain("CLIPPER_OUT_LONG");
    expect(read("lib/clipper/render.ts")).toContain('import "server-only"');
    expect(read("lib/clipper/render-core.ts")).not.toContain('import "server-only"'); // the core stays pure
  });

  test("the schema carries the render columns and production applies them on deploy", () => {
    for (const p of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const s = read(p);
      for (const col of ["renderProgress", "renderPhase", "renderAttempts", "renderHeartbeatAt", "reframeNote"]) expect(s).toContain(col);
      expect(s).toContain("@@index([renderStatus, renderHeartbeatAt])");
    }
    expect(read("scripts/render-start.sh")).toContain("db-sync");
  });

  test("the routes answer the actions the studio sends", () => {
    expect(read("app/api/clipper/candidates/[id]/route.ts")).toContain("render");
    expect(read("app/api/clipper/clips/[id]/render/route.ts")).toContain("start");
    expect(read("app/api/clipper/clips/[id]/regenerate/route.ts")).toContain("moment");
    expect(has("app/api/clipper/jobs/[id]/render/route.ts")).toBe(true);
    expect(read("app/api/clipper/jobs/[id]/render/route.ts")).toContain("retry_failed");
    expect(has("app/api/clipper/clips/[id]/keep/route.ts")).toBe(true);
    expect(read("app/api/clipper/clips/[id]/download/route.ts")).toContain("attachment");
    expect(read("lib/clipper/README.md")).toContain("R1361");
  });
});

/* ------------------------------------------------------------------ cycle 3: where renders run, memory, fairness */

describe("R1361 cycle 3: render mode and memory guard (pure)", () => {
  test("rendering is off in production unless switched on, inline elsewhere", () => {
    expect(renderModeOf(undefined, "production")).toBe("off");
    expect(renderModeOf("", "production")).toBe("off");
    expect(renderModeOf("inline", "production")).toBe("inline");
    expect(renderModeOf(undefined, "development")).toBe("inline");
    expect(renderModeOf(undefined, "test")).toBe("inline");
    expect(renderModeOf("off", "development")).toBe("off");
    expect(renderModeOf("job", "production")).toBe("job");
    expect(renderModeOf("bogus", "production")).toBe("off"); // an unknown mode never turns rendering on
  });

  test("cgroup v2 and v1 give the limit and the working set (usage less inactive file cache)", () => {
    const stat2 = "anon 300000000\nfile 90000000\ninactive_file 50000000\nactive_file 40000000\n";
    expect(cgroupV2("536870912\n", "420000000\n", stat2)).toEqual({ limit: 536870912, workingSet: 370000000 });
    expect(cgroupV2("max\n", "420000000", stat2)).toEqual({ limit: null, workingSet: 370000000 });
    expect(cgroupV2(null, null, null)).toBeNull();
    const stat1 = "cache 80000000\ntotal_inactive_file 60000000\ntotal_active_file 20000000\n";
    expect(cgroupV1("536870912", "400000000", stat1)).toEqual({ limit: 536870912, workingSet: 340000000 });
    expect(cgroupV1("9223372036854771712", "400000000", stat1)!.limit).toBeNull(); // v1's "no limit"
    expect(cgroupV1(null, "garbage", null)).toBeNull();
  });

  test("a render starts only with the room it needs, is stopped 24 MB short of the limit, and waits at most 15 minutes", () => {
    const need = 300 * MB;
    const box = (ws: number) => ({ limit: 512 * MB, workingSet: ws * MB });
    expect(roomToStart(box(200), need)).toBe(true);
    expect(roomToStart(box(400), need)).toBe(false); // the measured idle of the live service: no room
    expect(roomToStart(null, need)).toBe(true); // not Linux: the guard is a no-op
    expect(roomToStart({ limit: null, workingSet: 4000 * MB }, need)).toBe(true);
    expect(overLimit(box(512 - 24 + 1))).toBe(true);
    expect(overLimit(box(512 - 25))).toBe(false);
    expect(MEM_KILL_MARGIN).toBe(24 * MB);
    expect(memoryStep(box(200), need, 0)).toBe("start");
    expect(memoryStep(box(400), need, 60_000)).toBe("wait");
    expect(memoryStep(box(400), need, MEM_WAIT_MAX_MS)).toBe("give_up");
    expect(MEM_WAIT_MAX_MS).toBe(15 * 60_000);
  });

  test("ffmpeg's own peak is read from /proc status, and the next attempt steps down a size", () => {
    expect(vmHwm("Name:\tffmpeg\nVmPeak:\t  400000 kB\nVmHWM:\t  247808 kB\nVmRSS:\t  200000 kB\n")).toBe(247808 * 1024);
    expect(vmHwm(null)).toBeNull();
    expect(stepDown(1280)).toBe(960);
    expect(stepDown(960)).toBe(854);
    expect(stepDown(854)).toBeNull();
    expect(stepDown(1920)).toBe(1280);
  });

  test("the stored stderr carries no signed URL and no server path", () => {
    const tail = "[https @ 0x55] HTTP error 403 Forbidden\nhttps://abcdefghijklmnopqrst.supabase.co/storage/v1/object/sign/media/u1/a.mp4?token=eyJhbGciOi.secret: Server returned 403\n/tmp/outlly-clip-AbC123/subs.ass: No such file\nC:\\Users\\someone\\AppData\\Local\\Temp\\outlly-clip-x\\clip.mp4: Invalid data\nframe=  25 fps=0.0 q=28.0 size=1/25";
    const out = scrubTail(tail);
    expect(out).not.toContain("supabase.co");
    expect(out).not.toContain("token=");
    expect(out).not.toContain("outlly-clip-AbC123");
    expect(out).not.toContain("someone");
    expect(out).toContain("<url>");
    expect(out).toContain("<path>: No such file");
    expect(out).toContain("403 Forbidden");
    expect(out).toContain("size=1/25"); // ordinary ffmpeg text stays
  });

  test("ffmpeg and ffprobe open only a file or HTTP(S) for their input", () => {
    const p = plan();
    const i = p.args.indexOf("-protocol_whitelist");
    expect(i).toBeGreaterThan(-1);
    expect(p.args[i + 1]).toBe("file"); // R1520: a path input gets only `file`
    expect(plan({ input: "https://x/y.mp4" }).args).toContain("http,https,tcp,tls,crypto");
    expect(i).toBeLessThan(p.args.indexOf("-i")); // an input option: it must come before -i
    expect(PROTOCOLS).toBe("file,http,https,tcp,tls,crypto");
    expect(probeArgs("https://x/y.mp4")).toContain("-protocol_whitelist");
  });

  test("the render line takes creators in turn and holds at most 24 clips per creator", () => {
    const line = new OwnerLane(24);
    for (let i = 0; i < 30; i++) line.add("heavy", `h${i}`);
    expect(line.held("heavy")).toBe(24); // the rest stay queued in the database for the sweep
    expect(line.add("heavy", "h99")).toBe(false);
    line.add("light", "l0");
    line.add("light", "l1");
    expect(line.add("light", "l0")).toBe(false); // the same clip twice is one entry
    const order = [line.take(), line.take(), line.take(), line.take(), line.take()];
    expect(order).toEqual(["h0", "l0", "h1", "l1", "h2"]);
    expect(line.has("h3")).toBe(true);
    expect(line.has("h0")).toBe(false);
  });
});

describe("R1361 cycle 3: processes", () => {
  test("the memory watch stops a running child at once and says so", async () => {
    let ticks = 0;
    const r = await runTool(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 20_000, watch: { everyMs: 100, check: () => ++ticks >= 2 } });
    expect(r.watched).toBe(true);
    expect(r.timedOut).toBe(false);
    expect(r.ms).toBeLessThan(10_000);
  }, 30_000);

  test("one ffmpeg at a time: work through the gate never overlaps", async () => {
    let inside = 0;
    let most = 0;
    const job = () => withFfmpeg(async () => {
      inside++;
      most = Math.max(most, inside);
      await new Promise((r) => setTimeout(r, 20));
      inside--;
    });
    await Promise.all([job(), job(), job(), job()]);
    expect(most).toBe(1);
    expect(read("lib/media/probe.ts").match(/withFfmpeg\(/g)?.length).toBe(2); // probe() and thumbnail()
    expect(read("lib/clipper/render.ts")).toContain("withFfmpeg(");
  });
});

describe("R1361 cycle 3: no cut sentences", () => {
  test("no sentence end inside maxSec: the moment is dropped, never cut at the last line or at start + maxSec", () => {
    // Twelve 4 s lines with no full stop; the only pause (a sentence end) comes after line 10, 44 s in.
    const run: Cue[] = Array.from({ length: 12 }, (_, i) => ({ start: i * 4 + (i > 10 ? 1 : 0), end: i * 4 + 3.8 + (i > 10 ? 1 : 0), text: `and then we kept going with part ${i}` }));
    expect(fitSentences({ start: 0, end: 18 }, run, 10, 20, 60)).toBeNull();
    const ctx = { cues: run, words: [] as Word[], settings: { target: 3, minSec: 10, maxSec: 20, platforms: ["youtube" as const], aspect: "9:16" as const, subtitle: { style: "pop" as const, pos: "bottom" as const, burn: true }, language: "" }, hints: NO_HINTS, duration: 60 };
    expect(rankCandidates([{ start: 0, end: 18 }, { start: 2, end: 30 }], ctx)).toEqual([]);
    // A hand-set range is the creator's choice and stays.
    expect(rankCandidates([{ start: 0, end: 18, source: "manual" }], ctx)).toHaveLength(1);
  });

  test("the pads shrink before a word is cut, and a sentence that began long before is skipped", () => {
    const c: Cue[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ start: i * 4, end: i * 4 + 3.6, text: `sentence number ${i}.` }));
    // From 8.0 to the end of line 6 (27.6) is exactly maxSec: the last word is kept whole.
    const f = fitSentences({ start: 8.2, end: 27 }, c, 10, 19.6, 40)!;
    expect(f.end).toBeGreaterThanOrEqual(27.6);
    expect(f.end - f.start).toBeLessThanOrEqual(19.6 + 0.001);
    expect(f.start).toBeLessThanOrEqual(8);
    // A sentence running over three lines from 0 s: a range starting 10 s into it opens on the next sentence.
    const long: Cue[] = [
      { start: 0, end: 4.8, text: "so the long story starts here and" },
      { start: 5, end: 9.8, text: "it keeps running through the middle and" },
      { start: 10, end: 13.8, text: "finally it ends right here." },
      { start: 14, end: 17.8, text: "A new sentence begins." },
      { start: 18, end: 30, text: "And it goes on to a clean end." },
    ];
    const g = fitSentences({ start: 10.5, end: 25 }, long, 10, 40, 40)!;
    expect(g.start).toBeGreaterThanOrEqual(13.85);
    expect(g.start).toBeLessThanOrEqual(14);
  });

  test("the no-AI detector follows the talk: whole sentences, lengths set by the topics, short topics give nothing", () => {
    // Four topics; the change from sleep to money and from fitness to morning has no pause, money to fitness has one.
    const topics: [string, [string, number][]][] = [
      ["sleep", [["Your brain cleans itself while you sleep.", 3], ["Deep sleep is when that cleaning happens,", 2.5], ["so cutting sleep leaves the brain foggy.", 3], ["Dreams come during lighter sleep near dawn.", 3.5], ["Keep the bedroom dark and cool for sleep.", 3], ["A steady bedtime trains the brain to expect sleep.", 3.5]]],
      ["money", [["Most money mistakes start with no budget.", 6], ["Write the budget before the salary arrives.", 5.5], ["Move money into a savings account on payday.", 6.5], ["That savings account should earn real interest.", 5], ["Invest the money you will not touch for ten years.", 6], ["Index funds let savings grow without picking stocks.", 6.5], ["Interest compounds, so investing early beats investing big.", 7], ["Check the budget and the account each month.", 5.5]]],
      ["fitness", [["A brisk walk after lunch wakes tired muscles.", 4], ["Stretching hamstrings keeps knees happy.", 3], ["Two gym sessions weekly build lasting strength.", 3.5]]],
      ["morning", [["Open the curtains for sunlight within minutes of waking.", 4], ["Sunlight sets your body clock.", 3.5], ["After the sunlight, drink water first, coffee second.", 2.5], ["Coffee works best once hydrated.", 3], ["Then, with the coffee, journal three lines.", 3], ["Sunlight, water, coffee, journal: that is the routine.", 4]]],
    ];
    const cues: Cue[] = [];
    const topicOf: string[] = [];
    let t = 0;
    for (const [name, lines] of topics) {
      if (name === "fitness") t += 1.6;
      for (const [text, d] of lines) {
        cues.push({ start: Math.round(t * 100) / 100, end: Math.round((t + d) * 100) / 100, text });
        topicOf.push(name);
        t += d + 0.4;
      }
    }
    const sents = sentencesOf(cues)!;
    expect(sents.length).toBe(cues.length - 1); // the comma line runs on into the next one
    const w = momentWindows(cues, { minSec: 15, maxSec: 45, platforms: ["instagram"] });
    expect(w.length).toBeGreaterThanOrEqual(3);
    const starts = new Set(sents.map((x) => x.start));
    const ends = new Set(sents.map((x) => x.end));
    const topic = (sec: number) => topicOf[cues.findIndex((c) => c.start <= sec + 0.001 && c.end >= sec - 0.001)];
    for (const h of w) {
      expect(starts.has(h.start)).toBe(true); // every edge is a sentence edge
      expect(ends.has(h.end)).toBe(true);
      expect(h.end - h.start).toBeGreaterThanOrEqual(15);
      expect(h.end - h.start).toBeLessThanOrEqual(45);
      expect(topic(h.start)).toBe(topic(h.end)); // never across a change of topic
    }
    expect(w.some((h) => topic(h.start) === "fitness")).toBe(false); // 11 s of fitness talk: no moment, not a padded one
    const lens = w.map((h) => h.end - h.start);
    const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
    expect(Math.max(...lens) - Math.min(...lens)).toBeGreaterThan(0.2 * mean); // not near-uniform
  });
});

describe("R1361 cycle 3: service", () => {
  test("rendering off: detection ends at review as before R1361, and a clip left waiting fails instead of hanging", async () => {
    hasFfmpeg = false;
    queued.length = 0;
    const me = await who();
    const job = await toDetect(me);
    const d = await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    expect(d.job.status).toBe("ready");
    expect(d.job.stage).toBe("review");
    expect((await jobs.jobDetail(me.user.id, job.id)).clips).toHaveLength(0);
    expect(queued).toHaveLength(0); // nothing enqueued
    const cand = d.candidates[0];
    await expect(jobs.renderCandidate(me.user.id, cand.id, me.actor)).rejects.toMatchObject({ status: 503, code: "NO_RENDERER" });
    // A job left in the render stage by an earlier deploy with rendering on: its clips fail, the job moves to review.
    const other = await toDetect(me);
    const old = new Date(Date.now() - RENDER_STALL_MS - 60_000);
    await db.clipJob.update({ where: { id: other.id }, data: { stage: "render", status: "running", heartbeatAt: old } });
    const waiting = await db.generatedClip.create({ data: { jobId: other.id, ownerId: me.user.id, start: 0, end: 20, title: "Left waiting", auto: true, status: "draft", renderStatus: "pending", renderPhase: "queued", renderHeartbeatAt: old } });
    const stuck = await db.generatedClip.create({ data: { jobId: other.id, ownerId: me.user.id, start: 40, end: 60, title: "Lost mid-render", auto: true, status: "draft", renderStatus: "rendering", renderPhase: "rendering", renderHeartbeatAt: old } });
    await sweep.sweepRenders(new Date());
    for (const id of [waiting.id, stuck.id]) {
      const c = await jobs.ownedClip(me.user.id, id);
      expect(c.renderStatus).toBe("failed");
      expect(c.renderError).toContain("does not render clips");
    }
    expect(queued).toHaveLength(0);
    const after = await jobs.jobDetail(me.user.id, other.id);
    expect(after.job.stage).toBe("review");
  }, 30_000);

  test("a render running in the creator's tab is never taken for a lost server render", async () => {
    hasFfmpeg = true;
    const me = await who();
    const job = await toDetect(me);
    await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    const clip = (await jobs.jobDetail(me.user.id, job.id)).clips[0];
    await jobs.reportRender(me.user.id, clip.id, { status: "rendering", executor: "browser" }, me.actor);
    const old = new Date(Date.now() - RENDER_STALL_MS - 60_000);
    await db.generatedClip.update({ where: { id: clip.id }, data: { renderHeartbeatAt: old, updatedAt: old } });
    await sweep.sweepRenders(new Date());
    expect((await jobs.ownedClip(me.user.id, clip.id)).renderStatus).toBe("rendering");
  }, 30_000);

  test("rejecting a moment sends its render to Trash; server renders stay out of the monthly upload ledger", async () => {
    hasFfmpeg = true;
    const me = await who();
    const job = await toDetect(me);
    await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    const clip = (await jobs.jobDetail(me.user.id, job.id)).clips[0];
    const file = await db.media.create({ data: { userId: me.user.id, originalFilename: "clip.mp4", storageKey: `r1361/rej-${clip.id}.mp4`, mimeType: "video/mp4", size: 2_000_000, status: "ready" } });
    await db.generatedClip.update({ where: { id: clip.id }, data: { renderStatus: "rendered", mediaId: file.id } });
    await jobs.rejectCandidate(me.user.id, clip.candidateId!, me.actor);
    // R1476: a rendered clip is no longer deleted for good here. It goes to Trash with its file (Settings, Storage),
    // so it can be restored; only a superseded render is binned at once (line 540).
    expect((await db.media.findUniqueOrThrow({ where: { id: file.id } })).deletedAt).not.toBeNull();
    expect((await db.generatedClip.findUniqueOrThrow({ where: { id: clip.id } })).deletedAt).not.toBeNull();
    const src = read("lib/clipper/render.ts");
    expect(src).not.toContain("recordUpload");
    expect(src).toContain("{ upload: false }");
    expect(src).not.toContain("readFile(out)), ");
  }, 30_000);

  test("wiring: one place decides where a queued clip goes, and the env switch exists", () => {
    const j = read("lib/clipper/jobs.ts");
    expect(j.match(/enqueue\("CLIP_RENDER"/g)?.length).toBe(1); // only dispatchRender enqueues
    expect(read("lib/clipper/render-sweep.ts")).not.toContain("enqueue(");
    expect(read("lib/env.ts")).toContain("CLIPPER_RENDER_MODE");
    expect(read("lib/env.ts")).toContain("CLIPPER_MEM_NEED_MB");
    expect(read("lib/clipper/tools.ts")).toContain('renderMode() === "off"');
  });
});

/* ------------------------------------------------------------------ cycle 4: plan hooks, render cap, memory wait, framing reuse */

describe("R1366 clip minutes in the clipper service", () => {
  const events = async (jobId: string, type: string) => (await db.clipEvent.findMany({ where: { jobId, type } })).map((e) => JSON.parse(e.data ?? "null"));

  test("off the plan or over the quota, detection goes to review with no auto clips and says why", async () => {
    hasFfmpeg = true;
    for (const state of ["plan", "quota"] as const) {
      clipPlan = state;
      queued.length = 0;
      const me = await who();
      const job = await toDetect(me);
      const r = await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
      expect(r.job.stage).toBe("review");
      expect(r.job.renderer).toBe("none");
      expect(r.job.serverClips.state).toBe(state);
      const d = await jobs.jobDetail(me.user.id, job.id);
      expect(d.clips.length).toBe(0);
      expect(d.serverClips.state).toBe(state);
      expect(queued.length).toBe(0);
      expect(await events(job.id, "render_skipped")).toEqual([{ reason: state }]);
      const cand = d.candidates[0];
      const err = await jobs.renderCandidate(me.user.id, cand.id, me.actor).then(() => null, (e) => e);
      expect(err?.status).toBe(402);
      expect(err?.code).toBe(state === "plan" ? "CLIP_PLAN" : "CLIP_QUOTA");
      // A kept moment still becomes a clip; it just does not render (render-off behaviour).
      const kept = await jobs.approveCandidate(me.user.id, cand.id, me.actor);
      expect(kept.clip.renderPhase).toBeNull();
    }
    clipPlan = "on";
  }, 60_000);

  test("on the plan the job books its minutes once; later renders on that job pass even when the meter is full", async () => {
    hasFfmpeg = true;
    clipPlan = "on";
    const me = await who();
    const job = await toDetect(me);
    const r = await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    expect(r.job.stage).toBe("render");
    expect(r.job.renderer).toBe("server");
    expect(r.job.serverClips.state).toBe("on");
    expect(r.job.serverClips.held).toBe(true);
    expect(r.job.renderHost).toEqual({ mode: "inline", worker: "idle" });
    expect((await db.clipJob.findUnique({ where: { id: job.id } }))!.clipMinutes).toBe(5);
    expect(await events(job.id, "minutes_booked")).toEqual([{ minutes: 5 }]);
    clipPlan = "quota";
    const clip = (await jobs.jobDetail(me.user.id, job.id)).clips[0];
    await db.generatedClip.update({ where: { id: clip.id }, data: { renderStatus: "failed", renderPhase: null } });
    const again = await jobs.requestRender(me.user.id, clip.id, me.actor);
    expect(again.renderPhase).toBe("queued");
    expect((await jobs.listJobs(me.user.id))[0].renderer).toBe("server");
    clipPlan = "on";
  }, 30_000);

  realTest("a job may start 60 renders; the 61st is a 429 RENDER_CAP", async () => {
    hasFfmpeg = true;
    clipPlan = "on";
    const { me, job } = await toDetectReal();
    const clips = (await jobs.jobDetail(me.user.id, job.id)).clips;
    expect(clips.length).toBeGreaterThan(1);
    await db.generatedClip.updateMany({ where: { jobId: job.id }, data: { renderStatus: "failed", renderPhase: null } });
    const done = jobs.RENDER_CAP - 1;
    await db.clipEvent.createMany({ data: Array.from({ length: done }, () => ({ jobId: job.id, clipId: clips[0].id, ownerId: me.user.id, type: "render_failed", data: "{}" })) });
    expect(await jobs.rendersUsed(me.user.id, job.id)).toBe(done);
    expect((await jobs.requestRender(me.user.id, clips[0].id, me.actor)).renderPhase).toBe("queued"); // the 60th
    const err = await jobs.requestRender(me.user.id, clips[1].id, me.actor).then(() => null, (e) => e);
    expect(err?.status).toBe(429);
    expect(err?.code).toBe("RENDER_CAP");
    expect(err?.message).toBe("This video has used its 60 renders. Upload it again to keep editing.");
    const retry = await jobs.retryFailedRenders(me.user.id, job.id, me.actor).then(() => null, (e) => e);
    expect(retry?.code).toBe("RENDER_CAP");
  }, 30_000);

  test("a job whose renders all failed, with nothing ever rendered, gives its minutes back once", async () => {
    hasFfmpeg = true;
    clipPlan = "on";
    const me = await who();
    const job = await toDetect(me);
    await jobs.detect(me.user.id, job.id, { ask: null, actor: me.actor });
    await db.generatedClip.updateMany({ where: { jobId: job.id }, data: { renderStatus: "failed", renderPhase: null } });
    expect(await jobs.settleJob(me.user.id, job.id)).toBe(true);
    expect((await db.clipJob.findUnique({ where: { id: job.id } }))!.clipMinutes).toBe(0);
    expect(await events(job.id, "minutes_released")).toEqual([{ minutes: 5, reason: "all_failed" }]);
    await jobs.settleJob(me.user.id, job.id);
    expect((await events(job.id, "minutes_released")).length).toBe(1);

    const me2 = await who();
    const job2 = await toDetect(me2);
    await jobs.detect(me2.user.id, job2.id, { ask: null, actor: me2.actor });
    const [first] = (await jobs.jobDetail(me2.user.id, job2.id)).clips;
    await db.generatedClip.updateMany({ where: { jobId: job2.id }, data: { renderStatus: "failed", renderPhase: null } });
    await db.generatedClip.update({ where: { id: first.id }, data: { renderedAt: new Date() } }); // rendered once, then failed after an edit
    await jobs.settleJob(me2.user.id, job2.id);
    expect((await db.clipJob.findUnique({ where: { id: job2.id } }))!.clipMinutes).toBe(5);
    expect((await events(job2.id, "minutes_released")).length).toBe(0);
  }, 30_000);

  realTest("a queued clip held back for memory reads renderWaiting: \"memory\"", async () => {
    hasFfmpeg = true;
    clipPlan = "on";
    const { MEM_WAIT_NOTE } = await import("../lib/clipper/render-core");
    const { me, job } = await toDetectReal();
    const [a, b] = (await jobs.jobDetail(me.user.id, job.id)).clips;
    await db.generatedClip.update({ where: { id: a.id }, data: { renderStatus: "pending", renderPhase: "queued", renderError: MEM_WAIT_NOTE } });
    expect((await jobs.fullClip(me.user.id, a.id)).renderWaiting).toBe("memory");
    expect((await jobs.fullClip(me.user.id, b.id)).renderWaiting).toBeNull();
    const d = await jobs.jobDetail(me.user.id, job.id);
    expect(d.clips.find((c) => c.id === a.id)!.renderWaiting).toBe("memory");
  }, 30_000);

  test("server renders stay out of the monthly upload ledger (storage bytes still count)", () => {
    const src = read("lib/clipper/render.ts");
    expect(src).toMatch(/reserveUpload\([\s\S]{0,400}\{ upload: false \},?\s*\)/);
    expect(src).not.toMatch(/featureUse\.create/);
  });
});

describe("R1361 cycle 4: a small trim keeps the framing found before", () => {
  test("reusedShots moves cached shots onto a range within 2 s at each edge, and nothing else", async () => {
    const { reusedShots } = await import("../lib/clipper/render-core");
    const one = { kind: "crop", x: 0.31, y: 0.4 } as const;
    const two = { kind: "split", a: 0.3, b: 0.7 } as const;
    const cache = { src: "m1", aspect: "9:16", start: 100, end: 130, shots: [shot(one, 0, 12), shot(two, 12, 30)], note: "Followed one face." };
    const r = reusedShots(cache, { src: "m1", aspect: "9:16", start: 100.5, end: 130 })!;
    expect(r.note).toBe("Followed one face.");
    expect(r.shots).toEqual([shot(one, 0, 11.5), shot(two, 11.5, 29.5)]);
    const wider = reusedShots(cache, { src: "m1", aspect: "9:16", start: 99, end: 131.5 })!;
    expect(wider.shots[0].from).toBe(0);
    expect(wider.shots[wider.shots.length - 1].to).toBe(32.5);
    expect(reusedShots(cache, { src: "m1", aspect: "9:16", start: 97.5, end: 130 })).toBeNull();
    expect(reusedShots(cache, { src: "m1", aspect: "1:1", start: 100, end: 130 })).toBeNull();
    expect(reusedShots(cache, { src: "m2", aspect: "9:16", start: 100, end: 130 })).toBeNull();
    expect(reusedShots(null, { src: "m1", aspect: "9:16", start: 100, end: 130 })).toBeNull();
  });

  test("the render reads the last analysis of the clip before running a new one, and stores each success", () => {
    const src = read("lib/clipper/render.ts");
    expect(src).toContain("reusedShots(await lastShots(c.id), here)");
    expect(src).toContain('clipEvent(c, "reframe_shots", cache)');
  });

  test("the in-process sweeper re-queues renders that lost their process (no outside cron needed)", () => {
    expect(read("lib/queue/sweeper.ts")).toContain('import("../clipper/render-sweep").then((m) => m.sweepRenders())');
  });
});
