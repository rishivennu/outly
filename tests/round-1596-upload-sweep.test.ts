/**
 * R1596: the direct-upload sweep. It takes 100 rows a call, judges an oversize object against the exact BigInt size
 * (past 2 GiB the Int column is clamped), and closes sessions left open after their Media moved on.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as realStorage from "../lib/storage";
import type { StorageDriver } from "../lib/storage";

const g = globalThis as unknown as { __r1596Storage?: StorageDriver; __queueBackend?: unknown };
const proxied = new Proxy(realStorage.storage, { get: (t, k) => Reflect.get(g.__r1596Storage ?? t, k) });
mock.module("../lib/storage", () => ({ ...realStorage, storage: proxied }));

const GiB = 1024 ** 3;
const INT_MAX = 2_147_483_647;
const sizes = new Map<string, number>();
const aborted: Array<[string, string]> = [];
const removed: string[] = [];
const fake = {
  stat: async (k: string) => (sizes.has(k) ? { size: sizes.get(k)! } : null),
  remove: async (k: string) => void removed.push(k),
  multipart: { abort: async (k: string, id: string) => void aborted.push([k, id]) },
} as unknown as StorageDriver;

describe("sweepDirectUploads (R1596)", () => {
  let db: typeof import("../lib/db").db;
  let h: typeof import("../lib/queue/handlers");
  let saved: unknown;
  let n = 0;
  beforeAll(async () => {
    saved = g.__queueBackend;
    g.__queueBackend = { add: async () => {} };
    g.__r1596Storage = fake;
    ({ db } = await import("../lib/db"));
    h = await import("../lib/queue/handlers");
  }, 60_000);
  afterAll(() => {
    g.__queueBackend = saved;
    g.__r1596Storage = undefined;
  });

  const user = () => db.user.create({ data: { name: `W ${++n}`, email: `w1596-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  async function media(status: string, ageMs: number, size = 64, sizeBytes?: bigint) {
    const u = await user();
    return db.media.create({
      data: { userId: u.id, storageKey: `videos/${u.id}/d-${n}.mp4`, originalFilename: "a.mp4", mimeType: "video/mp4", size, sizeBytes, status, createdAt: new Date(Date.now() - ageMs) },
    });
  }
  async function session(m: { id: string; userId: string; storageKey: string }, status: string, idleMs: number) {
    return db.uploadSession.create({
      data: {
        userId: m.userId, mediaId: m.id, objectKey: m.storageKey, uploadId: `up-${m.id}`, originalFilename: "a.mp4", fileSize: 64,
        contentType: "video/mp4", chunkSize: 16, totalParts: 4, status, expiresAt: new Date(Date.now() + 3600_000), updatedAt: new Date(Date.now() - idleMs),
      },
    });
  }
  const sess = async (id: string) => (await db.uploadSession.findUniqueOrThrow({ where: { id } })).status;
  const mstatus = async (id: string) => (await db.media.findUniqueOrThrow({ where: { id } })).status;
  const hour = 3600_000;

  test("a session still open on a failed Media is aborted, and its multipart upload with it", async () => {
    const m = await media("failed", 2 * hour);
    const s = await session(m, "uploading", hour);
    await h.sweepDirectUploads();
    expect(await sess(s.id)).toBe("aborted");
    expect(aborted).toContainEqual([m.storageKey, s.uploadId]);
  });
  test("a session left finalizing on a processing or ready Media is closed as completed, with no abort", async () => {
    for (const st of ["processing", "ready"]) {
      const m = await media(st, 2 * hour);
      const s = await session(m, "finalizing", hour);
      await h.sweepDirectUploads();
      expect(await sess(s.id)).toBe("completed");
      expect(aborted.some(([k]) => k === m.storageKey)).toBe(false);
    }
  });
  test("a session whose Media is still uploading is left alone", async () => {
    const m = await media("uploading", 20 * 60_000);
    sizes.set(m.storageKey, 64);
    const s = await session(m, "uploading", hour);
    await h.sweepDirectUploads();
    expect(await sess(s.id)).toBe("uploading");
    expect(await mstatus(m.id)).toBe("uploading");
  });
  test("a session touched in the last 15 minutes is left alone (a complete may be closing it)", async () => {
    const m = await media("failed", 2 * hour);
    const s = await session(m, "finalizing", 60_000);
    await h.sweepDirectUploads();
    expect(await sess(s.id)).toBe("finalizing");
  });
  test("a 3 GiB upload is judged on its exact size, not the clamped Int", async () => {
    const m = await media("uploading", 20 * 60_000, INT_MAX, BigInt(3 * GiB));
    sizes.set(m.storageKey, Math.floor(2.5 * GiB));
    await h.sweepDirectUploads();
    expect(await mstatus(m.id)).toBe("uploading");
    sizes.set(m.storageKey, 3 * GiB + 1);
    await h.sweepDirectUploads();
    expect(await mstatus(m.id)).toBe("failed");
    expect(removed).toContain(m.storageKey);
  });
  test("upload telemetry older than 90 days is pruned; newer rows stay", async () => {
    const u = await user();
    const day = 86_400_000;
    expect(h.UPLOAD_TELEMETRY_KEEP_DAYS).toBe(90);
    await db.uploadTelemetry.create({ data: { userId: u.id, correlationId: "old", createdAt: new Date(Date.now() - 91 * day) } });
    await db.uploadTelemetry.create({ data: { userId: u.id, correlationId: "new", createdAt: new Date(Date.now() - 89 * day) } });
    await h.sweepDirectUploads();
    expect((await db.uploadTelemetry.findMany({ where: { userId: u.id } })).map((r) => r.correlationId)).toEqual(["new"]);
  });
  test("a DB hiccup on one orphan session never throws out of the sweep", () => {
    const src = readFileSync(new URL("../lib/queue/handlers.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("async function sweepOrphanSessions"));
    expect(fn).toContain('data: { status: stitched ? "completed" : "aborted" } }).catch(() => ({ count: 0 }));');
  });
  test("account deletion removes the user's telemetry inside the deletion transaction", () => {
    const src = readFileSync(new URL("../lib/account.ts", import.meta.url), "utf8");
    const tx = src.slice(src.indexOf("db.signupSignal.deleteMany"), src.indexOf("db.user.delete({ where: { id: me.id } })"));
    expect(tx).toContain("db.uploadTelemetry.deleteMany({ where: { userId: me.id } })");
    expect(src.lastIndexOf("$transaction", src.indexOf("db.uploadTelemetry.deleteMany"))).toBeGreaterThan(-1);
  });
  test("one call takes up to 100 abandoned uploads", async () => {
    await db.media.updateMany({ where: { status: "uploading" }, data: { status: "failed" } });
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push((await media("uploading", h.STALE_DIRECT_UPLOAD_MS + 60_000)).id);
    expect(await h.sweepDirectUploads()).toBe(40);
    expect(await db.media.count({ where: { id: { in: ids }, status: "failed" } })).toBe(40);
  }, 60_000);
});
