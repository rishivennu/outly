/**
 * R1433: media upload through the public API (one call, and straight to the bucket in pieces) on the studio's own
 * pipeline, and the account.disconnected / account.connected webhook events, against the test database and the
 * in-memory S3 stand-in.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realStorage from "../lib/storage";
import { s3Driver, type StorageDriver } from "../lib/storage";
import { startFakeS3 } from "./helpers/fake-s3";

const cookieApi = { get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} };
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
const g = globalThis as unknown as { __r1193Storage?: StorageDriver; __queueBackend?: unknown };
// Same switch as round-1193: the routes read `storage` at call time; here it is an R2 driver on the fake bucket.
const proxied = new Proxy(realStorage.storage, { get: (t, k) => Reflect.get(g.__r1193Storage ?? t, k) });
mock.module("../lib/storage", () => ({ ...realStorage, storage: proxied }));

const MiB = 1024 * 1024;
const SMALL = 8 * MiB;
const DAY = 86_400_000;
const fake = startFakeS3({ accessKeyId: "ak", secret: "sk", bucket: "b" });
const r2 = s3Driver({ endpoint: fake.url, bucket: "b", accessKeyId: "ak", secretAccessKey: "sk", region: "auto" }, "r2", 5 * MiB, 900);

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let keys: typeof import("../lib/api-keys");
let hooks: typeof import("../lib/webhooks");
let net: typeof import("../lib/net/assert-public");
let handlers: typeof import("../lib/queue/handlers");
let socialKeys: typeof import("../lib/social/keys");
let v1Media: typeof import("../app/api/v1/media/route");
let v1MediaOne: typeof import("../app/api/v1/media/[id]/route");
let v1Uploads: typeof import("../app/api/v1/media/uploads/route");
let v1Upload: typeof import("../app/api/v1/media/uploads/[id]/route");
let v1Parts: typeof import("../app/api/v1/media/uploads/[id]/parts/route");
let v1Complete: typeof import("../app/api/v1/media/uploads/[id]/complete/route");
let v1Posts: typeof import("../app/api/v1/posts/route");
let uploads: typeof import("../lib/api-v1-uploads");
let quota: typeof import("../lib/storage/quota");
let jobs: { name: string; data: Record<string, unknown> }[] = [];
let savedBackend: unknown;
let savedFetch: typeof fetch;
let realLookup: (h: string) => Promise<{ address: string }[]>;

beforeAll(async () => {
  savedFetch = globalThis.fetch;
  globalThis.fetch = Bun.fetch as typeof fetch;
  savedBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: Record<string, unknown>) => void jobs.push({ name, data }) };
  g.__r1193Storage = r2;
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  keys = await import("../lib/api-keys");
  hooks = await import("../lib/webhooks");
  net = await import("../lib/net/assert-public");
  handlers = await import("../lib/queue/handlers");
  socialKeys = await import("../lib/social/keys");
  v1Media = await import("../app/api/v1/media/route");
  v1MediaOne = await import("../app/api/v1/media/[id]/route");
  v1Uploads = await import("../app/api/v1/media/uploads/route");
  v1Upload = await import("../app/api/v1/media/uploads/[id]/route");
  v1Parts = await import("../app/api/v1/media/uploads/[id]/parts/route");
  v1Complete = await import("../app/api/v1/media/uploads/[id]/complete/route");
  v1Posts = await import("../app/api/v1/posts/route");
  uploads = await import("../lib/api-v1-uploads");
  quota = await import("../lib/storage/quota");
  realLookup = net.resolver.lookup;
  net.resolver.lookup = async (h: string) => (h === "hooks.example.com" ? [{ address: "93.184.216.34" }] : []);
}, 60_000);
afterAll(async () => {
  // The test database is shared by the other suites: pending deliveries left here would be sent by their sweeps.
  await db.webhookDelivery.deleteMany({ where: { webhookId: { in: madeHooks } } });
  globalThis.fetch = savedFetch;
  g.__queueBackend = savedBackend;
  g.__r1193Storage = undefined;
  net.resolver.lookup = realLookup;
  socialKeys.__setKeys(undefined);
  fake.stop();
});

const madeHooks: string[] = [];
let n = 0;
const tag = () => `${Date.now().toString(36)}${++n}`;
type PlanLimits = { maxUploadMb?: number; storageMb?: number; uploadMonthlyMb?: number | null };

async function person(o: { paid?: boolean; plan?: PlanLimits } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `U${t}`, email: `r1433-${t}@test.dev`, passwordHash: "x" } });
  if (o.paid !== false) {
    const p = await db.plan.create({ data: { slug: `r1433-${t}`, name: "Creator", priceMinor: 100, state: "hidden", uploadMonthlyMb: 0, ...o.plan } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodStart: new Date(Date.now() - DAY), currentPeriodEnd: new Date(Date.now() + 30 * DAY) } });
  }
  const account = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-instagram-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  const k = keys.newKey();
  await db.apiKey.create({ data: { userId: user.id, ownerId: user.id, name: "test", prefix: k.prefix, hash: k.hash } });
  return { user, account, key: k.key };
}

const URL0 = "https://www.outlly.test";
function req(method: string, path: string, o: { key?: string; json?: unknown; bytes?: Uint8Array; type?: string; headers?: Record<string, string>; noLength?: boolean } = {}) {
  const body = o.bytes ?? (o.json === undefined ? undefined : new TextEncoder().encode(JSON.stringify(o.json)));
  const headers: Record<string, string> = { ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...o.headers };
  if (body) {
    headers["content-type"] = o.type ?? "application/json";
    if (!o.noLength) headers["content-length"] = String(body.byteLength);
  }
  return new NextRequest(`${URL0}${path}`, { method, body, headers });
}
const ctx = (id = "") => ({ params: { id } });
async function out(r: Response | Promise<Response>) {
  const res = await r;
  return { status: res.status, j: (await res.json()) as Record<string, any>, res };
}

/** An "MP4": an ftyp box up front, then filler. */
function video(size: number) {
  const b = Buffer.alloc(size, 7);
  b.writeUInt32BE(24, 0);
  b.write("ftypisom", 4, "latin1");
  return b;
}
/** The smallest JPEG jpegSize reads: SOI, a SOF0 frame header (200 x 100), EOI. */
const jpeg = () => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const html = Buffer.from("<!doctype html><html><body><script>alert(1)</script></body></html>".padEnd(4096, " "));

const mediaCount = (userId: string) => db.media.count({ where: { userId } });
const objectsOf = (userId: string) => [...fake.objects.keys()].filter((k) => k.includes(userId));
const uploadSmall = (key: string, bytes: Uint8Array, type: string, name: string, headers?: Record<string, string>) =>
  out(v1Media.POST(req("POST", `/api/v1/media?name=${encodeURIComponent(name)}`, { key, bytes, type, headers }), ctx()));
const startLarge = (key: string, body: Record<string, unknown>, headers?: Record<string, string>) => out(v1Uploads.POST(req("POST", "/api/v1/media/uploads", { key, json: body, headers }), ctx()));

describe("who may upload", () => {
  test("no key is 401 and Free is 402, both before a byte is read", async () => {
    const noKey = await out(v1Media.POST(req("POST", "/api/v1/media?name=a.mp4", { bytes: video(4096), type: "video/mp4" }), ctx()));
    expect(noKey.status).toBe(401);
    expect(noKey.j.error.code).toBe("unauthorized");
    const free = await person({ paid: false });
    const before = await mediaCount(free.user.id);
    const r = await uploadSmall(free.key, video(4096), "video/mp4", "a.mp4");
    expect(r.status).toBe(402);
    expect(r.j.error.code).toBe("plan_limit");
    expect((await startLarge(free.key, { name: "a.mp4", type: "video/mp4", size: 20 * MiB })).status).toBe(402);
    expect(await mediaCount(free.user.id)).toBe(before);
  });

  test("a member's key uploads into the owner's library, marked as the member's, and can't reach another studio's file", async () => {
    const owner = await person();
    const t = tag();
    const member = await db.user.create({ data: { name: "M", email: `r1433m-${t}@test.dev`, passwordHash: "x" } });
    await db.teamMember.create({ data: { ownerId: owner.user.id, userId: member.id, email: member.email, role: "editor", status: "active", accountIds: JSON.stringify([owner.account.id]), tokenHash: `r1433-${t}`, acceptedAt: new Date() } });
    const k = keys.newKey();
    await db.apiKey.create({ data: { userId: member.id, ownerId: owner.user.id, name: "m", prefix: k.prefix, hash: k.hash } });
    const r = await uploadSmall(k.key, jpeg(), "image/jpeg", "cover.jpg");
    expect(r.status).toBe(201);
    const row = await db.media.findUniqueOrThrow({ where: { id: r.j.data.id } });
    expect(row.userId).toBe(owner.user.id);
    expect(row.uploadedById).toBe(member.id);
    const stranger = await person();
    const theirs = await uploadSmall(stranger.key, jpeg(), "image/jpeg", "x.jpg");
    expect((await out(v1MediaOne.GET(req("GET", `/api/v1/media/${theirs.j.data.id}`, { key: k.key }), ctx(theirs.j.data.id)))).status).toBe(404);
  });

  test("the upload route has its own rate limit: 429 with Retry-After", async () => {
    const { key } = await person();
    let last: Response | null = null;
    for (let i = 0; i < 21; i++) last = await v1Media.POST(req("POST", "/api/v1/media", { key }), ctx());
    expect(last!.status).toBe(429);
    expect(last!.headers.get("Retry-After")).toBeTruthy();
    expect((await last!.json()).error.code).toBe("rate_limited");
  });
});

describe("one-call upload", () => {
  test("a JPEG is ready at once; a video is processing and queued; GET /media/{id} answers the same file", async () => {
    const { user, key } = await person();
    const p = await uploadSmall(key, jpeg(), "image/jpeg", "cover.jpg");
    expect(p.status).toBe(201);
    expect(p.j.data).toMatchObject({ name: "cover.jpg", kind: "image", mimeType: "image/jpeg", status: "ready", width: 200, height: 100, bytes: jpeg().length });
    jobs = [];
    const v = await uploadSmall(key, video(64 * 1024), "video/mp4", "clip.mp4");
    expect(v.status).toBe(201);
    expect(v.j.data).toMatchObject({ name: "clip.mp4", kind: "video", status: "processing", bytes: 64 * 1024 });
    expect(jobs).toEqual([{ name: "VIDEO_PROCESS", data: { mediaId: v.j.data.id } }]);
    const one = await out(v1MediaOne.GET(req("GET", `/api/v1/media/${v.j.data.id}`, { key }), ctx(v.j.data.id)));
    expect(one.status).toBe(200);
    expect(one.j.data).toEqual(v.j.data);
    expect(objectsOf(user.id).length).toBe(2);
    expect(JSON.stringify(one.j)).not.toContain("videos/");
  });

  test("multipart/form-data with the file in a field named file", async () => {
    const { key } = await person();
    const formReq = async (form: FormData) => {
      const res = new Response(form);
      // Read before the body: Bun makes a new boundary for the header once the body is consumed.
      const type = res.headers.get("content-type")!;
      const body = new Uint8Array(await res.arrayBuffer());
      return new NextRequest(`${URL0}/api/v1/media`, { method: "POST", body, headers: { authorization: `Bearer ${key}`, "content-type": type, "content-length": String(body.length) } });
    };
    const form = new FormData();
    form.set("file", new File([video(32 * 1024)], "form.mov", { type: "video/quicktime" }));
    const ok = await out(v1Media.POST(await formReq(form), ctx()));
    expect(ok.status).toBe(201);
    expect(ok.j.data).toMatchObject({ name: "form.mov", mimeType: "video/quicktime", status: "processing" });
    const empty = new FormData();
    empty.set("other", "x");
    const none = await out(v1Media.POST(await formReq(empty), ctx()));
    expect(none.status).toBe(400);
    expect(none.j.error.code).toBe("no_file");
  });

  test("the wrong type is refused by name and by content, and leaves nothing behind", async () => {
    const { user, key } = await person();
    const before = await mediaCount(user.id);
    expect((await uploadSmall(key, video(4096), "application/octet-stream", "tool.exe")).status).toBe(415);
    expect((await uploadSmall(key, video(4096), "video/mp4", "tool.exe")).status).toBe(415);
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    expect((await uploadSmall(key, svg, "image/svg+xml", "a.svg")).status).toBe(415);
    // by content: an .mp4 that is HTML, an SVG sent as a JPEG, and polyglots (real magic bytes in front of HTML)
    expect((await uploadSmall(key, html, "video/mp4", "clip.mp4")).status).toBe(415);
    expect((await uploadSmall(key, svg, "image/jpeg", "a.jpg")).status).toBe(415);
    expect((await uploadSmall(key, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), html]), "image/jpeg", "a.jpg")).status).toBe(415);
    expect((await uploadSmall(key, Buffer.concat([Buffer.from("<html><body>"), Buffer.from("ftypisom"), html]), "video/mp4", "clip.mp4")).status).toBe(415);
    // the large route checks the name and type up front
    expect((await startLarge(key, { name: "page.html", type: "text/html", size: 20 * MiB })).status).toBe(415);
    expect(await mediaCount(user.id)).toBe(before);
    expect(objectsOf(user.id)).toEqual([]);
  });

  test("Content-Length is required, and a file over the one-call cap is sent to the uploads route", async () => {
    const { user, key } = await person();
    const noLen = await out(v1Media.POST(req("POST", "/api/v1/media?name=a.mp4", { key, bytes: video(4096), type: "video/mp4", noLength: true }), ctx()));
    expect(noLen.status).toBe(411);
    const big = await uploadSmall(key, video(8 * MiB + 1), "video/mp4", "big.mp4");
    expect(big.status).toBe(413);
    expect(big.j.error.code).toBe("use_uploads");
    expect(big.j.error.message).toContain("/api/v1/media/uploads");
    expect(await mediaCount(user.id)).toBe(0);
    expect(objectsOf(user.id)).toEqual([]);
  });

  test("over the plan's file size: refused, nothing stored, nothing held", async () => {
    const { user, key } = await person({ plan: { maxUploadMb: 1 } });
    const r = await uploadSmall(key, video(2 * MiB), "video/mp4", "clip.mp4");
    expect(r.status).toBe(413);
    expect(r.j.error.code).toBe("file_too_big");
    const big = await startLarge(key, { name: "big.mp4", type: "video/mp4", size: 20 * MiB });
    expect(big.status).toBe(413);
    expect(big.j.error.code).toBe("file_too_big");
    expect(await mediaCount(user.id)).toBe(0);
    expect(objectsOf(user.id)).toEqual([]);
  });

  test("over the storage left: refused, nothing stored, nothing held", async () => {
    const { user, key } = await person({ plan: { storageMb: 1 } });
    const r = await uploadSmall(key, video(Math.round(1.5 * MiB)), "video/mp4", "clip.mp4");
    expect(r.status).toBe(413);
    expect(r.j.error.code).toBe("quota_storage");
    expect(await mediaCount(user.id)).toBe(0);
    expect(objectsOf(user.id)).toEqual([]);
    expect((await uploadSmall(key, video(512 * 1024), "video/mp4", "fits.mp4")).status).toBe(201);
  });

  test("Idempotency-Key: a replay answers the first file and stores and holds nothing more; another file under the key is refused", async () => {
    const { user, key } = await person();
    const headers = { "idempotency-key": `one-${tag()}` };
    const a = await uploadSmall(key, video(40 * 1024), "video/mp4", "clip.mp4", headers);
    const b = await uploadSmall(key, video(40 * 1024), "video/mp4", "clip.mp4", headers);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.j.data.id).toBe(a.j.data.id);
    expect(await mediaCount(user.id)).toBe(1);
    expect(objectsOf(user.id).length).toBe(1);
    const other = await uploadSmall(key, video(50 * 1024), "video/mp4", "other.mp4", headers);
    expect(other.status).toBe(422);
    expect(await mediaCount(user.id)).toBe(1);
  });
});

describe("large upload straight to the bucket", () => {
  const SIZE = 11 * MiB;
  async function putPart(url: string, body: Buffer) {
    const r = await fetch(url, { method: "PUT", body });
    expect(r.status).toBe(200);
    return r.headers.get("etag")!;
  }
  const postBody = (mediaId: string) => ({ mediaId, targets: [{ platform: "instagram", caption: "hi" }] });

  test("start, sign parts, PUT them, complete: the file processes, and a post takes it only once it is ready", async () => {
    const { user, key } = await person();
    const data = video(SIZE);
    const up = await startLarge(key, { name: "big.mp4", type: "video/mp4", size: SIZE });
    expect(up.status).toBe(201);
    expect(up.j.data).toMatchObject({ mode: "multipart", size: SIZE, partSize: 5 * MiB, parts: 3, urlTtlSeconds: 900, contentType: "video/mp4" });
    expect(up.j.data.sessionId).toBeUndefined();
    expect(JSON.stringify(up.j)).not.toContain("videos/");
    const id = up.j.data.id as string;
    expect((await out(v1MediaOne.GET(req("GET", `/api/v1/media/${id}`, { key }), ctx(id)))).j.data.status).toBe("uploading");

    const signed = await out(v1Parts.POST(req("POST", `/api/v1/media/uploads/${id}/parts`, { key, json: { uploadId: up.j.data.uploadId, parts: [1, 2, 3] } }), ctx(id)));
    expect(signed.status).toBe(200);
    expect(Object.keys(signed.j.data.urls)).toEqual(["1", "2", "3"]);
    const done: { n: number; etag: string; size: number }[] = [];
    for (const nr of [1, 2, 3]) {
      const body = data.subarray((nr - 1) * 5 * MiB, Math.min(SIZE, nr * 5 * MiB));
      done.push({ n: nr, etag: await putPart(signed.j.data.urls[nr], body), size: body.length });
    }
    const early = await out(v1Posts.POST(req("POST", "/api/v1/posts", { key, json: postBody(id) }), ctx()));
    expect(early.status).toBe(409);
    expect(early.j.error.code).toBe("media_not_ready");
    expect(early.j.error.status).toBe("uploading");

    jobs = [];
    const fin = await out(v1Complete.POST(req("POST", `/api/v1/media/uploads/${id}/complete`, { key, json: { uploadId: up.j.data.uploadId, done } }), ctx(id)));
    expect(fin.status).toBe(200);
    expect(fin.j.data).toMatchObject({ id, status: "processing", bytes: SIZE, kind: "video" });
    expect(jobs.filter((j) => j.name === "VIDEO_PROCESS")).toEqual([{ name: "VIDEO_PROCESS", data: { mediaId: id } }]);
    const again = await out(v1Complete.POST(req("POST", `/api/v1/media/uploads/${id}/complete`, { key, json: { uploadId: up.j.data.uploadId } }), ctx(id)));
    expect(again.j.data.id).toBe(id);
    expect(jobs.filter((j) => j.name === "VIDEO_PROCESS").length).toBe(1);

    const processing = await out(v1Posts.POST(req("POST", "/api/v1/posts", { key, json: postBody(id) }), ctx()));
    expect(processing.status).toBe(409);
    expect(processing.j.error.code).toBe("media_not_ready");
    await db.media.update({ where: { id }, data: { status: "ready", duration: 10, width: 1080, height: 1920 } });
    const post = await out(v1Posts.POST(req("POST", "/api/v1/posts", { key, json: postBody(id) }), ctx()));
    expect(post.status).toBe(201);
    expect(post.j.data.mediaId).toBe(id);
    const stored = [...fake.objects].find(([k]) => k.includes(user.id) && k.endsWith(".mp4"));
    expect(stored?.[1].body.length).toBe(SIZE);
  });

  test("a file that fits in one part is a single presigned PUT", async () => {
    const { key } = await person();
    const up = await startLarge(key, { name: "mid.mp4", type: "video/mp4", size: 4 * MiB });
    expect(up.status).toBe(201);
    expect(up.j.data).toMatchObject({ mode: "put", method: "PUT", headers: { "content-type": "video/mp4" } });
    expect(up.j.data.url).toContain("X-Amz-Expires=900");
    const r = await fetch(up.j.data.url, { method: "PUT", body: video(4 * MiB), headers: { "content-type": "video/mp4" } });
    expect(r.status).toBe(200);
    const fin = await out(v1Complete.POST(req("POST", `/api/v1/media/uploads/${up.j.data.id}/complete`, { key, json: {} }), ctx(up.j.data.id)));
    expect(fin.status).toBe(200);
    expect(fin.j.data.status).toBe("processing");
  });

  test("bytes that aren't a video are refused at complete and the file is marked failed", async () => {
    const { key } = await person();
    const up = await startLarge(key, { name: "fake.mp4", type: "video/mp4", size: html.length });
    const r = await fetch(up.j.data.url, { method: "PUT", body: html, headers: { "content-type": "video/mp4" } });
    expect(r.status).toBe(200);
    const fin = await out(v1Complete.POST(req("POST", `/api/v1/media/uploads/${up.j.data.id}/complete`, { key, json: {} }), ctx(up.j.data.id)));
    expect(fin.status).toBe(415);
    expect((await db.media.findUniqueOrThrow({ where: { id: up.j.data.id } })).status).toBe("failed");
  });

  test("abort: the bucket drops the parts and the space is free again; someone else's upload is 404", async () => {
    const { key } = await person({ plan: { storageMb: 15 } });
    const up = await startLarge(key, { name: "big.mp4", type: "video/mp4", size: SIZE });
    expect(fake.uploads.has(up.j.data.uploadId)).toBe(true);
    expect((await startLarge(key, { name: "two.mp4", type: "video/mp4", size: SIZE })).j.error.code).toBe("quota_storage");
    const other = await person();
    expect((await out(v1Upload.DELETE(req("DELETE", `/api/v1/media/uploads/${up.j.data.id}`, { key: other.key }), ctx(up.j.data.id)))).status).toBe(404);
    const gone = await out(v1Upload.DELETE(req("DELETE", `/api/v1/media/uploads/${up.j.data.id}`, { key }), ctx(up.j.data.id)));
    expect(gone.status).toBe(200);
    expect(gone.j.data.id).toBe(up.j.data.id);
    expect(fake.uploads.has(up.j.data.uploadId)).toBe(false);
    expect((await db.media.findUniqueOrThrow({ where: { id: up.j.data.id } })).status).toBe("failed");
    expect((await startLarge(key, { name: "two.mp4", type: "video/mp4", size: SIZE })).status).toBe(201);
    const after = await out(v1Parts.POST(req("POST", `/api/v1/media/uploads/${up.j.data.id}/parts`, { key, json: { uploadId: up.j.data.uploadId, parts: [1] } }), ctx(up.j.data.id)));
    expect(after.status).toBe(409);
  });

  test("an upload never finished is swept after a day and its space released", async () => {
    const { key } = await person({ plan: { storageMb: 15 } });
    const up = await startLarge(key, { name: "big.mp4", type: "video/mp4", size: SIZE });
    expect((await startLarge(key, { name: "two.mp4", type: "video/mp4", size: SIZE })).status).toBe(413);
    // A date no other test uses, so `now` puts only this row past the stale window.
    const old = new Date("1990-03-03T00:00:00Z");
    await db.media.update({ where: { id: up.j.data.id }, data: { createdAt: old } });
    await handlers.sweepDirectUploads(old.getTime() + handlers.STALE_DIRECT_UPLOAD_MS + 60_000);
    expect((await db.media.findUniqueOrThrow({ where: { id: up.j.data.id } })).status).toBe("failed");
    expect(fake.uploads.has(up.j.data.uploadId)).toBe(false);
    expect((await startLarge(key, { name: "two.mp4", type: "video/mp4", size: SIZE })).status).toBe(201);
  });

  test("Idempotency-Key on start: a retry gets the same upload and holds the space once", async () => {
    const { user, key } = await person({ plan: { storageMb: 15 } });
    const headers = { "idempotency-key": `big-${tag()}` };
    const a = await startLarge(key, { name: "big.mp4", type: "video/mp4", size: SIZE }, headers);
    const b = await startLarge(key, { name: "big.mp4", type: "video/mp4", size: SIZE }, headers);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.j.data.id).toBe(a.j.data.id);
    expect(b.j.data.uploadId).toBe(a.j.data.uploadId);
    expect(await db.media.count({ where: { userId: user.id, status: "uploading" } })).toBe(1);
    expect((await startLarge(key, { name: "big.mp4", type: "video/mp4", size: 2 * MiB }, headers)).status).toBe(422);
  });

  test("two uploads racing for the last free room: one wins, the other is refused", async () => {
    const { user, key } = await person({ plan: { storageMb: 1 } });
    const size = 600 * 1024;
    const [a, b] = await Promise.all([startLarge(key, { name: "a.mp4", type: "video/mp4", size }), startLarge(key, { name: "b.mp4", type: "video/mp4", size })]);
    expect([a.status, b.status].sort()).toEqual([201, 413]);
    expect([a, b].find((r) => r.status === 413)!.j.error.code).toBe("quota_storage");
    expect(await db.media.count({ where: { userId: user.id, status: "uploading" } })).toBe(1);
  });

  test("the JSON bodies keep the 256 KB cap", async () => {
    const { key } = await person();
    const r = await startLarge(key, { name: "a.mp4", type: "video/mp4", size: SIZE, pad: "y".repeat(300 * 1024) });
    expect(r.status).toBe(413);
    expect(r.j.error.code).toBe("too_large");
  });

  test("on a server with no bucket to send to, the uploads route says so (409 no_direct) and points at the one-call route", async () => {
    const { user, key } = await person();
    g.__r1193Storage = { ...r2, createDirectUpload: undefined, multipart: undefined } as StorageDriver;
    try {
      const r = await startLarge(key, { name: "a.mp4", type: "video/mp4", size: SIZE });
      expect(r.status).toBe(409);
      expect(r.j.error.code).toBe("no_direct");
      expect(r.j.error.message).toContain("POST /api/v1/media");
    } finally {
      g.__r1193Storage = r2;
    }
    expect(await mediaCount(user.id)).toBe(0);
  });
});

describe("account events", () => {
  async function subscribed() {
    const p = await person();
    const { webhook } = await hooks.createWebhook(p.user.id, { url: "https://hooks.example.com/in", events: ["account.disconnected", "account.connected"] });
    madeHooks.push(webhook.id);
    return { ...p, webhook };
  }
  const deliveries = async (webhookId: string) =>
    (await db.webhookDelivery.findMany({ where: { webhookId }, orderBy: { createdAt: "asc" } })).map((d) => ({ event: d.event, payload: JSON.parse(d.payload) as Record<string, any> }));
  const status = async (id: string) => (await db.socialAccount.findUniqueOrThrow({ where: { id } })).status;
  function payloadIsClean(p: Record<string, any>, accountId: string) {
    expect(p.data.account).toMatchObject({ id: accountId, platform: expect.any(String), username: expect.any(String) });
    expect(p.data.reason).toBeString();
    expect(JSON.stringify(p)).not.toMatch(/accessToken|refreshToken|"tok"|"rt"|mock_access|secret-/);
  }

  test("a refused token refresh: one account.disconnected, even with two refreshes failing at once", async () => {
    const { webhook, user } = await subscribed();
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "x", platformUserId: `real-x-${tag()}`, username: "@me", accessToken: encrypt("tok"), refreshToken: encrypt("rt"), tokenExpiresAt: new Date(Date.now() + 60_000), status: "connected" } });
    socialKeys.__setKeys({ x: { clientId: "cid", clientSecret: "sec" } } as never);
    const prev = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })) as unknown as typeof fetch;
    try {
      const acc = await import("../lib/live/account");
      const row = await db.socialAccount.findUniqueOrThrow({ where: { id: acct.id } });
      const errs = await Promise.all([acc.freshAccount(row).catch((e) => e), acc.freshAccount({ ...row }).catch((e) => e)]);
      expect(errs.map((e) => e.code)).toEqual(["AUTH_EXPIRED", "AUTH_EXPIRED"]);
      expect(await acc.freshAccount(row).catch((e) => e.code)).toBe("AUTH_EXPIRED");
    } finally {
      globalThis.fetch = prev;
      socialKeys.__setKeys(undefined);
    }
    expect(await status(acct.id)).toBe("needs_reconnect");
    const got = await deliveries(webhook.id);
    expect(got.map((d) => d.event)).toEqual(["account.disconnected"]);
    expect(got[0]!.payload.data.cause).toBe("token_refresh_refused");
    payloadIsClean(got[0]!.payload, acct.id);
  });

  test("a publish the platform refuses as expired: one account.disconnected, and a second failing target adds none", async () => {
    const { webhook, user, account } = await subscribed();
    const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1433/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
    const target = async () => {
      const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "publishing", title: "Clip", targets: { create: [{ platform: "instagram", socialAccountId: account.id, platformStatus: "queued" }] } }, include: { targets: true } });
      return post.targets[0]!;
    };
    const t1 = await target();
    const t2 = await target();
    await handlers.runJob("SOCIAL_UPLOAD", { targetId: t1.id, platform: "instagram", simulate: "instagram-reconnect" });
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: t1.id } })).errorCode).toBe("AUTH_EXPIRED");
    expect(await status(account.id)).toBe("needs_reconnect");
    await handlers.runJob("SOCIAL_UPLOAD", { targetId: t2.id, platform: "instagram", simulate: "instagram-reconnect" });
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: t2.id } })).platformStatus).toBe("failed");
    const got = await deliveries(webhook.id);
    expect(got.map((d) => d.event)).toEqual(["account.disconnected"]);
    expect(got[0]!.payload.data.cause).toBe("publish_auth_expired");
    payloadIsClean(got[0]!.payload, account.id);
  });

  test("taking a post down when the platform says access expired: one account.disconnected", async () => {
    const { webhook, user } = await subscribed();
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "x", platformUserId: `real-x-${tag()}`, username: "@me", accessToken: encrypt("tok"), status: "connected" } });
    const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1433/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, status: "ready" } });
    const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "published", title: "Live", targets: { create: [{ platform: "x", socialAccountId: acct.id, platformStatus: "published", platformPostId: "123", publishedAt: new Date() }] } }, include: { targets: true } });
    socialKeys.__setKeys({ x: { clientId: "cid", clientSecret: "sec" } } as never);
    const prev = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ title: "Unauthorized", status: 401 }), { status: 401 })) as unknown as typeof fetch;
    const { removeFromPlatform } = await import("../lib/social/remove");
    try {
      await expect(removeFromPlatform(user.id, post.targets[0]!.id, "delete")).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
      await expect(removeFromPlatform(user.id, post.targets[0]!.id, "delete")).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    } finally {
      globalThis.fetch = prev;
      socialKeys.__setKeys(undefined);
    }
    const got = await deliveries(webhook.id);
    expect(got.map((d) => d.event)).toEqual(["account.disconnected"]);
    expect(got[0]!.payload.data.cause).toBe("remove_auth_expired");
    payloadIsClean(got[0]!.payload, acct.id);
  });

  test("connecting and reconnecting send account.connected; signing in again on a connected account sends nothing", async () => {
    const { webhook, user } = await subscribed();
    const { saveConnectedAccount } = await import("../lib/accounts");
    const prof = { platformUserId: `mock-youtube-${tag()}`, username: "yt", accessToken: "secret-access", refreshToken: "secret-refresh" };
    const a = await saveConnectedAccount(user.id, "youtube", prof as never);
    await saveConnectedAccount(user.id, "youtube", prof as never);
    await db.socialAccount.update({ where: { id: a.id }, data: { status: "needs_reconnect" } });
    await saveConnectedAccount(user.id, "youtube", prof as never);
    const got = await deliveries(webhook.id);
    expect(got.map((d) => [d.event, d.payload.data.cause])).toEqual([
      ["account.connected", "new"],
      ["account.connected", "reconnected"],
    ]);
    for (const d of got) {
      payloadIsClean(d.payload, a.id);
      expect(d.payload.data.account.status).toBe("connected");
    }
  });

  test("a webhook not subscribed to account events gets none of them", async () => {
    const p = await person();
    const { webhook } = await hooks.createWebhook(p.user.id, { url: "https://hooks.example.com/in", events: ["post.published"] });
    madeHooks.push(webhook.id);
    await hooks.emitAccountDisconnected(p.account.id, "publish_auth_expired");
    await hooks.emitAccountEvent("account.connected", p.account.id, { cause: "new", reason: "x" });
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id } })).toBe(0);
  });
});

describe("review fixes (R1433 cycle 2)", () => {
  const usage = async (userId: string) => {
    const u = await quota.storageUsageFor(userId);
    return { stored: u.storedBytes, monthly: u.monthly, storage: u.storage };
  };
  /** A raw upload whose Content-Length is `length`, whatever the body really is. */
  const lying = (key: string, bytes: Uint8Array, length: number) =>
    out(v1Media.POST(req("POST", "/api/v1/media?name=clip.mp4", { key, bytes, type: "video/mp4", noLength: true, headers: { "content-length": String(length) } }), ctx()));
  const formReq = async (key: string, form: FormData) => {
    const res = new Response(form);
    const type = res.headers.get("content-type")!;
    const body = new Uint8Array(await res.arrayBuffer());
    return new NextRequest(`${URL0}/api/v1/media`, { method: "POST", body, headers: { authorization: `Bearer ${key}`, "content-type": type, "content-length": String(body.length) } });
  };

  test("a Content-Length smaller than the body: refused, the object removed, the hold released", async () => {
    const { user, key } = await person();
    const before = await usage(user.id);
    const r = await lying(key, video(64 * 1024), 4096);
    expect(r.status).toBe(413);
    expect(r.j.error.code).toBe("storage_full");
    expect(await mediaCount(user.id)).toBe(0);
    expect(objectsOf(user.id)).toEqual([]);
    expect(await usage(user.id)).toEqual(before);
  });

  test("a Content-Length larger than the body: SIZE_MISMATCH, the object removed, the quota back where it started", async () => {
    const { user, key } = await person();
    const before = await usage(user.id);
    const r = await lying(key, video(32 * 1024), 64 * 1024);
    expect(r.status).toBe(422);
    expect(r.j.error.code).toBe("size_mismatch");
    expect(await mediaCount(user.id)).toBe(0);
    expect(objectsOf(user.id)).toEqual([]);
    expect(await usage(user.id)).toEqual(before);
  });

  test("the cap is counted by Outlly, so a storage driver that ignores maxBytes never takes more than the cap", async () => {
    const { user, key } = await person({ plan: { maxUploadMb: 100 } });
    let took: number | null = null;
    const laxPut: StorageDriver["put"] = async (k, body, ct) => {
      const buf = Buffer.from(await new Response(body).arrayBuffer());
      took = buf.length;
      return r2.put(k, buf, ct);
    };
    g.__r1193Storage = new Proxy(r2, { get: (t, k) => (k === "put" ? laxPut : Reflect.get(t, k)) });
    try {
      const r = await lying(key, video(8 * MiB + 256 * 1024), 4096);
      expect(r.status).toBe(413);
      // Without the count the driver would take it all and the answer would be storage_full ("bigger than it said").
      expect(r.j.error.code).toBe("use_uploads");
      expect(took).toBeNull();
    } finally {
      g.__r1193Storage = r2;
    }
    expect(await mediaCount(user.id)).toBe(0);
    expect(objectsOf(user.id)).toEqual([]);
  });

  test("multipart: a huge field that isn't the file is 413 before parsing; many small fields still find the one file", async () => {
    const { user, key } = await person();
    const huge = new FormData();
    huge.set("note", "x".repeat(SMALL + 128 * 1024));
    huge.set("file", new File([video(4096)], "a.mp4", { type: "video/mp4" }));
    const big = await out(v1Media.POST(await formReq(key, huge), ctx()));
    expect(big.status).toBe(413);
    expect(big.j.error.code).toBe("use_uploads");
    expect(await mediaCount(user.id)).toBe(0);
    const many = new FormData();
    for (let i = 0; i < 2000; i++) many.append(`f${i}`, "y");
    many.set("file", new File([video(8192)], "many.mp4", { type: "video/mp4" }));
    const ok = await out(v1Media.POST(await formReq(key, many), ctx()));
    expect(ok.status).toBe(201);
    expect(ok.j.data).toMatchObject({ name: "many.mp4", bytes: 8192 });
    expect(await mediaCount(user.id)).toBe(1);
  });

  test("complete twice, complete after abort, abort after complete (the finished file survives)", async () => {
    const { user, key } = await person();
    const complete = (id: string) => out(v1Complete.POST(req("POST", `/api/v1/media/uploads/${id}/complete`, { key, json: {} }), ctx(id)));
    const abort = (id: string) => out(v1Upload.DELETE(req("DELETE", `/api/v1/media/uploads/${id}`, { key }), ctx(id)));

    const a = await startLarge(key, { name: "a.mp4", type: "video/mp4", size: 64 * 1024 });
    expect((await fetch(a.j.data.url, { method: "PUT", body: video(64 * 1024), headers: { "content-type": "video/mp4" } })).status).toBe(200);
    jobs = [];
    const first = await complete(a.j.data.id);
    const second = await complete(a.j.data.id);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.j.data).toMatchObject({ id: a.j.data.id, status: "processing" });
    expect(jobs.filter((j) => j.name === "VIDEO_PROCESS").length).toBe(1);
    const late = await abort(a.j.data.id);
    expect(late.status).toBe(200);
    expect((await db.media.findUniqueOrThrow({ where: { id: a.j.data.id } })).status).toBe("processing");
    expect(objectsOf(user.id).length).toBe(1);

    const b = await startLarge(key, { name: "b.mp4", type: "video/mp4", size: 64 * 1024 });
    expect((await abort(b.j.data.id)).status).toBe(200);
    jobs = [];
    const after = await complete(b.j.data.id);
    expect(after.j.data?.status ?? after.j.error?.code).toBe("failed");
    expect(jobs).toEqual([]);
    expect((await db.media.findUniqueOrThrow({ where: { id: b.j.data.id } })).status).toBe("failed");
  });

  test("only ONE_CALL_IN_FLIGHT one-call uploads at once: the next is 503 uploads_busy before its body is read, and every slot comes back", async () => {
    const { key } = await person({ plan: { maxUploadMb: 100 } });
    expect(uploads.ONE_CALL_IN_FLIGHT).toBe(4);
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const held = (size: number, fail = false) => {
      const data = video(size);
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        async pull(c) {
          if (!sent) {
            sent = true;
            return c.enqueue(data.subarray(0, 1024));
          }
          await gate;
          if (fail) return c.error(new Error("the client went away"));
          c.enqueue(data.subarray(1024));
          c.close();
        },
      });
      return new NextRequest(`${URL0}/api/v1/media?name=slow.mp4`, { method: "POST", body, duplex: "half", headers: { authorization: `Bearer ${key}`, "content-type": "video/mp4", "content-length": String(size) } } as never);
    };
    const slow = [0, 1, 2].map(() => v1Media.POST(held(128 * 1024), ctx()));
    const broken = v1Media.POST(held(128 * 1024, true), ctx());
    for (let i = 0; i < 300 && uploads.oneCallInFlight() < 4; i++) await Bun.sleep(10);
    expect(uploads.oneCallInFlight()).toBe(4);
    const busy = await uploadSmall(key, jpeg(), "image/jpeg", "busy.jpg");
    expect(busy.status).toBe(503);
    expect(busy.j.error.code).toBe("uploads_busy");
    expect(busy.res.headers.get("Retry-After")).toBe(String(uploads.BUSY_RETRY_SECONDS));
    open();
    expect((await Promise.all(slow)).map((r) => r.status)).toEqual([201, 201, 201]);
    expect((await broken).status).toBeGreaterThanOrEqual(400);
    expect(uploads.oneCallInFlight()).toBe(0);
    expect((await uploadSmall(key, jpeg(), "image/jpeg", "after.jpg")).status).toBe(201);
    expect(uploads.oneCallInFlight()).toBe(0);
  });

  test("Idempotency-Key: the same key with other bytes of the same length is 422, for a video and a photo", async () => {
    const { user, key } = await person();
    const vh = { "idempotency-key": `v-${tag()}` };
    const one = video(40 * 1024);
    const two = Buffer.from(one);
    two[30_000] = 9;
    expect((await uploadSmall(key, one, "video/mp4", "clip.mp4", vh)).status).toBe(201);
    const other = await uploadSmall(key, two, "video/mp4", "clip.mp4", vh);
    expect(other.status).toBe(422);
    expect(other.j.error.code).toBe("idempotency_key_reused");
    expect((await uploadSmall(key, one, "video/mp4", "clip.mp4", vh)).res.headers.get("Idempotent-Replayed")).toBe("true");
    const ph = { "idempotency-key": `p-${tag()}` };
    const p2 = Buffer.from(jpeg());
    p2[12] = 2;
    expect((await uploadSmall(key, jpeg(), "image/jpeg", "a.jpg", ph)).status).toBe(201);
    expect((await uploadSmall(key, p2, "image/jpeg", "a.jpg", ph)).status).toBe(422);
    expect(await mediaCount(user.id)).toBe(2);
  });

  test("the upload rate limit is per studio: a second key of the same studio shares it", async () => {
    const { user, key } = await person();
    const k2 = keys.newKey();
    await db.apiKey.create({ data: { userId: user.id, ownerId: user.id, name: "second", prefix: k2.prefix, hash: k2.hash } });
    for (let i = 0; i < 20; i++) await v1Media.POST(req("POST", "/api/v1/media", { key }), ctx());
    const r = await v1Media.POST(req("POST", "/api/v1/media", { key: k2.key }), ctx());
    expect(r.status).toBe(429);
  });

  test("?name= loses its control characters; a file in Trash still answers, with inTrash", async () => {
    const { key } = await person();
    const r = await uploadSmall(key, jpeg(), "image/jpeg", "co\r\nver\u0000.jpg");
    expect(r.status).toBe(201);
    expect(r.j.data.name).toBe("cover.jpg");
    expect(r.j.data.inTrash).toBe(false);
    const id = r.j.data.id as string;
    expect((await out(v1MediaOne.DELETE(req("DELETE", `/api/v1/media/${id}`, { key }), ctx(id)))).status).toBe(200);
    const one = await out(v1MediaOne.GET(req("GET", `/api/v1/media/${id}`, { key }), ctx(id)));
    expect(one.status).toBe(200);
    expect(one.j.data).toMatchObject({ id, inTrash: true });
  });
});

describe("review fixes (R1433 round 2)", () => {
  const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
  /** A video with a distinct byte at every position, so a dropped, doubled or moved chunk changes the hash. */
  function patterned(size: number) {
    const b = video(size);
    for (let i = 24; i < size; i++) b[i] = (i * 31 + (i >> 8)) & 0xff;
    return b;
  }
  /** The same bytes sent in uneven chunks, crossing the 64 KB head boundary mid-chunk. */
  function chunked(key: string, data: Buffer, step: number) {
    let at = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= data.length) return c.close();
        c.enqueue(new Uint8Array(data.subarray(at, at + step)));
        at += step;
      },
    });
    return new NextRequest(`${URL0}/api/v1/media?name=c.mp4`, { method: "POST", body, duplex: "half", headers: { authorization: `Bearer ${key}`, "content-type": "video/mp4", "content-length": String(data.length) } } as never);
  }

  test("the stored object is byte for byte what was sent: over, at and under 64 KB, in one chunk and in uneven ones", async () => {
    for (const size of [200 * 1024 + 13, 64 * 1024, 10 * 1024]) {
      const data = patterned(size);
      for (const step of [0, 7_001]) {
        const { user, key } = await person();
        const r = step ? await out(v1Media.POST(chunked(key, data, step), ctx())) : await uploadSmall(key, data, "video/mp4", "b.mp4");
        expect({ size, step, status: r.status }).toEqual({ size, step, status: 201 });
        const objs = [...fake.objects].filter(([k]) => k.includes(user.id));
        expect(objs.length).toBe(1);
        const got = new Uint8Array(objs[0]![1].body);
        expect({ size, step, length: got.length, sha: sha(got) }).toEqual({ size, step, length: data.length, sha: sha(data) });
      }
    }
  });

  test("a storage put that never answers: 504 upload_timeout, the slot back, no row, no hold; the next upload is 201", async () => {
    const { user, key } = await person();
    const before = await quota.storageUsageFor(user.id);
    const saved = { ...uploads.oneCallTiming };
    let late!: () => void;
    const hung: StorageDriver["put"] = (k, body) =>
      new Promise((resolve) => {
        late = () => resolve({ size: 0 });
        void k;
        void body;
      });
    uploads.oneCallTiming.timeoutMs = 150;
    uploads.oneCallTiming.graceMs = 500;
    g.__r1193Storage = new Proxy(r2, { get: (t, k) => (k === "put" ? hung : Reflect.get(t, k)) });
    try {
      for (const [bytes, type, name] of [[video(32 * 1024), "video/mp4", "h.mp4"], [jpeg(), "image/jpeg", "h.jpg"]] as const) {
        const r = await uploadSmall(key, bytes, type, name);
        expect({ type, status: r.status, code: r.j.error?.code }).toEqual({ type, status: 504, code: "upload_timeout" });
        expect(uploads.oneCallInFlight()).toBe(0);
        expect(await mediaCount(user.id)).toBe(0);
      }
      // The abandoned put settles later: nothing comes of it, and the slot isn't given back twice.
      late();
      await Bun.sleep(20);
      expect(uploads.oneCallInFlight()).toBe(0);
    } finally {
      g.__r1193Storage = r2;
      Object.assign(uploads.oneCallTiming, saved);
    }
    const after = await quota.storageUsageFor(user.id);
    expect({ stored: after.storedBytes, monthly: after.monthly, storage: after.storage }).toEqual({ stored: before.storedBytes, monthly: before.monthly, storage: before.storage });
    expect((await uploadSmall(key, video(32 * 1024), "video/mp4", "next.mp4")).status).toBe(201);
    expect(uploads.oneCallInFlight()).toBe(0);
  });

  test("a body that stops arriving still answers 504 after the grace, and the slot comes back", async () => {
    const { key } = await person();
    const saved = { ...uploads.oneCallTiming };
    uploads.oneCallTiming.timeoutMs = 100;
    uploads.oneCallTiming.graceMs = 100;
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (!sent) {
          sent = true;
          return c.enqueue(new Uint8Array(jpeg().subarray(0, 4)));
        }
        await new Promise(() => {});
      },
    });
    try {
      const r = await out(v1Media.POST(new NextRequest(`${URL0}/api/v1/media?name=s.jpg`, { method: "POST", body, duplex: "half", headers: { authorization: `Bearer ${key}`, "content-type": "image/jpeg", "content-length": "1000" } } as never), ctx()));
      expect(r.status).toBe(504);
      expect(r.j.error.code).toBe("upload_timeout");
      expect(uploads.oneCallInFlight()).toBe(0);
    } finally {
      Object.assign(uploads.oneCallTiming, saved);
    }
  });

  test("cleanName: bidi controls go, and a name of only controls gets the default, for ?name= and a form's file name", async () => {
    expect(uploads.ONE_CALL_TIMEOUT_MS).toBe(60_000);
    const { key } = await person();
    const rlo = await uploadSmall(key, video(4096), "video/mp4", "abc\u202Egpj.mp4");
    expect(rlo.status).toBe(201);
    expect(rlo.j.data.name).toBe("abcgpj.mp4");
    const marks = await uploadSmall(key, jpeg(), "image/jpeg", "\u2066a\u200f.jpg\u2069");
    expect(marks.j.data.name).toBe("a.jpg");
    const onlyCtl = await uploadSmall(key, video(4096), "video/mp4", "\r\n\u0000\u202e");
    expect(onlyCtl.status).toBe(201);
    expect(onlyCtl.j.data.name).toBe("video.mp4");
    const photo = await uploadSmall(key, jpeg(), "image/jpeg", "\u0007");
    expect(photo.j.data.name).toBe("photo.jpg");
    const form = new FormData();
    form.set("file", new File([video(4096)], "a\u202e\u2066.mov", { type: "video/quicktime" }));
    const res = new Response(form);
    const type = res.headers.get("content-type")!;
    const fbody = new Uint8Array(await res.arrayBuffer());
    const f = await out(v1Media.POST(new NextRequest(`${URL0}/api/v1/media`, { method: "POST", body: fbody, headers: { authorization: `Bearer ${key}`, "content-type": type, "content-length": String(fbody.length) } }), ctx()));
    expect(f.status).toBe(201);
    expect(f.j.data.name).toBe("a.mov");
    // A form file name of only controls can't be sent through Bun here: its form parser drops the part's
    // Content-Type for such a name (a part with no type is a 415 before naming). So: the rule, and its use.
    expect(["\u202e\u2066\u200e", "\r\n\u0000", ""].map((x) => uploads.cleanName(x))).toEqual([undefined, undefined, undefined]);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("app/api/v1/media/route.ts", "utf8")).toContain("name ?? cleanName(file.name) ?? defaultName(mime)");
  });
});
