/**
 * Round 1365: photos in the support chat.
 * - Server rules: the type is read from the bytes, 8 MB cap, up to 4 per message, signed in only, per-user rate limit.
 * - Every photo is re-encoded: EXIF (and its location) is gone, the long side is at most 2000 px, PNG transparency
 *   lands on white, a small thumbnail is made.
 * - Ownership: another person can neither attach nor read someone's photos; a support admin can read them.
 * - A photo-only message gets Pip's plain acknowledgement (no model call) and stays on the message.
 * - Live Assist: photos ride the customer's message to the specialist.
 * - Housekeeping: unsent uploads and photos of deleted conversations are swept, files queued for removal.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { NextRequest } from "next/server";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (n: string) => jar.has(n),
  set: (n: string | { name: string; value: string }, v?: string, o?: Record<string, unknown>) => {
    if (typeof n === "object") {
      const { name, value, ...rest } = n as { name: string; value: string };
      jar.set(name, { value, opts: rest });
    } else jar.set(n, { value: v ?? "", opts: o ?? {} });
  },
  delete: (n: string | { name: string }) => jar.delete(typeof n === "object" ? n.name : n),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const { db } = await import("../lib/db");
const { createSession } = await import("../lib/auth");
const { storage } = await import("../lib/storage");
const { runCleanups } = await import("../lib/account-cleanup");
const core = await import("../lib/support/attachments-core");
const att = await import("../lib/support/attachments");
const live = await import("../lib/support/live");
const conv = await import("../lib/support/conversations");
const { photoT, PHOTO_T } = await import("../lib/i18n/support");
const { POST: upPOST, GET: upGET } = await import("../app/api/support/attachments/route");
const { DELETE: upDELETE } = await import("../app/api/support/attachments/[id]/route");
const { POST: chatPOST } = await import("../app/api/support/chat/route");

const users: string[] = [];
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const mkUser = async (t: string) => {
  const email = `photo1365-${t}-${tag()}@test.dev`;
  const u = await db.user.create({ data: { name: `Robin ${t}`, email, passwordHash: "x", emailVerifiedAt: new Date(), emailVerifiedFor: email } });
  users.push(u.id);
  return u;
};
const signIn = async (id: string) => { jar.clear(); await createSession(id); };
const H = { origin: "http://localhost", host: "localhost", "x-forwarded-for": "10.136.5.1" };
const upload = (body: Buffer, type = "image/jpeg") => upPOST(new NextRequest("http://localhost/api/support/attachments", { method: "POST", body, headers: { ...H, "content-type": type } }), { params: {} } as never);
const getLinks = (qs: string) => upGET(new NextRequest(`http://localhost/api/support/attachments?${qs}`, { headers: H }), { params: {} } as never);
const chat = (body: unknown) => chatPOST(new NextRequest("http://localhost/api/support/chat", { method: "POST", body: JSON.stringify(body), headers: { ...H, "content-type": "application/json" } }), { params: {} } as never);
const readAll = async (key: string) => {
  const { stream } = await storage.read(key);
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(parts);
};

const jpegWithExif = () =>
  sharp({ create: { width: 3000, height: 1500, channels: 3, background: { r: 200, g: 40, b: 40 } } })
    .jpeg()
    .withMetadata({ exif: { IFD0: { Copyright: "secret-owner", Artist: "GPS 12.97 77.59" } } })
    .toBuffer();
const tinyPngSync = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();
const tinyPng = (alpha = 1) => sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha } } }).png().toBuffer();

beforeEach(() => jar.clear());
afterAll(async () => {
  jar.clear();
  await db.supportAttachment.deleteMany({ where: { userId: { in: users } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
});

describe("1 pure rules", () => {
  test("the type comes from the bytes, not the name or the header", async () => {
    expect(core.sniffPhoto(await jpegWithExif())).toBe("image/jpeg");
    expect(core.sniffPhoto(await tinyPng())).toBe("image/png");
    expect(core.sniffPhoto(await sharp({ create: { width: 4, height: 4, channels: 3, background: "#fff" } }).webp().toBuffer())).toBe("image/webp");
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(12)]);
    expect(core.sniffPhoto(heic)).toBe("image/heic");
    expect(core.sniffPhoto(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(core.sniffPhoto(Buffer.from("GIF89a......"))).toBeNull();
    expect(core.isAcceptedType("image/heic")).toBe(false);
  });
  test("client checks: type, size, room for four, send waits for uploads", () => {
    expect(core.precheck({ type: "image/png", name: "a.png", size: 1000 })).toBeNull();
    expect(core.precheck({ type: "image/gif", name: "a.gif", size: 1000 })).toBe("type");
    expect(core.precheck({ type: "image/jpeg", name: "a.jpg", size: core.PHOTO_MAX_BYTES + 1 })).toBe("size");
    expect(core.isHeicFile({ type: "", name: "IMG_1.HEIC" })).toBe(true);
    const k = (n: number) => Array.from({ length: n }, (_, i) => ({ key: String(i) }));
    expect(core.roomFor(k(3), 5)).toEqual({ take: 1, dropped: 4 });
    expect(core.roomFor(k(4), 1)).toEqual({ take: 0, dropped: 1 });
    expect(core.roomFor(k(0), 2)).toEqual({ take: 2, dropped: 0 });
    expect(core.canSend("", [])).toBe(false);
    expect(core.canSend("  hi ", [])).toBe(true);
    expect(core.canSend("", [{ status: "done" }])).toBe(true);
    expect(core.canSend("hi", [{ status: "done" }, { status: "uploading" }])).toBe(false);
    expect(core.canSend("hi", [{ status: "failed" }])).toBe(false);
    expect(core.uploading([{ status: "uploading" }])).toBe(true);
    const ph = (id: string) => ({ id, w: 1, h: 1, thumb: `t-${id}`, full: `f-${id}` });
    expect(core.doneIds([{ status: "done", photo: ph("a1b2c3d4e5") }, { status: "failed" }])).toEqual(["a1b2c3d4e5"]);
    expect(core.refreshPhotos([ph("x"), ph("y")], [{ ...ph("y"), thumb: "new" }])!.map((p) => p.thumb)).toEqual(["t-x", "new"]);
    expect(core.cleanIds(["abcdefgh12", "bad id!", "abcdefgh12", 7], 4)).toEqual(["abcdefgh12"]);
    expect(core.fitInside(4000, 3000, 2000)).toEqual({ w: 2000, h: 1500 });
    expect(core.photoPreview(1)).toBe("Photo");
    expect(core.photoPreview(3)).toBe("3 photos");
  });
  test("every language has every photo string; missing keys fall back to English", () => {
    for (const [lang, t] of Object.entries(PHOTO_T)) {
      for (const k of Object.keys(PHOTO_T.en) as (keyof typeof PHOTO_T.en)[]) expect([lang, typeof t[k]]).toEqual([lang, typeof PHOTO_T.en[k]]);
      expect(photoT(lang as never).alt(1, 3)).toMatch(/1.*3|3.*1|[١١٣]/);
    }
    expect(photoT("en").alt(1, 3)).toBe("Photo you sent, 1 of 3");
    expect(photoT("zz" as never).attach).toBe(PHOTO_T.en.attach);
  });
});

describe("2 upload rules on the server", () => {
  test("signed out cannot upload", async () => {
    const r = await upload(await tinyPng());
    expect(r.status).toBe(401);
  });
  test("over 8 MB, wrong types and HEIC are refused with a reason", async () => {
    expect(() => att.checkUpload(Buffer.alloc(core.PHOTO_MAX_BYTES + 1, 0xff))).toThrow(att.PHOTO_TEXT.size);
    const u = await mkUser("rules");
    await signIn(u.id);
    const big = await upload(Buffer.alloc(core.PHOTO_MAX_BYTES + 10, 1));
    expect(big.status).toBe(413);
    const gif = await upload(Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;"), "image/jpeg");
    expect(gif.status).toBe(415);
    expect((await gif.json()).error).toBe(att.PHOTO_TEXT.type);
    const heic = await upload(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(40)]), "image/heic");
    expect(heic.status).toBe(415);
    expect((await heic.json()).error).toBe(att.PHOTO_TEXT.heic);
    const html = await upload(Buffer.from("<html><script>alert(1)</script></html>"), "image/png");
    expect(html.status).toBe(415);
  });
  test("a real JPEG with EXIF: stored without EXIF, long side 2000, thumbnail small, private key under support/", async () => {
    const u = await mkUser("exif");
    await signIn(u.id);
    const src = await jpegWithExif();
    expect((await sharp(src).metadata()).exif).toBeDefined();
    const r = await upload(src);
    expect(r.status).toBe(201);
    const { photo } = (await r.json()) as { photo: { id: string; w: number; h: number; thumb: string; full: string } };
    expect([photo.w, photo.h]).toEqual([2000, 1000]);
    const row = await db.supportAttachment.findUniqueOrThrow({ where: { id: photo.id } });
    expect(row.userId).toBe(u.id);
    expect(row.status).toBe("uploaded");
    expect(row.storageKey.startsWith(`support/${u.id}/`)).toBe(true);
    expect(photo.full).not.toContain("/public/");
    const out = await readAll(row.storageKey);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.exif).toBeUndefined();
    expect(out.includes(Buffer.from("secret-owner"))).toBe(false);
    expect(Math.max(meta.width!, meta.height!)).toBe(2000);
    const thumb = await sharp(await readAll(row.thumbKey)).metadata();
    expect(Math.max(thumb.width!, thumb.height!)).toBeLessThanOrEqual(core.PHOTO_THUMB_SIDE);
    expect(thumb.exif).toBeUndefined();
  });
  test("a transparent PNG is flattened on white", async () => {
    const u = await mkUser("png");
    const p = await att.storePhoto(u.id, await tinyPng(0));
    const row = await db.supportAttachment.findUniqueOrThrow({ where: { id: p.id } });
    const { data } = await sharp(await readAll(row.storageKey)).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(240);
    expect(data[1]).toBeGreaterThan(240);
    expect(data[2]).toBeGreaterThan(240);
  });
  test("rate limited per person", async () => {
    const u = await mkUser("rate");
    const png = await tinyPng();
    for (let i = 0; i < core.PHOTO_RATE.limit; i++) await att.storePhoto(u.id, png);
    await expect(att.storePhoto(u.id, png)).rejects.toMatchObject({ status: 429 });
    const other = await mkUser("rate-other");
    await expect(att.storePhoto(other.id, png)).resolves.toBeDefined();
  });
});

describe("3 ownership", () => {
  test("another person can't attach or read; the owner and a support admin can; ids alone are not enough", async () => {
    const a = await mkUser("own-a");
    const b = await mkUser("own-b");
    const p = await att.storePhoto(a.id, await tinyPng());
    await expect(att.claimable(b.id, [p.id])).rejects.toMatchObject({ status: 409 });
    expect(await att.claimable(a.id, [p.id])).toEqual([p.id]);
    await expect(att.claimable(a.id, ["aaaaaaaa1", "aaaaaaaa2", "aaaaaaaa3", "aaaaaaaa4", "aaaaaaaa5"])).rejects.toMatchObject({ status: 400 });
    expect(await att.freshLinks({ userId: b.id }, [p.id])).toEqual([]);
    expect((await att.freshLinks({ userId: a.id }, [p.id])).map((x) => x.id)).toEqual([p.id]);
    // An upload nobody has sent yet is the owner's alone; once on a message, support can read it.
    expect(await att.freshLinks({ adminRole: "support" }, [p.id])).toEqual([]);
    const cid = await conv.recordTurn({ userId: a.id, conversation: null, question: "see this", answer: "ok", askedAt: new Date(), photos: [p.id] });
    expect((await att.freshLinks({ adminRole: "support" }, [p.id])).map((x) => x.id)).toEqual([p.id]);
    expect((await att.freshLinks({ userId: a.id }, [p.id])).map((x) => x.id)).toEqual([p.id]);
    expect(await att.freshLinks({ userId: b.id }, [p.id])).toEqual([]);
    expect(await att.freshLinks({ adminRole: "marketing" }, [p.id])).toEqual([]);
    await expect(att.claimable(a.id, [p.id])).rejects.toMatchObject({ status: 409 });
    expect(cid).toBeTruthy();
    await signIn(b.id);
    const rb = await getLinks(`ids=${p.id}`);
    expect(rb.status).toBe(200);
    expect((await rb.json()).items).toEqual([]);
    jar.clear();
    expect((await getLinks(`ids=${p.id}`)).status).toBe(401);
    expect((await getLinks(`ids=${p.id}&as=admin`)).status).toBe(401);
    await signIn(b.id);
    const del = await upDELETE(new NextRequest(`http://localhost/api/support/attachments/${p.id}`, { method: "DELETE", headers: H }), { params: { id: p.id } } as never);
    expect(del.status).toBe(200);
    expect(await db.supportAttachment.count({ where: { id: p.id } })).toBe(1);
    const q = await att.storePhoto(a.id, await tinyPng());
    await att.removeUnsent(b.id, q.id);
    expect(await db.supportAttachment.count({ where: { id: q.id } })).toBe(1);
    await att.removeUnsent(a.id, q.id);
    expect(await db.supportAttachment.count({ where: { id: q.id } })).toBe(0);
  });
  test("signed out with photos in the chat is refused", async () => {
    const r = await chat({ message: "", photos: ["abcdefgh12"] });
    expect(r.status).toBe(401);
  });
});

describe("4 Pip and the conversation", () => {
  test("photos only: plain acknowledgement, no model, the photos stay on the message and reload with fresh links", async () => {
    const u = await mkUser("pip");
    const p1 = await att.storePhoto(u.id, await tinyPng());
    const p2 = await att.storePhoto(u.id, await tinyPng());
    await signIn(u.id);
    const r = await chat({ message: "", photos: [p1.id, p2.id], lang: "en" });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.photoAck).toBe(true);
    expect(j.answer).toBe(photoT("en").ack(2));
    expect(j.conversationId).toBeTruthy();
    const rows = await db.supportAttachment.findMany({ where: { id: { in: [p1.id, p2.id] } }, orderBy: { position: "asc" } });
    expect(rows.map((x) => [x.id, x.status, x.conversationId])).toEqual([[p1.id, "attached", j.conversationId], [p2.id, "attached", j.conversationId]]);
    const c = await conv.getConversation(u.id, j.conversationId);
    const mine = (c!.messages as { role: string; photos?: { id: string }[] }[]).find((m) => m.role === "user");
    expect(mine!.photos!.map((x) => x.id)).toEqual([p1.id, p2.id]);
    const again = await chat({ message: "and again", photos: [p1.id], conversationId: j.conversationId });
    expect(again.status).toBe(409);
  });
});

describe("5 Live Assist", () => {
  test("photos reach the specialist with the message, in order, and count as a message", async () => {
    const u = await mkUser("live");
    const r = await live.requestHuman(u.id, { message: "My reel failed, here is the screen" });
    const p1 = await att.storePhoto(u.id, await tinyPng());
    const p2 = await att.storePhoto(u.id, await tinyPng());
    const sent = await live.customerSend(u.id, { conversationId: r.conversationId, text: "", cid: `c${tag().replace(/-/g, "")}`, photos: [p2.id, p1.id] });
    expect(sent.message.photos!.map((x) => x.id)).toEqual([p2.id, p1.id]);
    const admin = await db.adminUser.create({ data: { login: `photo1365-${tag()}`, name: "Sam", role: "support", passwordHash: `x-${tag()}` } });
    const s = await db.supportSession.findUniqueOrThrow({ where: { id: r.session!.id } });
    expect(s.unreadAgent).toBe(2);
    expect(s.preview).toBe("2 photos");
    try {
      const d = await live.detail({ id: admin.id, name: admin.name, login: admin.login, role: "support" } as never, r.session!.id);
      const msg = (d as { messages: { photos?: { id: string }[]; text: string }[] }).messages.find((m) => m.photos?.length);
      expect(msg!.photos!.map((x) => x.id)).toEqual([p2.id, p1.id]);
    } finally {
      await db.adminUser.delete({ where: { id: admin.id } });
    }
  });
});

describe("6 housekeeping", () => {
  test("unsent uploads over an hour old and photos of a deleted conversation are removed, files queued", async () => {
    const u = await mkUser("sweep");
    const stale = await att.storePhoto(u.id, await tinyPng());
    await db.supportAttachment.update({ where: { id: stale.id }, data: { createdAt: new Date(Date.now() - 2 * core.PHOTO_STALE_MS) } });
    const fresh = await att.storePhoto(u.id, await tinyPng());
    const sent = await att.storePhoto(u.id, await tinyPng());
    const cid = await conv.recordTurn({ userId: u.id, conversation: null, question: "", answer: "ok", askedAt: new Date(), photos: [sent.id] });
    const sentRow = await db.supportAttachment.findUniqueOrThrow({ where: { id: sent.id } });
    await db.pipConversation.delete({ where: { id: cid } });
    for (let i = 0; i < 20; i++) {
      const r = await att.sweepSupportPhotos({ limit: 200 });
      if (!r.stale && !r.orphaned) break;
    }
    expect(await db.supportAttachment.count({ where: { id: { in: [stale.id, sent.id] } } })).toBe(0);
    expect(await db.supportAttachment.count({ where: { id: fresh.id } })).toBe(1);
    const queued = await db.storageCleanup.findMany({ where: { userId: u.id, purpose: "support" } });
    expect(queued.map((q) => q.key)).toContain(sentRow.storageKey);
    expect(queued.map((q) => q.key)).toContain(sentRow.thumbKey);
    await runCleanups({});
    await expect(readAll(sentRow.storageKey)).rejects.toBeDefined();
    expect((await att.supportPhotoKeys(u.id)).length).toBe(1);
  });
});

describe("7 the widget wiring", () => {
  const widget = readFileSync("components/support/ChatWidget.tsx", "utf8");
  test("attach button named, disabled signed out, paste, drop, send waits for uploads", () => {
    expect(widget).toContain("aria-label={signedIn ? pt.attach : pt.signedOut}");
    expect(widget).toContain("onPaste=");
    expect(widget).toContain("onDrop={dropIn}");
    expect(widget).toContain("disabled={!canSend(input, pics.drafts)");
    expect(widget).toContain("accept={PHOTO_PICKER}");
  });
});

describe("8 memory on a 512 MB box (verify finding 2)", () => {
  test("a picture over 25 MP is refused from its header, before any decode", async () => {
    const big = await sharp({ create: { width: 6000, height: 5000, channels: 3, background: { r: 9, g: 9, b: 9 } } }).png({ compressionLevel: 9 }).toBuffer();
    expect(big.length).toBeLessThan(core.PHOTO_MAX_BYTES);
    await expect(att.checkPixels(big)).rejects.toMatchObject({ status: 413, message: att.PHOTO_TEXT.pixels });
    const u = await mkUser("mp");
    await signIn(u.id);
    const r = await upload(big, "image/png");
    expect(r.status).toBe(413);
    expect(JSON.stringify(await r.json())).toContain("25 megapixels");
    expect(await db.supportAttachment.count({ where: { userId: u.id } })).toBe(0);
    await expect(att.checkPixels(await jpegWithExif())).resolves.toBeUndefined();
  });
  test("re-encodes run one at a time; a second upload waits and still succeeds", async () => {
    const u = await mkUser("gate");
    const src = await jpegWithExif();
    let peak = 0;
    let on = true;
    const watch = (async () => {
      while (on) {
        peak = Math.max(peak, att.reencodesInFlight());
        await new Promise((r) => setImmediate(r));
      }
    })();
    const done = await Promise.all([att.storePhoto(u.id, src), att.storePhoto(u.id, src), att.storePhoto(u.id, src)]);
    on = false;
    await watch;
    expect(done.map((p) => p.w)).toEqual([2000, 2000, 2000]);
    expect(peak).toBe(1);
    expect(att.reencodesInFlight()).toBe(0);
    await expect(att.reencode(Buffer.from("not a photo"))).rejects.toMatchObject({ status: 422 });
    expect((await att.storePhoto(u.id, await tinyPng())).w).toBe(40);
  });
});

describe("9 account deletion while a photo uploads (verify finding 11)", () => {
  const withPut = async (hook: (key: string) => Promise<void>, fn: () => Promise<unknown>) => {
    const put = storage.put.bind(storage);
    (storage as { put: typeof storage.put }).put = async (...a: Parameters<typeof storage.put>) => {
      await hook(a[0]);
      return put(...a);
    };
    try {
      return await fn();
    } finally {
      (storage as { put: typeof storage.put }).put = put;
    }
  };
  test("the row is written before the file, so no file is ever without a row", async () => {
    const u = await mkUser("order");
    const seen: number[] = [];
    await withPut(async (key) => void seen.push(await db.supportAttachment.count({ where: { storageKey: key.replace(/_t\.jpg$/, ".jpg") } })), () => att.storePhoto(u.id, Buffer.from(tinyPngSync)));
    expect(seen).toEqual([1, 1]);
  });
  test("deleted mid-upload: the upload is refused and its files are queued for removal", async () => {
    const u = await mkUser("race");
    let key = "";
    const err = await withPut(
      async (k) => {
        if (key) return;
        key = k;
        // What deleteAccount does meanwhile: its transaction takes the rows it read earlier (none) and the user.
        await db.user.delete({ where: { id: u.id } });
      },
      () => att.storePhoto(u.id, Buffer.from(tinyPngSync)).catch((e) => e),
    );
    expect(err).toMatchObject({ status: 401 });
    expect(await db.supportAttachment.count({ where: { userId: u.id } })).toBe(0);
    const queued = (await db.storageCleanup.findMany({ where: { userId: u.id, purpose: "support" } })).map((q) => q.key);
    expect(queued).toContain(key);
    expect(queued).toContain(key.replace(/\.jpg$/, "_t.jpg"));
    await expect(readAll(key)).rejects.toBeDefined();
  });
  test("a row the deletion did not read survives its transaction and dropUserPhotos queues its files", async () => {
    const u = await mkUser("after");
    const read = await att.supportPhotoKeys(u.id);
    const late = await att.storePhoto(u.id, Buffer.from(tinyPngSync));
    const row = await db.supportAttachment.findUniqueOrThrow({ where: { id: late.id } });
    await db.supportAttachment.deleteMany({ where: { userId: u.id, storageKey: { in: read.map((p) => p.storageKey) } } });
    expect(await db.supportAttachment.count({ where: { id: late.id } })).toBe(1);
    expect(await att.dropUserPhotos(u.id)).toBe(1);
    expect(await db.supportAttachment.count({ where: { userId: u.id } })).toBe(0);
    const queued = (await db.storageCleanup.findMany({ where: { userId: u.id, purpose: "support" } })).map((q) => q.key);
    expect(queued).toEqual(expect.arrayContaining([row.storageKey, row.thumbKey]));
  });
  test("deleteAccount reads keys, deletes only those rows in its transaction, then drops the rest", () => {
    const src = readFileSync("lib/account.ts", "utf8");
    expect(src).toContain("storageKey: { in: supportPhotos.map((p) => p.storageKey) }");
    expect(src.indexOf("m.dropUserPhotos(me.id)")).toBeGreaterThan(src.indexOf("db.user.delete({ where: { id: me.id } })"));
  });
});
