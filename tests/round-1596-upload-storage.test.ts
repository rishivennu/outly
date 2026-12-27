/**
 * R1596: the Supabase direct storage host for TUS, and a streamed body put to R2/S3 through a temp file rather than
 * a Buffer of the whole video (POST /api/media when direct uploads are off).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { s3Driver, spool, storageHost, UploadTooLargeError } from "../lib/storage";
import { startFakeS3 } from "./helpers/fake-s3";

const MiB = 1024 * 1024;

describe("storageHost", () => {
  test("a hosted project URL goes to its direct storage host", () => {
    expect(storageHost("https://abcdefghij0123456789.supabase.co")).toBe("https://abcdefghij0123456789.storage.supabase.co");
    expect(storageHost("https://abcdefghij0123456789.supabase.co/")).toBe("https://abcdefghij0123456789.storage.supabase.co");
  });
  test("custom domains, self-hosted, local and already-direct hosts are kept", () => {
    for (const u of ["https://db.example.com", "http://localhost:54321", "https://abcdefghij0123456789.storage.supabase.co", "https://short.supabase.co", "http://abcdefghij0123456789.supabase.co"]) expect(storageHost(u)).toBe(u);
    expect(storageHost("https://db.example.com/")).toBe("https://db.example.com");
  });
});

/** `total` bytes in 1 MiB chunks, made as they are read (nothing held). */
const body = (total: number) => {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= total) return c.close();
      const n = Math.min(MiB, total - sent);
      const chunk = new Uint8Array(n).fill(sent / MiB % 251);
      sent += n;
      c.enqueue(chunk);
    },
  });
};

describe("spool", () => {
  const dir = mkdtempSync(join(tmpdir(), "r1596-spool-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("300 MB goes to disk without the process growing by anything like it", async () => {
    Bun.gc(true);
    const base = process.memoryUsage().rss;
    let peak = base;
    const t = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 5);
    const f = await spool(body(300 * MiB), undefined, dir);
    clearInterval(t);
    expect(f.size).toBe(300 * MiB);
    expect(Bun.file(f.path).size).toBe(300 * MiB);
    expect((peak - base) / MiB).toBeLessThan(100);
    rmSync(f.path, { force: true });
  });
  test("past maxBytes it stops, throws UploadTooLargeError and leaves no file", async () => {
    await expect(spool(body(20 * MiB), 5 * MiB, dir)).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("s3Driver.put with a stream", () => {
  const fake = startFakeS3({ accessKeyId: "ak", secret: "sk", bucket: "b" });
  const d = s3Driver({ endpoint: fake.url, bucket: "b", accessKeyId: "ak", secretAccessKey: "sk", region: "auto" }, "r2", 16 * MiB, 900);
  const saved = globalThis.fetch;
  globalThis.fetch = Bun.fetch as typeof fetch;
  afterAll(() => {
    globalThis.fetch = saved;
    fake.stop();
  });
  const spooled = () => readdirSync(tmpdir()).filter((n) => n.startsWith("outly-up-"));
  test("lands with its exact size and bytes, and the temp file is gone", async () => {
    const before = spooled();
    const r = await d.put("videos/u/s.mp4", body(12 * MiB + 7), "video/mp4");
    expect(r.size).toBe(12 * MiB + 7);
    expect((await d.stat("videos/u/s.mp4"))?.size).toBe(12 * MiB + 7);
    const { stream } = await d.read("videos/u/s.mp4", { start: 2 * MiB, end: 2 * MiB + 3 });
    const got: number[] = [];
    for await (const c of stream) got.push(...(c as Uint8Array));
    expect(got).toEqual([2, 2, 2, 2]);
    expect(spooled()).toEqual(before);
  });
  test("over its cap nothing is stored and no temp file is left", async () => {
    const before = spooled();
    await expect(d.put("videos/u/big.mp4", body(8 * MiB), "video/mp4", 4 * MiB)).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(await d.stat("videos/u/big.mp4")).toBeNull();
    expect(spooled()).toEqual(before);
  });
});
