/**
 * R1506: a 40 MB Short sent to YouTube, Instagram and Facebook at once got the 512 MB server killed (12-17): YouTube's
 * one PUT held the whole file in memory several times over. Uploads now go up a piece at a time, each piece streamed
 * from storage into its request (YouTube, TikTok, LinkedIn; X's small segments are read one at a time), the one-shot
 * sends stream the whole file the same way (a LinkedIn PDF as its body, Telegram's files in a hand-written form), and
 * the sweeper restarts dead work after 3 minutes instead of 10 or 15, with heartbeats and held retries keeping live
 * work out of its way.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { byteSource, PIECE, pulled, StreamedForm } from "../lib/social/media-io";
import { rangeAnswered } from "../lib/storage/s3x";
import { YouTubePublisher } from "../lib/social/youtube";
import { TikTokPublisher } from "../lib/social/tiktok";
import { XPublisher } from "../lib/social/x";
import { LinkedInPublisher } from "../lib/social/linkedin";
import { TelegramPublisher } from "../lib/social/telegram";
import { PublisherError, type AccountContext, type MediaContext, type PublishContext } from "../lib/social/types";

const MB = 1024 * 1024;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A video whose whole-file read fails the test: only ranged streams may touch it. */
function bigMedia(size: number, over: Partial<MediaContext> = {}) {
  const bytes = randomBytes(size);
  const reads: [number, number][] = [];
  const media: MediaContext = {
    id: "m1", mimeType: "video/mp4", size, duration: 30, width: 1080, height: 1920, altText: null,
    publicUrl: async () => "https://cdn.example.test/m1",
    open: async () => { throw new Error("n/a"); },
    readAll: async () => { throw new Error("the whole file was read into memory"); },
    openRange: async (start, end) => {
      reads.push([start, end]);
      return Readable.from([Buffer.from(bytes.subarray(start, end))]);
    },
    ...over,
  };
  return { media, bytes, reads };
}
const account = (over: Partial<AccountContext> = {}) => ({ id: "acc1", platformUserId: "me1", username: "@me", accessToken: "tok", ...over }) as AccountContext;
function ctxFor(media: MediaContext, over: Partial<PublishContext> = {}) {
  const refs: string[] = [];
  const ctx = { account: account(), media, format: "video", items: [media], content: { title: "Launch", caption: "Launch day", hashtags: "#a" }, attempt: 0, checkpoint: async (r: string) => void refs.push(r), ...over } as PublishContext;
  return { ctx, refs };
}
const header = (init: RequestInit, name: string) => (init.headers as Record<string, string> | undefined)?.[name] ?? null;
const bodyBytes = async (init: RequestInit) => (init.body ? Buffer.from(await new Response(init.body as BodyInit).arrayBuffer()) : Buffer.alloc(0));

/* ---------------- YouTube: resumable upload in pieces ---------------- */

const LOC = "https://upload.example.test/session-1";
/** A resumable session as YouTube keeps it: contiguous bytes, 308 + Range while incomplete, 201 + the video at the end. */
function youtubeSession(size: number, opts: { have?: Buffer; keep?: (at: number, end: number, n: number) => number } = {}) {
  const got = Buffer.alloc(size);
  let have = 0;
  if (opts.have) {
    opts.have.copy(got);
    have = opts.have.length;
  }
  const puts: { range: string | null; len: number }[] = [];
  let posts = 0;
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "POST") {
      posts++;
      return new Response("", { status: 200, headers: { location: LOC } });
    }
    expect(String(input)).toBe(LOC);
    const range = header(init, "content-range");
    const body = await bodyBytes(init);
    puts.push({ range, len: body.length });
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? "");
    if (m) {
      const at = Number(m[1]);
      expect(at).toBe(have); // every piece starts where the session stands
      expect(Number(m[2]) - at + 1).toBe(body.length);
      expect(Number(header(init, "content-length"))).toBe(body.length);
      const upto = opts.keep ? opts.keep(at, at + body.length, puts.length - 1) : at + body.length;
      body.subarray(0, upto - at).copy(got, at);
      have = upto;
    } else expect(range).toBe(`bytes */${size}`);
    if (have === size) return new Response(JSON.stringify({ id: "v9" }), { status: 201, headers: { "content-type": "application/json" } });
    // R1592: what Node's fetch does with a 308 under redirect "error" (YouTube's "Resume Incomplete" is a 308).
    if (init.redirect === "error") throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    return new Response("", { status: 308, headers: have ? { range: `bytes=0-${have - 1}` } : {} });
  }) as typeof fetch;
  return { got, puts, posts: () => posts };
}

describe("YouTube sends the video in pieces, never the whole file", () => {
  test("a 16 MB + 12345 byte video: three PUTs of at most one piece, bytes intact, the session saved first", async () => {
    const size = 2 * PIECE + 12345;
    const { media, bytes, reads } = bigMedia(size);
    const s = youtubeSession(size);
    const { ctx, refs } = ctxFor(media);
    expect(await new YouTubePublisher().upload(ctx)).toBe("v9");
    expect(refs).toEqual([`session:${LOC}`]);
    expect(s.puts.map((p) => p.range)).toEqual([`bytes 0-${PIECE - 1}/${size}`, `bytes ${PIECE}-${2 * PIECE - 1}/${size}`, `bytes ${2 * PIECE}-${size - 1}/${size}`]);
    expect(s.got.equals(bytes)).toBe(true);
    expect(reads.every(([a, b]) => b - a <= PIECE)).toBe(true);
    expect(PIECE % (256 * 1024)).toBe(0); // YouTube's rule for every piece but the last
  });

  test("when YouTube keeps less than it was sent, the next piece starts at what it kept", async () => {
    const size = PIECE + 5000;
    const { media, bytes } = bigMedia(size);
    const s = youtubeSession(size, { keep: (at, end, n) => (n === 0 ? at + PIECE / 2 : end) });
    expect(await new YouTubePublisher().upload(ctxFor(media).ctx)).toBe("v9");
    expect(s.puts.map((p) => p.range)).toEqual([`bytes 0-${PIECE - 1}/${size}`, `bytes ${PIECE / 2}-${size - 1}/${size}`]);
    expect(s.got.equals(bytes)).toBe(true);
  });

  test("a saved session resumes from the byte YouTube has, with no second video", async () => {
    const size = 2 * PIECE + 77;
    const { media, bytes, reads } = bigMedia(size);
    const s = youtubeSession(size, { have: Buffer.from(bytes.subarray(0, PIECE)) });
    const { ctx } = ctxFor(media, { resumeRef: `session:${LOC}` });
    expect(await new YouTubePublisher().upload(ctx)).toBe("v9");
    expect(s.posts()).toBe(0);
    expect(s.puts[0]).toEqual({ range: `bytes */${size}`, len: 0 });
    expect(s.puts.slice(1).map((p) => p.range)).toEqual([`bytes ${PIECE}-${2 * PIECE - 1}/${size}`, `bytes ${2 * PIECE}-${size - 1}/${size}`]);
    expect(reads[0][0]).toBe(PIECE); // the first piece is never read again
    expect(s.got.equals(bytes)).toBe(true);
  });

  test("a session that keeps nothing stops after three tries with a retryable connection error", async () => {
    const size = PIECE + 1;
    const { media } = bigMedia(size);
    const s = youtubeSession(size, { keep: (at) => at });
    const e = (await new YouTubePublisher().upload(ctxFor(media).ctx).catch((x) => x)) as PublisherError;
    expect(e).toBeInstanceOf(PublisherError);
    expect(e.code).toBe("NETWORK");
    expect(e.retryable).toBe(true);
    expect(s.puts.length).toBe(3);
  });

  test("a media without ranged reads (an older caller) still goes up in pieces from one read", async () => {
    const bytes = randomBytes(PIECE + 10);
    let whole = 0;
    const media = { ...bigMedia(1).media, size: bytes.length, openRange: undefined, readAll: async () => (whole++, bytes) } as MediaContext;
    const s = youtubeSession(bytes.length);
    expect(await new YouTubePublisher().upload(ctxFor(media).ctx)).toBe("v9");
    expect(whole).toBe(1);
    expect(s.puts.length).toBe(2);
    expect(s.got.equals(bytes)).toBe(true);
  });
});

/* ---------------- TikTok, X, LinkedIn: ranged chunks ---------------- */

describe("TikTok chunks from one CHUNK up, each read as it goes", () => {
  function tiktok() {
    const puts: { range: string | null; len: number }[] = [];
    let init: { source_info?: Record<string, number> } = {};
    globalThis.fetch = (async (input: unknown, req: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/creator_info/query/")) return Response.json({ data: { privacy_level_options: ["SELF_ONLY"] } });
      if (url.endsWith("/post/publish/video/init/")) {
        init = JSON.parse(String(req.body));
        return Response.json({ data: { publish_id: "p1", upload_url: "https://up.tiktok.test/u1" } });
      }
      puts.push({ range: header(req, "content-range"), len: (await bodyBytes(req)).length });
      return new Response("", { status: 201 });
    }) as typeof fetch;
    return { puts, init: () => init };
  }
  test("25 MB: two chunks of 10 MB, the last carrying the remainder", async () => {
    const size = 25 * MB;
    const { media, reads } = bigMedia(size);
    const t = tiktok();
    expect(await new TikTokPublisher().upload(ctxFor(media).ctx)).toBe("p1");
    expect(t.init().source_info).toEqual({ source: "FILE_UPLOAD", video_size: size, chunk_size: 10 * MB, total_chunk_count: 2 } as never);
    expect(t.puts.map((p) => p.range)).toEqual([`bytes 0-${10 * MB - 1}/${size}`, `bytes ${10 * MB}-${size - 1}/${size}`]);
    expect(reads).toEqual([[0, 10 * MB], [10 * MB, size]]);
  });
  test("under one chunk (6 MB) it goes whole, as TikTok asks", async () => {
    const size = 6 * MB;
    const { media } = bigMedia(size);
    const t = tiktok();
    await new TikTokPublisher().upload(ctxFor(media).ctx);
    expect(t.init().source_info).toMatchObject({ chunk_size: size, total_chunk_count: 1 });
    expect(t.puts.map((p) => p.range)).toEqual([`bytes 0-${size - 1}/${size}`]);
  });
});

describe("X appends 4 MB segments read one at a time", () => {
  test("10 MB: three segments, in order, bytes intact", async () => {
    const size = 10 * MB;
    const { media, bytes, reads } = bigMedia(size);
    const segs: Buffer[] = [];
    globalThis.fetch = (async (input: unknown, req: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/media/upload/initialize")) return Response.json({ data: { id: "x1" } });
      if (url.endsWith("/append")) {
        const fd = req.body as FormData;
        segs[Number(fd.get("segment_index"))] = Buffer.from(await (fd.get("media") as Blob).arrayBuffer());
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/finalize")) return Response.json({ data: { id: "x1" } });
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;
    expect(await new XPublisher().upload(ctxFor(media).ctx)).toBe("x1");
    expect(segs.length).toBe(3);
    expect(Buffer.concat(segs).equals(bytes)).toBe(true);
    expect(reads).toEqual([[0, 4 * MB], [4 * MB, 8 * MB], [8 * MB, size]]);
  });
});

describe("LinkedIn", () => {
  test("a video goes up part by part as LinkedIn cut it, each part read on its own", async () => {
    const size = 9 * MB + 3;
    const { media, bytes, reads } = bigMedia(size);
    const parts = [{ uploadUrl: "https://up.li.test/1", firstByte: 0, lastByte: 4 * MB - 1 }, { uploadUrl: "https://up.li.test/2", firstByte: 4 * MB, lastByte: 8 * MB - 1 }, { uploadUrl: "https://up.li.test/3", firstByte: 8 * MB, lastByte: size - 1 }];
    const sent = new Map<string, Buffer>();
    globalThis.fetch = (async (input: unknown, req: RequestInit = {}) => {
      const url = String(input);
      if (url.includes("action=initializeUpload")) return Response.json({ value: { video: "urn:li:video:1", uploadToken: "", uploadInstructions: parts } });
      if (url.startsWith("https://up.li.test/")) {
        sent.set(url, await bodyBytes(req));
        return new Response("", { status: 200, headers: { etag: `e-${url.slice(-1)}` } });
      }
      if (url.includes("action=finalizeUpload")) return new Response("", { status: 200 });
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;
    expect(await new LinkedInPublisher().upload(ctxFor(media).ctx)).toBe("urn:li:video:1");
    expect(Buffer.concat(parts.map((p) => sent.get(p.uploadUrl)!)).equals(bytes)).toBe(true);
    expect(reads).toEqual(parts.map((p) => [p.firstByte, p.lastByte + 1]));
  });

  test("a PDF streams from storage as one PUT with its exact length", async () => {
    const { media, bytes, reads } = bigMedia(5 * MB + 9, { mimeType: "application/pdf", filename: "Deck.pdf", pages: 4 });
    let got: Buffer | null = null;
    let length: string | null = null;
    globalThis.fetch = (async (input: unknown, req: RequestInit = {}) => {
      const url = String(input);
      if (url.includes("/documents?action=initializeUpload")) return Response.json({ value: { uploadUrl: "https://up.li.test/doc", document: "urn:li:document:1" } });
      if (url === "https://up.li.test/doc") {
        expect(req.body).toBeInstanceOf(ReadableStream);
        length = header(req, "content-length");
        got = await bodyBytes(req);
        return new Response("", { status: 201 });
      }
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;
    const ref = await new LinkedInPublisher().upload(ctxFor(media, { format: "document" }).ctx);
    expect(ref).toBe("lidoc:urn:li:document:1");
    expect(got!.equals(bytes)).toBe(true);
    expect(length).toBe(String(5 * MB + 9));
    expect(reads).toEqual([[0, 5 * MB + 9]]);
  });
});

/* ---------------- Telegram: files stream inside a hand-written form ---------------- */

/** The form as Telegram reads it: parsed from the streamed body, with the length the request promised. */
async function readForm(req: RequestInit) {
  const headers = req.headers as Record<string, string>;
  const raw = await bodyBytes(req);
  expect(Number(headers["content-length"])).toBe(raw.length);
  return new Request("https://api.telegram.test/", { method: "POST", headers: { "content-type": headers["content-type"] }, body: raw }).formData();
}

describe("Telegram streams each file from storage inside the form", () => {
  const ok = (result: unknown) => Response.json({ ok: true, result });
  const msg = (id: number) => ({ message_id: id, date: 1797500000, chat: { id: -1001234567890, type: "channel" } });
  const tg = (media: MediaContext, over: Partial<PublishContext> = {}) => ctxFor(media, { account: account({ platformUserId: "-1001234567890", accessToken: "123456:ABC" }), ...over }).ctx;
  test("a video: one ranged read of the whole file, the form intact (file, caption, fields)", async () => {
    const { media, bytes, reads } = bigMedia(20 * MB + 5);
    let form: FormData | null = null;
    let url = "";
    globalThis.fetch = (async (input: unknown, req: RequestInit = {}) => {
      url = String(input);
      expect(req.body).toBeInstanceOf(ReadableStream);
      form = await readForm(req);
      return ok(msg(7));
    }) as typeof fetch;
    const r = await new TelegramPublisher().publish(tg(media), "tgvideo:0123456789abcdef");
    expect(r.state).toBe("published");
    expect(url.endsWith("/sendVideo")).toBe(true);
    expect(form!.get("chat_id")).toBe("-1001234567890");
    expect(String(form!.get("caption"))).toContain("Launch day");
    expect(form!.get("supports_streaming")).toBe("true");
    const file = form!.get("video") as File;
    expect(file.name).toBe("m1.mp4");
    expect(file.type).toBe("video/mp4");
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
    expect(reads).toEqual([[0, 20 * MB + 5]]);
  });
  test("an album: every file in its own part, the media list pointing at them", async () => {
    const a = bigMedia(3 * MB, { id: "a", mimeType: "image/jpeg" });
    const b = bigMedia(4 * MB + 1, { id: "b" });
    let form: FormData | null = null;
    globalThis.fetch = (async (_input: unknown, req: RequestInit = {}) => {
      form = await readForm(req);
      return ok([msg(8), msg(9)]);
    }) as typeof fetch;
    const r = await new TelegramPublisher().publish(tg(a.media, { format: "carousel", items: [a.media, b.media] }), "tgalbum:0123456789abcdef");
    expect(r.state).toBe("published");
    expect(Buffer.from(await (form!.get("f0") as File).arrayBuffer()).equals(a.bytes)).toBe(true);
    expect(Buffer.from(await (form!.get("f1") as File).arrayBuffer()).equals(b.bytes)).toBe(true);
    expect((form!.get("f0") as File).type).toBe("image/jpeg");
    const list = JSON.parse(String(form!.get("media"))) as { type: string; media: string }[];
    expect(list.map((x) => [x.type, x.media])).toEqual([["photo", "attach://f0"], ["video", "attach://f1"]]);
  });
  test("storage dropping mid-file is a retryable connection problem: Telegram never got a whole request", async () => {
    const { media } = bigMedia(2 * MB, {
      openRange: async () =>
        Readable.from(
          (async function* () {
            yield Buffer.alloc(MB);
            throw new Error("storage socket hang up");
          })(),
        ),
    });
    globalThis.fetch = (async (_input: unknown, req: RequestInit = {}) => {
      await bodyBytes(req);
      return ok(msg(7));
    }) as typeof fetch;
    const e = (await new TelegramPublisher().publish(tg(media), "tgvideo:0123456789abcdef").catch((x) => x)) as PublisherError;
    expect(e).toBeInstanceOf(PublisherError);
    expect(e.code).toBe("NETWORK");
    expect(e.retryable).toBe(true);
    expect(e.technical).toContain("storage socket hang up");
    expect(e.technical).not.toContain("123456:ABC");
  });
  test("a file shorter than its recorded size never goes out cut: the form fails instead", async () => {
    const form = new StreamedForm([{ name: "video", file: { ...bigMedia(1).media, size: 100, openRange: async () => Readable.from([Buffer.alloc(60)]) }, filename: "v.mp4" }]);
    const e = await new Response(form.init.body).arrayBuffer().catch((x) => x);
    expect(e).toBeInstanceOf(PublisherError);
    expect(form.cut).toBe(e);
  });
  test("a send whose answer is lost is still never repeated (not a storage failure)", async () => {
    const { media } = bigMedia(MB);
    globalThis.fetch = (async (_input: unknown, req: RequestInit = {}) => {
      await bodyBytes(req);
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const e = (await new TelegramPublisher().publish(tg(media), "tgvideo:0123456789abcdef").catch((x) => x)) as PublisherError;
    expect(e.code).toBe("UNKNOWN");
    expect(e.retryable).toBe(false);
  });
});

/* ---------------- the queue: storage readers, stuck windows, held retries ---------------- */

type Job = { name: string; data: any; opts?: { delayMs?: number; jobId?: string } };
const g = globalThis as unknown as { __queueBackend?: unknown };
let jobs: Job[] = [];
let savedBackend: unknown;
let db: typeof import("../lib/db").db;
let h: typeof import("../lib/queue/handlers");
let storage: typeof import("../lib/storage").storage;
let enc: (s: string) => string;
let n = 0;

beforeAll(async () => {
  savedBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: unknown, opts?: Job["opts"]) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  h = await import("../lib/queue/handlers");
  ({ storage } = await import("../lib/storage"));
  ({ encrypt: enc } = await import("../lib/crypto"));
}, 60_000);
afterAll(() => {
  g.__queueBackend = savedBackend;
});

async function target(platform: string, platformStatus: string, extra: Record<string, unknown> = {}, platformUserId = `real-r1506-${++n}`) {
  const u = await db.user.create({ data: { name: `U ${++n}`, email: `r1506-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: u.id, storageKey: `sample/r1506-${n}.mp4`, originalFilename: "a.mp4", mimeType: "video/mp4", size: 1000, duration: 20, width: 1080, height: 1920, status: "ready" } });
  const acct = await db.socialAccount.create({ data: { userId: u.id, platform, platformUserId, username: "@me", accessToken: enc("tok"), status: "connected" } });
  const post = await db.post.create({ data: { userId: u.id, mediaId: media.id, status: "publishing", title: "Clip" } });
  return db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: acct.id, platformStatus, ...extra } });
}
const mine = (id: string) => jobs.filter((j) => j.data?.targetId === id);
const ago = (ms: number) => new Date(Date.now() - ms);

describe("storage readers behind MediaContext", () => {
  const key = `tests/r1506-${Date.now()}.bin`;
  const bytes = randomBytes(3 * MB + 17);
  beforeAll(async () => {
    await storage.put(key, bytes, "application/octet-stream");
  });
  afterAll(async () => {
    await storage.remove(key).catch(() => {});
  });
  const drain = async (s: NodeJS.ReadableStream) => {
    const c: Buffer[] = [];
    for await (const x of s as AsyncIterable<Buffer>) c.push(x);
    return Buffer.concat(c);
  };
  test("a ranged stream is exactly bytes [start, end)", async () => {
    expect((await drain(await h.__mediaIo.openRange(key, MB, 2 * MB))).equals(bytes.subarray(MB, 2 * MB))).toBe(true);
    expect((await drain(await h.__mediaIo.openRange(key, bytes.length - 17, bytes.length))).equals(bytes.subarray(-17))).toBe(true);
    expect((await drain(await h.__mediaIo.openRange(key, 0, 1))).equals(bytes.subarray(0, 1))).toBe(true);
  });
  test("review fixes: every piece has a deadline, the body opens storage only when read, a ranged read must be a range", async () => {
    const { media, reads } = bigMedia(3 * MB);
    const src = await byteSource(media);
    const piece = await src.body(0, MB);
    expect(piece.signal).toBeInstanceOf(AbortSignal);
    expect(piece.signal!.aborted).toBe(false);
    // Any other redirect mode makes Node's fetch tee the body, and the unread copy keeps every byte sent.
    expect(piece.redirect).toBe("error");
    expect((await (await byteSource({ ...media, openRange: undefined, readAll: async () => Buffer.alloc(10) })).body(0, 5)).redirect).toBe("error");
    expect(new StreamedForm([{ name: "a", value: "b" }]).init.redirect).toBe("error");
    expect(reads).toEqual([]); // nothing opened until the request reads the body
    expect((await bodyBytes(piece as RequestInit)).length).toBe(MB);
    expect(reads).toEqual([[0, MB]]);
    let opened = 0;
    const lazy = pulled(async () => (opened++, Readable.from([Buffer.from("ab"), Buffer.from("c")])));
    expect(opened).toBe(0);
    expect(await new Response(lazy).text()).toBe("abc");
    expect(opened).toBe(1);
    expect(rangeAnswered(206, { start: 10, end: 99 }, 90)).toBe(true);
    expect(rangeAnswered(200, { start: 10, end: 99 }, 5000)).toBe(false); // range ignored: the whole object
    expect(rangeAnswered(200, { start: 0, end: 99 }, 100)).toBe(true); // the range was the whole file
    expect(rangeAnswered(200, { start: 0, end: 99 }, 5000)).toBe(false);
  });
  test("a short read of a small piece is a retryable connection problem, never a silent truncation", async () => {
    const src = await byteSource({ ...bigMedia(1).media, size: 100, openRange: async () => Readable.from([Buffer.alloc(60)]) });
    const e = (await src.read(0, 100).catch((x) => x)) as PublisherError;
    expect(e).toBeInstanceOf(PublisherError);
    expect(e.code).toBe("NETWORK");
    expect(e.retryable).toBe(true);
    expect((await src.read(0, 60)).length).toBe(60);
  });
  test("the whole file through a form is the stored bytes", async () => {
    const media = { ...bigMedia(1).media, size: bytes.length, openRange: (s: number, e: number) => h.__mediaIo.openRange(key, s, e) };
    const form = new StreamedForm([{ name: "document", file: media, filename: "f.bin" }]);
    const parsed = await readForm({ headers: form.headers, ...form.init } as RequestInit);
    expect(Buffer.from(await (parsed.get("document") as File).arrayBuffer()).equals(bytes)).toBe(true);
  });
});

describe("stuck windows are 3 minutes, and live work stays out of them", () => {
  test("the windows: 3 min for uploads and processing, a 30 s heartbeat, posts keep 10 min", () => {
    expect(h.STUCK_UPLOAD_MS).toBe(3 * 60_000);
    expect(h.STUCK_PROCESSING_MS).toBe(3 * 60_000);
    expect(h.STUCK_POST_MS).toBe(10 * 60_000);
    expect(h.UPLOAD_HEARTBEAT_MS * 6).toBe(h.STUCK_UPLOAD_MS);
  });
  test("an upload quiet for 4 minutes is restarted (it used to wait 15)", async () => {
    jobs = [];
    const t = await target("x", "uploading", { updatedAt: ago(4 * 60_000) });
    await h.requeueStuckTargets(120_000, Date.now());
    expect(mine(t.id).map((j) => j.name)).toEqual(["SOCIAL_UPLOAD"]);
  });
  test("an upload that beat 2 minutes ago is left alone", async () => {
    jobs = [];
    const t = await target("x", "uploading", { updatedAt: ago(2 * 60_000) });
    await h.requeueStuckTargets(120_000, Date.now());
    expect(mine(t.id)).toEqual([]);
  });
  test("a lost status loop is picked up after 4 minutes, as a status check only", async () => {
    jobs = [];
    const t = await target("x", "processing", { uploadRef: "m-1", publishRequestedAt: ago(5 * 60_000), updatedAt: ago(4 * 60_000) });
    await h.requeueStuckTargets(120_000, Date.now());
    expect(mine(t.id).map((j) => j.name)).toEqual(["SOCIAL_STATUS_CHECK"]);
  });
  test("a held retry dates its row past the wait, so the sweeper can't start a second upload beside it", async () => {
    jobs = [];
    const t = await target("youtube", "queued", {}, `mock-youtube-r1506-${++n}`);
    await h.runJob("SOCIAL_UPLOAD", { targetId: t.id, platform: "youtube", simulate: "youtube-flaky" });
    const failedAt = Date.now();
    const row = await db.postTarget.findUniqueOrThrow({ where: { id: t.id } });
    expect(row.platformStatus).toBe("uploading");
    expect(row.attempts).toBe(1);
    const retry = mine(t.id).find((j) => j.name === "SOCIAL_UPLOAD")!;
    expect(retry.opts?.delayMs).toBeGreaterThanOrEqual(1700); // 2 s -15%
    expect(row.updatedAt.getTime()).toBeGreaterThan(failedAt + 1000); // dated ahead by the wait, not "now"
    // Just past a stuck window from the failure, still inside it from the end of the wait: left alone.
    await h.requeueStuckTargets(120_000, failedAt + h.STUCK_UPLOAD_MS + 500);
    expect(mine(t.id).length).toBe(1); // only the held retry, no sweeper restart
  }, 20_000);
});
