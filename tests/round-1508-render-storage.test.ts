/**
 * R1508: clip encoder choice (CPU by default, a GPU only where it really works), the bucket listing, the daily bucket
 * reconcile (orphans, size mismatches, missing files) and the 3-day draft sweep leaving the Clipper's files alone.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { StorageDriver } from "../lib/storage";
import type { ListedObject } from "../lib/storage/s3x";
import { db } from "../lib/db";
import { ENCODE_DEFAULTS, renderArgs, videoCodecArgs, type Shot } from "../lib/clipper/render-core";
import { encodeOrFallback, encoderBroken, encoderCandidates, encoderFor, resetEncoders } from "../lib/clipper/encoder";
import { parseList } from "../lib/storage/s3x";
import { storage } from "../lib/storage";
import { BREAKER_MIN, ORPHAN_DELETE_AGE_MS, ORPHAN_MIN_AGE_MS, RECONCILE_PREFIXES, advance, orphansOf, parseCursor, sizeMismatches, tooManyOrphans } from "../lib/storage/reconcile-core";
import { reconcileStorage } from "../lib/storage/reconcile";
import { trashOrphanMedia } from "../lib/storage/lifecycle";
import { runCleanups } from "../lib/account-cleanup";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const DAY = 864e5;
const MB = 1024 * 1024;
const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const ago = (ms: number, from = new Date()) => new Date(from.getTime() - ms);
const obj = (key: string, size = 10, age = 8 * DAY): ListedObject => ({ key, size, modified: ago(age) });

/* ------------------------------------------------------------------ encoder */

describe("R1508 clip encoder (pure)", () => {
  afterAll(() => resetEncoders());

  test("defaults: libx264 superfast at quality 24, one thread, 1280 long side (the bench in render-core.ts)", () => {
    expect(ENCODE_DEFAULTS).toMatchObject({ encoder: "libx264", preset: "superfast", crf: 24, threads: 1, long: 1280 });
  });

  test("each encoder gets its own quality flags; only libx264 takes a preset name, crf and a thread cap", () => {
    const x = videoCodecArgs({ encoder: "libx264", preset: "superfast", crf: 24, threads: 1 }, 6000, 60);
    expect(x.join(" ")).toContain("-c:v libx264 -preset superfast -crf 24");
    expect(x.join(" ")).toContain("-threads 1");
    const n = videoCodecArgs({ encoder: "h264_nvenc", preset: "superfast", crf: 24, threads: 1 }, 6000, 60).join(" ");
    expect(n).toContain("-c:v h264_nvenc -preset p4");
    expect(n).toContain("-cq 25 -b:v 0");
    expect(n).not.toContain("-crf");
    expect(n).not.toContain("-threads");
    const q = videoCodecArgs({ encoder: "h264_qsv", preset: "superfast", crf: 24, threads: 1 }, 6000, 60).join(" ");
    expect(q).toContain("-c:v h264_qsv");
    expect(q).toContain("-global_quality 25");
    for (const a of [x.join(" "), n, q]) {
      expect(a).toContain("-maxrate 6000k -bufsize 12000k");
      expect(a).toContain("-pix_fmt yuv420p -profile:v high -g 60");
    }
  });

  test("renderArgs says which encoder the plan uses, libx264 unless asked", () => {
    const SRC = { width: 1920, height: 1080, fps: "30/1", hasAudio: true, duration: 600 } as const;
    const shot: Shot = { from: 0, to: 50, layout: { kind: "crop", x: 0.5, y: 0.5 } };
    const spec = { input: "/src/talk.mp4", output: "clip.mp4", src: SRC, start: 10, end: 60, aspect: "9:16" as const, shots: [shot], ass: null, fontsDir: "fonts" };
    const plain = renderArgs(spec);
    expect(plain.encoder).toBe("libx264");
    expect(plain.args.join(" ")).toContain("-c:v libx264 -preset superfast -crf 24");
    const gpu = renderArgs({ ...spec, encode: { encoder: "h264_qsv" } });
    expect(gpu.encoder).toBe("h264_qsv");
    expect(gpu.args.join(" ")).toContain("-c:v h264_qsv");
    expect(gpu.args.join(" ")).not.toContain("libx264");
  });

  test("CLIPPER_ENCODER: auto tries NVENC then Quick Sync; libx264 and unknown values never probe", async () => {
    expect(encoderCandidates("auto")).toEqual(["h264_nvenc", "h264_qsv"]);
    expect(encoderCandidates("h264_qsv")).toEqual(["h264_qsv"]);
    expect(encoderCandidates("libx264")).toEqual([]);
    expect(encoderCandidates("vp9")).toEqual([]);
    resetEncoders();
    // No ffmpeg at this path: every GPU probe fails, so the answer is the CPU encoder, never an error.
    expect(await encoderFor("./no-such-ffmpeg-r1508", "auto")).toBe("libx264");
    expect(await encoderFor("./no-such-ffmpeg-r1508", "libx264")).toBe("libx264");
  }, 60_000);

  test("a GPU encode that fails, or exits 0 with a bad file, is encoded again with libx264 and the GPU is marked broken", async () => {
    resetEncoders();
    type Run = { code: number; bad: string | null };
    const seen: string[] = [];
    const notes: string[] = [];
    const runs: Record<string, Run> = { h264_nvenc: { code: 1, bad: null }, h264_qsv: { code: 0, bad: "The rendered file has no video." }, libx264: { code: 0, bad: null } };
    const enc = async (e: string) => (seen.push(e), runs[e]);
    const why = (r: Run) => (r.code !== 0 ? `exit ${r.code}` : r.bad);
    expect(await encodeOrFallback("h264_nvenc", enc, why, (w) => notes.push(w))).toEqual(runs.libx264);
    expect(await encodeOrFallback("h264_qsv", enc, why, (w) => notes.push(w))).toEqual(runs.libx264);
    expect(seen).toEqual(["h264_nvenc", "libx264", "h264_qsv", "libx264"]);
    expect(notes).toEqual(["exit 1", "The rendered file has no video."]);
    expect(encoderBroken("h264_nvenc")).toBe(true);
    expect(encoderBroken("h264_qsv")).toBe(true);

    // A good GPU result is kept; a libx264 failure is the render's own and is never retried.
    resetEncoders();
    seen.length = 0;
    runs.h264_qsv = { code: 0, bad: null };
    expect(await encodeOrFallback("h264_qsv", enc, why)).toEqual(runs.h264_qsv);
    runs.libx264 = { code: 1, bad: null };
    expect(await encodeOrFallback("libx264", enc, why)).toEqual(runs.libx264);
    expect(seen).toEqual(["h264_qsv", "libx264"]);
    expect(encoderBroken("h264_qsv")).toBe(false);
    // An encode the memory guard stopped, or one that timed out, is not the GPU's fault (render.ts returns null for it).
    expect(await encodeOrFallback("h264_qsv", async () => ({ code: 137, bad: null }), () => null)).toEqual({ code: 137, bad: null });
    expect(encoderBroken("h264_qsv")).toBe(false);
    resetEncoders();
  });

  test("wiring: the render picks the encoder once, judges a GPU file before keeping it, and logs each stage", () => {
    const src = read("lib/clipper/render.ts");
    expect(src).toContain("const first = await encoderFor(ffmpeg);");
    expect(src).toMatch(/encodeOrFallback\(\s*first,\s*encodeChecked,/);
    expect(src).toMatch(/const encodeChecked = [\s\S]{0,500}judgeOutput\(/);
    expect(src).toContain("x.res.watched || x.res.timedOut || x.res.aborted ? null");
    for (const stage of ["probe", "reframe", "encode", "check", "upload"]) expect(src).toContain(`lap("${stage}")`);
    expect(src).toMatch(/render_rendered[\s\S]{0,400}encoder[\s\S]{0,200}stages/);
    expect(read("lib/env.ts")).toContain('CLIPPER_ENCODER: z.enum(["libx264", "auto", "h264_nvenc", "h264_qsv"]).default("libx264")');
  });
});

/* ------------------------------------------------------------------ bucket listing */

describe("R1508 bucket listing", () => {
  test("parseList reads keys, sizes, dates and the truncated flag; a bad date is the epoch", () => {
    const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>true</IsTruncated>
      <Contents><Key>clips/u1/a.mp4</Key><LastModified>2026-12-10T05:00:00.000Z</LastModified><Size>1234</Size></Contents>
      <Contents><Key>clips/u1/b&amp;c.mp4</Key><LastModified>nope</LastModified><Size>7</Size></Contents>
      </ListBucketResult>`;
    const r = parseList(xml);
    expect(r.truncated).toBe(true);
    expect(r.items).toEqual([
      { key: "clips/u1/a.mp4", size: 1234, modified: new Date("2026-12-10T05:00:00.000Z") },
      { key: "clips/u1/b&c.mp4", size: 7, modified: new Date(0) },
    ]);
    expect(parseList("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>")).toEqual({ items: [], truncated: false });
  });

  test("the local driver lists in key order, after a key, a page at a time", async () => {
    const base = `r1508list-${tag()}/`;
    const keys = [`${base}b/2.txt`, `${base}a/1.txt`, `${base}a/3.txt`, `${base}c.txt`];
    for (const k of keys) await storage.put(k, Buffer.from(k), "text/plain");
    try {
      const all = await storage.list!(base);
      expect(all.items.map((o) => o.key)).toEqual([...keys].sort());
      expect(all.truncated).toBe(false);
      expect(all.items[0].size).toBe(Buffer.byteLength(`${base}a/1.txt`));
      const first = await storage.list!(base, "", 2);
      expect(first.items.map((o) => o.key)).toEqual([`${base}a/1.txt`, `${base}a/3.txt`]);
      expect(first.truncated).toBe(true);
      const rest = await storage.list!(base, first.items[1].key, 2);
      expect(rest.items.map((o) => o.key)).toEqual([`${base}b/2.txt`, `${base}c.txt`]);
      expect(rest.truncated).toBe(false);
      expect((await storage.list!(`${base}a/`)).items).toHaveLength(2);
      expect((await storage.list!(`r1508none-${tag()}/`)).items).toEqual([]);
    } finally {
      for (const k of keys) await storage.remove(k);
    }
  });

  test("the R2/S3 driver lists with ListObjectsV2 and start-after", () => {
    const src = read("lib/storage/s3x.ts");
    expect(src).toContain("list-type=2&max-keys=");
    expect(src).toContain("&start-after=");
    expect(read("lib/storage/index.ts")).toContain("list: (prefix, after, max) => c.listPage(prefix, after, max)");
  });
});

/* ------------------------------------------------------------------ reconcile: pure rules */

describe("R1508 reconcile rules (pure)", () => {
  test("only Media-owned prefixes are walked; covers, support photos, partner files, backups and samples never are", () => {
    expect([...RECONCILE_PREFIXES]).toEqual(["clips/", "thumbs/", "videos/", "images/", "docs/"]);
    for (const other of ["covers/", "support/", "partners/", "profile/", "backups/", "sample/"]) expect(RECONCILE_PREFIXES.some((p) => other.startsWith(p) || p.startsWith(other))).toBe(false);
  });

  test("the cursor survives damage and walks every prefix, then starts over", () => {
    expect(parseCursor(null)).toEqual({ i: 0, after: "" });
    expect(parseCursor("{bad")).toEqual({ i: 0, after: "" });
    expect(parseCursor(JSON.stringify({ i: 9, after: "" }))).toEqual({ i: 0, after: "" });
    expect(parseCursor(JSON.stringify({ i: 1, after: "clips/x" }))).toEqual({ i: 0, after: "" }); // after must be under its own prefix
    expect(parseCursor(JSON.stringify({ i: 1, after: "thumbs/u/a.jpg" }))).toEqual({ i: 1, after: "thumbs/u/a.jpg" });
    const page = [obj("clips/u/a.mp4"), obj("clips/u/b.mp4")];
    expect(advance({ i: 0, after: "" }, page, true)).toEqual({ cursor: { i: 0, after: "clips/u/b.mp4" }, passDone: false });
    expect(advance({ i: 0, after: "clips/u/b.mp4" }, [], false)).toEqual({ cursor: { i: 1, after: "" }, passDone: false });
    expect(advance({ i: RECONCILE_PREFIXES.length - 1, after: "" }, page, false)).toEqual({ cursor: { i: 0, after: "" }, passDone: true });
  });

  test("an orphan has no owner and is at least two days old", () => {
    const now = new Date();
    const items = [obj("clips/u/known.mp4"), obj("clips/u/old.mp4"), { key: "clips/u/young.mp4", size: 1, modified: ago(ORPHAN_MIN_AGE_MS - 60_000, now) }];
    expect(orphansOf(items, new Set(["clips/u/known.mp4"]), now).map((o) => o.key)).toEqual(["clips/u/old.mp4"]);
  });

  test("the breaker trips when most of a page is orphans, never for one or two", () => {
    expect(tooManyOrphans(2, 2)).toBe(false);
    expect(tooManyOrphans(10, BREAKER_MIN - 1)).toBe(false);
    expect(tooManyOrphans(10, 5)).toBe(false);
    expect(tooManyOrphans(10, 6)).toBe(true);
    expect(tooManyOrphans(4, 3)).toBe(true);
  });

  test("a size mismatch is a stored object whose size differs from its row", () => {
    const items = [obj("videos/u/a.mp4", 100), obj("videos/u/b.mp4", 250)];
    expect(sizeMismatches(items, [{ storageKey: "videos/u/a.mp4", bytes: 100 }, { storageKey: "videos/u/b.mp4", bytes: 200 }, { storageKey: "videos/u/c.mp4", bytes: 9 }])).toEqual([
      { key: "videos/u/b.mp4", stored: 250, recorded: 200 },
    ]);
  });
});

/* ------------------------------------------------------------------ reconcile: against the database */

/** An in-memory bucket with the calls the reconcile makes. */
function bucket(objects: ListedObject[], failing = new Set<string>()) {
  const map = new Map(objects.map((o) => [o.key, o]));
  const removed: string[] = [];
  const d = {
    name: "r2",
    async list(prefix: string, after = "", max = 1000) {
      const all = [...map.values()].filter((o) => o.key.startsWith(prefix) && o.key > after).sort((a, b) => (a.key < b.key ? -1 : 1));
      return { items: all.slice(0, max), truncated: all.length > max };
    },
    async stat(key: string) {
      const o = map.get(key);
      return o ? { size: o.size } : null;
    },
    async remove(key: string) {
      if (failing.has(key)) throw new Error("bucket says no");
      map.delete(key);
      removed.push(key);
    },
  };
  return { driver: d as unknown as StorageDriver, map, removed, failing };
}

async function owner() {
  return db.user.create({ data: { name: "Bucket", email: `bk-${tag()}@test.dev`, passwordHash: "x" } });
}
const media = (userId: string, storageKey: string, o: { size?: number; thumbnailKey?: string; status?: string; createdAt?: Date; deletedAt?: Date } = {}) =>
  db.media.create({ data: { userId, originalFilename: "f.mp4", storageKey, mimeType: "video/mp4", size: o.size ?? 10, sizeBytes: BigInt(o.size ?? 10), status: o.status ?? "ready", thumbnailKey: o.thumbnailKey, createdAt: o.createdAt, deletedAt: o.deletedAt } });
const resetCursors = () => db.setting.deleteMany({ where: { key: { startsWith: "storage:reconcile" } } });
const storageEvents = () => db.adminEvent.findMany({ where: { kind: "storage", title: "Storage and database disagree" }, orderBy: { createdAt: "desc" } });

describe("R1508 bucket reconcile (database)", () => {
  beforeEach(async () => {
    await resetCursors();
    await db.adminEvent.deleteMany({ where: { kind: "storage" } });
  });

  async function world() {
    const u = await owner();
    const p = (s: string) => s.replace("U", u.id);
    await media(u.id, p("clips/U/a.mp4"), { size: 100, thumbnailKey: p("thumbs/U/clip-a.jpg") });
    await media(u.id, p("videos/U/b.mp4"), { size: 200 });
    const up = await media(u.id, p("videos/U/m2.mp4"), { status: "uploading" });
    await db.uploadSession.create({ data: { userId: u.id, mediaId: up.id, objectKey: p("videos/U/s2.mp4"), uploadId: "up1", originalFilename: "f.mp4", fileSize: 10, contentType: "video/mp4", chunkSize: 5 * MB, totalParts: 1, expiresAt: new Date(Date.now() + DAY) } });
    await db.storageCleanup.create({ data: { purpose: "media", key: p("images/U/pending.jpg") } });
    const b = bucket([
      obj(p("clips/U/a.mp4"), 100),
      obj(p("thumbs/U/clip-a.jpg"), 5),
      obj(p("videos/U/b.mp4"), 250),
      obj(p("videos/U/s2.mp4"), 10),
      obj(p("images/U/pending.jpg"), 3),
      obj(p("docs/U/young.pdf"), 4, 3_600_000),
      obj(p("clips/U/old.mp4"), 5 * MB),
    ]);
    return { u, p, b };
  }

  test("report (the default) counts an old orphan and a size mismatch, deletes nothing, tells staff once", async () => {
    const { p, b } = await world();
    const r = await reconcileStorage(new Date(), { mode: "report", driver: b.driver });
    expect(r).toMatchObject({ mode: "report", listed: 7, orphans: 1, orphanBytes: 5 * MB, removed: 0, queued: 0, mismatched: 1, paused: false, passDone: true });
    expect(b.removed).toEqual([]);
    expect(b.map.size).toBe(7);
    const [e, more] = await storageEvents();
    expect(more).toBeUndefined();
    expect(e.body).toContain(p("clips/U/old.mp4"));
    expect(e.body).toContain("STORAGE_RECONCILE=report");
    expect(e.body).toContain(`${p("videos/U/b.mp4")} (250 stored, 200 recorded)`);
    expect(e.body).not.toContain("young.pdf");
  });

  test("delete removes only the old orphan; a failed delete leaves one retryable row; a rerun changes nothing", async () => {
    const { p, b } = await world();
    b.map.set(p("thumbs/U/stuck.jpg"), obj(p("thumbs/U/stuck.jpg"), 2));
    b.failing.add(p("thumbs/U/stuck.jpg"));
    // Three days old: an orphan to report, but deleting waits a week (a restored database sees new files as orphans).
    b.map.set(p("videos/U/recent.mp4"), obj(p("videos/U/recent.mp4"), 2, 3 * DAY));
    expect(ORPHAN_DELETE_AGE_MS).toBe(7 * DAY);
    const r = await reconcileStorage(new Date(), { mode: "delete", driver: b.driver });
    expect(r).toMatchObject({ orphans: 3, removed: 1, queued: 1, held: 1, paused: false });
    expect(b.removed).toEqual([p("clips/U/old.mp4")]);
    expect(b.map.has(p("videos/U/recent.mp4"))).toBe(true);
    for (const k of ["clips/U/a.mp4", "thumbs/U/clip-a.jpg", "videos/U/b.mp4", "videos/U/s2.mp4", "images/U/pending.jpg", "docs/U/young.pdf"]) expect(b.map.has(p(k))).toBe(true);
    const rows = await db.storageCleanup.findMany({ where: { key: p("thumbs/U/stuck.jpg") } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: "orphan", attempts: 1, doneAt: null, mediaId: null });
    expect(rows[0].lastError).toContain("bucket says no");
    expect((await storageEvents())[0].body).toContain("1 deleted, 1 left for the cleanup sweeper, 1 under a week old kept for now");

    await resetCursors();
    const again = await reconcileStorage(new Date(), { mode: "delete", driver: b.driver });
    expect(again).toMatchObject({ orphans: 1, removed: 0, queued: 0, held: 1 });
    expect(await db.storageCleanup.count({ where: { key: p("thumbs/U/stuck.jpg") } })).toBe(1);

    // The sweeper retries an orphan row like any other file row (no media to settle).
    await db.storageCleanup.update({ where: { id: rows[0].id }, data: { nextAt: ago(DAY) } });
    await runCleanups({ limit: 500 });
    expect((await db.storageCleanup.findUniqueOrThrow({ where: { id: rows[0].id } })).doneAt).not.toBeNull();
  });

  test("a page that is mostly orphans pauses deleting: this database may not own the bucket", async () => {
    const u = await owner();
    await media(u.id, `images/${u.id}/kept.jpg`);
    const b = bucket([obj(`images/${u.id}/kept.jpg`), ...[1, 2, 3, 4].map((n) => obj(`images/${u.id}/stray-${n}.jpg`))]);
    const r = await reconcileStorage(new Date(), { mode: "delete", driver: b.driver });
    expect(r).toMatchObject({ orphans: 4, removed: 0, queued: 0, paused: true });
    expect(b.map.size).toBe(5);
    expect((await storageEvents())[0].body).toContain("deleting paused");
  });

  test("a live row whose file is gone is reported and left as it is; off and list-less drivers do nothing", async () => {
    const u = await owner();
    const gone = await media(u.id, `videos/${u.id}/gone.mp4`, { createdAt: ago(DAY) });
    const binned = await media(u.id, `videos/${u.id}/binned.mp4`, { createdAt: ago(DAY), deletedAt: ago(DAY) });
    const b = bucket([]);
    const r = await reconcileStorage(new Date(), { mode: "report", driver: b.driver });
    expect(r.missing).toBeGreaterThanOrEqual(1);
    const body = (await storageEvents())[0].body!;
    expect(body).toContain(`media ${gone.id}`);
    expect(body).not.toContain(binned.id);
    expect(await db.media.findUniqueOrThrow({ where: { id: gone.id } })).toMatchObject({ status: "ready", deletedAt: null });

    expect(await reconcileStorage(new Date(), { mode: "off", driver: b.driver })).toMatchObject({ skipped: "off", listed: 0 });
    const { list: _drop, ...noList } = b.driver as unknown as Record<string, unknown>;
    expect(await reconcileStorage(new Date(), { mode: "delete", driver: noList as unknown as StorageDriver })).toMatchObject({ skipped: "driver" });
  });

  test("an orphan the bucket keeps refusing tells staff, in its own words", () => {
    const src = read("lib/account-cleanup.ts");
    expect(src).toContain('row.purpose === "orphan" && attempts >= CLEANUP_MAX_ATTEMPTS');
    expect(src).toContain("that no file row owns could not be removed");
  });

  test("wiring: the retention cron runs it bounded and never lets it break the run; report is the default", () => {
    const cron = read("app/api/cron/retention/route.ts");
    expect(cron).toContain('import { reconcileStorage } from "@/lib/storage/reconcile";');
    expect(cron).toMatch(/reconcileStorage\(new Date\(\), \{ budgetMs: 10_000 \}\)\.catch\(/);
    expect(read("lib/env.ts")).toContain('STORAGE_RECONCILE: z.enum(["off", "report", "delete"]).default("report")');
  });
});

/* ------------------------------------------------------------------ the draft sweep and the Clipper */

describe("R1508 the 3-day draft sweep leaves the Clipper's files and saved Vault originals alone (database)", () => {
  test("a saved Vault original stays, every carousel slide too; a failed or post-less save does not keep a file", async () => {
    const u = await owner();
    const old = { createdAt: ago(10 * DAY) };
    const first = await media(u.id, `images/${u.id}/slide-1.jpg`, old);
    const second = await media(u.id, `images/${u.id}/slide-2.jpg`, old);
    const failedSave = await media(u.id, `images/${u.id}/failed.jpg`, old);
    const noPost = await media(u.id, `images/${u.id}/no-post.jpg`, old);
    const x = await db.externalPost.create({ data: { ownerId: u.id, platform: "instagram", platformPostId: `p-${tag()}`, accountLabel: "@me", mediaType: "carousel", savedMediaId: first.id, savedFiles: JSON.stringify([first.id, second.id]) } });
    for (const m of [first, second]) await db.contentDownload.create({ data: { ownerId: u.id, externalPostId: x.id, mediaId: m.id, kind: "save_original", status: "ok" } });
    await db.contentDownload.create({ data: { ownerId: u.id, externalPostId: x.id, mediaId: failedSave.id, kind: "save_original", status: "failed" } });
    await db.contentDownload.create({ data: { ownerId: u.id, mediaId: noPost.id, kind: "save_original", status: "ok" } });
    await trashOrphanMedia(new Date());
    const del = async (id: string) => (await db.media.findUniqueOrThrow({ where: { id } })).deletedAt;
    expect(await del(first.id)).toBeNull();
    expect(await del(second.id)).toBeNull();
    expect(await del(failedSave.id)).not.toBeNull();
    expect(await del(noPost.id)).not.toBeNull();
  });

  test("a live job's video and a live rendered clip stay; a deleted job's video, discarded or deleted clips and plain unused files go to Trash", async () => {
    const u = await owner();
    const old = { createdAt: ago(10 * DAY) };
    const liveSrc = await media(u.id, `videos/${u.id}/live-src.mp4`, old);
    const goneSrc = await media(u.id, `videos/${u.id}/gone-src.mp4`, old);
    const liveClip = await media(u.id, `clips/${u.id}/live.mp4`, old);
    const discarded = await media(u.id, `clips/${u.id}/discarded.mp4`, old);
    const deletedClip = await media(u.id, `clips/${u.id}/deleted.mp4`, old);
    const plain = await media(u.id, `videos/${u.id}/plain.mp4`, old);
    await db.clipJob.create({ data: { ownerId: u.id, mediaId: liveSrc.id } });
    await db.clipJob.create({ data: { ownerId: u.id, mediaId: goneSrc.id, deletedAt: ago(DAY) } });
    const job = await db.clipJob.create({ data: { ownerId: u.id } });
    const clip = (mediaId: string, o: { status?: string; deletedAt?: Date } = {}) =>
      db.generatedClip.create({ data: { jobId: job.id, ownerId: u.id, start: 0, end: 50, title: "Hook", mediaId, renderStatus: "rendered", ...o } });
    await clip(liveClip.id);
    await clip(discarded.id, { status: "discarded" });
    await clip(deletedClip.id, { deletedAt: ago(DAY) });

    await trashOrphanMedia(new Date());
    const del = async (id: string) => (await db.media.findUniqueOrThrow({ where: { id } })).deletedAt;
    expect(await del(liveSrc.id)).toBeNull();
    expect(await del(liveClip.id)).toBeNull();
    expect(await del(goneSrc.id)).not.toBeNull();
    expect(await del(discarded.id)).not.toBeNull();
    expect(await del(deletedClip.id)).not.toBeNull();
    expect(await del(plain.id)).not.toBeNull();
  });
});
