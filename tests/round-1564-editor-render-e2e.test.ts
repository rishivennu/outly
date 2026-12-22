/**
 * R1564 (12-22): real ffmpeg runs of the Editor's export and working copies, through the database and local storage.
 * Sources are made here from ffmpeg's test patterns (with and without sound, one tagged as turned 90 degrees, a flat
 * red frame for the hue check) and a PNG. Each export is checked with ffprobe: size, codec, frame count, sound.
 * Skipped unless TEST_FFMPEG_DIR points at a folder with ffmpeg and ffprobe.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const DIR = process.env.TEST_FFMPEG_DIR ?? "";
const exe = (n: string) => (existsSync(join(DIR, `${n}.exe`)) ? join(DIR, `${n}.exe`) : join(DIR, n));
const HAVE = !!DIR && existsSync(exe("ffmpeg")) && existsSync(exe("ffprobe"));
if (HAVE) Object.assign(process.env, { FFMPEG_PATH: exe("ffmpeg"), FFPROBE_PATH: exe("ffprobe") });

const US = 1_000_000;
const DAY = 86_400_000;
const LONG = 150_000;

let db: typeof import("../lib/db").db;
let xp: typeof import("../lib/editor/export");
let md: typeof import("../lib/editor/media");
let rd: typeof import("../lib/editor/render");
let pj: typeof import("../lib/editor/projects");
let storage: typeof import("../lib/storage").storage;
let work = "";
let owner: { id: string };
const ids: Record<string, string> = {};

const ff = (...a: string[]) => execFileSync(exe("ffmpeg"), ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...a], { stdio: ["ignore", "pipe", "pipe"] });
type Stream = { codec_type: string; codec_name: string; codec_tag_string?: string; width?: number; height?: number; avg_frame_rate?: string; nb_read_frames?: string; pix_fmt?: string };
function probe(file: string): { streams: Stream[]; format: { duration?: string } } {
  return JSON.parse(execFileSync(exe("ffprobe"), ["-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", file], { encoding: "utf8" }));
}
/** The mean colour of one frame at `sec`, as 0-255 RGB. */
function colourAt(file: string, sec: number): [number, number, number] {
  const b = execFileSync(exe("ffmpeg"), ["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", String(sec), "-i", file, "-frames:v", "1", "-vf", "scale=1:1:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return [b[0]!, b[1]!, b[2]!];
}
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  if (!HAVE) return;
  ({ db } = await import("../lib/db"));
  xp = await import("../lib/editor/export");
  md = await import("../lib/editor/media");
  rd = await import("../lib/editor/render");
  pj = await import("../lib/editor/projects");
  ({ storage } = await import("../lib/storage"));
  work = mkdtempSync(join(tmpdir(), "r1564-e2e-"));
  const f = (n: string) => join(work, n);
  ff("-f", "lavfi", "-i", "testsrc2=s=1280x720:r=25:d=3", "-f", "lavfi", "-i", "sine=f=440:d=3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f("a.mp4"));
  ff("-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", f("mute.mp4"));
  ff("-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=3", "-f", "lavfi", "-i", "sine=f=880:d=3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f("r0.mp4"));
  ff("-display_rotation:v:0", "90", "-i", f("r0.mp4"), "-c", "copy", f("turned.mp4"));
  ff("-f", "lavfi", "-i", "color=c=red:s=320x240:d=2:r=30", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", f("red.mp4"));
  ff("-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=8", "-f", "lavfi", "-i", "sine=f=330:d=8", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f("long.mp4"));
  ff("-f", "lavfi", "-i", "sine=f=220:d=4", f("song.wav"));
  const sharp = (await import("sharp")).default;
  await sharp({ create: { width: 800, height: 600, channels: 4, background: { r: 0, g: 160, b: 255, alpha: 1 } } }).png().toFile(f("pic.png"));

  const t = tag();
  const u = await db.user.create({ data: { name: `E${t}`, email: `r1564-e2e-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  owner = u;
  const p = await db.plan.create({ data: { slug: `r1564-e2e-${t}`, name: `R1564 e2e ${t}`, priceMinor: 100, state: "hidden", editorExportP: 2160, editorMinutes: 1000 } });
  await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  const files: [string, string, string, number | null, number, number][] = [
    ["a", "a.mp4", "video/mp4", 3, 1280, 720],
    ["mute", "mute.mp4", "video/mp4", 3, 640, 360],
    ["turned", "turned.mp4", "video/mp4", 3, 360, 640],
    ["red", "red.mp4", "video/mp4", 2, 320, 240],
    ["long", "long.mp4", "video/mp4", 8, 1280, 720],
    ["song", "song.wav", "audio/wav", 4, 0, 0],
    ["pic", "pic.png", "image/png", null, 800, 600],
  ];
  for (const [name, file, mime, duration, width, height] of files) {
    const key = `r1564-e2e/${t}/${file}`;
    await storage.put(key, readFileSync(f(file)), mime);
    const m = await db.media.create({ data: { userId: u.id, originalFilename: file, storageKey: key, mimeType: mime, size: readFileSync(f(file)).length, duration, width: width || null, height: height || null, status: "ready" } });
    ids[name] = m.id;
  }
}, LONG);

afterAll(async () => {
  if (!HAVE) return;
  if (work) rmSync(work, { recursive: true, force: true });
  await db.$disconnect();
});

const canvas = { aspect: "9:16", width: 1080, height: 1920, fps: 30, background: "#101020" };
/** A project holding this timeline (media ids by name), exported with these settings, rendered here. */
async function projectOf(tracks: unknown[], c: Record<string, unknown> = {}) {
  const { project } = await pj.createProject(owner.id, owner, { name: `E2E ${tag()}` });
  const json = JSON.stringify({ v: 1, canvas: { ...canvas, ...c }, tracks }).replace(/"@(\w+)"/g, (_, n: string) => JSON.stringify(ids[n]));
  await db.editorProject.update({ where: { id: project.id }, data: { doc: json } });
  return project;
}
async function exportOf(tracks: unknown[], settings: Record<string, unknown>, c: Record<string, unknown> = {}) {
  const project = await projectOf(tracks, c);
  const { export: x } = await xp.createExport(owner.id, owner, project.id, settings, null);
  return { x, project };
}
async function rendered(id: string) {
  const r = await db.editorRender.findUniqueOrThrow({ where: { id } });
  expect(r.error).toBeNull();
  expect(r.status).toBe("done");
  const m = await db.media.findUniqueOrThrow({ where: { id: r.outputMediaId! } });
  return { r, m, file: await md.sourceFor(m.storageKey, 60) };
}
const video = (p: ReturnType<typeof probe>) => p.streams.find((s) => s.codec_type === "video")!;
const audio = (p: ReturnType<typeof probe>) => p.streams.find((s) => s.codec_type === "audio");

describe.skipIf(!HAVE)("R1564 working copies with real ffmpeg", () => {
  test("a video gets a small H.264 copy, a frame strip and a waveform; the turned one reads upright; a photo needs no copy", async () => {
    await md.queueProxies(owner.id, [ids.a!, ids.turned!, ids.mute!, ids.pic!, ids.song!]);
    const n = await md.drainProxies(Date.now() + 120_000);
    expect(n).toBeGreaterThanOrEqual(5);
    const row = (name: string) => db.editorProxy.findUniqueOrThrow({ where: { mediaId: ids[name]! } });
    const a = await row("a");
    expect(a.error).toBeNull();
    expect(a.status).toBe("ready");
    const info = JSON.parse(a.info);
    expect(info).toMatchObject({ kind: "video", width: 1280, height: 720, hasAudio: true });
    expect(info.duration).toBeCloseTo(3, 0);
    expect(info.strip?.frames).toBeGreaterThan(0);
    expect(info.strip?.cols * info.strip?.rows).toBeGreaterThanOrEqual(info.strip?.frames);
    const pv = probe(await md.sourceFor(a.proxyKey!, 60));
    expect(video(pv).codec_name).toBe("h264");
    expect(Math.max(video(pv).width!, video(pv).height!)).toBeLessThanOrEqual(1280);
    expect(audio(pv)).toBeDefined();
    const wave = JSON.parse(readFileSync(await md.sourceFor(a.waveKey!, 60), "utf8"));
    expect(wave.peaks.length).toBeGreaterThan(10);
    expect(Math.max(...wave.peaks)).toBeGreaterThan(0);
    expect(existsSync(await md.sourceFor(a.stripKey!, 60))).toBe(true);

    const t = await row("turned");
    expect(t.status).toBe("ready");
    const ti = JSON.parse(t.info);
    expect(ti.width).toBeLessThan(ti.height);
    const tp = video(probe(await md.sourceFor(t.proxyKey!, 60)));
    expect(tp.width!).toBeLessThan(tp.height!);

    const m = await row("mute");
    expect(m).toMatchObject({ status: "ready", waveKey: null });
    expect(JSON.parse(m.info).hasAudio).toBe(false);
    const pic = await row("pic");
    expect(pic).toMatchObject({ status: "ready", proxyKey: null });
    expect(JSON.parse(pic.info)).toMatchObject({ kind: "image", width: 800, height: 600, hasAlpha: true });
    const song = await row("song");
    expect(song).toMatchObject({ status: "ready", proxyKey: null });
    expect(song.waveKey).not.toBeNull();
    const view = await md.editorMedia(owner.id, ids.a!);
    expect(view).toMatchObject({ status: "ready", width: 1280, height: 720, fps: 25, hasAudio: true });
    expect(view.proxyUrl).toBeTruthy();
  }, LONG);
});

describe.skipIf(!HAVE)("R1564 exports with real ffmpeg", () => {
  test("720p H.264: every kind of clip, a transition, text and a sound bed; saved to the library with a thumbnail and the bell", async () => {
    const { x, project } = await exportOf(
      [
        { id: "v1", kind: "video", clips: [
          { id: "c1", kind: "video", start: 0, dur: US, mediaId: "@a", fit: "cover", adjust: { contrast: 1.2, vignette: 0.5 } },
          { id: "c2", kind: "video", start: US, dur: US, mediaId: "@turned", transition: { kind: "slideleft", dur: 400_000 } },
        ] },
        { id: "v2", kind: "video", clips: [{ id: "i1", kind: "image", start: 200_000, dur: 1_500_000, mediaId: "@pic", transform: { x: 100, y: -300, scale: 0.4, rotation: 15 }, opacity: 0.8 }] },
        { id: "t1", kind: "text", clips: [{ id: "x1", kind: "text", start: 0, dur: 2 * US, text: "Hello", style: { font: "Bebas Neue", size: 140, weight: 400, color: "#ffee00", align: "center", animIn: "pop" } }] },
        { id: "s1", kind: "audio", clips: [{ id: "a1", kind: "audio", start: 0, dur: 2 * US, mediaId: "@song", volume: 0.5, fadeOut: 500_000 }] },
      ],
      { p: 720, codec: "h264", quality: "draft" },
    );
    expect(x).toMatchObject({ status: "queued", width: 720, height: 1280, minutes: 1 });
    expect(await rd.renderExport(x.id)).toBe("done");
    const { r, m, file } = await rendered(x.id);
    expect(r).toMatchObject({ stage: "done", progress: 1, minutesUsed: 1, minutesReserved: 1 });
    expect(m).toMatchObject({ mimeType: "video/mp4", width: 720, height: 1280, status: "ready", userId: owner.id });
    expect(m.storageKey.startsWith(`videos/${owner.id}/`)).toBe(true);
    expect(m.originalFilename).toMatch(/-720p\.mp4$/);
    expect(m.thumbnailKey).toBeTruthy();
    const p = probe(file);
    expect(video(p)).toMatchObject({ codec_name: "h264", width: 720, height: 1280, pix_fmt: "yuv420p", nb_read_frames: "60" });
    expect(eval(video(p).avg_frame_rate!)).toBeCloseTo(30, 3);
    expect(audio(p)?.codec_name).toBe("aac");
    const v = await xp.getExport(owner.id, x.id);
    expect(v).toMatchObject({ status: "done", mediaId: m.id, downloadUrl: `/api/editor/exports/${x.id}/download` });
    expect(v.sizeBytes).toBeGreaterThan(1000);
    const dl = await xp.exportFile(owner.id, x.id);
    expect(dl.size).toBe(v.sizeBytes!);
    dl.stream.destroy();
    const n = await db.notice.findUnique({ where: { key: `editor-export:${x.id}:done` } });
    expect(n).toMatchObject({ kind: "editor_export", href: `/editor/${project.id}` });
    expect(await db.featureUse.count({ where: { userId: owner.id, feature: xp.FEATURE, ref: `${x.id}:1` } })).toBe(1);
  }, LONG);

  test("1080p H.265 is tagged hvc1; a file with no sound still gets a sound track", async () => {
    const { x } = await exportOf([{ id: "v1", kind: "video", clips: [{ id: "c1", kind: "video", start: 0, dur: US, mediaId: "@mute" }] }], { p: 1080, codec: "h265", quality: "draft" }, { aspect: "16:9", width: 1920, height: 1080, fps: 25 });
    expect(await rd.renderExport(x.id)).toBe("done");
    const { file } = await rendered(x.id);
    const p = probe(file);
    expect(video(p)).toMatchObject({ codec_name: "hevc", codec_tag_string: "hvc1", width: 1920, height: 1080, nb_read_frames: "25" });
    expect(audio(p)).toBeDefined();
  }, LONG);

  test("4K 2160x3840", async () => {
    const { x } = await exportOf([{ id: "v1", kind: "video", clips: [{ id: "c1", kind: "video", start: 0, dur: US, mediaId: "@a", fit: "cover" }] }], { p: 2160, codec: "h264", quality: "draft" });
    expect(x).toMatchObject({ width: 2160, height: 3840 });
    expect(await rd.renderExport(x.id)).toBe("done");
    const { file } = await rendered(x.id);
    expect(video(probe(file))).toMatchObject({ codec_name: "h264", width: 2160, height: 3840, nb_read_frames: "30" });
  }, LONG);

  test("hue turns red the way the preview does (90 degrees: green)", async () => {
    const { x } = await exportOf([{ id: "v1", kind: "video", clips: [{ id: "c1", kind: "video", start: 0, dur: US, mediaId: "@red", fit: "cover", adjust: { hue: 90 } }] }], { p: 720, quality: "high" });
    expect(await rd.renderExport(x.id)).toBe("done");
    const [r, g, b] = colourAt((await rendered(x.id)).file, 0.5);
    expect(g).toBeGreaterThan(60);
    expect(g).toBeGreaterThan(r + 40);
    expect(g).toBeGreaterThan(b + 40);
    const plain = await exportOf([{ id: "v1", kind: "video", clips: [{ id: "c1", kind: "video", start: 0, dur: US, mediaId: "@red", fit: "cover" }] }], { p: 720, quality: "draft" });
    expect(await rd.renderExport(plain.x.id)).toBe("done");
    const [r0, g0] = colourAt((await rendered(plain.x.id)).file, 0.5);
    expect(r0).toBeGreaterThan(180);
    expect(g0).toBeLessThan(40);
  }, LONG);

  test("stopping a running export ends ffmpeg, keeps nothing and gives the minutes back", async () => {
    const { x } = await exportOf([{ id: "v1", kind: "video", clips: [{ id: "c1", kind: "video", start: 0, dur: 8 * US, mediaId: "@long", fit: "cover", adjust: { blur: 20 } }] }], { p: 2160, codec: "h265", quality: "high" });
    const before = await db.media.count({ where: { userId: owner.id } });
    const run = rd.renderExport(x.id);
    for (let i = 0; i < 200; i++) {
      const r = await db.editorRender.findUniqueOrThrow({ where: { id: x.id } });
      if (r.stage === "rendering") break;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    await xp.cancelExport(owner.id, x.id);
    const t0 = Date.now();
    expect(await run).toBe("canceled");
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(await db.editorRender.findUniqueOrThrow({ where: { id: x.id } })).toMatchObject({ status: "canceled", minutesReserved: 0, outputMediaId: null });
    expect(await db.featureUse.count({ where: { userId: owner.id, feature: xp.FEATURE, ref: { startsWith: `${x.id}:` } } })).toBe(0);
    expect(await db.media.count({ where: { userId: owner.id } })).toBe(before);
  }, LONG);

  test("a file ffmpeg can't read fails with words a person can act on, and its minutes come back", async () => {
    const key = `r1564-e2e/${tag()}/broken.mp4`;
    await storage.put(key, Buffer.from("this is not a video file at all".repeat(50)), "video/mp4");
    const m = await db.media.create({ data: { userId: owner.id, originalFilename: "broken.mp4", storageKey: key, mimeType: "video/mp4", size: 1550, duration: 2, width: 640, height: 360, status: "ready" } });
    ids.broken = m.id;
    const { x } = await exportOf([{ id: "v1", kind: "video", clips: [{ id: "c1", kind: "video", start: 0, dur: US, mediaId: "@broken" }] }], { p: 720, quality: "draft" });
    let out = "";
    for (let i = 0; i < 3 && out !== "failed"; i++) out = await rd.renderExport(x.id);
    expect(out).toBe("failed");
    const r = await db.editorRender.findUniqueOrThrow({ where: { id: x.id } });
    expect(r).toMatchObject({ status: "failed", minutesReserved: 0 });
    expect(r.error).toContain("broken.mp4");
    expect(r.error ?? "").not.toMatch(/Invalid data|moov atom|ffprobe|\\|\//);
    expect(await db.featureUse.count({ where: { userId: owner.id, feature: xp.FEATURE, ref: { startsWith: `${x.id}:` } } })).toBe(0);
    expect(await db.notice.findUnique({ where: { key: `editor-export:${x.id}:failed` } })).not.toBeNull();
  }, LONG);
});

test("the export test runs only with ffmpeg present", () => {
  expect(typeof HAVE).toBe("boolean");
});

describe.skipIf(!HAVE)("R1564 phase 3 helpers with real ffmpeg", () => {
  test("the quiet part of a clip comes back in timeline time; someone else's project is a 404", async () => {
    const as = await import("../lib/editor/media-assist");
    const file = join(work, "gap.mp4");
    ff("-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=5", "-f", "lavfi", "-i", "sine=f=440:d=5,volume=enable='between(t,2,3.5)':volume=0", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file);
    const key = `r1564-e2e/${tag()}/gap.mp4`;
    await storage.put(key, readFileSync(file), "video/mp4");
    const m = await db.media.create({ data: { userId: owner.id, originalFilename: "gap.mp4", storageKey: key, mimeType: "video/mp4", size: 1, duration: 5, width: 640, height: 360, status: "ready" } });
    ids.gap = m.id;
    const project = await projectOf([{ id: "v1", kind: "video", clips: [{ id: "g1", kind: "video", start: US, dur: 4 * US, in: US, mediaId: "@gap" }] }]);
    const r = await as.findSilence(owner.id, project.id, { clipId: "g1" });
    expect(r.ranges).toHaveLength(1);
    // file 2.0-3.5 s, clip plays the file from 1 s at timeline 1 s: timeline 2.0-3.5 s, less the pads
    expect(r.ranges[0]!.start / US).toBeCloseTo(2 + 0.12, 1);
    expect(r.ranges[0]!.end / US).toBeCloseTo(3.5 - 0.12, 1);
    const stranger = await db.user.create({ data: { name: "S", email: `r1564-e2e-s-${tag()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
    await expect(as.findSilence(stranger.id, project.id, { clipId: "g1" })).rejects.toMatchObject({ status: 404 });
    await expect(as.findSilence(owner.id, project.id, { clipId: "nope" })).rejects.toMatchObject({ status: 404, code: "NO_CLIP" });
    await expect(as.findSilence(owner.id, project.id, { clipId: "g1", noiseDb: 5 })).rejects.toMatchObject({ status: 400 });
    const mute = await projectOf([{ id: "v1", kind: "video", clips: [{ id: "m1", kind: "video", start: 0, dur: 2 * US, mediaId: "@mute" }] }]);
    expect((await as.findSilence(owner.id, mute.id, { clipId: "m1" })).ranges).toEqual([]);
  }, LONG);

  test("auto reframe of a wide clip on a 9:16 canvas: pieces that cover the clip, each crop the canvas's shape", async () => {
    const as = await import("../lib/editor/media-assist");
    const project = await projectOf([{ id: "v1", kind: "video", clips: [{ id: "w1", kind: "video", start: 0, dur: 3 * US, mediaId: "@a" }] }]);
    const r = await as.suggestReframe(owner.id, project.id, { clipId: "w1" });
    expect(r.pieces.length).toBeGreaterThanOrEqual(1);
    expect(r.pieces.reduce((n, p) => n + p.dur, 0)).toBe(3 * US);
    expect(r.pieces[0]!.start).toBe(0);
    for (const p of r.pieces) if (p.crop) expect(1 - p.crop.l - p.crop.r).toBeCloseTo((720 * 9) / 16 / 1280, 2);
    expect(typeof r.note).toBe("string");
    const wide = await projectOf([{ id: "v1", kind: "video", clips: [{ id: "w2", kind: "video", start: 0, dur: US, mediaId: "@a" }] }], { aspect: "4:5", width: 1080, height: 1350 });
    await expect(as.suggestReframe(owner.id, wide.id, { clipId: "w2" })).rejects.toMatchObject({ status: 400, code: "BAD_ASPECT" });
  }, LONG);
});
