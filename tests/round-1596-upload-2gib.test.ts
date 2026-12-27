/**
 * R1596: files of 2 GiB and more on the direct (R2/S3 multipart) path. UploadSession.fileSize is an Int, so the
 * exact size lives in fileSizeBytes; the session, its part checks and the stitch use that. A session that can't be
 * written leaves no multipart upload and no "uploading" hold behind.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realStorage from "../lib/storage";
import { s3Driver, type StorageDriver } from "../lib/storage";
import { sessionBytes, validParts } from "../lib/media/upload-session";
import { startFakeS3 } from "./helpers/fake-s3";

const g = globalThis as unknown as { __shellUser?: unknown; __r1596Storage?: StorageDriver; __queueBackend?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__shellUser !== undefined ? g.__shellUser : realGetCurrentUser()) }));
const proxied = new Proxy(realStorage.storage, { get: (t, k) => Reflect.get(g.__r1596Storage ?? t, k) });
mock.module("../lib/storage", () => ({ ...realStorage, storage: proxied }));

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const INT_MAX = 2_147_483_647;

describe("session size past 2 GiB", () => {
  test("sessionBytes prefers the exact BigInt column and falls back to the Int", () => {
    expect(sessionBytes({ fileSize: INT_MAX, fileSizeBytes: BigInt(3 * GiB) })).toBe(3 * GiB);
    expect(sessionBytes({ fileSize: 11 * MiB, fileSizeBytes: null })).toBe(11 * MiB);
    expect(sessionBytes({ fileSize: 11 * MiB })).toBe(11 * MiB);
  });
  test("the last part of a 3 GiB file checks against the exact size, not the clamped one", () => {
    const s = { id: "s", fileSize: INT_MAX, fileSizeBytes: BigInt(3 * GiB + 5), chunkSize: 16 * MiB, totalParts: Math.ceil((3 * GiB + 5) / (16 * MiB)) };
    expect(s.totalParts).toBe(193);
    expect(validParts(s, [{ n: 193, etag: '"e"', size: 5 }])).toHaveLength(1);
    expect(validParts(s, [{ n: 192, etag: '"e"', size: 16 * MiB }])).toHaveLength(1);
  });
});

describe("init and sign against an R2 stand-in", () => {
  const fake = startFakeS3({ accessKeyId: "ak", secret: "sk", bucket: "b" });
  const r2 = s3Driver({ endpoint: fake.url, bucket: "b", accessKeyId: "ak", secretAccessKey: "sk", region: "auto" }, "r2", 16 * MiB, 900);
  let db: typeof import("../lib/db").db;
  let direct: typeof import("../app/api/media/direct/route");
  let parts: typeof import("../app/api/media/direct/parts/route");
  let savedFetch: typeof fetch;
  let n = 0;
  beforeAll(async () => {
    savedFetch = globalThis.fetch;
    globalThis.fetch = Bun.fetch as typeof fetch;
    g.__r1596Storage = r2;
    db = (await import("../lib/db")).db;
    direct = await import("../app/api/media/direct/route");
    parts = await import("../app/api/media/direct/parts/route");
  }, 60_000);
  afterAll(() => {
    globalThis.fetch = savedFetch;
    g.__r1596Storage = undefined;
    g.__shellUser = undefined;
    fake.stop();
  });
  const call = async (r: { POST: (req: NextRequest, ctx: never) => Promise<Response> }, path: string, body: unknown) => {
    const res = await r.POST(new NextRequest(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost" } }), {} as never);
    return { status: res.status, j: (await res.json()) as Record<string, any> };
  };
  async function signIn() {
    const u = await db.user.create({ data: { name: `Big ${++n}`, email: `r1596-big-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
    g.__shellUser = { ...u, actor: null, role: "owner", joinedAt: u.createdAt, scope: null };
    return u;
  }
  /** Free's monthly allowance is 2 GiB, so the bigger files go up on a paid plan with no storage cap. */
  async function signInPaid() {
    const u = await signIn();
    const p = await db.plan.upsert({ where: { slug: "t1596-big" }, create: { slug: "t1596-big", name: "Big", priceMinor: 100, storageMb: 0, state: "hidden" }, update: {} });
    await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "test", currentPeriodEnd: new Date(Date.now() + 30 * 864e5) } });
    return u;
  }

  for (const size of [2 * GiB, 3 * GiB + 5, 4 * GiB]) {
    test(`a ${(size / GiB).toFixed(2)} GiB init makes a session with the exact size, and its last part signs`, async () => {
      await signInPaid();
      const r = await call(direct, "/api/media/direct", { name: "huge.mp4", type: "video/mp4", size, fingerprint: "huge.mp4:1:aa" });
      expect(r.status).toBe(201);
      expect(r.j.mode).toBe("multipart");
      const total = Math.ceil(size / (16 * MiB));
      expect(r.j.parts).toBe(total);
      const s = await db.uploadSession.findUniqueOrThrow({ where: { mediaId: r.j.mediaId } });
      expect(s.fileSize).toBe(Math.min(size, INT_MAX));
      expect(Number(s.fileSizeBytes)).toBe(size);
      const m = await db.media.findUniqueOrThrow({ where: { id: r.j.mediaId } });
      expect(Number(m.sizeBytes)).toBe(size);
      const p = await call(parts, "/api/media/direct/parts", { mediaId: r.j.mediaId, uploadId: r.j.uploadId, parts: [total], done: [{ n: total, etag: '"x"', size: size - 16 * MiB * (total - 1) }] });
      expect(p.status).toBe(200);
      expect(Object.keys(p.j.urls)).toEqual([String(total)]);
      expect((await db.uploadSession.findUniqueOrThrow({ where: { id: s.id } })).completedParts).toBe(1);
    });
  }

  test("a session that can't be written aborts the multipart and releases the hold", async () => {
    await signIn();
    const before = new Set(fake.uploads.keys());
    const real = db.uploadSession.create;
    (db.uploadSession as { create: unknown }).create = async () => {
      throw new Error("db down");
    };
    try {
      const r = await call(direct, "/api/media/direct", { name: "x.mp4", type: "video/mp4", size: 40 * MiB });
      expect(r.status).toBe(500);
    } finally {
      (db.uploadSession as { create: unknown }).create = real;
    }
    const made = [...fake.uploads.keys()].filter((k) => !before.has(k));
    expect(made.every((k) => !fake.uploads.has(k))).toBe(true);
    const m = await db.media.findFirstOrThrow({ where: { userId: (g.__shellUser as { id: string }).id }, orderBy: { createdAt: "desc" } });
    expect(m.status).toBe("failed");
  });
});
