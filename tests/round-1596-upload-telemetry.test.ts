/**
 * R1596: upload telemetry (x-upload-id, `t` on /complete, the beacon route) and reuse of a file already in the
 * library, against the in-memory S3 stand-in. Telemetry never fails an upload and never keeps a raw user agent.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realStorage from "../lib/storage";
import { s3Driver, type StorageDriver } from "../lib/storage";
import { cleanTelemetry, TELEMETRY_MAX_BODY } from "../lib/media/upload-telemetry";
import { startFakeS3 } from "./helpers/fake-s3";

const g = globalThis as unknown as { __shellUser?: unknown; __r1596Storage?: StorageDriver; __queueBackend?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__shellUser !== undefined ? g.__shellUser : realGetCurrentUser()) }));
const proxied = new Proxy(realStorage.storage, { get: (t, k) => Reflect.get(g.__r1596Storage ?? t, k) });
mock.module("../lib/storage", () => ({ ...realStorage, storage: proxied }));

const MiB = 1024 * 1024;
const ANDROID_CHROME = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

describe("cleanTelemetry", () => {
  test("keeps each good field and drops each bad one", () => {
    expect(cleanTelemetry({ effectiveType: "4g", downlinkMbps: 9.5, retries: 3, concStart: 0, saveData: "yes", stalls: -1, phaseMs: { upload: 1200, init: "x", nope: 5 }, extra: 1 })).toEqual({ effectiveType: "4g", downlinkMbps: 9.5, retries: 3, phaseMs: { upload: 1200 } });
  });
  test("anything that is not an object gives nothing, and never throws", () => {
    for (const v of [null, undefined, 5, "t", [1, 2], { phaseMs: [1] }, { phaseMs: null }]) expect(cleanTelemetry(v)).toEqual({});
  });
});

describe("against an R2 stand-in", () => {
  const fake = startFakeS3({ accessKeyId: "ak", secret: "sk", bucket: "b" });
  const r2 = s3Driver({ endpoint: fake.url, bucket: "b", accessKeyId: "ak", secretAccessKey: "sk", region: "auto" }, "r2", 5 * MiB, 900);
  let db: typeof import("../lib/db").db;
  let direct: typeof import("../app/api/media/direct/route");
  let parts: typeof import("../app/api/media/direct/parts/route");
  let complete: typeof import("../app/api/media/direct/complete/route");
  let beacon: typeof import("../app/api/media/direct/telemetry/route");
  let v1: typeof import("../lib/api-v1-schemas");
  let savedFetch: typeof fetch;
  let savedQueue: unknown;
  let n = 0;
  beforeAll(async () => {
    savedFetch = globalThis.fetch;
    globalThis.fetch = Bun.fetch as typeof fetch;
    savedQueue = g.__queueBackend;
    g.__queueBackend = { add: async () => {} };
    g.__r1596Storage = r2;
    db = (await import("../lib/db")).db;
    direct = await import("../app/api/media/direct/route");
    parts = await import("../app/api/media/direct/parts/route");
    complete = await import("../app/api/media/direct/complete/route");
    beacon = await import("../app/api/media/direct/telemetry/route");
    v1 = await import("../lib/api-v1-schemas");
  }, 60_000);
  afterAll(() => {
    globalThis.fetch = savedFetch;
    g.__queueBackend = savedQueue;
    g.__r1596Storage = undefined;
    g.__shellUser = undefined;
    fake.stop();
  });

  type R = { POST: (req: NextRequest, ctx: never) => Promise<Response> };
  const call = async (r: R, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const req = new NextRequest(`http://localhost${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost", "x-forwarded-for": `10.96.0.${n}`, ...headers } });
    const res = await r.POST(req, {} as never);
    return { status: res.status, j: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  async function signIn() {
    const u = await db.user.create({ data: { name: `Tel ${++n}`, email: `r1596-tel-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
    g.__shellUser = { ...u, actor: null, role: "owner", joinedAt: u.createdAt, scope: null };
    return u;
  }
  const SIZE = 11 * MiB;
  const video = () => {
    const b = Buffer.alloc(SIZE, 7);
    b.write("ftypisom", 4, "latin1");
    return b;
  };
  const FP = "clip.mp4:11534336:0123456789abcdef01234567";
  const H = (id: string) => ({ "x-upload-id": id, "user-agent": ANDROID_CHROME, "cf-ipcountry": "IN", "x-outlly-shell": "pwa" });

  /** Init, every part, /complete: the whole upload, as the studio does it. */
  async function upload(id: string, t: unknown, fingerprint = FP) {
    const data = video();
    const up = await call(direct, "/api/media/direct", { name: "clip.mp4", type: "video/mp4", size: SIZE, fingerprint, source: "bulk" }, H(id));
    expect(up.status).toBe(201);
    const s = await call(parts, "/api/media/direct/parts", { mediaId: up.j.mediaId, uploadId: up.j.uploadId, parts: [1, 2, 3] }, H(id));
    const done: { n: number; etag: string; size: number }[] = [];
    for (const k of [1, 2, 3]) {
      const body = data.subarray((k - 1) * 5 * MiB, Math.min(SIZE, k * 5 * MiB));
      const r = await fetch(s.j.urls[k], { method: "PUT", body });
      done.push({ n: k, etag: r.headers.get("etag")!, size: body.length });
    }
    await call(parts, "/api/media/direct/parts", { mediaId: up.j.mediaId, uploadId: up.j.uploadId, parts: [], done: done.slice(0, 1) }, H(id));
    const c = await call(complete, "/api/media/direct/complete", { mediaId: up.j.mediaId, uploadId: up.j.uploadId, done: done.slice(1), t }, H(id));
    return { up, c };
  }

  test("init + complete write one row: device from headers, the client's figures, server timings; no raw user agent", async () => {
    const u = await signIn();
    const { up, c } = await upload("job-aaaa-0001", { effectiveType: "3g", downlinkMbps: 1.4, retries: 2, concStart: 3, concMax: 4, phaseMs: { upload: 400_000 }, bogus: "x", stalls: "many" });
    expect(c.status).toBe(200);
    const rows = await db.uploadTelemetry.findMany({ where: { userId: u.id } });
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r).toMatchObject({ correlationId: "job-aaaa-0001", mediaId: up.j.mediaId, sessionId: up.j.sessionId, mode: "multipart", source: "bulk", platform: "pwa", browser: "Chrome", os: "Android", deviceClass: "phone", country: "IN", effectiveType: "3g", downlinkMbps: 1.4, retries: 2, concStart: 3, concMax: 4, uploadMs: 400_000, status: "ok", parts: 3, partSize: 5 * MiB, stalls: null });
    expect(Number(r.bytes)).toBe(SIZE);
    expect(r.serverCompleteMs).toBeGreaterThanOrEqual(0);
    expect(r.serverFirstPartMs).toBeGreaterThanOrEqual(0);
    expect(r.finishedAt).toBeInstanceOf(Date);
    const flat = JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    expect(flat).not.toContain("Pixel");
    expect(flat).not.toContain("clip.mp4");
    expect((await db.uploadSession.findUniqueOrThrow({ where: { mediaId: up.j.mediaId } })).firstPartAt).toBeInstanceOf(Date);
  });

  test("no x-upload-id (Android, older web): still one row, keyed by the media id", async () => {
    const u = await signIn();
    const r = await call(direct, "/api/media/direct", { name: "a.mp4", type: "video/mp4", size: SIZE }, { "x-upload-id": "bad id!", "user-agent": ANDROID_CHROME });
    expect(r.status).toBe(201);
    const row = await db.uploadTelemetry.findFirstOrThrow({ where: { userId: u.id } });
    expect(row.correlationId).toBe(`m:${r.j.mediaId}`);
    expect(row.platform).toBe("web");
  });

  test("bad telemetry never fails a completion", async () => {
    await signIn();
    const { c } = await upload("job-aaaa-0002", "not an object");
    expect(c.status).toBe(200);
  });

  test("a replayed complete (a retry, a second tab) never downgrades an ok row or overwrites its server time", async () => {
    const u = await signIn();
    const { up } = await upload("job-replay-0001", { phaseMs: { upload: 900 } });
    const first = await db.uploadTelemetry.findFirstOrThrow({ where: { userId: u.id } });
    expect(first.status).toBe("ok");
    await db.media.update({ where: { id: up.j.mediaId }, data: { status: "failed" } });
    const again = await call(complete, "/api/media/direct/complete", { mediaId: up.j.mediaId, uploadId: up.j.uploadId, done: [], t: { phaseMs: { upload: 5 } } }, H("job-replay-0001"));
    expect(again.status).toBe(200);
    expect(again.j.replay).toBeUndefined();
    const after = await db.uploadTelemetry.findFirstOrThrow({ where: { userId: u.id } });
    expect(after).toMatchObject({ status: "ok", failureCode: null, serverCompleteMs: first.serverCompleteMs, uploadMs: 900 });
  });
  test("telemetryComplete itself skips a row that is already ok", async () => {
    const u = await signIn();
    const { up } = await upload("job-replay-0002", {});
    const tel = await import("../lib/media/upload-telemetry-server");
    await tel.telemetryComplete(u.id, tel.uploadCtx({ headers: new Headers({ "x-upload-id": "job-replay-0002" }) }), { mediaId: up.j.mediaId, t: {}, serverMs: 1, ok: false, failureCode: "NOT_VIDEO" });
    expect((await db.uploadTelemetry.findFirstOrThrow({ where: { userId: u.id } })).status).toBe("ok");
  });
  test("uploadCtx never throws: headers that blow up give a blank context", async () => {
    const tel = await import("../lib/media/upload-telemetry-server");
    const bad = { headers: { get: () => { throw new Error("boom"); } } };
    expect(tel.uploadCtx(bad)).toEqual({ correlationId: null, platform: "unknown", browser: "unknown", os: "unknown", deviceClass: "unknown", appVersion: null, country: null });
  });

  describe("reuse", () => {
    test("past 2 GiB the answer carries the exact size as a Number (mediaView's Int is clamped)", async () => {
      const u = await signIn();
      const GiB3 = 3 * 1024 * MiB;
      const m = await db.media.create({ data: { userId: u.id, storageKey: `videos/${u.id}/big.mp4`, originalFilename: "big.mp4", mimeType: "video/mp4", size: 2_147_483_647, sizeBytes: BigInt(GiB3), status: "ready", fingerprint: FP } });
      const r = await call(direct, "/api/media/direct", { name: "big.mp4", type: "video/mp4", size: GiB3, fingerprint: FP, reuse: true });
      expect(r.status).toBe(200);
      expect(r.j.reuse).toBe(m.id);
      expect(r.j.media.size).toBe(GiB3);
      const { exactView } = await import("../lib/media/upload-server");
      expect((await exactView(m)).size).toBe(GiB3);
    });
    test("asked for, the same ready file is handed back: nothing reserved, no new row", async () => {
      const u = await signIn();
      const { up } = await upload("job-reuse-0001", {});
      await db.media.update({ where: { id: up.j.mediaId }, data: { status: "ready" } });
      const before = await db.media.count({ where: { userId: u.id } });
      const r = await call(direct, "/api/media/direct", { name: "clip.mp4", type: "video/mp4", size: SIZE, fingerprint: FP, reuse: true });
      expect(r.status).toBe(200);
      expect(r.j.reuse).toBe(up.j.mediaId);
      expect(r.j.media.id).toBe(up.j.mediaId);
      expect(await db.media.count({ where: { userId: u.id } })).toBe(before);
    });
    test("not asked, other size, weak fingerprint, not ready, in Trash, or someone else's: a fresh upload", async () => {
      const u = await signIn();
      const { up } = await upload("job-reuse-0002", {});
      const fresh = async (b: Record<string, unknown>) => (await call(direct, "/api/media/direct", { name: "clip.mp4", type: "video/mp4", size: SIZE, fingerprint: FP, reuse: true, ...b })).status;
      expect(await fresh({})).toBe(201); // still processing, not ready
      await db.media.update({ where: { id: up.j.mediaId }, data: { status: "ready" } });
      expect(await fresh({ reuse: undefined })).toBe(201);
      expect(await fresh({ size: SIZE + 1 })).toBe(201);
      await db.media.update({ where: { id: up.j.mediaId }, data: { fingerprint: "clip.mp4:11534336" } });
      expect(await fresh({ fingerprint: "clip.mp4:11534336" })).toBe(201);
      await db.media.update({ where: { id: up.j.mediaId }, data: { fingerprint: FP, deletedAt: new Date() } });
      expect(await fresh({})).toBe(201);
      await db.media.update({ where: { id: up.j.mediaId }, data: { deletedAt: null } });
      await signIn();
      expect(await fresh({})).toBe(201);
      void u;
    });
    test("the public API's init and complete shapes are unchanged", () => {
      expect(v1.uploadCreateBody.safeParse({ name: "a.mp4", type: "video/mp4", size: 1, reuse: true }).success).toBe(false);
      expect(v1.uploadCompleteBody.safeParse({ t: {} }).success).toBe(false);
    });
  });

  describe("beacon route", () => {
    const send = (body: unknown, id = "job-beacon-001", extra: Record<string, string> = {}) => call(beacon, "/api/media/direct/telemetry", body, { ...H(id), "content-type": "text/plain;charset=UTF-8", ...extra });
    test("a failure is recorded on the job's row; a late failure never downgrades a finished upload", async () => {
      const u = await signIn();
      const r = await call(direct, "/api/media/direct", { name: "a.mp4", type: "video/mp4", size: SIZE }, H("job-beacon-001"));
      expect((await send({ mediaId: r.j.mediaId, event: "paused" })).status).toBe(202);
      expect((await send({ mediaId: r.j.mediaId, event: "failed", failureCode: "STALLED", t: { stalls: 2 } })).status).toBe(202);
      let row = await db.uploadTelemetry.findFirstOrThrow({ where: { userId: u.id } });
      expect(row).toMatchObject({ status: "failed", failureCode: "STALLED", stalls: 2, pauses: 1 });
      const { up } = await upload("job-beacon-002", {});
      expect((await send({ mediaId: up.j.mediaId, event: "failed", failureCode: "NETWORK" }, "job-beacon-002")).status).toBe(202);
      expect((await send({ mediaId: up.j.mediaId, event: "ready", t: { phaseMs: { ready: 900 } } }, "job-beacon-002")).status).toBe(202);
      row = await db.uploadTelemetry.findFirstOrThrow({ where: { userId: u.id, correlationId: "job-beacon-002" } });
      expect(row).toMatchObject({ status: "ok", failureCode: null, readyMs: 900 });
    });
    test("a failure before init (no media) gets its own row with the size", async () => {
      const u = await signIn();
      expect((await send({ event: "failed", failureCode: "HTTP_503", size: 5000, source: "agent" }, "job-beacon-003")).status).toBe(202);
      expect(await db.uploadTelemetry.findFirstOrThrow({ where: { userId: u.id } })).toMatchObject({ status: "failed", source: "agent", mediaId: null });
    });
    test("someone else's media id writes nothing and says nothing", async () => {
      await signIn();
      const r = await call(direct, "/api/media/direct", { name: "a.mp4", type: "video/mp4", size: SIZE });
      const other = await signIn();
      expect((await send({ mediaId: r.j.mediaId, event: "failed" }, "job-beacon-004")).status).toBe(202);
      expect(await db.uploadTelemetry.count({ where: { userId: other.id } })).toBe(0);
    });
    test("not JSON or a bad shape is a 400; over 8 KB a 413; signed out a 401", async () => {
      await signIn();
      expect((await send("{nope")).status).toBe(400);
      expect((await send({ event: "exploded" })).status).toBe(400);
      expect((await send({ event: "failed", failureCode: "x".repeat(TELEMETRY_MAX_BODY) })).status).toBe(413);
      g.__shellUser = null;
      expect((await send({ event: "failed" })).status).toBe(401);
    });
  });
});
