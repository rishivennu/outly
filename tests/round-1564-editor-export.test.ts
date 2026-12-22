/**
 * R1564 (12-22): Editor exports and working copies. The pure plan (every clip kind, framing, colour, motion, fades,
 * transitions and sound become one ffmpeg graph from a fixed list of filters), the settings and their plan caps, the
 * monthly export minutes (held on queue, kept on done, given back on a failure or a stop, never charged twice),
 * idempotent requests, the stalled-export sweep, owner checks, the working-copy queue and the plan wiring.
 * Real ffmpeg runs are in tests/round-1564-editor-render-e2e.test.ts.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

import * as core from "../lib/editor/doc-core";
import * as ex from "../lib/editor/export-core";
import * as mc from "../lib/editor/media-core";
import * as mins from "../lib/editor/export-minutes";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const US = core.US;
const DAY = 86_400_000;

let db: typeof import("../lib/db").db;
let xp: typeof import("../lib/editor/export");
let md: typeof import("../lib/editor/media");
let pj: typeof import("../lib/editor/projects");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  xp = await import("../lib/editor/export");
  md = await import("../lib/editor/media");
  pj = await import("../lib/editor/projects");
});
afterAll(async () => {
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
async function user() {
  const t = tag();
  return db.user.create({ data: { name: `X${t}`, email: `r1564-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
}
async function media(userId: string, o: { mime?: string; duration?: number | null; width?: number | null; height?: number | null; status?: string } = {}) {
  return db.media.create({ data: { userId, originalFilename: "clip.mp4", storageKey: `r1564/${tag()}`, mimeType: o.mime ?? "video/mp4", size: 1000, duration: o.duration === undefined ? 10 : o.duration, width: o.width === undefined ? 1920 : o.width, height: o.height === undefined ? 1080 : o.height, status: o.status ?? "ready" } });
}
async function status(p: Promise<unknown>): Promise<{ status: number; code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const h = e as { status: number; code?: string; message: string };
    return { status: h.status, code: h.code, message: h.message };
  }
  throw new Error("expected a rejection");
}

const canvas = { aspect: "9:16", width: 1080, height: 1920, fps: 30, background: "#000000" };
function doc(tracks: unknown[], c: Record<string, unknown> = {}): core.ProjectDoc {
  const r = core.parseDoc({ v: 1, canvas: { ...canvas, ...c }, tracks });
  if (!r.ok) throw new Error(r.error);
  return r.doc;
}
const V = (clips: unknown[], t: Record<string, unknown> = {}) => ({ id: `v${tag()}`, kind: "video", clips, ...t });
const A = (clips: unknown[], t: Record<string, unknown> = {}) => ({ id: `a${tag()}`, kind: "audio", clips, ...t });
const T = (clips: unknown[]) => ({ id: `t${tag()}`, kind: "text", clips });
const facts: ex.Facts = {
  vid: { kind: "video", width: 1920, height: 1080, durationUs: 20 * US, hasAudio: true, format: "mov" },
  mute: { kind: "video", width: 640, height: 360, durationUs: 20 * US, hasAudio: false, format: "mov" },
  pic: { kind: "image", width: 800, height: 600, durationUs: null, hasAudio: false, hasAlpha: true },
  song: { kind: "audio", width: 0, height: 0, durationUs: 60 * US, hasAudio: true, format: "mp3" },
};
const S = (p: core.ExportP = 1080, codec: ex.Codec = "h264", quality: ex.Quality = "standard"): ex.ExportSettings => ({ p, codec, quality });
const plan = (d: core.ProjectDoc, s = S(), f = facts) => ex.planExport(d, s, f);
const allowed = (g: string) => ex.graphFilters(g).filter((n) => !(ex.FILTERS as readonly string[]).includes(n));

describe("R1564 export settings and minutes", () => {
  test("defaults, the plan cap as a 403 naming both sizes, bad values as 400", () => {
    expect(ex.parseSettings({}, 2160)).toEqual({ ok: true, settings: { p: 1080, codec: "h264", quality: "standard" } });
    expect(ex.parseSettings({}, 720)).toEqual({ ok: true, settings: { p: 720, codec: "h264", quality: "standard" } });
    const no = ex.parseSettings({ p: 2160 }, 1080);
    expect(no).toMatchObject({ ok: false, status: 403, code: "EXPORT_SIZE_PLAN" });
    expect(!no.ok && no.message).toContain("4K");
    expect(!no.ok && no.message).toContain("1080p");
    expect(ex.parseSettings({ p: 900 }, 2160)).toMatchObject({ ok: false, status: 400, code: "EXPORT_SIZE" });
    expect(ex.parseSettings({ codec: "vp9" }, 2160)).toMatchObject({ ok: false, status: 400, code: "EXPORT_CODEC" });
    expect(ex.parseSettings({ quality: "max" }, 2160)).toMatchObject({ ok: false, status: 400, code: "EXPORT_QUALITY" });
    expect(ex.parseSettings({ p: 2160, codec: "h265", quality: "high" }, 2160)).toEqual({ ok: true, settings: { p: 2160, codec: "h265", quality: "high" } });
  });

  test("minutes: the plan's number, else its default, else the fallback; an export costs its length rounded up", () => {
    expect(mins.editorMinutesFor("free", 0)).toBe(10);
    expect(mins.editorMinutesFor("studio", 0)).toBe(300);
    expect(mins.editorMinutesFor("custom-plan", 0)).toBe(mins.EDITOR_MINUTES_FALLBACK);
    expect(mins.editorMinutesFor("free", 45)).toBe(45);
    expect(mins.exportMinutes(1)).toBe(1);
    expect(mins.exportMinutes(60 * US)).toBe(1);
    expect(mins.exportMinutes(60 * US + 1)).toBe(2);
    expect(ex.exportMinutes).toBe(mins.exportMinutes);
  });

  test("the size estimate grows with size, quality and frame rate, and H.265 is smaller", () => {
    const b = (s: ex.ExportSettings, fps = 30) => ex.estimateBytes(s, fps, 60 * US);
    expect(b(S(720))).toBeLessThan(b(S(1080)));
    expect(b(S(1080))).toBeLessThan(b(S(2160)));
    expect(b(S(1080, "h264", "draft"))).toBeLessThan(b(S(1080, "h264", "high")));
    expect(b(S(1080, "h265"))).toBeLessThan(b(S(1080, "h264")));
    expect(b(S(1080), 60)).toBeGreaterThan(b(S(1080), 30));
    expect(b(S(1080))).toBeGreaterThan(40_000_000);
    expect(b(S(1080))).toBeLessThan(60_000_000);
  });

  test("export file names are safe", () => {
    expect(ex.exportFilename("My holiday!", 1080)).toBe("My-holiday-1080p.mp4");
    expect(ex.exportFilename("  ", 2160)).toBe("export-4k.mp4");
  });
});

describe("R1564 the plan: one graph from a fixed list of filters", () => {
  test("one video clip: the frame size per export size, one input with its own window, video and sound out", () => {
    const d = doc([V([{ id: "c", kind: "video", start: 0, dur: 2 * US, mediaId: "vid", in: 3 * US }])]);
    for (const [p, w, h] of [[720, 720, 1280], [1080, 1080, 1920], [1440, 1440, 2560], [2160, 2160, 3840]] as const) {
      const r = plan(d, S(p));
      expect([r.width, r.height]).toEqual([w, h]);
      expect(r.frames).toBe(60);
      expect(r.durationUs).toBe(2 * US);
    }
    const r = plan(d);
    expect(r.inputs).toEqual([{ kind: "media", mediaId: "vid", ssUs: 3 * US, tUs: expect.any(Number), video: true, audio: true, format: "mov" }]);
    expect(r.graph).toContain("[vout]");
    expect(r.graph).toContain("[aout]");
    expect(r.layers).toBe(1);
    expect(r.sounds).toBe(1);
    expect(allowed(r.graph)).toEqual([]);
  });

  test("every kind of clip, framing, colour, motion and transition stays on the filter list", () => {
    const d = doc([
      V([
        { id: "a", kind: "video", start: 0, dur: 2 * US, mediaId: "vid", fit: "cover", fadeIn: 200_000, crop: { l: 0.1, t: 0.05, r: 0.1, b: 0 }, adjust: { brightness: 0.2, contrast: 1.3, saturation: 0.5, hue: 30, warmth: -0.4, blur: 3, vignette: 0.6 } },
        { id: "b", kind: "video", start: 2 * US, dur: 2 * US, mediaId: "mute", speed: 2, transition: { kind: "dissolve", dur: 500_000 } },
        { id: "c", kind: "color", start: 4 * US, dur: US, color: "#ff0000", transition: { kind: "fadeblack", dur: 400_000 } },
        { id: "d", kind: "image", start: 5 * US, dur: US, mediaId: "pic", fit: "fill", transition: { kind: "slideleft", dur: 300_000 } },
        { id: "e", kind: "video", start: 6 * US, dur: US, mediaId: "vid", transition: { kind: "slideright", dur: 300_000 } },
        { id: "f", kind: "video", start: 7 * US, dur: US, mediaId: "vid", transition: { kind: "slideup", dur: 300_000 } },
        { id: "g", kind: "video", start: 8 * US, dur: US, mediaId: "vid", transition: { kind: "slidedown", dur: 300_000 } },
        { id: "h", kind: "video", start: 9 * US, dur: US, mediaId: "vid", transition: { kind: "zoom", dur: 300_000 }, fadeOut: 300_000 },
      ]),
      V([{ id: "i", kind: "image", start: US, dur: 3 * US, mediaId: "pic", opacity: 0.7, transform: { x: 100, y: -200, scale: 0.5, rotation: 90, flipH: true, flipV: true }, keys: [{ t: 0, x: -300, rotation: 0, opacity: 0.2 }, { t: 2 * US, x: 300, rotation: 180, scale: 1.2, opacity: 1, ease: "inout" }] }]),
      T([
        { id: "x", kind: "text", start: 0, dur: 2 * US, text: "Pop", style: { ...core.DEFAULT_TEXT, animIn: "pop", animOut: "slide" } },
        { id: "y", kind: "text", start: 3 * US, dur: 2 * US, text: "Rise", style: { ...core.DEFAULT_TEXT, font: "Bebas Neue", weight: 400, animIn: "rise", animOut: "fade", bg: "#000000", bgOpacity: 0.5 } },
      ]),
      A([{ id: "s", kind: "audio", start: 500_000, dur: 5 * US, mediaId: "song", in: US, speed: 3, volume: 1.5, fadeIn: US, fadeOut: US, enhance: true }], { volume: 0.5 }),
    ]);
    const r = plan(d);
    expect(allowed(r.graph)).toEqual([]);
    expect(r.frames).toBe(300);
    expect(r.inputs.filter((i) => i.kind === "text")).toHaveLength(2);
    expect(r.inputs.filter((i) => i.kind === "image").length).toBeGreaterThanOrEqual(2);
    for (const f of ["overlay", "fade", "rotate", "gblur", "colorchannelmixer", "lutyuv", "geq", "hflip", "vflip", "crop", "tpad", "atempo", "afade", "adelay", "amix", "loudnorm"]) expect(ex.graphFilters(r.graph)).toContain(f);
    // speed 3 on a sound: atempo goes at most 2 at a time
    expect(r.graph).toContain("atempo=2,atempo=1.5");
    expect(r.upscaled).toBe(true);
  });

  test("muted tracks are silent, hidden tracks paint nothing but still sound, a timeline with no sound gets a silent track", () => {
    const one = (t: Record<string, unknown>) => plan(doc([V([{ id: "c", kind: "video", start: 0, dur: US, mediaId: "vid" }], t)]));
    expect(one({ muted: true }).sounds).toBe(0);
    expect(one({ muted: true }).layers).toBe(1);
    expect(one({ hidden: true }).layers).toBe(0);
    expect(one({ hidden: true }).sounds).toBe(1);
    const silent = plan(doc([V([{ id: "c", kind: "color", start: 0, dur: US, color: "#123456" }])]));
    expect(silent.sounds).toBe(0);
    expect(silent.graph).toContain("anullsrc");
    expect(silent.graph).toContain("[aout]");
    const noAudioFile = plan(doc([V([{ id: "c", kind: "video", start: 0, dur: US, mediaId: "mute" }])]));
    expect(noAudioFile.sounds).toBe(0);
    expect(noAudioFile.inputs[0]).toMatchObject({ audio: false });
  });

  test("hue: the CSS hue-rotate matrix, so grey stays grey and a full turn is no change", () => {
    const m0 = ex.hueMatrix(0).map((n) => Math.round(n * 1e6) / 1e6);
    expect(m0).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    for (const deg of [30, 90, -120, 180]) {
      const m = ex.hueMatrix(deg);
      for (let r = 0; r < 3; r++) expect(Math.abs(m[r * 3]! + m[r * 3 + 1]! + m[r * 3 + 2]! - 1)).toBeLessThan(0.01);
    }
    const full = ex.hueMatrix(360);
    expect(full.map((n, i) => Math.abs(n - m0[i]!) < 1e-9)).toEqual(Array(9).fill(true));
  });

  test("problems a person can act on: empty, a missing file, a file type ffmpeg is not given", () => {
    expect(() => plan(doc([V([])]))).toThrow(ex.ExportProblem);
    try {
      plan(doc([V([{ id: "c", kind: "video", start: 0, dur: US, mediaId: "gone" }])]));
      throw new Error("no");
    } catch (e) {
      expect((e as ex.ExportProblem).code).toBe("EXPORT_FILE_MISSING");
    }
    try {
      plan(doc([V([{ id: "c", kind: "video", start: 0, dur: US, mediaId: "odd" }])]), S(), { odd: { kind: "video", width: 100, height: 100, durationUs: US, hasAudio: false } });
      throw new Error("no");
    } catch (e) {
      expect((e as ex.ExportProblem).code).toBe("EXPORT_FILE_TYPE");
    }
  });

  test("the command: graph from a file, the codec and quality numbers, H.265 tagged for Apple, a fixed length", () => {
    const d = doc([V([{ id: "c", kind: "video", start: 0, dur: US, mediaId: "vid" }])]);
    const r = plan(d);
    const a = ex.exportArgs(r, S(1080, "h264", "high"), { inputs: ["/x/a.mp4"], out: "/x/o.mp4", graphFile: "/x/g.txt" });
    const at = (k: string) => a[a.indexOf(k) + 1];
    expect(at("-filter_complex_script")).toBe("/x/g.txt");
    expect(a).not.toContain("-filter_complex");
    expect(at("-c:v")).toBe("libx264");
    expect(at("-preset")).toBe(ex.ENCODE.h264.high.preset);
    expect(at("-crf")).toBe(String(ex.ENCODE.h264.high.crf));
    expect(at("-pix_fmt")).toBe("yuv420p");
    expect(at("-movflags")).toBe("+faststart");
    expect(a[a.lastIndexOf("-t") + 1]).toBe("1");
    expect(a.at(-1)).toBe("/x/o.mp4");
    expect(at("-protocol_whitelist")).toBe("file");
    const h = ex.exportArgs(r, S(1080, "h265", "draft"), { inputs: ["https://bucket.example/a.mp4?sig=1"], out: "o.mp4" });
    expect(h[h.indexOf("-c:v") + 1]).toBe("libx265");
    expect(h[h.indexOf("-tag:v") + 1]).toBe("hvc1");
    expect(h[h.indexOf("-filter_complex") + 1]).toBe(r.graph);
    expect(h[h.indexOf("-protocol_whitelist") + 1]).toContain("https");
    expect(() => ex.exportArgs(r, S(), { inputs: [], out: "o.mp4" })).toThrow();
  });

  test("the check after ffmpeg: size, codec, frame rate, length within a frame, sound", () => {
    const good = { streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920, avg_frame_rate: "30/1", duration: "2.000000" }, { codec_type: "audio", codec_name: "aac" }], format: { duration: "2.01" } };
    const want = { width: 1080, height: 1920, fps: 30, frames: 60, codec: "h264" as const, audio: true };
    expect(ex.judgeExport(good, want)).toBeNull();
    expect(ex.judgeExport({ ...good, streams: [{ ...good.streams[0]!, width: 1078 }, good.streams[1]!] }, want)).toContain("size");
    expect(ex.judgeExport(good, { ...want, codec: "h265" })).toContain("codec");
    expect(ex.judgeExport({ ...good, streams: [{ ...good.streams[0]!, avg_frame_rate: "25/1" }, good.streams[1]!] }, want)).toContain("frame rate");
    expect(ex.judgeExport({ ...good, streams: [{ ...good.streams[0]!, duration: "2.1" }, good.streams[1]!] }, want)).toContain("length");
    expect(ex.judgeExport({ ...good, streams: [good.streams[0]!] }, want)).toBe("no audio stream");
  });

  test("the browser's upscale note matches the plan", () => {
    const d = doc([V([{ id: "c", kind: "video", start: 0, dur: US, mediaId: "mute" }])]);
    expect(ex.sourcesSmaller(d, { mute: { width: 640, height: 360 } }, 720)).toBe(true);
    const big = doc([V([{ id: "c", kind: "video", start: 0, dur: US, mediaId: "vid" }])]);
    expect(ex.sourcesSmaller(big, { vid: { width: 1920, height: 1080 } }, 1080)).toBe(false);
  });

  test("progress per stage", () => {
    expect(ex.overallProgress("queued", 1)).toBe(0);
    expect(ex.overallProgress("rendering", 0.5)).toBeCloseTo(0.485, 3);
    expect(ex.overallProgress("rendering", 2)).toBeCloseTo(0.92, 3);
    expect(ex.overallProgress("done", 0)).toBe(1);
  });
});

describe("R1564 working copies (pure)", () => {
  test("proxy size, strip layout and cells, peaks across odd chunks, rotation, keys outside the reconciled prefixes", () => {
    expect(mc.proxySize(3840, 2160)).toEqual({ width: 1280, height: 720 });
    expect(mc.proxySize(640, 360)).toEqual({ width: 640, height: 360 });
    expect(mc.proxySize(1080, 1920)).toEqual({ width: 720, height: 1280 });
    const s = mc.stripLayout(600, 1920, 1080);
    expect(s.frames).toBeLessThanOrEqual(mc.STRIP_FRAMES_MAX);
    expect(s.every).toBe(5);
    expect(s.cols).toBe(10);
    expect(s.rows).toBe(12);
    expect(s.h).toBe(90);
    expect(mc.stripCell(s, 13)).toEqual({ x: 3 * 160, y: 90, w: 160, h: 90 });
    expect(mc.stripFrameAt(s, 12)).toBe(2);
    expect(mc.stripFrameAt(s, 10_000)).toBe(s.frames - 1);
    expect(mc.stripLayout(3, 100, 100)).toMatchObject({ frames: 3, every: 1, cols: 3, rows: 1 });

    const r = mc.peakReader(2);
    const bytes = new Uint8Array([0xff, 0x7f, 0x00, 0x00, 0x00, 0x80, 0x00, 0x40, 0x01]);
    r.push(bytes.slice(0, 3));
    r.push(bytes.slice(3, 8));
    expect(r.end()).toEqual([255, 255]);

    expect(mc.rotationOf({ streams: [{ codec_type: "video", side_data_list: [{ rotation: -90 }] }] })).toBe(90);
    expect(mc.rotationOf({ streams: [{ codec_type: "video", tags: { rotate: "270" } }] })).toBe(270);
    expect(mc.rotationOf({ streams: [{ codec_type: "audio" }] })).toBe(0);
    const k = mc.proxyKeys("own", "med");
    expect(k).toEqual({ proxy: "editor/proxy/own/med.mp4", strip: "editor/strip/own/med.jpg", wave: "editor/wave/own/med.json" });
    expect(src("lib/storage/reconcile-core.ts")).not.toContain('"editor/"');
    const a = mc.proxyArgs("/in.mov", "mov", "/out.mp4", { width: 1920, height: 1080, hasAudio: false });
    expect(a).toContain("-an");
    expect(a.join(" ")).toContain("scale=1280:720");
    expect(a.join(" ")).toContain("expr:gte(t,n_forced*1)");
  });
});

/* ------------------------------------------------------------------ with the database */

async function planUser(o: { editorMinutes?: number; editorExportP?: number } = {}) {
  const u = await user();
  const t = tag();
  const p = await db.plan.create({ data: { slug: `r1564-${t}`, name: `R1564 ${t}`, priceMinor: 100, state: "hidden", editorExportP: o.editorExportP ?? 0, editorMinutes: o.editorMinutes ?? 0 } });
  await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  return u;
}
/** A project made from one video file of `sec` seconds. */
async function project(userId: string, sec = 10) {
  const m = await media(userId, { duration: sec });
  const { project: p } = await pj.createProject(userId, { id: userId }, { mediaId: m.id });
  return { p, m };
}
const key = () => `k${tag().replace(/[^A-Za-z0-9]/g, "")}`.slice(0, 40);
const uses = (userId: string) => db.featureUse.findMany({ where: { userId, feature: xp.FEATURE } });

describe("R1564 plan wiring", () => {
  test("the column is in both schemas, the admin form and the plan's rights", async () => {
    for (const f of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      expect(src(f)).toContain("editorMinutes Int");
      expect(src(f)).toContain("model EditorRender");
      expect(src(f)).toContain("model EditorProxy");
    }
    expect(src("components/admin/PricingEditor.tsx")).toContain("editorMinutes");
    const { PlanInput } = await import("../lib/admin/schemas");
    const ok = (PlanInput as unknown as { safeParse: (v: unknown) => { success: boolean; data?: Record<string, unknown> } }).safeParse;
    expect(typeof ok).toBe("function");
    const u = await planUser({ editorMinutes: 45, editorExportP: 1080 });
    const { entitlements } = await import("../lib/billing/entitlements");
    const e = await entitlements(u.id);
    expect(e.editorMinutes).toBe(45);
    expect((await xp.exportAllowance(u.id)).limit).toBe(45);
    const free = await user();
    const a = await xp.exportAllowance(free.id);
    expect(a).toMatchObject({ limit: 10, used: 0, left: 10 });
    expect(new Date(a.resetsOn).getUTCDate()).toBe(1);
  });
});

describe("R1564 asking for an export", () => {
  test("free plan: 4K is a 403, the default is its tallest size, minutes are held once per key", async () => {
    const u = await user();
    const { p } = await project(u.id, 10);
    expect(await status(xp.createExport(u.id, u, p.id, { p: 2160 }, null))).toMatchObject({ status: 403, code: "EXPORT_SIZE_PLAN" });
    expect(await status(xp.createExport(u.id, u, p.id, {}, "bad key!"))).toMatchObject({ status: 400, code: "BAD_IDEMPOTENCY_KEY" });
    const k = key();
    const one = await xp.createExport(u.id, u, p.id, {}, k);
    expect(one.created).toBe(true);
    expect(one.export).toMatchObject({ status: "queued", stage: "queued", minutes: 1, settings: { p: 720, codec: "h264", quality: "standard" }, width: 1280, height: 720, durationMs: 10_000, canCancel: true, canRetry: false, mediaId: null, downloadUrl: null });
    expect(one.allowance).toMatchObject({ limit: 10, used: 1, left: 9 });
    const again = await xp.createExport(u.id, u, p.id, { p: 720, quality: "high" }, k);
    expect(again.created).toBe(false);
    expect(again.export.id).toBe(one.export.id);
    const rows = await uses(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ref).toBe(`${one.export.id}:1`);
    const row = await db.editorRender.findUniqueOrThrow({ where: { id: one.export.id } });
    expect(row).toMatchObject({ ownerId: u.id, projectId: p.id, createdById: u.id, idemKey: k, minutesReserved: 1, revision: p.revision });
    expect(JSON.parse(row.doc)).toEqual(JSON.parse((await db.editorProject.findUniqueOrThrow({ where: { id: p.id } })).doc));
  });

  test("not enough minutes is a 402 that names what is left; nothing is held", async () => {
    const u = await user();
    const { p } = await project(u.id, 11 * 60);
    const e = await status(xp.createExport(u.id, u, p.id, {}, null));
    expect(e).toMatchObject({ status: 402, code: "EDITOR_MINUTES" });
    expect(e.message).toContain("11 minutes");
    expect(e.message).toContain("10 left");
    expect(await uses(u.id)).toHaveLength(0);
    expect(await db.editorRender.count({ where: { ownerId: u.id } })).toBe(0);
    const small = await project(u.id, 9 * 60 + 30);
    await xp.createExport(u.id, u, small.p.id, {}, null);
    const all = await status(xp.createExport(u.id, u, small.p.id, {}, null));
    expect(all).toMatchObject({ status: 402, code: "EDITOR_MINUTES" });
    expect(all.message).toContain("used this month's 10");
  });

  test("an empty timeline, a file gone from the library and a doc that no longer reads are 400s", async () => {
    const u = await user();
    const { project: empty } = await pj.createProject(u.id, u, {});
    expect(await status(xp.createExport(u.id, u, empty.id, {}, null))).toMatchObject({ status: 400, code: "EXPORT_EMPTY" });
    const { p, m } = await project(u.id, 5);
    await db.media.update({ where: { id: m.id }, data: { deletedAt: new Date() } });
    expect(await status(xp.createExport(u.id, u, p.id, {}, null))).toMatchObject({ status: 400, code: "EXPORT_FILE_MISSING" });
    const bad = await project(u.id, 5);
    await db.editorProject.update({ where: { id: bad.p.id }, data: { doc: "{nope" } });
    expect(await status(xp.createExport(u.id, u, bad.p.id, {}, null))).toMatchObject({ status: 400, code: "BAD_DOC" });
  });

  test("three waiting at once is the most; a fourth is a 409", async () => {
    const u = await planUser({ editorMinutes: 100 });
    const { p } = await project(u.id, 5);
    for (let i = 0; i < 3; i++) await xp.createExport(u.id, u, p.id, {}, null);
    expect(await status(xp.createExport(u.id, u, p.id, {}, null))).toMatchObject({ status: 409, code: "EXPORTS_BUSY" });
    const list = await xp.listExports(u.id, p.id);
    expect(list.exports).toHaveLength(3);
    expect(list.allowance).toMatchObject({ limit: 100, used: 3 });
    expect(list.maxP).toBe(1080);
  });

  test("the same key sent twice at once makes one export and holds its minutes once", async () => {
    const u = await planUser({ editorMinutes: 100 });
    const { p } = await project(u.id, 5);
    const k = key();
    const [a, b] = await Promise.all([xp.createExport(u.id, u, p.id, {}, k), xp.createExport(u.id, u, p.id, {}, k)]);
    expect(a.export.id).toBe(b.export.id);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    expect(await uses(u.id)).toHaveLength(1);
  });
});

describe("R1564 stop, try again, the sweep", () => {
  test("stopping a waiting export gives its minutes back; trying again holds them once more", async () => {
    const u = await user();
    const { p } = await project(u.id, 90);
    const { export: x } = await xp.createExport(u.id, u, p.id, {}, null);
    expect(x.minutes).toBe(2);
    expect((await xp.exportAllowance(u.id)).used).toBe(2);
    const c = await xp.cancelExport(u.id, x.id);
    // the minutes are back, and the stopped export still says how long it was
    expect(c).toMatchObject({ status: "canceled", canCancel: false, canRetry: true, minutes: 2 });
    expect(await db.editorRender.findUniqueOrThrow({ where: { id: x.id } })).toMatchObject({ minutesReserved: 0, minutesUsed: 0, minutesPeriod: null });
    expect((await xp.exportAllowance(u.id)).used).toBe(0);
    expect(await uses(u.id)).toHaveLength(0);
    expect((await xp.cancelExport(u.id, x.id)).status).toBe("canceled");
    const r = await xp.retryExport(u.id, x.id);
    expect(r).toMatchObject({ status: "queued", progress: 0, error: null, minutes: 2 });
    expect(await uses(u.id)).toHaveLength(1);
    expect(await status(xp.retryExport(u.id, x.id))).toMatchObject({ status: 409, code: "NOT_FAILED" });
    // a failed one tried again keeps one hold, not two
    await db.editorRender.update({ where: { id: x.id }, data: { status: "failed", error: "boom" } });
    await xp.retryExport(u.id, x.id);
    expect(await uses(u.id)).toHaveLength(1);
    expect((await xp.exportAllowance(u.id)).used).toBe(2);
  });

  test("a running export only asks to stop; finished ones can't be stopped or downloaded until done", async () => {
    const u = await user();
    const { p } = await project(u.id, 5);
    const { export: x } = await xp.createExport(u.id, u, p.id, {}, null);
    await db.editorRender.update({ where: { id: x.id }, data: { status: "running", stage: "rendering", progress: 0.5, heartbeatAt: new Date() } });
    const v = await xp.getExport(u.id, x.id);
    expect(v.progress).toBeGreaterThan(0);
    expect(v.progress).toBeLessThan(1);
    const c = await xp.cancelExport(u.id, x.id);
    expect(c).toMatchObject({ status: "running", canCancel: false });
    expect((await db.editorRender.findUniqueOrThrow({ where: { id: x.id } })).cancelRequested).toBe(true);
    expect(await status(xp.exportFile(u.id, x.id))).toMatchObject({ status: 409, code: "NOT_DONE" });
    await db.editorRender.update({ where: { id: x.id }, data: { status: "done" } });
    expect(await status(xp.cancelExport(u.id, x.id))).toMatchObject({ status: 409, code: "NOT_RUNNING" });
  });

  test("the sweep: a quiet export goes back in line, a third quiet one fails and gives its minutes back, a stop is honoured", async () => {
    const u = await planUser({ editorMinutes: 100 });
    const { p } = await project(u.id, 5);
    const old = new Date(Date.now() - 10 * 60_000);
    const mk = async (attempts: number, cancel = false) => {
      const { export: x } = await xp.createExport(u.id, u, p.id, {}, null);
      await db.editorRender.update({ where: { id: x.id }, data: { status: "running", stage: "rendering", heartbeatAt: old, attempts, cancelRequested: cancel } });
      return x.id;
    };
    const a = await mk(1);
    const b = await mk(3);
    const c = await mk(1, true);
    const fresh = await db.editorRender.create({ data: { projectId: p.id, ownerId: u.id, name: "x", revision: 1, doc: "{}", settings: "{}", width: 720, height: 1280, fps: 30, durationMs: 1000, status: "running", heartbeatAt: new Date() } });
    const r = await xp.sweepExports();
    expect(r.requeued).toBeGreaterThanOrEqual(1);
    expect(r.failed).toBeGreaterThanOrEqual(2);
    const get = (id: string) => db.editorRender.findUniqueOrThrow({ where: { id } });
    expect(await get(a)).toMatchObject({ status: "queued", heartbeatAt: null });
    expect(await get(b)).toMatchObject({ status: "failed", minutesReserved: 0 });
    expect((await get(b)).error).toContain("three times");
    expect(await xp.getExport(u.id, b)).toMatchObject({ status: "failed", minutes: 1, canRetry: true });
    expect(await get(c)).toMatchObject({ status: "canceled", minutesReserved: 0 });
    expect((await get(fresh.id)).status).toBe("running");
    const refs = (await uses(u.id)).map((x) => x.ref.split(":")[0]);
    expect(refs).toContain(a);
    expect(refs).not.toContain(b);
    expect(refs).not.toContain(c);
    const told = await db.notice.findMany({ where: { userId: u.id } });
    expect(told.map((n) => n.key)).toEqual([`editor-export:${b}:failed`]);
    expect(told[0]).toMatchObject({ kind: "editor_export", tone: "warn", href: `/editor/${p.id}` });
  });

  test("an export starts only while a whole one fits before the worker's hard stop; one that doesn't stays waiting", async () => {
    // Exports earlier tests left waiting are out of this queue (the test database is this file's own).
    await db.editorRender.updateMany({ where: { status: "queued" }, data: { status: "canceled" } });
    const u = await planUser({ editorMinutes: 100 });
    const { p } = await project(u.id, 5);
    const { export: x } = await xp.createExport(u.id, u, p.id, {}, null);
    const ran: string[] = [];
    const run = async (id: string) => {
      ran.push(id);
      await db.editorRender.update({ where: { id }, data: { status: "done" } });
      return "done";
    };
    const t0 = 1_800_000_000_000;
    let clock = t0;
    const now = () => clock;
    const MIN = 60_000;
    // 10 minutes to the deadline is 15 to the hard stop: less than one export may take, so it is not started
    expect(await xp.drainExports(t0 + 10 * MIN, { now, run })).toEqual({ done: 0, failed: 0, held: true });
    expect(ran).toEqual([]);
    expect(await db.editorRender.findUniqueOrThrow({ where: { id: x.id } })).toMatchObject({ status: "queued", attempts: 0, startedAt: null, minutesReserved: 1 });
    expect(await uses(u.id)).toHaveLength(1);
    // the deadline already passed: the same
    expect(await xp.drainExports(t0 - MIN, { now, run })).toEqual({ done: 0, failed: 0, held: true });
    // one millisecond short of a whole export: still not started
    const edge = t0 + ex.EXPORT_TIMEOUT_MS - 5 * MIN;
    clock = t0 + 1;
    expect(await xp.drainExports(edge, { now, run })).toEqual({ done: 0, failed: 0, held: true });
    expect(ran).toEqual([]);
    // exactly enough room: it runs
    clock = t0;
    expect(await xp.drainExports(edge, { now, run })).toEqual({ done: 1, failed: 0, held: false });
    expect(ran).toEqual([x.id]);
    // nothing waiting is never held, however late it is (an empty queue must still read as idle)
    expect(await xp.drainExports(t0 - MIN, { now, run })).toEqual({ done: 0, failed: 0, held: false });
    expect(await xp.drainExports()).toEqual({ done: 0, failed: 0, held: false });
    // a second export meets a clock that moved on while the first one rendered
    const { export: y } = await xp.createExport(u.id, u, p.id, {}, null);
    const { export: z } = await xp.createExport(u.id, u, p.id, {}, null);
    const slow = async (id: string) => {
      clock += 12 * MIN;
      return run(id);
    };
    clock = t0;
    expect(await xp.drainExports(t0 + 40 * MIN, { now, run: slow })).toEqual({ done: 1, failed: 0, held: true });
    expect(ran).toEqual([x.id, y.id]);
    expect((await db.editorRender.findUniqueOrThrow({ where: { id: z.id } })).status).toBe("queued");
    await xp.cancelExport(u.id, z.id);
  });

  test("a half-made request (status reserving) is hidden and cleared after a minute", async () => {
    const u = await user();
    const { p } = await project(u.id, 5);
    const r = await db.editorRender.create({ data: { projectId: p.id, ownerId: u.id, name: "x", revision: 1, doc: "{}", settings: "{}", width: 720, height: 1280, fps: 30, durationMs: 1000, status: "reserving", createdAt: new Date(Date.now() - 5 * 60_000) } });
    expect(await status(xp.getExport(u.id, r.id))).toMatchObject({ status: 404 });
    expect((await xp.listExports(u.id, p.id)).exports).toHaveLength(0);
    await xp.sweepExports();
    expect(await db.editorRender.findUnique({ where: { id: r.id } })).toBeNull();
  });
});

describe("R1564 owner checks", () => {
  test("another person's export, project and file answer 404, never 403", async () => {
    const u = await user();
    const other = await user();
    const { p, m } = await project(u.id, 5);
    const { export: x } = await xp.createExport(u.id, u, p.id, {}, null);
    const calls = [() => xp.getExport(other.id, x.id), () => xp.cancelExport(other.id, x.id), () => xp.retryExport(other.id, x.id), () => xp.exportFile(other.id, x.id), () => xp.listExports(other.id, p.id), () => xp.createExport(other.id, other, p.id, {}, null), () => md.editorMedia(other.id, m.id), () => md.retryProxy(other.id, m.id)];
    for (const call of calls) expect((await status(call())).status).toBe(404);
    expect((await xp.getExport(u.id, x.id)).id).toBe(x.id);
    // the same idempotency key from someone else is their own request, not this one
    const k = key();
    await xp.createExport(u.id, u, p.id, {}, k);
    expect((await status(xp.createExport(other.id, other, p.id, {}, k))).status).toBe(404);
  });
});

describe("R1564 working copies (database)", () => {
  test("one row per file, only the owner's ready files; saving a project queues new files", async () => {
    const u = await user();
    const other = await user();
    const a = await media(u.id);
    const up = await media(u.id, { status: "uploading" });
    const theirs = await media(other.id);
    expect(await md.queueProxies(u.id, [a.id, a.id, up.id, theirs.id])).toBe(1);
    expect(await md.queueProxies(u.id, [a.id])).toBe(0);
    expect(await db.editorProxy.count({ where: { mediaId: { in: [a.id, up.id, theirs.id] } } })).toBe(1);
    expect(await db.editorProxy.findUniqueOrThrow({ where: { mediaId: a.id } })).toMatchObject({ ownerId: u.id, status: "queued", attempts: 0 });
    // a project made from a file queues that file's copies
    const { p, m } = await project(u.id, 5);
    expect((await db.editorProxy.findUnique({ where: { mediaId: m.id } }))?.status).toBe("queued");
    // so does a copy of that project, when the file's copies are not there
    await db.editorProxy.deleteMany({ where: { mediaId: m.id } });
    const copy = await pj.duplicateProject(u.id, p.id, { id: u.id });
    expect(copy.id).not.toBe(p.id);
    expect((await db.editorProxy.findUnique({ where: { mediaId: m.id } }))?.status).toBe("queued");
  });

  test("the Editor's view of a file: queued with no copy links yet, ready with signed links and the strip layout, failed with a reason and a retry", async () => {
    const u = await user();
    const m = await media(u.id, { duration: 12, width: 1280, height: 720 });
    const v = await md.editorMedia(u.id, m.id);
    expect(v).toMatchObject({ id: m.id, kind: "video", status: "queued", proxyUrl: null, stripUrl: null, strip: null, waveformUrl: null, width: 1280, height: 720, duration: 12, error: null });
    const info = { kind: "video", width: 720, height: 1280, duration: 12.5, fps: 25, rotation: 90, hasAudio: false, hasAlpha: false, strip: { cols: 10, rows: 3, frames: 25, every: 0.5, w: 160, h: 90 } };
    await db.editorProxy.update({ where: { mediaId: m.id }, data: { status: "ready", proxyKey: `editor/${u.id}/${m.id}/proxy.mp4`, stripKey: `editor/${u.id}/${m.id}/strip.jpg`, waveKey: `editor/${u.id}/${m.id}/wave.json`, info: JSON.stringify(info) } });
    const r = await md.editorMedia(u.id, m.id);
    expect(r).toMatchObject({ status: "ready", width: 720, height: 1280, duration: 12.5, fps: 25, rotation: 90, hasAudio: false });
    expect(typeof r.proxyUrl).toBe("string");
    expect(typeof r.waveformUrl).toBe("string");
    expect(r.strip).toEqual(info.strip as never);
    await db.editorProxy.update({ where: { mediaId: m.id }, data: { status: "failed", error: "We couldn't read this file." } });
    expect(await md.editorMedia(u.id, m.id)).toMatchObject({ status: "failed", error: "We couldn't read this file.", proxyUrl: null });
    const again = await md.retryProxy(u.id, m.id);
    expect(again.status).toBe("queued");
    expect(await db.editorProxy.findUniqueOrThrow({ where: { mediaId: m.id } })).toMatchObject({ status: "queued", attempts: 0, error: null });
  });

  test("a file that can't be read fails its copy for good after its tries, with words a person can act on", async () => {
    const u = await user();
    const m = await media(u.id);
    await md.queueProxies(u.id, [m.id]);
    const row = await db.editorProxy.findUniqueOrThrow({ where: { mediaId: m.id } });
    for (let i = 0; i < 4; i++) await md.runProxy(row.id);
    const after = await db.editorProxy.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.status).toBe("failed");
    expect(after.error ?? "").not.toMatch(/ENOENT|ffmpeg|stack|at /);
    expect((after.error ?? "").length).toBeGreaterThan(10);
  });

  test("the sweep: a quiet copy goes back in line, copies of files that left the library are deleted", async () => {
    const u = await user();
    const a = await media(u.id);
    const b = await media(u.id);
    await md.queueProxies(u.id, [a.id, b.id]);
    await db.editorProxy.update({ where: { mediaId: a.id }, data: { status: "running", heartbeatAt: new Date(Date.now() - 30 * 60_000), attempts: 1 } });
    await db.media.update({ where: { id: b.id }, data: { deletedAt: new Date(Date.now() - 2 * DAY) } });
    await db.editorProxy.update({ where: { mediaId: b.id }, data: { status: "ready", updatedAt: new Date(Date.now() - 2 * DAY) } });
    const r = await md.sweepProxies(new Date());
    expect(r.requeued).toBeGreaterThanOrEqual(1);
    expect((await db.editorProxy.findUniqueOrThrow({ where: { mediaId: a.id } })).status).toBe("queued");
    expect(await db.editorProxy.findUnique({ where: { mediaId: b.id } })).toBeNull();
  });
});

describe("R1564 the wiring", () => {
  test("routes check the editor flag and the owner, the worker drains the editor, the sweeps run", () => {
    for (const f of ["app/api/editor/projects/[id]/exports/route.ts", "app/api/editor/exports/[id]/route.ts", "app/api/editor/exports/[id]/cancel/route.ts", "app/api/editor/exports/[id]/retry/route.ts", "app/api/editor/exports/[id]/download/route.ts", "app/api/editor/media/[id]/route.ts", "app/api/editor/media/[id]/retry/route.ts"]) {
      expect(existsSync(new URL(`../${f}`, import.meta.url))).toBe(true);
      expect(src(f)).toContain("assertEditor");
    }
    expect(src("app/api/editor/projects/[id]/exports/route.ts")).toContain("idempotency-key");
    expect(src("app/api/internal/clipper/worker/route.ts")).toContain("drainEditor");
    // an export held for a fresh worker is not idle, and the script leaves on it instead of asking again
    expect(src("app/api/internal/clipper/worker/route.ts")).toContain("editor === 0 && !ed.held");
    expect(src("scripts/clip-worker.sh")).toContain(`*'"held":true'*) log "an export needs a fresh worker, stopping"; break ;;`);
    // every write of a timeline goes through the size check
    expect(src("lib/editor/projects.ts")).not.toContain("doc: JSON.stringify(doc)");
    expect(src("lib/queue/sweeper.ts")).toContain("sweepExports");
    expect(src("app/api/cron/sweep/route.ts")).toContain("sweepExports");
    expect(src("lib/retention/notices.ts")).toContain("editor_export");
  });
});

describe("R1564 phase 3 helpers (pure)", () => {
  test("silence: ffmpeg's lines to timeline ranges, padded, inside the clip, speed and in-point applied", async () => {
    const as = await import("../lib/editor/media-assist-core");
    const w = { start: 2 * US, end: 12 * US };
    const log = "frame:1\nlavfi.silence_start=1.5\nlavfi.silence_end=3.25\nlavfi.silence_duration=1.75\nlavfi.silence_start=8.2\n";
    expect(as.parseSilence(log, w)).toEqual([{ start: 3.5 * US, end: 5.25 * US }, { start: 10.2 * US, end: 12 * US }]);
    expect(as.parseSilence("[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 1 | silence_duration: 1", { start: 0, end: 5 * US })).toEqual([{ start: 0, end: US }]);
    // clip at 10 s on the timeline, playing the file from 2 s at double speed for 5 s
    const c = { start: 10 * US, dur: 5 * US, in: 2 * US, speed: 2 };
    const t = as.silenceOnTimeline(c, as.parseSilence(log, w), 300_000);
    expect(t[0]).toEqual({ start: 10 * US + 750_000 + as.SILENCE_PAD_US, end: 10 * US + 1_625_000 - as.SILENCE_PAD_US });
    // the open end reaches the clip's end with no pad there
    expect(t[1]).toEqual({ start: 14.1 * US + as.SILENCE_PAD_US, end: 15 * US });
    expect(as.silenceOnTimeline(c, [{ start: 3 * US, end: 3.2 * US }], 300_000)).toEqual([]);
    const a = as.silenceArgs("/x/a.mp4", "mov", w, -35, 700);
    expect(a.join(" ")).toContain("silencedetect=n=-35dB:d=0.700,ametadata=mode=print:file=-");
    expect(a[a.indexOf("-ss") + 1]).toBe("2.000");
    expect(a[a.indexOf("-t") + 1]).toBe("10.000");
    expect(a[a.indexOf("-protocol_whitelist") + 1]).toBe("file");
    expect(as.sourceWindow({ in: US, dur: 4 * US, speed: 1.5 }, 5 * US)).toEqual({ start: US, end: 5 * US });
  });

  test("reframe: one piece per shot, a crop with the canvas's shape, a faceless shot kept whole", async () => {
    const as = await import("../lib/editor/media-assist-core");
    const crop = as.cropFor(1920, 1080, 1080, 1920, 0.5, 0.5)!;
    const keep = 1 - crop.l - crop.r;
    expect(keep).toBeCloseTo((1080 * 9) / 16 / 1920, 3);
    expect(crop.l).toBeCloseTo(crop.r, 4);
    expect(crop).toMatchObject({ t: 0, b: 0 });
    expect(as.cropFor(1920, 1080, 1920, 1080, 0.5, 0.5)).toBeNull();
    expect(as.cropFor(1920, 1080, 1080, 1920, 0, 0.5)!.l).toBe(0);
    const tall = as.cropFor(1080, 1920, 1080, 1080, 0.5, 0)!;
    expect(tall).toMatchObject({ l: 0, r: 0, t: 0 });
    expect(core.Crop.safeParse(crop).success).toBe(true);
    const c = { start: 4 * US, dur: 6 * US, in: 10 * US, speed: 1 };
    const shots = [
      { from: 0, to: 2, layout: { kind: "crop" as const, x: 0.2, y: 0.5 } },
      { from: 2, to: 4, layout: { kind: "crop" as const, x: 0.2, y: 0.5 } },
      { from: 4, to: 5, layout: { kind: "blur" as const } },
      { from: 5, to: 6, layout: { kind: "split" as const, a: 0.2, b: 0.8 } },
    ];
    const p = as.reframePieces(c, shots, { width: 1920, height: 1080 }, { width: 1080, height: 1920 });
    expect(p.map((x) => [x.start, x.dur, x.in, x.fit, x.kind])).toEqual([
      [4 * US, 4 * US, 10 * US, "cover", "crop"],
      [8 * US, US, 14 * US, "contain", "blur"],
      [9 * US, US, 15 * US, "cover", "split"],
    ]);
    expect(p[1]!.crop).toBeNull();
    expect(p[2]!.crop!.l).toBeCloseTo(p[2]!.crop!.r, 3);
    expect(p.reduce((n, x) => n + x.dur, 0)).toBe(c.dur);
    expect(as.reframePieces(c, [], { width: 1920, height: 1080 }, { width: 1080, height: 1920 })).toHaveLength(1);
  });
});
