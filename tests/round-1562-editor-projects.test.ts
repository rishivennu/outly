/**
 * R1562 (12-22): the Editor, Phase 1 round 1. The project document (whole microseconds, no overlaps, the right clip
 * on the right track), export sizes per plan (Admin > Pricing, Plan.editorExportP; Free 720p, Starter and Creator
 * 1080p, Studio and Pro 4K by default), the preview tier per device, and projects: create (empty or from a library
 * file, idempotent by clientKey), list, rename, archive, timeline saves with a revision check (409 STALE_REVISION),
 * versions and restore, duplicate, delete. Every call is owner scoped. The tab sits behind a switch that ships off.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

import * as core from "../lib/editor/doc-core";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const DAY = 86_400_000;
const US = core.US;

let db: typeof import("../lib/db").db;
let pj: typeof import("../lib/editor/projects");
let sw: typeof import("../lib/editor/switch");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  pj = await import("../lib/editor/projects");
  sw = await import("../lib/editor/switch");
});
afterAll(async () => {
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
async function user() {
  const t = tag();
  return db.user.create({ data: { name: `E${t}`, email: `r1562-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
}
type MediaOpts = { mime?: string; name?: string; duration?: number | null; width?: number | null; height?: number | null; status?: string; deletedAt?: Date | null; originalGoneAt?: Date | null };
async function media(userId: string, o: MediaOpts = {}) {
  return db.media.create({
    data: { userId, originalFilename: o.name ?? "clip.mp4", storageKey: `r1562/${tag()}`, mimeType: o.mime ?? "video/mp4", size: 1000, duration: o.duration === undefined ? 12.5 : o.duration, width: o.width === undefined ? 1080 : o.width, height: o.height === undefined ? 1920 : o.height, status: o.status ?? "ready", deletedAt: o.deletedAt ?? null, originalGoneAt: o.originalGoneAt ?? null },
  });
}
const me = (id: string) => ({ id });
async function status(p: Promise<unknown>): Promise<{ status: number; code?: string; extra?: Record<string, unknown>; message: string }> {
  try {
    await p;
  } catch (e) {
    const h = e as { status: number; code?: string; extra?: Record<string, unknown>; message: string };
    return { status: h.status, code: h.code, extra: h.extra, message: h.message };
  }
  throw new Error("expected a rejection");
}

/* A doc with one video clip and one text clip, for timeline saves. */
function docWith(mediaId: string, end = 4 * US): core.ProjectDoc {
  const d = core.newDoc("9:16");
  d.tracks[0]!.clips.push({ id: "c1", kind: "video", start: 0, dur: end, in: 0, speed: 1, volume: 1, mediaId });
  d.tracks.push({ id: "t1", kind: "text", clips: [{ id: "x1", kind: "text", start: US, dur: US, text: "Hello" }] });
  return d;
}

describe("R1562 the project document", () => {
  test("a new doc reads back; adjacent clips are fine, overlapping ones are not", () => {
    const d = core.newDoc();
    expect(core.parseDoc(d)).toEqual({ ok: true, doc: d });
    expect(core.parseDoc(JSON.stringify(d)).ok).toBe(true);
    const t = d.tracks[0]!;
    t.clips.push({ id: "a", kind: "color", start: 0, dur: US, color: "#112233" }, { id: "b", kind: "color", start: US, dur: US, color: "#112233" });
    expect(core.parseDoc(d).ok).toBe(true);
    t.clips[1]!.start = US - 1;
    expect(core.parseDoc(d)).toEqual({ ok: false, error: "Two clips on one track overlap." });
  });

  test("each track holds its own kinds, and files, words and colours are where they belong", () => {
    const bad = (clip: Record<string, unknown>, kind: "video" | "audio" | "text" = "video") => {
      const d = core.newDoc() as unknown as { tracks: { kind: string; clips: unknown[] }[] };
      d.tracks[0] = { ...d.tracks[0]!, kind, clips: [{ id: "c", start: 0, dur: US, ...clip }] } as never;
      const r = core.parseDoc(d);
      return r.ok ? "ok" : r.error;
    };
    expect(bad({ kind: "text", text: "Hi" })).toBe("A video track can't hold a text clip.");
    expect(bad({ kind: "image", mediaId: "m1" }, "audio")).toBe("An audio track can't hold an image clip.");
    expect(bad({ kind: "video" })).toBe("A video clip needs its file.");
    expect(bad({ kind: "image" })).toBe("An image clip needs its file.");
    expect(bad({ kind: "color", color: "#000000", mediaId: "m1" })).toBe("A color clip has no file.");
    expect(bad({ kind: "text", text: "  " }, "text")).toBe("A text clip needs its words.");
    expect(bad({ kind: "color" })).toBe("A colour clip needs its colour.");
    expect(bad({ kind: "video", mediaId: "m1", dur: 1 })).not.toBe("ok"); // shorter than a frame
    expect(bad({ kind: "video", mediaId: "m1", dur: US + 0.5 })).not.toBe("ok"); // whole microseconds only
    expect(bad({ kind: "video", mediaId: "m1", start: core.MAX_DURATION_US - US, dur: 2 * US })).toBe("The timeline is at most 3 hours long.");
    expect(bad({ kind: "video", mediaId: "m1", extra: 1 })).not.toBe("ok"); // strict
    expect(core.an("audio", true)).toBe("An audio");
    expect(core.an("video")).toBe("a video");
  });

  test("canvas, version, ids and size are checked", () => {
    const d = core.newDoc("16:9");
    expect(core.parseDoc({ ...d, canvas: { ...d.canvas, width: 1080 } })).toEqual({ ok: false, error: "A 16:9 canvas is 1920 x 1080." });
    expect(core.parseDoc({ ...d, canvas: { ...d.canvas, fps: 29.97 } })).toEqual({ ok: false, error: "Pick 24, 25, 30, 50 or 60 frames a second." });
    expect(core.parseDoc({ ...d, v: 2 }).ok).toBe(false);
    expect(core.parseDoc({ ...d, tracks: [] }).ok).toBe(false);
    expect(core.parseDoc({ ...d, tracks: [d.tracks[0], { ...d.tracks[0] }] })).toEqual({ ok: false, error: "Two tracks share an id." });
    const dup = core.newDoc();
    dup.tracks[0]!.clips.push({ id: "c", kind: "color", start: 0, dur: US, color: "#000000" });
    dup.tracks[1]!.clips.push({ id: "c", kind: "audio", start: 0, dur: US, mediaId: "m" });
    expect(core.parseDoc(dup)).toEqual({ ok: false, error: "Two clips share an id." });
    expect(core.parseDoc("{nope")).toEqual({ ok: false, error: "That project isn't readable." });
    expect(core.parseDoc("x".repeat(core.MAX_DOC_BYTES + 1))).toEqual({ ok: false, error: "That project is too large to save." });
    const big = core.newDoc();
    big.tracks.push({ id: "t", kind: "text", clips: Array.from({ length: 600 }, (_, i) => ({ id: `t${i}`, kind: "text" as const, start: i * US, dur: US, text: "w".repeat(core.TEXT_MAX) })) });
    expect(core.parseDoc(big).ok).toBe(true);
    expect(core.docJson(big)).toBeNull();
    expect(core.docJson(d)).toBe(JSON.stringify(d));
  });

  test("a file's shape picks the aspect; its length the clip; the summary helpers read the timeline", () => {
    expect(core.nearestAspect(1920, 1080)).toBe("16:9");
    expect(core.nearestAspect(1080, 1920)).toBe("9:16");
    expect(core.nearestAspect(1000, 1000)).toBe("1:1");
    expect(core.nearestAspect(1080, 1350)).toBe("4:5");
    expect(core.nearestAspect(3840, 1600)).toBe("21:9");
    expect(core.nearestAspect(null, null)).toBe("9:16");
    expect(core.ASPECT_INFO["21:9"]).toMatchObject({ width: 2520, height: 1080 });
    expect(core.fileUs({ kind: "image", duration: null })).toBe(core.PHOTO_US);
    expect(core.fileUs({ kind: "video", duration: null })).toBe(core.PHOTO_US);
    expect(core.fileUs({ kind: "video", duration: 12.5 })).toBe(12_500_000);
    expect(core.fileUs({ kind: "video", duration: 0.001 })).toBe(core.MIN_CLIP_US);
    const d = core.docFromMedia({ id: "m1", kind: "video", duration: 12.5, width: 1920, height: 1080 });
    expect(d.canvas.aspect).toBe("16:9");
    expect(core.parseDoc(d).ok).toBe(true);
    expect(core.docDurationUs(d)).toBe(12_500_000);
    expect(core.clipCount(d)).toBe(1);
    expect(core.docMediaIds(d)).toEqual(["m1"]);
    expect(core.coverMediaId(d)).toBe("m1");
    expect(core.coverMediaId(core.newDoc())).toBeNull();
    expect(core.withCanvas(d, "1:1").canvas).toMatchObject({ aspect: "1:1", width: 1080, height: 1080, fps: 30 });
    expect(core.withCanvas(d, "1:1").tracks).toBe(d.tracks);
    expect([core.clock(0), core.clock(65 * US), core.clock(3725 * US)]).toEqual(["0:00", "1:05", "1:02:05"]);
  });
});

describe("R1562 export size per plan, preview per device", () => {
  test("defaults per plan, an admin's pick wins, anything else falls back", () => {
    expect(["free", "starter", "creator", "studio", "pro-manager", "agency-x", null].map((s) => core.exportMaxP(s, 0))).toEqual([720, 1080, 1080, 2160, 2160, 1080, 1080]);
    expect(core.exportMaxP("free", 2160)).toBe(2160);
    expect(core.exportMaxP("studio", 1440)).toBe(1440);
    expect(core.exportMaxP("studio", 900)).toBe(2160);
    expect(core.exportMaxP("studio", undefined)).toBe(2160);
    expect(core.exportChoices(1080)).toEqual([720, 1080]);
    expect(core.exportChoices(2160)).toEqual([720, 1080, 1440, 2160]);
    expect([720, 1080, 1440, 2160].map(core.pLabel)).toEqual(["720p", "1080p", "1440p", "4K"]);
  });

  test("an export keeps the canvas shape with the short side at p, both sides even", () => {
    expect(core.exportSize(core.ASPECT_INFO["9:16"], 720)).toEqual({ width: 720, height: 1280 });
    expect(core.exportSize(core.ASPECT_INFO["16:9"], 2160)).toEqual({ width: 3840, height: 2160 });
    expect(core.exportSize(core.ASPECT_INFO["21:9"], 720)).toEqual({ width: 1680, height: 720 });
    expect(core.exportSize(core.ASPECT_INFO["4:5"], 2160)).toEqual({ width: 2160, height: 2700 });
    for (const a of core.ASPECTS) for (const p of core.EXPORT_P) for (const n of Object.values(core.exportSize(core.ASPECT_INFO[a], p))) expect(n % 2).toBe(0);
    expect(core.exportSize({ width: 1081, height: 1919 }, 720).width % 2).toBe(0);
  });

  test("the device picks the preview tier; unknowns lean to the middle", () => {
    const d = (o: Partial<core.DeviceInfo>): core.DeviceInfo => ({ cores: 8, memoryGb: 8, mobile: false, saveData: false, webcodecs: true, ...o });
    expect(core.deviceTier(d({}))).toBe("full");
    expect(core.deviceTier(d({ webcodecs: false }))).toBe("balanced");
    expect(core.deviceTier(d({ saveData: true }))).toBe("light");
    expect(core.deviceTier(d({ cores: 2 }))).toBe("light");
    expect(core.deviceTier(d({ memoryGb: 2 }))).toBe("light");
    expect(core.deviceTier(d({ mobile: true, cores: 8, memoryGb: 6 }))).toBe("balanced");
    expect(core.deviceTier(d({ mobile: true, cores: 4 }))).toBe("light");
    expect(core.deviceTier(d({ cores: null, memoryGb: null }))).toBe("balanced");
    expect(core.PREVIEW_P).toEqual({ light: 360, balanced: 540, full: 720 });
  });
});

describe("R1562 projects", () => {
  test("create empty, from a video, from a photo; the name comes from the file", async () => {
    const u = await user();
    const empty = await pj.createProject(u.id, me(u.id), {});
    expect(empty.created).toBe(true);
    expect(empty.project).toMatchObject({ name: "Untitled project", aspect: "9:16", width: 1080, height: 1920, fps: 30, clips: 0, durationMs: 0, revision: 1, archived: false });
    const wide = await pj.createProject(u.id, me(u.id), pj.CreateBody.parse({ aspect: "16:9", fps: 25, name: "  Launch  " }));
    expect(wide.project).toMatchObject({ name: "Launch", aspect: "16:9", width: 1920, fps: 25 });

    const v = await media(u.id, { name: "My trip_final.mp4" });
    const fromV = await pj.createProject(u.id, me(u.id), { mediaId: v.id });
    expect(fromV.project).toMatchObject({ name: "My trip final", aspect: "9:16", clips: 1, durationMs: 12_500 });
    const row = await db.editorProject.findUniqueOrThrow({ where: { id: fromV.project.id } });
    expect(row).toMatchObject({ coverMediaId: v.id, createdById: u.id, ownerId: u.id });
    expect(core.parseDoc(row.doc).ok).toBe(true);

    const photo = await media(u.id, { mime: "image/jpeg", name: "cover.jpg", duration: null, width: 1080, height: 1350 });
    expect((await pj.createProject(u.id, me(u.id), { mediaId: photo.id })).project).toMatchObject({ name: "cover", aspect: "4:5", durationMs: 5000 });
    expect((await pj.createProject(u.id, me(u.id), { mediaId: photo.id, aspect: "1:1" })).project.aspect).toBe("1:1");
    expect(pj.CreateBody.safeParse({ fps: 29.97 }).success).toBe(false);
    expect(pj.CreateBody.safeParse({ name: "" }).success).toBe(false);
    expect(pj.CreateBody.safeParse({ owner: "x" }).success).toBe(false);
  });

  test("a file to start from must be this studio's video or photo, ready and not in the Trash", async () => {
    const u = await user();
    const other = await user();
    const theirs = await media(other.id);
    expect((await status(pj.createProject(u.id, me(u.id), { mediaId: theirs.id }))).status).toBe(404);
    const cases: [MediaOpts, string][] = [
      [{ deletedAt: new Date() }, "TRASHED"],
      [{ originalGoneAt: new Date() }, "ORIGINAL_GONE"],
      [{ status: "uploading" }, "NOT_READY"],
      [{ mime: "audio/mpeg", name: "a.mp3" }, "BAD_FILE"],
      [{ mime: "application/pdf", name: "deck.pdf" }, "BAD_FILE"],
    ];
    for (const [o, code] of cases) expect(await status(pj.createProject(u.id, me(u.id), { mediaId: (await media(u.id, o)).id }))).toMatchObject({ status: 400, code });
    expect(await db.editorProject.count({ where: { ownerId: u.id } })).toBe(0);
  });

  test("the same clientKey returns the same project; a deleted one says so", async () => {
    const u = await user();
    const a = await pj.createProject(u.id, me(u.id), { clientKey: "k1", name: "One" });
    const b = await pj.createProject(u.id, me(u.id), { clientKey: "k1", name: "Two" });
    expect(b).toMatchObject({ created: false, project: { id: a.project.id, name: "One" } });
    const other = await user();
    expect((await pj.createProject(other.id, me(other.id), { clientKey: "k1" })).created).toBe(true); // keys are per studio
    await pj.deleteProject(u.id, a.project.id);
    expect(await status(pj.createProject(u.id, me(u.id), { clientKey: "k1" }))).toMatchObject({ status: 409, code: "DELETED" });
  });

  test("list: search, three sorts, archived apart, pages", async () => {
    const u = await user();
    const mk = async (name: string, created: number, edited: number) => {
      const { project } = await pj.createProject(u.id, me(u.id), { name });
      await db.editorProject.update({ where: { id: project.id }, data: { createdAt: new Date(created), editedAt: new Date(edited) } });
      return project.id;
    };
    const t0 = Date.now() - 10 * DAY;
    const alpha = await mk("Alpha trip", t0, t0 + 5 * DAY);
    const bravo = await mk("Bravo cut", t0 + DAY, t0 + 2 * DAY);
    const charlie = await mk("Charlie trip", t0 + 2 * DAY, t0 + 3 * DAY);
    const ids = async (o: Parameters<typeof pj.listProjects>[1]) => (await pj.listProjects(u.id, o)).projects.map((p) => p.id);
    expect(await ids({})).toEqual([alpha, charlie, bravo]);
    expect(await ids({ sort: "created" })).toEqual([charlie, bravo, alpha]);
    expect(await ids({ sort: "name" })).toEqual([alpha, bravo, charlie]);
    expect(await ids({ q: "trip", sort: "name" })).toEqual([alpha, charlie]);
    const first = await pj.listProjects(u.id, { limit: 2 });
    expect(first).toMatchObject({ nextCursor: "2", total: 3 });
    expect((await pj.listProjects(u.id, { limit: 2, cursor: "2" })).projects.map((p) => p.id)).toEqual([bravo]);

    await pj.updateProject(u.id, bravo, { archived: true }, me(u.id));
    expect(await ids({})).toEqual([alpha, charlie]);
    const arch = await pj.listProjects(u.id, { archived: true });
    expect(arch.projects.map((p) => [p.id, p.archived])).toEqual([[bravo, true]]);
    expect(arch.total).toBe(1);
    await pj.updateProject(u.id, bravo, { archived: false }, me(u.id));
    expect((await pj.listProjects(u.id)).total).toBe(3);
    expect((await pj.listProjects((await user()).id)).total).toBe(0);
  });

  test("the patch body: something to change, a revision with every timeline, nothing unknown", () => {
    const P = pj.ProjectPatch;
    expect(P.safeParse({}).success).toBe(false);
    expect(P.safeParse({ doc: core.newDoc() }).success).toBe(false);
    expect(P.safeParse({ doc: core.newDoc(), revision: 1 }).success).toBe(true);
    expect(P.parse({ name: "  New name " })).toEqual({ name: "New name" });
    expect(P.safeParse({ name: "x".repeat(core.NAME_MAX + 1) }).success).toBe(false);
    expect(P.safeParse({ name: "x", ownerId: "y" }).success).toBe(false);
    expect(P.parse({ archived: true })).toEqual({ archived: true }); // no defaults filled in
    expect(pj.RestoreBody.safeParse({ revision: 1 }).success).toBe(false);
  });

  test("timeline saves check the revision; another tab's save is a 409 with the revision there now", async () => {
    const u = await user();
    const v = await media(u.id);
    const { project } = await pj.createProject(u.id, me(u.id), {});
    const a = await pj.updateProject(u.id, project.id, { doc: docWith(v.id), revision: 1 }, me(u.id));
    expect(a).toMatchObject({ revision: 2, clips: 2, durationMs: 4000 });
    const b = await pj.updateProject(u.id, project.id, { doc: docWith(v.id, 6 * US), revision: 2, name: "Cut two" }, me(u.id));
    expect(b).toMatchObject({ revision: 3, durationMs: 6000, name: "Cut two" });
    expect(await status(pj.updateProject(u.id, project.id, { doc: docWith(v.id, 9 * US), revision: 2 }, me(u.id)))).toMatchObject({ status: 409, code: "STALE_REVISION", extra: { revision: 3 } });
    expect((await pj.getProject(u.id, project.id)).durationMs).toBe(6000); // the stale save changed nothing
    const bad = docWith(v.id);
    bad.tracks[0]!.clips.push({ id: "c2", kind: "video", start: US, dur: US, mediaId: v.id });
    expect(await status(pj.updateProject(u.id, project.id, { doc: bad, revision: 3 }, me(u.id)))).toMatchObject({ status: 400, code: "BAD_DOC", message: "Two clips on one track overlap." });
    // A rename alone needs no revision and leaves the timeline's revision as it is.
    expect(await pj.updateProject(u.id, project.id, { name: "Final" }, me(u.id))).toMatchObject({ name: "Final", revision: 3 });
  });

  test("a timeline may only add this studio's files, each in a clip that fits it", async () => {
    const u = await user();
    const other = await user();
    const { project } = await pj.createProject(u.id, me(u.id), {});
    const theirs = await media(other.id);
    expect(await status(pj.updateProject(u.id, project.id, { doc: docWith(theirs.id), revision: 1 }, me(u.id)))).toMatchObject({ status: 400, code: "BAD_FILE" });
    const photo = await media(u.id, { mime: "image/png", duration: null });
    expect(await status(pj.updateProject(u.id, project.id, { doc: docWith(photo.id), revision: 1 }, me(u.id)))).toMatchObject({ status: 400, message: "A video clip can't hold that file." });
    const trashed = await media(u.id, { deletedAt: new Date() });
    expect(await status(pj.updateProject(u.id, project.id, { doc: docWith(trashed.id), revision: 1 }, me(u.id)))).toMatchObject({ status: 400, code: "TRASHED" });
    // A video's sound may go on an audio track.
    const v = await media(u.id);
    const d = core.newDoc();
    d.tracks[1]!.clips.push({ id: "a1c", kind: "audio", start: 0, dur: US, mediaId: v.id });
    expect((await pj.updateProject(u.id, project.id, { doc: d, revision: 1 }, me(u.id))).revision).toBe(2);
    // A file already on the timeline is checked again when a save puts it in another kind of clip (review, R1562).
    const p2 = (await pj.createProject(u.id, me(u.id), { mediaId: photo.id })).project;
    const swap = core.newDoc();
    swap.tracks[0]!.clips.push({ id: "c1", kind: "video", start: 0, dur: US, mediaId: photo.id });
    expect(await status(pj.updateProject(u.id, p2.id, { doc: swap, revision: 1 }, me(u.id)))).toMatchObject({ status: 400, message: "A video clip can't hold that file." });
    const moved = core.newDoc();
    moved.tracks[0]!.clips.push({ id: "c9", kind: "image", start: 2 * US, dur: US, mediaId: photo.id });
    expect((await pj.updateProject(u.id, p2.id, { doc: moved, revision: 1 }, me(u.id))).revision).toBe(2); // same file, same kind: fine
  });

  test("open: the timeline, its files in order, and the ones gone from the library", async () => {
    const u = await user();
    const v = await media(u.id, { name: "a.mp4" });
    const { project } = await pj.createProject(u.id, me(u.id), { mediaId: v.id });
    const open = await pj.getProject(u.id, project.id);
    expect(open.files.map((f) => [f.id, f.kind, f.name])).toEqual([[v.id, "video", "a.mp4"]]);
    expect(open.missing).toEqual([]);
    expect(open.doc.tracks[0]!.clips[0]!.mediaId).toBe(v.id);
    await db.media.update({ where: { id: v.id }, data: { deletedAt: new Date() } });
    const after = await pj.getProject(u.id, project.id);
    expect(after.files).toEqual([]);
    expect(after.missing).toEqual([v.id]);
    // A stored doc that no longer reads opens empty instead of failing.
    await db.editorProject.update({ where: { id: project.id }, data: { doc: "{broken" } });
    expect((await pj.getProject(u.id, project.id)).doc.tracks.every((t) => t.clips.length === 0)).toBe(true);
  });

  test("versions: the state before an edit is kept, a restore is the newest revision and undoable", async () => {
    const u = await user();
    const v = await media(u.id);
    const { project } = await pj.createProject(u.id, me(u.id), {});
    await pj.updateProject(u.id, project.id, { doc: docWith(v.id), revision: 1 }, me(u.id));
    await pj.updateProject(u.id, project.id, { doc: docWith(v.id, 8 * US), revision: 2 }, me(u.id)); // within 5 minutes: no new version
    expect((await pj.listVersions(u.id, project.id)).map((x) => [x.revision, x.reason, x.clips])).toEqual([[1, "auto", 0]]);
    // Five minutes on, the next save keeps revision 3.
    await db.editorProjectVersion.updateMany({ where: { projectId: project.id }, data: { createdAt: new Date(Date.now() - pj.SNAPSHOT_EVERY_MS - 1000) } });
    await pj.updateProject(u.id, project.id, { doc: docWith(v.id, 9 * US), revision: 3 }, me(u.id));
    expect((await pj.listVersions(u.id, project.id)).map((x) => [x.revision, x.durationMs])).toEqual([[3, 8000], [1, 0]]);

    expect(await status(pj.restoreVersion(u.id, project.id, { revision: 1, from: 3 }, me(u.id)))).toMatchObject({ status: 409, code: "STALE_REVISION", extra: { revision: 4 } });
    expect(await status(pj.restoreVersion(u.id, project.id, { revision: 2, from: 4 }, me(u.id)))).toMatchObject({ status: 404 });
    const back = await pj.restoreVersion(u.id, project.id, { revision: 1, from: 4 }, me(u.id));
    expect(back).toMatchObject({ revision: 5, clips: 0, durationMs: 0 });
    expect((await pj.listVersions(u.id, project.id)).map((x) => [x.revision, x.reason])).toEqual([[4, "restore"], [3, "auto"], [1, "auto"]]);
    expect((await pj.restoreVersion(u.id, project.id, { revision: 4, from: 5 }, me(u.id))).durationMs).toBe(9000); // undo the restore
    expect(pj.EDITOR_VERSIONS_MAX).toBe(30);
  });

  test("duplicate copies the timeline under a new name; delete hides it and keeps the files", async () => {
    const u = await user();
    const v = await media(u.id, { name: "Holiday.mp4" });
    const { project } = await pj.createProject(u.id, me(u.id), { mediaId: v.id });
    const copy = await pj.duplicateProject(u.id, project.id, me(u.id));
    expect(copy).toMatchObject({ name: "Holiday copy", clips: 1, durationMs: 12_500, revision: 1 });
    expect(copy.id).not.toBe(project.id);
    expect(pj.copyName("x".repeat(core.NAME_MAX))).toHaveLength(core.NAME_MAX);
    await pj.deleteProject(u.id, project.id);
    expect((await pj.listProjects(u.id)).projects.map((p) => p.id)).toEqual([copy.id]);
    expect((await status(pj.getProject(u.id, project.id))).status).toBe(404);
    expect((await status(pj.deleteProject(u.id, project.id))).status).toBe(404);
    expect(await db.media.findUnique({ where: { id: v.id } })).toMatchObject({ deletedAt: null });
  });

  test("another studio's project is a 404 everywhere and stays as it was", async () => {
    const u = await user();
    const other = await user();
    const { project } = await pj.createProject(u.id, me(u.id), { name: "Mine" });
    const calls: (() => Promise<unknown>)[] = [
      () => pj.getProject(other.id, project.id),
      () => pj.updateProject(other.id, project.id, { name: "Theirs" }, me(other.id)),
      () => pj.duplicateProject(other.id, project.id, me(other.id)),
      () => pj.deleteProject(other.id, project.id),
      () => pj.listVersions(other.id, project.id),
      () => pj.restoreVersion(other.id, project.id, { revision: 1, from: 1 }, me(other.id)),
    ];
    for (const call of calls) expect((await status(call())).status).toBe(404);
    expect(await db.editorProject.findUniqueOrThrow({ where: { id: project.id } })).toMatchObject({ name: "Mine", deletedAt: null });
  });

  test("names from files", () => {
    expect(pj.nameFromFile("Day_04  final.MOV")).toBe("Day 04 final");
    expect(pj.nameFromFile("")).toBe("Untitled project");
    expect(pj.nameFromFile(null)).toBe("Untitled project");
    expect(pj.nameFromFile(`${"a".repeat(100)}.mp4`)).toHaveLength(core.NAME_MAX);
  });
});

describe("R1562 the switch, the plan field and the wiring", () => {
  test("the Editor ships off; the switch opens it for everyone and closes it again", async () => {
    const u = await user();
    expect(await sw.editorOn()).toBe(false);
    expect(await sw.editorOpenFor(u.id)).toBe(false);
    expect((await status(sw.assertEditor(u.id))).status).toBe(404);
    await sw.saveEditorSwitch(true);
    expect(await sw.editorOpenFor(u.id)).toBe(true);
    await sw.assertEditor(u.id);
    await sw.saveEditorSwitch(false);
    expect(await sw.editorOpenFor(u.id)).toBe(false);
    expect(sw.EditorSwitch.safeParse({ on: "yes" }).success).toBe(false);
  });

  test("Plan.editorExportP: the admin schema takes the four sizes or 0, a PATCH keeps only it, entitlements carry it", async () => {
    const schemas = await import("../lib/admin/schemas");
    const patch = await import("../lib/patch-body");
    const plans = await import("../lib/billing/plans");
    const billing = await import("../lib/billing/entitlements");
    const base = { name: "Editor plan", priceMinor: 100, currency: "INR", interval: "month", features: [], state: "hidden", highlight: false, sortOrder: 9 };
    expect(schemas.PlanInput.parse({ ...base, editorExportP: 1080 }).editorExportP).toBe(1080);
    expect(schemas.PlanInput.parse({ ...base, editorExportP: 0 }).editorExportP).toBe(0);
    expect(schemas.PlanInput.parse(base).editorExportP).toBeUndefined();
    expect(() => schemas.PlanInput.parse({ ...base, editorExportP: 900 })).toThrow();
    expect(patch.parsePatch(schemas.PlanInput, { editorExportP: 2160 })).toEqual({ editorExportP: 2160 });

    const p = await db.plan.create({ data: { slug: `r1562-${tag()}`, name: "Edit", priceMinor: 100, state: "hidden" } });
    expect(p.editorExportP).toBe(0);
    expect(plans.toPublic(p)).toMatchObject({ editorExportP: 0 });
    const free = await user();
    const ef = await billing.entitlements(free.id);
    expect(ef).toMatchObject({ planSlug: "free", editorExportP: 0 });
    expect(core.exportMaxP(ef.planSlug, ef.editorExportP)).toBe(720);
    await db.plan.update({ where: { id: p.id }, data: { editorExportP: 1440 } });
    const u = await user();
    await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
    const e = await billing.entitlements(u.id);
    expect(e.editorExportP).toBe(1440);
    expect(core.exportMaxP(e.planSlug, e.editorExportP)).toBe(1440);
  });

  test("the tab is called Editor, sits after the Clipper and shows only through its gate", async () => {
    const nav = await import("../components/shell/nav-items");
    const hrefs = nav.MAIN.map((m) => m.href);
    expect(hrefs.indexOf("/editor")).toBe(hrefs.indexOf("/clipper") + 1);
    expect(nav.MAIN.find((m) => m.href === "/editor")?.label).toBe("Editor");
    expect(nav.MAIN.some((m) => m.label === "Studio")).toBe(false); // "Studio" stays the plan's name
    expect(nav.studioItems({ autoReplies: true, live: true }).map((m) => m.href)).not.toContain("/editor");
    expect(nav.studioItems({ autoReplies: false, editor: true }).map((m) => m.href)).toContain("/editor");
    expect(nav.pageTitle("/editor")).toBe("Editor");
    expect(nav.pageTitle("/editor/abc")).toBe("Editor");
    const { ANIMATED } = await import("../components/icons/animated");
    expect(ANIMATED[nav.ANIM["/editor"]!]).toBeTruthy();
    const { drawerItems } = await import("../components/shell/MobileDrawer");
    expect(drawerItems(false).map((i) => i.href)).not.toContain("/editor");
    expect(drawerItems(true, false, { autoReplies: false, editor: true }).map((i) => i.href)).toContain("/editor");
  });

  test("every shell, route list and page knows it", async () => {
    const layout = src("app/(studio)/layout.tsx");
    expect(layout).toContain("const editorTabP = editorOpenFor(user.id).catch(() => false);");
    expect(layout).toContain("autoReplies, editor: editorTab, live: liveTab }}>");
    expect(src("components/shell/Features.tsx")).toContain("editor: false };");
    expect(src("components/shell/AppChrome.tsx")).toContain('...(features.editor ? [{ href: "/editor", label: "Editor", icon: Clapperboard');
    const pal = src("components/shell/CommandPalette.tsx");
    expect(pal).toContain('...(features.editor ? [{ id: "editor", group: "Go to" as const, label: "Editor"');
    expect(pal).toContain("features.live, features.editor, letters");
    for (const f of ["middleware.ts", "lib/hosts.ts"]) expect(src(f)).toContain('"/clipper", "/editor", "/profile-review"');
    const { STUDIO_RE } = await import("../lib/pwa-core");
    expect(STUDIO_RE.test("/editor/abc")).toBe(true);
    expect(STUDIO_RE.test("/editors")).toBe(false);
    const { APP_ROOTS } = await import("../lib/client/routes");
    expect(APP_ROOTS).toContain("editor");
    expect(src("public/sw.js")).toContain("clipper|editor|profile-review");
    for (const f of ["components/shell/FeedbackPrompt.tsx", "components/glass/GlassIntro.tsx"]) expect(src(f)).toContain("const BUSY_PATHS = /^\\/(create|clipper|editor|agent)(\\/|$)/;");
    for (const f of ["app/(studio)/editor/page.tsx", "app/(studio)/editor/[id]/page.tsx"]) {
      expect(src(f)).toContain("await editorOpenFor(user.id))) notFound();");
      expect(src(f)).toContain("exportMaxP(e.planSlug, e.editorExportP)");
    }
    const routes = ["app/api/editor/projects/route.ts", "app/api/editor/projects/[id]/route.ts", "app/api/editor/projects/[id]/duplicate/route.ts", "app/api/editor/projects/[id]/versions/route.ts"];
    for (const f of routes) {
      const s = src(f);
      const handlers = s.match(/export const (GET|POST|PATCH|DELETE) = route\(/g)?.length ?? 0;
      expect(handlers).toBeGreaterThan(0);
      expect(s.match(/await assertEditor\(user\.id\);/g)?.length).toBe(handlers);
    }
    expect(src("app/api/admin/editor/route.ts")).toContain('adminRoute(\n  "platforms"');
    const platforms = src("app/admin/(panel)/platforms/page.tsx");
    expect(platforms).toContain("editorOn().catch(() => false)");
    expect(platforms).toContain("<EditorTabCard initial={editorTab} />");
    expect(src("components/admin/EditorTabCard.tsx")).toContain('"/api/admin/editor", { method: "PUT"');
    expect(src("components/admin/PricingEditor.tsx")).toContain('label="Editor exports up to"');
    for (const f of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const s = src(f);
      expect(s).toContain("editorExportP Int   @default(0)");
      expect(s).toContain("model EditorProject {");
      expect(s).toContain("@@unique([ownerId, clientKey])");
      expect(s).toContain("model EditorProjectVersion {");
    }
    // Server pages never import values from a "use client" file: the pure modules stay pure.
    for (const f of ["lib/editor/doc-core.ts", "components/editor/view-core.ts"]) expect(src(f)).not.toContain('"use client"');
  });
});
