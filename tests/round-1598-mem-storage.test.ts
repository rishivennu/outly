/**
 * R1598: memory jumps of a whole object per storage read. Inside a Next request, fetch dedupes a GET that has no
 * signal by tee()ing its body and caching the unread branch, which buffers the whole object. Every storage GET/HEAD
 * must reach fetch with a signal; a stream handed to a Response must never enqueue after the reader hung up.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createDedupeFetch } from "next/dist/server/lib/dedupe-fetch";
import { makeS3 } from "@/lib/storage/s3x";
import { toWebStream } from "@/lib/storage/web-stream";
import { startFakeS3 } from "./helpers/fake-s3";

const ROOT = join(import.meta.dir, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8").replace(/\r\n/g, "\n");

const fake = startFakeS3({ accessKeyId: "ak", secret: "sk", bucket: "b" });
const s3 = makeS3({ endpoint: fake.url, bucket: "b", accessKeyId: "ak", secretAccessKey: "sk", region: "auto" });
const realFetch = globalThis.fetch;
afterAll(() => fake.stop());
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Next's own dedupe wrapper in front of fetch, recording what each call carried. */
function nextLikeFetch() {
  const calls: { method: string; signal: boolean; resource: string }[] = [];
  const dedupe = createDedupeFetch(realFetch);
  globalThis.fetch = ((resource: RequestInfo | URL, options?: RequestInit) => {
    const method = (options?.method ?? (resource instanceof Request ? resource.method : "GET")).toUpperCase();
    calls.push({ method, signal: !!options?.signal, resource: resource instanceof Request ? "Request" : "url" });
    return dedupe(resource as never, options as never);
  }) as typeof fetch;
  return calls;
}

describe("R1598 storage reads skip Next's fetch dedupe", () => {
  test("get, ranged get, head and list parts all carry a signal, and still return the right bytes", async () => {
    const data = Buffer.alloc(256 * 1024, 7);
    await s3.put("videos/u1/v.mp4", data, "video/mp4");
    const id = await s3.createMultipart("videos/u1/m.mp4", "video/mp4");
    const calls = nextLikeFetch();

    const whole = await s3.get("videos/u1/v.mp4");
    expect(Buffer.from(await new Response(whole.body).arrayBuffer()).equals(data)).toBe(true);
    const part = await s3.get("videos/u1/v.mp4", { start: 10, end: 19 });
    expect((await new Response(part.body).arrayBuffer()).byteLength).toBe(10);
    expect(part.size).toBe(data.length);
    expect(await s3.head("videos/u1/v.mp4")).toEqual({ size: data.length, type: "video/mp4" });
    expect(await s3.head("videos/u1/none.mp4")).toBeNull();
    expect(await s3.listParts("videos/u1/m.mp4", id)).toEqual([]);

    const reads = calls.filter((c) => c.method === "GET" || c.method === "HEAD");
    expect(reads.length).toBe(5);
    expect(reads.every((c) => c.signal && c.resource === "url")).toBe(true);
    await s3.abortMultipart("videos/u1/m.mp4", id);
  });

  test("a 5xx GET is retried, a 4xx is not", async () => {
    let hits = 0;
    const flaky = Bun.serve({ port: 0, fetch: () => (++hits < 3 ? new Response("busy", { status: 503 }) : new Response("ok")) });
    try {
      const s = makeS3({ endpoint: `http://127.0.0.1:${flaky.port}`, bucket: "b", accessKeyId: "ak", secretAccessKey: "sk", region: "auto" });
      expect(await new Response((await s.get("k")).body).text()).toBe("ok");
      expect(hits).toBe(3);
    } finally {
      flaky.stop(true);
    }
    await expect(s3.get("videos/u1/missing.mp4")).rejects.toThrow(/get failed: 404/);
  });

  test("source: no object read in s3x goes through aws4fetch's Request, the supabase get carries a signal", () => {
    const s = read("lib/storage/s3x.ts");
    for (const fn of ["async head(", "async get(", "async listPage(", "async listParts("]) {
      const body = s.slice(s.indexOf(fn), s.indexOf("\n    },\n", s.indexOf(fn)));
      expect(body).toContain("fetchRead(");
      expect(body).not.toContain("aws.fetch");
    }
    const sb = read("lib/supabase/server.ts");
    const get = sb.slice(sb.indexOf("async get(key"), sb.indexOf("return r;", sb.indexOf("async get(key")));
    expect(get).toContain("signal:");
  });
});

describe("R1598 toWebStream", () => {
  test("streams every byte of the source in order", async () => {
    const chunks = Array.from({ length: 50 }, (_, i) => Buffer.alloc(1000, i));
    const out = Buffer.from(await new Response(toWebStream(Readable.from(chunks))).arrayBuffer());
    expect(out.equals(Buffer.concat(chunks))).toBe(true);
  });

  test("a reader that hangs up destroys the source, and nothing throws after", async () => {
    const uncaught: unknown[] = [];
    const onErr = (e: unknown) => uncaught.push(e);
    process.on("uncaughtException", onErr);
    try {
      for (let round = 0; round < 20; round++) {
        let pushed = 0;
        const src = new Readable({
          read() {
            pushed++;
            this.push(Buffer.alloc(64 * 1024, 1));
          },
        });
        const reader = toWebStream(src).getReader();
        await reader.read();
        // the source keeps producing on its own; the cancel must stop it and swallow the late chunks
        setImmediate(() => src.push(Buffer.alloc(16, 2)));
        await reader.cancel();
        await new Promise((ok) => setTimeout(ok, 5));
        expect(src.destroyed).toBe(true);
        expect(pushed).toBeLessThan(10);
      }
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onErr);
    }
  });

  test("a source error errors the web stream", async () => {
    const src = new Readable({
      read() {
        this.destroy(new Error("storage went away"));
      },
    });
    await expect(new Response(toWebStream(src)).arrayBuffer()).rejects.toThrow(/storage went away/);
  });

  test("source: download routes hand storage streams to the Response through toWebStream", () => {
    for (const f of [
      "app/api/files/[...key]/route.ts",
      "app/api/u/img/[name]/route.ts",
      "app/api/clipper/clips/[id]/download/route.ts",
      "app/api/editor/exports/[id]/download/route.ts",
      "app/api/admin/partners/[id]/files/[fileId]/route.ts",
      "lib/vault/actions.ts",
    ]) {
      const s = read(f);
      expect(s).not.toContain("Readable.toWeb(");
      expect(s).toContain("toWebStream(");
    }
  });
});
