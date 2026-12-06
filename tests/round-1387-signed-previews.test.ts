/**
 * R1387: the studio shows stored files through owner-checked preview paths that redirect to a short-lived signed
 * link. Pages hold no token; the Clipper and the app keep direct links; publishing keeps its own longer one.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { coverPreviewBase, isPublicPath, keyTag, mediaPreviewBase, partOf, previewKey, previewPath, reviewPreviewBase } from "../lib/media/preview-core";
import { isPreviewPath, RELOAD_GAP_MS, shouldReload } from "../lib/client/media-src";

const g = globalThis as unknown as { __r1387User?: unknown; __r1387Headers?: Record<string, string> };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1387User !== undefined ? g.__r1387User : realGetCurrentUser()) }));
const noCookies = { get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} };
mock.module("next/headers", () => ({ cookies: async () => noCookies, headers: async () => new Headers(g.__r1387Headers ?? {}) }));
afterAll(() => {
  delete g.__r1387User;
  delete g.__r1387Headers;
});

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const APP = { "x-outlly-client": "android/3.16.2+36" };

let db: typeof import("../lib/db").db;
let storage: typeof import("../lib/storage").storage;
let services: typeof import("../lib/services");
let preview: typeof import("../lib/media/preview");
let review: typeof import("../lib/review");
let mediaRoute: typeof import("../app/api/media/[id]/preview/route");
let coverRoute: typeof import("../app/api/posts/[id]/cover/route");
let reviewRoute: typeof import("../app/api/review/[token]/media/route");
let filesRoute: typeof import("../app/api/files/[...key]/route");
const written: string[] = [];

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ storage } = await import("../lib/storage"));
  services = await import("../lib/services");
  preview = await import("../lib/media/preview");
  review = await import("../lib/review");
  mediaRoute = await import("../app/api/media/[id]/preview/route");
  coverRoute = await import("../app/api/posts/[id]/cover/route");
  reviewRoute = await import("../app/api/review/[token]/media/route");
  filesRoute = await import("../app/api/files/[...key]/route");
}, 60_000);
afterAll(async () => {
  for (const k of written) await storage.remove(k).catch(() => {});
});

let n = 0;
const tag = () => `${++n}-${Date.now()}`;
async function person() {
  const u = await db.user.create({ data: { name: `P ${++n}`, email: `r1387-${tag()}@test.dev`, passwordHash: "x" } });
  return u;
}
const signIn = (u: { id: string; createdAt: Date } | null) => (g.__r1387User = u ? { ...u, role: "owner", joinedAt: u.createdAt } : null);
async function video(userId: string, o: { thumb?: boolean; mime?: string } = {}) {
  const t = tag();
  return db.media.create({
    data: { userId, originalFilename: "a.mp4", storageKey: `r1387/${t}.${o.mime === "image/jpeg" ? "jpg" : "mp4"}`, thumbnailKey: o.thumb ? `r1387/${t}-thumb.jpg` : null, mimeType: o.mime ?? "video/mp4", size: 1000, status: "ready" },
  });
}
const req = (path: string) => new NextRequest(`http://localhost${path}`, { headers: { host: "localhost" } });
const getMedia = (id: string, q = "") => mediaRoute.GET(req(`/api/media/${id}/preview${q}`), { params: { id } } as never);
const expOf = (url: string) => Number(new URL(url, "http://localhost").searchParams.get("exp"));
const nowS = () => Math.floor(Date.now() / 1000);

describe("preview rules (pure)", () => {
  const m = { id: "m1", storageKey: "media/u/a.mp4", thumbnailKey: "thumbs/u/a.jpg", mimeType: "video/mp4" };
  test("which stored object a part shows", () => {
    expect(previewKey(m, "file")).toBe("media/u/a.mp4");
    expect(previewKey(m, "thumb")).toBe("thumbs/u/a.jpg");
    expect(previewKey({ ...m, thumbnailKey: null }, "thumb")).toBeNull(); // a video without a frame has no picture
    expect(previewKey({ ...m, thumbnailKey: null, mimeType: "image/png", storageKey: "media/u/p.png" }, "thumb")).toBe("media/u/p.png"); // a photo is its own
    expect(previewKey({ ...m, storageKey: "sample/demo.mp4" }, "file")).toBeNull();
    expect(previewKey({ ...m, thumbnailKey: "/samples/poster.jpg" }, "thumb")).toBe("/samples/poster.jpg");
    expect(isPublicPath("/samples/poster.jpg")).toBe(true);
    expect(isPublicPath("thumbs/u/a.jpg")).toBe(false);
  });
  test("a preview path carries no key and no token, and changes when the file does", () => {
    const p = previewPath(mediaPreviewBase("m1"), "thumb", "thumbs/u/a.jpg");
    expect(p).toStartWith("/api/media/m1/preview?part=thumb&v=");
    expect(p).not.toContain("thumbs");
    expect(p).not.toMatch(/exp=|sig=|token=|X-Amz/i);
    expect(previewPath(mediaPreviewBase("m1"), "file", "media/u/a.mp4")).toBe(`/api/media/m1/preview?v=${keyTag("media/u/a.mp4")}`);
    expect(keyTag("a")).not.toBe(keyTag("b"));
    expect(keyTag("media/u/a.mp4")).toMatch(/^[0-9a-z]{7}$/);
    expect(coverPreviewBase("p 1")).toBe("/api/posts/p%201/cover");
    expect(reviewPreviewBase("tok")).toBe("/api/review/tok/media");
    expect(partOf("thumb")).toBe("thumb");
    expect(partOf("anything")).toBe("file");
    expect(partOf(null)).toBe("file");
  });
  test("the browser knows a preview path, relative or absolute on its own origin only", () => {
    const o = "https://outlly.test";
    expect(isPreviewPath("/api/media/m1/preview?v=1")).toBe(true);
    expect(isPreviewPath("/api/posts/p1/cover?v=1")).toBe(true);
    expect(isPreviewPath("/api/review/tok/media?part=thumb&v=1")).toBe(true);
    expect(isPreviewPath(`${o}/api/media/m1/preview?v=1`, o)).toBe(true);
    expect(isPreviewPath("https://evil.test/api/media/m1/preview", o)).toBe(false);
    expect(isPreviewPath("//evil.test/api/media/m1/preview")).toBe(false);
    expect(isPreviewPath("/api/media/m1")).toBe(false);
    expect(isPreviewPath("/api/files/media/a.mp4?exp=1&sig=x")).toBe(false);
    expect(isPreviewPath("blob:https://outlly.test/1234", o)).toBe(false);
    expect(isPreviewPath(null)).toBe(false);
  });
  test("a failing video reloads at most once per gap", () => {
    expect(shouldReload(undefined, 1000)).toBe(true);
    expect(shouldReload(1000, 1000 + RELOAD_GAP_MS - 1)).toBe(false);
    expect(shouldReload(1000, 1000 + RELOAD_GAP_MS)).toBe(true);
    expect(RELOAD_GAP_MS).toBeGreaterThanOrEqual(10_000);
  });
  test("TTLs come from env with safe bounds: previews 15 min, the app 6 h", () => {
    const e = read("lib/env.ts");
    expect(e).toContain("MEDIA_PREVIEW_TTL_SEC: z.coerce.number().int().min(60).max(3600).default(900)");
    expect(e).toContain("MEDIA_NATIVE_URL_TTL_SEC: z.coerce.number().int().min(60).max(21_600).default(21_600)");
    expect(preview.PREVIEW_TTL_S).toBe(Number(process.env.MEDIA_PREVIEW_TTL_SEC ?? 900));
    expect(preview.NATIVE_TTL_S).toBe(Number(process.env.MEDIA_NATIVE_URL_TTL_SEC ?? 21_600));
  });
});

describe("the media gateway", () => {
  test("the owner gets a 302 to a short-lived signed link, never cached", async () => {
    const u = await person();
    const m = await video(u.id, { thumb: true });
    signIn(u);
    const r = await getMedia(m.id);
    expect(r.status).toBe(302);
    const loc = r.headers.get("location")!;
    expect(loc).toStartWith(`/api/files/${m.storageKey}?exp=`);
    expect(expOf(loc) - nowS()).toBeLessThanOrEqual(preview.PREVIEW_TTL_S + 1);
    expect(expOf(loc) - nowS()).toBeGreaterThan(preview.PREVIEW_TTL_S - 30);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    const t = await getMedia(m.id, "?part=thumb&v=x");
    expect(t.headers.get("location")).toStartWith(`/api/files/${m.thumbnailKey}?exp=`);
  });
  test("?as=json answers with the link itself, for canvas readers", async () => {
    const u = await person();
    const m = await video(u.id);
    signIn(u);
    const r = await getMedia(m.id, "?as=json");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect((await r.json()).url).toStartWith(`/api/files/${m.storageKey}?exp=`);
  });
  test("someone else's file is a 404, signed out is a 401, a video with no frame has no picture", async () => {
    const owner = await person();
    const m = await video(owner.id);
    signIn(await person());
    expect((await getMedia(m.id)).status).toBe(404);
    signIn(null);
    expect((await getMedia(m.id)).status).toBe(401);
    signIn(owner);
    expect((await getMedia(m.id, "?part=thumb")).status).toBe(404);
    const photo = await video(owner.id, { mime: "image/jpeg" });
    expect((await getMedia(photo.id, "?part=thumb")).headers.get("location")).toStartWith(`/api/files/${photo.storageKey}?exp=`);
  });
  test("the lock is the media library's own (owner, team, R1373 workspace)", () => {
    expect(read("app/api/media/[id]/preview/route.ts")).toContain("await ownedMedia(user.id,");
    expect(read("lib/services.ts")).toContain("if (!m || !(await canReachMedia(userId, m))) throw new HttpError(404");
  });
});

describe("covers and review links", () => {
  test("a cover: the owner gets a redirect, anyone else a 404", async () => {
    const u = await person();
    const m = await video(u.id);
    const post = await db.post.create({ data: { userId: u.id, mediaId: m.id, status: "draft", coverKey: `r1387/${tag()}-cover.jpg` } });
    const none = await db.post.create({ data: { userId: u.id, mediaId: m.id, status: "draft" } });
    const get = (id: string) => coverRoute.GET(req(`/api/posts/${id}/cover`), { params: { id } } as never);
    signIn(u);
    const r = await get(post.id);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toStartWith(`/api/files/${post.coverKey}?exp=`);
    expect((await get(none.id)).status).toBe(404);
    signIn(await person());
    expect((await get(post.id)).status).toBe(404);
  });
  test("a review token reaches its own post's media only; a wrong token is a 404", async () => {
    const u = await person();
    const m = await video(u.id, { thumb: true });
    const post = await db.post.create({ data: { userId: u.id, mediaId: m.id, status: "draft" } });
    const token = `r1387tok${tag()}`.padEnd(40, "x");
    await db.reviewRequest.create({ data: { postId: post.id, tokenHash: review.hashReviewToken(token), expiresAt: new Date(Date.now() + 864e5) } });
    signIn(null);
    const get = (t: string, q = "") => reviewRoute.GET(req(`/api/review/${t}/media${q}`), { params: { token: t } } as never);
    const r = await get(token);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toStartWith(`/api/files/${m.storageKey}?exp=`);
    expect((await get(token, "?part=thumb")).headers.get("location")).toStartWith(`/api/files/${m.thumbnailKey}?exp=`);
    expect((await get("not-a-real-token-at-all-000000")).status).toBe(404);
    const pkg = await review.reviewPackage(token);
    expect(pkg!.post.media.url).toStartWith(`/api/review/${token}/media?v=`);
    expect(pkg!.post.media.thumbnailUrl).toStartWith(`/api/review/${token}/media?part=thumb&v=`);
  });
});

describe("what a view carries", () => {
  test("the web gets preview paths; signed mode and the app get direct links with their own TTL", async () => {
    const u = await person();
    const m = await video(u.id, { thumb: true });
    g.__r1387Headers = {};
    const web = await services.mediaView(m);
    expect(web.url).toBe(previewPath(mediaPreviewBase(m.id), "file", m.storageKey));
    expect(web.thumbnailUrl).toBe(previewPath(mediaPreviewBase(m.id), "thumb", m.thumbnailKey!));
    expect(JSON.stringify(web)).not.toMatch(/exp=|sig=/);
    const signed = await services.mediaView(m, { signed: true });
    expect(signed.url).toStartWith(`/api/files/${m.storageKey}?exp=`);
    expect(expOf(signed.url!) - nowS()).toBeLessThanOrEqual(preview.PREVIEW_TTL_S + 1);
    g.__r1387Headers = APP;
    const app = await services.mediaView(m);
    expect(app.url).toStartWith(`/api/files/${m.storageKey}?exp=`);
    expect(expOf(app.url!) - nowS()).toBeGreaterThan(preview.NATIVE_TTL_S - 30);
    g.__r1387Headers = {};
    expect(await preview.previewUrl(m, "file", { app: true })).toStartWith("/api/files/");
    expect(await preview.previewUrl(m, "file", { app: false })).toStartWith("/api/media/");
    expect(await preview.coverPreviewUrl("p1", "covers/x.jpg")).toBe(previewPath(coverPreviewBase("p1"), "file", "covers/x.jpg"));
    expect(await preview.coverPreviewUrl("p1", null)).toBeNull();
    expect(await preview.coverPreviewUrl("p1", "/samples/c.jpg")).toBe("/samples/c.jpg");
  });
});

describe("the storage gateway", () => {
  test("never cached, and an expired link is refused", async () => {
    const key = `r1387/${tag()}.jpg`;
    await storage.put(key, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), "image/jpeg");
    written.push(key);
    const url = await storage.signedUrl(key, 60);
    const call = (u: string) => filesRoute.GET(new NextRequest(`http://localhost${u}`), { params: Promise.resolve({ key: key.split("/") }) });
    const ok = await call(url);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    const old = await import("../lib/storage").then((s) => s.signKey(key, nowS() - 5));
    expect((await call(`/api/files/${key}?exp=${nowS() - 5}&sig=${old}`)).status).toBe(403);
  });
});

describe("the service worker leaves the gateways to the browser", () => {
  test("routeOf is null for preview paths", () => {
    const ORIGIN = "https://outlly.test";
    const ctx: Record<string, unknown> = { addEventListener: () => {}, location: { origin: ORIGIN }, clients: {}, registration: {}, navigator: {}, caches: {}, fetch: () => {}, setTimeout, clearTimeout, Response, Headers, URL, Promise, console };
    ctx.self = ctx;
    vm.createContext(ctx);
    const routeOf = vm.runInContext(`${readFileSync("public/sw.js", "utf8")}\n;routeOf`, ctx) as (r: unknown, u: URL, o: string) => string | null;
    for (const p of ["/api/media/m1/preview?v=1", "/api/media/m1/preview?part=thumb&v=1", "/api/posts/p1/cover?v=1", "/api/review/tok/media?v=1"]) {
      const r = { url: ORIGIN + p, method: "GET", mode: "no-cors", cache: "default", headers: new Headers() };
      expect(routeOf(r, new URL(r.url), ORIGIN)).toBeNull();
    }
  });
});

describe("wiring", () => {
  test("no 6 h signing is left on any screen's path; publishing keeps its own", () => {
    for (const f of ["lib/services.ts", "lib/media/library.ts", "lib/analytics.ts", "lib/dashboard/pulse.ts", "app/api/posts/sending/route.ts", "lib/clipper/jobs.ts"]) {
      expect(read(f)).not.toMatch(/6 \* 3600(?!_000)/); // STUCK_MS (6 * 3600_000) in posts/sending is a sweeper window, not a link
    }
    const h = read("lib/queue/handlers.ts");
    expect(h).toContain("export const PUBLISH_URL_TTL_S = 6 * 3600;");
    expect(h).toContain("absolute(await storage.signedUrl(m.storageKey, PUBLISH_URL_TTL_S))");
    expect(h).toContain("absolute(await storage.signedUrl(coverKey, PUBLISH_URL_TTL_S))");
    expect(read("lib/clipper/jobs.ts")).toContain("const SIGNED_TTL_MS = PREVIEW_TTL_S * 1000;");
  });
  test("cached summaries keep a web copy and an app copy", () => {
    expect(read("lib/analytics.ts")).toContain(':${app ? "app" : "web"}`');
    expect(read("lib/dashboard/pulse.ts")).toContain(':${app ? "app" : "web"}`');
  });
  test("canvas and fetch readers resolve the signed link first", () => {
    expect(read("components/create/frame.ts")).toContain("const src = await directSrc(url, signal);");
    const c = read("lib/client/captions.ts");
    expect(c).toContain("await fetch(await directSrc(src, signal), { signal })");
    expect(c.match(/video\.src = await directSrc\(src, opts\.signal\);/g)?.length).toBe(2);
  });
  test("a lapsed video link heals in the studio and on review pages", () => {
    expect(read("app/(studio)/layout.tsx")).toContain("<MediaRefresh />");
    expect(read("app/review/[token]/page.tsx")).toContain("<MediaRefresh />");
    const r = read("components/shell/MediaRefresh.tsx");
    expect(r).toContain('document.addEventListener("error", onError, true);');
    expect(r).toContain("isPreviewPath(src, window.location.origin)");
  });
});
