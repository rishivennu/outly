/**
 * R1558: thumbnails on object storage. The server reads a short signed link with ffmpeg (no local path on R2), retries a
 * failed frame a bounded number of times through the queue, backfills recent videos with no picture, and the browser
 * shows why a card has no picture, retries a failed image once and recovers a missing one from the original.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as realStorage from "../lib/storage";
import type { StorageDriver } from "../lib/storage";
import * as realProbe from "../lib/media/probe";
import * as realQueue from "../lib/queue";
import { INPUT_FORMAT } from "../lib/clipper/render-core";
import {
  BACKFILL_CURSOR_KEY, THUMB_RETRY_DELAYS_MS, isJpeg, nextThumbKey, ownThumbKey, scrubLog, serverProbeArgs, serverThumbArgs, serverThumbAt,
  thumbFailKey, thumbRetryDelay, wantsServerThumb,
} from "../lib/media/thumb-core";
import { THUMB_LABELS, canRecoverThumb, thumbReason, thumbState } from "../lib/media/thumb-state";
import { backoffMs, bustUrl, claimOnce, createLimiter, RECOVER_KEY, retryableError, withBackoff } from "../lib/media/thumb-retry";
import { keyTag, previewPath } from "../lib/media/preview-core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("thumbState", () => {
  test("a picture is ready whatever else is true", () => {
    expect(thumbState({ thumbnailUrl: "/api/media/m/preview?part=thumb&v=1", status: "processing", originalGone: true })).toBe("ready");
    expect(thumbReason({ thumbnailUrl: "/x" })).toBeUndefined();
  });
  test("no picture: processing, failed, removed, document, missing", () => {
    expect(thumbState({ thumbnailUrl: null, status: "uploading", kind: "video" })).toBe("processing");
    expect(thumbState({ thumbnailUrl: null, status: "processing", kind: "video" })).toBe("processing");
    expect(thumbState({ thumbnailUrl: null, status: "failed", kind: "video" })).toBe("failed");
    expect(thumbState({ thumbnailUrl: null, status: "ready", originalGoneAt: new Date(), kind: "video" })).toBe("removed");
    expect(thumbState({ thumbnailUrl: null, status: "ready", originalGoneAt: "2026-01-01T00:00:00Z" })).toBe("removed");
    expect(thumbState({ thumbnailUrl: null, status: "ready", originalGone: true })).toBe("removed");
    expect(thumbState({ thumbnailUrl: null, status: "ready", kind: "document" })).toBe("document");
    expect(thumbState({ thumbnailUrl: null, status: "ready", kind: "video" })).toBe("missing");
    expect(thumbState({ thumbnailUrl: null, status: "uploaded", kind: "video" })).toBe("missing");
    expect(thumbState(null)).toBe("missing");
  });
  test("every reason has a short plain label", () => {
    expect(THUMB_LABELS).toEqual({ processing: "Preparing preview", missing: "No preview yet", failed: "Preview unavailable", removed: "Original removed", document: "Document" });
    for (const l of Object.values(THUMB_LABELS)) expect(l).not.toMatch(/[\u2013\u2014]/);
  });
  test("recovery is only for a ready video with no picture whose original is stored", () => {
    expect(canRecoverThumb({ id: "m1", thumbnailUrl: null, status: "ready", kind: "video" })).toBe(true);
    expect(canRecoverThumb({ id: "m1", thumbnailUrl: null, status: "ready", mimeType: "video/mp4" })).toBe(true);
    expect(canRecoverThumb({ id: "m1", thumbnailUrl: "/x", status: "ready", kind: "video" })).toBe(false);
    expect(canRecoverThumb({ id: "m1", thumbnailUrl: null, status: "ready", kind: "video", originalGone: true })).toBe(false);
    expect(canRecoverThumb({ id: "m1", thumbnailUrl: null, status: "processing", kind: "video" })).toBe(false);
    expect(canRecoverThumb({ id: "m1", thumbnailUrl: null, status: "ready", kind: "image" })).toBe(false);
    expect(canRecoverThumb({ id: "", thumbnailUrl: null, status: "ready", kind: "video" })).toBe(false);
    expect(canRecoverThumb(null)).toBe(false);
  });
});

describe("retry and backoff", () => {
  test("backoff doubles with at most 25% jitter", () => {
    expect([0, 1, 2].map((i) => backoffMs(i, 800, () => 0))).toEqual([800, 1600, 3200]);
    expect(backoffMs(1, 800, () => 1)).toBe(2000);
  });
  test("a refusal is final, a throttle, a server error or no answer is retried", () => {
    expect(retryableError({ status: 415 })).toBe(false);
    expect(retryableError({ status: 404 })).toBe(false);
    expect(retryableError({ status: 429 })).toBe(true);
    expect(retryableError({ status: 503 })).toBe(true);
    expect(retryableError(new TypeError("Failed to fetch"))).toBe(true);
    expect(retryableError(Object.assign(new Error("x"), { name: "AbortError" }))).toBe(false);
  });
  test("withBackoff tries 3 times with growing waits, then throws the last error", async () => {
    const waits: number[] = [];
    let n = 0;
    const err = await withBackoff(async () => {
      n++;
      throw { status: 500, n };
    }, { sleep: async (ms) => void waits.push(ms), rand: () => 0 }).catch((e) => e);
    expect(n).toBe(3);
    expect(err).toEqual({ status: 500, n: 3 });
    expect(waits).toEqual([800, 1600]);
  });
  test("withBackoff stops at once on a refusal and returns the first success", async () => {
    let n = 0;
    await withBackoff(async () => {
      n++;
      throw { status: 413 };
    }, { sleep: async () => {} }).catch(() => {});
    expect(n).toBe(1);
    let m = 0;
    expect(await withBackoff(async () => (++m < 2 ? Promise.reject({ status: 502 }) : "ok"), { sleep: async () => {} })).toBe("ok");
    expect(m).toBe(2);
  });
  test("the limiter runs at most two at once, in order", async () => {
    const limit = createLimiter(2);
    let live = 0;
    let most = 0;
    const order: number[] = [];
    await Promise.all([1, 2, 3, 4, 5].map((i) => limit(async () => {
      live++;
      most = Math.max(most, live);
      await new Promise((r) => setTimeout(r, 5));
      order.push(i);
      live--;
    })));
    expect(most).toBe(2);
    expect(order.length).toBe(5);
    await limit(async () => Promise.reject(new Error("one bad task"))).catch(() => {});
    expect(await limit(async () => "still runs")).toBe("still runs");
  });
  test("claimOnce: once per media per session, also without storage", () => {
    const box = new Map<string, string>();
    const store = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v) };
    expect(claimOnce(store, "m1", new Set())).toBe(true);
    expect(box.get(RECOVER_KEY("m1"))).toBe("1");
    expect(claimOnce(store, "m1", new Set())).toBe(false); // a reload in the same tab
    const seen = new Set<string>();
    expect(claimOnce(null, "m2", seen)).toBe(true);
    expect(claimOnce(null, "m2", seen)).toBe(false);
  });
  test("bustUrl adds a cache breaker to our paths only (a signed link would lose its signature)", () => {
    expect(bustUrl("/api/media/m/preview?part=thumb&v=abc", 35)).toBe("/api/media/m/preview?part=thumb&v=abc&r=z");
    expect(bustUrl("/sample/a.jpg", 35)).toBe("/sample/a.jpg?r=z");
    expect(bustUrl("https://bucket.example/x.jpg?X-Amz-Signature=1", 35)).toBe("https://bucket.example/x.jpg?X-Amz-Signature=1");
    expect(bustUrl("//cdn.example/x.jpg", 35)).toBe("//cdn.example/x.jpg");
    expect(bustUrl("blob:abc", 35)).toBe("blob:abc");
  });
});

describe("server thumbnail rules", () => {
  test("a signed link gets only network protocols and a read timeout; a path only file", () => {
    const url = "https://bucket.example/videos/u/a.mp4?sig=1";
    for (const args of [serverThumbArgs(url, 1), serverProbeArgs(url)]) {
      expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("http,https,tcp,tls,crypto");
      expect(args[args.indexOf("-f") + 1]).toBe(INPUT_FORMAT);
      expect(args).toContain("-rw_timeout");
    }
    for (const args of [serverThumbArgs("/data/a.mp4", 1), serverProbeArgs("/data/a.mp4")]) {
      expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("file");
      expect(args).not.toContain("-rw_timeout");
    }
    const t = serverThumbArgs(url, 1);
    expect(t.indexOf("-protocol_whitelist")).toBeLessThan(t.indexOf("-i"));
    expect(t.slice(-5)).toEqual(["-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"]);
  });
  test("frame time, JPEG check, retries", () => {
    expect(serverThumbAt(10)).toBe(1);
    expect(serverThumbAt(1.5)).toBe(0.5);
    expect(serverThumbAt(null)).toBe(1);
    expect(isJpeg(new Uint8Array([0xff, 0xd8, ...new Array(200).fill(1)]))).toBe(true);
    expect(isJpeg(new Uint8Array([0x89, 0x50, ...new Array(200).fill(1)]))).toBe(false);
    expect(isJpeg(new Uint8Array([0xff, 0xd8]))).toBe(false);
    expect(THUMB_RETRY_DELAYS_MS.length).toBe(3);
    expect([0, 1, 2, 3].map(thumbRetryDelay)).toEqual([30_000, 120_000, 600_000, null]);
  });
  test("a replaced thumbnail gets a new key, so the preview URL's v= tag changes", () => {
    const first = nextThumbKey("u1", "m1", null, 1000);
    expect(first).toBe("thumbs/u1/m1.jpg");
    const second = nextThumbKey("u1", "m1", first, 1000);
    expect(second).toBe("thumbs/u1/m1-rs.jpg");
    expect(previewPath("/api/media/m1/preview", "thumb", second)).not.toBe(previewPath("/api/media/m1/preview", "thumb", first));
    expect(keyTag(second)).not.toBe(keyTag(first));
    expect(ownThumbKey("u1", "m1", first)).toBe(true);
    expect(ownThumbKey("u1", "m1", second)).toBe(true);
    expect(ownThumbKey("u1", "m1", "thumbs/u1/clip-x.jpg")).toBe(false);
    expect(ownThumbKey("u1", "m1", "thumbs/u2/m1.jpg")).toBe(false);
    expect(ownThumbKey("u1", "m1", "thumbs/u1/m10.jpg")).toBe(false);
  });
  test("logs never carry a signed link or a path", () => {
    const line = scrubLog("Error opening input file https://bucket.example/videos/a.mp4?X-Amz-Signature=abc. at /srv/app/x.js C:\\app\\y");
    expect(line).not.toContain("bucket.example");
    expect(line).not.toContain("Signature");
    expect(line).not.toContain("/srv/app");
    expect(line).toContain("<url>");
  });
  test("which videos the server makes a picture for", () => {
    const v = { mimeType: "video/mp4", storageKey: "videos/u/a.mp4", thumbnailKey: null, deletedAt: null, originalGoneAt: null, status: "ready" };
    expect(wantsServerThumb(v)).toBe(true);
    expect(wantsServerThumb({ ...v, thumbnailKey: "thumbs/u/a.jpg" })).toBe(false);
    expect(wantsServerThumb({ ...v, mimeType: "image/png" })).toBe(false);
    expect(wantsServerThumb({ ...v, originalGoneAt: new Date() })).toBe(false);
    expect(wantsServerThumb({ ...v, deletedAt: new Date() })).toBe(false);
    expect(wantsServerThumb({ ...v, storageKey: "sample/a.mp4" })).toBe(false);
    expect(wantsServerThumb({ ...v, status: "failed" })).toBe(false);
  });
});

describe("source pins", () => {
  test("handlers: no local-path-only early return, bounded retries through the queue", () => {
    const h = src("lib/queue/handlers.ts");
    const thumb = h.slice(h.indexOf("async function videoThumbnail"), h.indexOf("async function clipRender"));
    expect(thumb).not.toContain("storage.localPath");
    expect(thumb).toContain("makeServerThumbnail(m)");
    expect(thumb).toContain("thumbRetryDelay(attempt)");
    expect(thumb).toContain('enqueue("VIDEO_THUMBNAIL", next, { delayMs: wait, jobId: `thumb-${m.id}-r${attempt + 1}` })');
    expect(thumb).toContain("markThumbFailed(m.id)");
    const proc = h.slice(h.indexOf("async function videoProcess"), h.indexOf("async function videoThumbnail"));
    expect(proc).toContain("probeStored(m.storageKey)");
    expect(proc).not.toContain("storage.localPath");
  });
  test("thumb-server reads a short signed link on object storage and stores with storage.put", () => {
    const s = src("lib/media/thumb-server.ts");
    expect(s).toContain("storage.signedUrl(key, THUMB_SOURCE_TTL_S)");
    expect(s).toContain('storage.put(key, stdout, "image/jpeg")');
    expect(s).toContain("withFfmpeg(");
    expect(s).toContain("thumbnailKey: null }, data: { thumbnailKey: key }");
    expect(s).not.toMatch(/"-protocol_whitelist", "[^"]*file,http/);
  });
  test("the simple probe stays file only (R1520)", () => {
    expect(src("lib/media/probe.ts").match(/"-protocol_whitelist", "file", "-f", "mov"/g)?.length).toBe(2);
  });
  test("the PUT route versions a replaced key and drops the old one", () => {
    const r = src("app/api/media/[id]/thumbnail/route.ts");
    expect(r).toContain("nextThumbKey(user.id, m.id, m.thumbnailKey)");
    expect(r).toContain("ownThumbKey(user.id, m.id, m.thumbnailKey)");
  });
  test("the sweep backfills on the housekeeping slot, never fatal", () => {
    expect(src("app/api/cron/sweep/route.ts")).toContain('plan.housekeeping ? await import("@/lib/media/thumb-server").then((m) => m.backfillThumbnails(now)).catch(');
  });
  test("Thumb: onError retries once past the cache, then a labelled fallback, never a bare skeleton", () => {
    const t = src("components/shared/Thumb.tsx");
    expect(t).toContain("onError={onError}");
    expect(t).toContain("setShown(bustUrl(src))");
    expect(t).toContain("reason?: ThumbReason");
    expect(t).toContain("THUMB_LABELS[reason]");
    expect(t).not.toContain('"skeleton absolute inset-0"');
    expect(t).toContain("motion-reduce:animate-none");
  });
  test("useThumbRecovery: visible cards only, two at a time, once a session, through api()", () => {
    const u = src("components/shared/useThumbRecovery.ts");
    expect(u).toContain("new IntersectionObserver(");
    expect(u).toContain("RECOVER_CONCURRENCY = 2");
    expect(u).toContain("claimOnce(sessionStore(), id, seen)");
    expect(u).toContain("directSrc(mediaPreviewBase(id))");
    expect(u).toContain('v.preload = "metadata"');
    expect(u).toContain('v.crossOrigin = "anonymous"');
    expect(u).toMatch(/api<[^>]*>\(`\/api\/media\/\$\{encodeURIComponent\(id\)\}\/thumbnail`, \{ method: "PUT"/);
    expect(u).not.toMatch(/fetch\([^)]*thumbnail/);
  });
  test("BulkPlanner sends the poster with retries, even with no duration", () => {
    const b = src("components/create/BulkPlanner.tsx");
    expect(b).toContain("if (!r.media || (!r.duration && !r.poster) || synced.current.has(r.media.id)) continue;");
    expect(b).toContain('await withBackoff(() => api(`/api/media/${id}/thumbnail`, { method: "PUT"');
    expect(b).not.toContain("/* a nicety: the calendar falls back to a plain tile */");
  });
});

/* ---------------- DB: the job's retries and the backfill ---------------- */

const g = globalThis as unknown as { __r1193Storage?: StorageDriver; __queueBackend?: unknown };
const proxied = new Proxy(realStorage.storage, { get: (t, k) => Reflect.get(g.__r1193Storage ?? t, k) });
mock.module("../lib/storage", () => ({ ...realStorage, storage: proxied }));
// A binary that is not there: execFile fails like an unreadable source would, and the job must retry, not throw.
mock.module("../lib/media/probe", () => ({ ...realProbe, ffmpegTools: async () => ({ ffmpeg: "outlly-r1558-missing-ffmpeg", ffprobe: null }) }));

const put: string[] = [];
const bucket = {
  // Object storage: no localPath.
  signedUrl: async (key: string) => `https://bucket.example/${key}?sig=1`,
  put: async (key: string) => (put.push(key), { size: 1 }),
  remove: async () => {},
} as unknown as StorageDriver;
const queued: { name: string; data: Record<string, unknown>; opts?: { delayMs?: number; jobId?: string } }[] = [];
let db: typeof import("../lib/db").db;
let runJob: typeof import("../lib/queue/handlers").runJob;
let backfillThumbnails: typeof import("../lib/media/thumb-server").backfillThumbnails;
let sourceInput: typeof import("../lib/media/thumb-server").sourceInput;
let previousBackend: unknown;
let userId = "";
const warn = console.warn;
const warned: string[] = [];

beforeAll(async () => {
  g.__r1193Storage = bucket;
  previousBackend = g.__queueBackend;
  console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(" "));
  ({ db } = await import("../lib/db"));
  ({ runJob } = await import("../lib/queue/handlers"));
  ({ backfillThumbnails, sourceInput } = await import("../lib/media/thumb-server"));
  const u = await db.user.create({ data: { name: "Thumbs", email: `r1558-thumbs-${Date.now()}@test.dev`, passwordHash: "x" } });
  userId = u.id;
}, 60_000);
afterAll(() => {
  if (g.__r1193Storage === bucket) g.__r1193Storage = undefined;
  g.__queueBackend = previousBackend;
  console.warn = warn;
  mock.module("../lib/queue", () => realQueue);
  mock.module("../lib/media/probe", () => realProbe);
});

const video = (o: Record<string, unknown> = {}) =>
  db.media.create({ data: { userId, originalFilename: "a.mp4", storageKey: `videos/${userId}/${Math.random().toString(36).slice(2)}.mp4`, mimeType: "video/mp4", size: 10, status: "ready", ...o } });

const recorder = { add: async (name: string, data: Record<string, unknown>, opts?: { delayMs?: number; jobId?: string }) => void queued.push({ name, data, opts }) };

describe("server job and backfill (object storage)", () => {
  // Other files swap the queue backend and the storage driver in their own hooks: take both back before each test.
  beforeEach(() => {
    g.__queueBackend = recorder;
    g.__r1193Storage = bucket;
    mock.module("../lib/queue", () => ({ ...realQueue, enqueue: recorder.add }));
    mock.module("../lib/media/probe", () => ({ ...realProbe, ffmpegTools: async () => ({ ffmpeg: "outlly-r1558-missing-ffmpeg", ffprobe: null }) }));
  });
  test("no local path: ffmpeg gets a signed https link", async () => {
    expect(await sourceInput("videos/u/a.mp4")).toBe("https://bucket.example/videos/u/a.mp4?sig=1");
  });
  test("a failed frame is retried through the queue with a delay, then given up and marked", async () => {
    const m = await video();
    queued.length = 0;
    await runJob("VIDEO_THUMBNAIL", { mediaId: m.id });
    expect(queued).toEqual([{ name: "VIDEO_THUMBNAIL", data: { mediaId: m.id, attempt: 1 }, opts: { delayMs: 30_000, jobId: `thumb-${m.id}-r1` } }]);
    expect(warned.some((l) => l.startsWith(`[VIDEO_THUMBNAIL] ${m.id} try 1 failed`))).toBe(true);
    expect(warned.join("\n")).not.toContain("bucket.example");
    queued.length = 0;
    await runJob("VIDEO_THUMBNAIL", { mediaId: m.id, attempt: 3 } as { mediaId: string });
    expect(queued).toEqual([]);
    expect(await db.setting.findUnique({ where: { key: thumbFailKey(m.id) } })).not.toBeNull();
    expect((await db.media.findUnique({ where: { id: m.id } }))?.thumbnailKey).toBeNull();
    expect(put).toEqual([]);
  });
  test("a video that has a picture, is removed or is a photo gets no job", async () => {
    queued.length = 0;
    for (const m of [await video({ thumbnailKey: "thumbs/u/x.jpg" }), await video({ originalGoneAt: new Date() }), await video({ mimeType: "image/jpeg" })]) await runJob("VIDEO_THUMBNAIL", { mediaId: m.id });
    expect(queued).toEqual([]);
  });
  test("backfill: a few per run, oldest first, skips given-up and old videos, day-stable job ids, wraps", async () => {
    await db.media.deleteMany({ where: { userId } });
    // The test database is shared with other files: this run's clock sits ahead of their rows and the cursor starts
    // just before this test's own, so only these are in reach until it wraps.
    const now = new Date(Date.now() + 30 * 86_400_000);
    const at = (minAgo: number) => new Date(now.getTime() - minAgo * 60_000);
    await db.setting.upsert({ where: { key: BACKFILL_CURSOR_KEY }, create: { key: BACKFILL_CURSOR_KEY, value: at(55).toISOString() }, update: { value: at(55).toISOString() } });
    const a = await video({ createdAt: at(50) });
    const b = await video({ createdAt: at(40) });
    const gaveUp = await video({ createdAt: at(30) });
    const c = await video({ createdAt: at(20) });
    await video({ createdAt: new Date(now.getTime() - 61 * 86_400_000) });
    await video({ createdAt: at(10), thumbnailKey: "thumbs/u/y.jpg" });
    await video({ createdAt: at(10), deletedAt: new Date() });
    await video({ createdAt: at(10), status: "processing" });
    await video({ createdAt: at(10), storageKey: "sample/x.mp4" });
    await db.setting.create({ data: { key: thumbFailKey(gaveUp.id), value: "x" } });
    const day = Math.floor(now.getTime() / 86_400_000);
    queued.length = 0;
    expect(await backfillThumbnails(now)).toBe(2);
    expect(queued.map((q) => q.opts?.jobId)).toEqual([`thumb-fill-${a.id}-${day}`, `thumb-fill-${b.id}-${day}`]);
    queued.length = 0;
    expect(await backfillThumbnails(now)).toBe(1);
    expect(queued.map((q) => q.data.mediaId)).toEqual([c.id]);
    queued.length = 0;
    expect(await backfillThumbnails(now)).toBe(0); // end of the window: the cursor goes back to its start
    expect((await db.setting.findUnique({ where: { key: BACKFILL_CURSOR_KEY } }))?.value).toBe(new Date(now.getTime() - 60 * 86_400_000).toISOString());
  });
});
