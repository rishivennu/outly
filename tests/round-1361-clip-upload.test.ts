/**
 * R1361 cycle 5: a finished clip goes to the bucket as a stream from disk with its exact Content-Length, never read
 * into memory whole (the web box has 512 MB and a 320 MB heap). The local driver still pipes it to disk.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Error, makeS3 } from "../lib/storage/s3x";
import { startFakeS3 } from "./helpers/fake-s3";

mock.module("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

/** Every readFile the render module makes, by path. */
const reads: string[] = [];
let render: typeof import("../lib/clipper/render");
let storageMod: typeof import("../lib/storage");

const fake = startFakeS3({ accessKeyId: "ak", secret: "sk", bucket: "b" });
const cfg = { endpoint: fake.url, bucket: "b", accessKeyId: "ak", secretAccessKey: "sk", region: "auto" };
const dir = mkdtempSync(join(tmpdir(), "r1361-upload-"));
const clip = join(dir, "clip.mp4");
const bytes = Buffer.alloc(3 * 1024 * 1024 + 17, 0);
for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 255;
writeFileSync(clip, bytes);

beforeAll(async () => {
  const real = { ...(await import("node:fs/promises")) };
  // Captured before the mock: bun rewrites the module namespace in place, so real.readFile read later would be the spy.
  const realRead = real.readFile as (...a: unknown[]) => unknown;
  mock.module("node:fs/promises", () => ({ ...real, default: real, readFile: (p: string, ...rest: unknown[]) => (reads.push(String(p)), realRead(p, ...rest)) }));
  render = await import("../lib/clipper/render");
  storageMod = await import("../lib/storage");
}, 60_000);

afterAll(() => {
  fake.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("R1361 cycle 5: streamed PUT to the bucket", () => {
  test("putFile sends the file's exact bytes and length, signed (UNSIGNED-PAYLOAD), so R2 takes it", async () => {
    const s3 = makeS3(cfg);
    await s3.putFile("clips/u1/a.mp4", clip, statSync(clip).size, "video/mp4");
    const o = fake.objects.get("clips/u1/a.mp4")!;
    expect(o.body.length).toBe(bytes.length);
    expect(o.body.equals(bytes)).toBe(true);
    expect(o.type).toBe("video/mp4");
    expect(fake.log.at(-1)).toBe("PUT /b/clips/u1/a.mp4 ok");
  });

  test("a refused PUT is an S3Error with the bucket's code; a missing file rejects", async () => {
    const bad = makeS3({ ...cfg, secretAccessKey: "wrong" });
    const e = await bad.putFile("clips/u1/b.mp4", clip, statSync(clip).size, "video/mp4").then(() => null, (x) => x);
    expect(e).toBeInstanceOf(S3Error);
    expect((e as S3Error).status).toBe(403);
    const gone = await makeS3(cfg).putFile("clips/u1/c.mp4", join(dir, "nope.mp4"), 10, "video/mp4").then(() => null, (x) => x);
    expect(gone).toBeInstanceOf(Error);
    expect(fake.objects.has("clips/u1/c.mp4")).toBe(false);
  });

  test("the r2 driver streams: size from the file, the cap refuses before any byte is sent", async () => {
    const d = storageMod.s3Driver(cfg, "r2");
    expect(await d.putFile!("clips/u1/d.mp4", clip, "video/mp4", 150 * 1024 * 1024)).toEqual({ size: statSync(clip).size });
    expect(fake.objects.get("clips/u1/d.mp4")!.body.equals(bytes)).toBe(true);
    const n = fake.log.length;
    await expect(d.putFile!("clips/u1/e.mp4", clip, "video/mp4", 1024)).rejects.toBeInstanceOf(storageMod.UploadTooLargeError);
    expect(fake.log.length).toBe(n);
  });
});

describe("R1361 cycle 5: the render's upload of the finished clip", () => {
  test("with a bucket driver the clip is never read into memory, and the length passed is the file size", async () => {
    reads.length = 0;
    const calls: unknown[][] = [];
    const bucket = {
      put: async () => {
        throw new Error("put must not be used for the clip");
      },
      putFile: async (...a: unknown[]) => (calls.push(a), { size: statSync(String(a[1])).size }),
    };
    expect(await render.uploadClip(bucket, "clips/u1/f.mp4", clip)).toEqual({ size: bytes.length });
    expect(calls).toEqual([["clips/u1/f.mp4", clip, "video/mp4", render.MAX_CLIP_BYTES]]);
    expect(reads).toEqual([]);
  });

  test("through the real r2 driver end to end: no readFile, the bucket holds the exact file", async () => {
    reads.length = 0;
    expect(await render.uploadClip(storageMod.s3Driver(cfg, "r2"), "clips/u1/g.mp4", clip)).toEqual({ size: bytes.length });
    expect(fake.objects.get("clips/u1/g.mp4")!.body.equals(bytes)).toBe(true);
    expect(reads).toEqual([]);
  });

  test("the local driver still gets a stream (unchanged); only a driver with neither path gets one Buffer", async () => {
    reads.length = 0;
    const seen: unknown[] = [];
    const local = { localPath: (k: string) => k, put: async (_k: string, body: unknown) => (seen.push(body), { size: 0 }) };
    await render.uploadClip(local, "k", clip);
    expect(seen[0]).toBeInstanceOf(ReadableStream);
    await (seen[0] as ReadableStream).cancel();
    expect(reads).toEqual([]);
    const plain = { put: async (_k: string, body: unknown) => (seen.push(body), { size: 0 }) };
    await render.uploadClip(plain, "k", clip);
    expect(Buffer.isBuffer(seen[1])).toBe(true);
    expect(reads).toEqual([clip]);
  });
});
