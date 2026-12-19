/**
 * R1536: the founder's choice for storage ("go with your recommendations"): a posted video's original moves to Trash
 * 7 days after every post using it is live everywhere, is told about like anything in Trash, and only the original is
 * deleted 30 days later. The post, its captions, numbers and thumbnail stay. "Keep original videos after posting"
 * (Settings, Storage, off by default) keeps them all. Photos, videos with no thumbnail, partial or failed posts,
 * rehearsals, running repeats, and files kept from Trash once are left alone.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as realStorage from "../lib/storage";
import type { StorageDriver } from "../lib/storage";
import { MB } from "../lib/storage/quota-core";
import { ORIGINAL_GONE, ORIGINAL_GONE_KEEP, POSTED_KEEP_DAYS, postedCandidate, postedDue, postedSince, type PostedPost } from "../lib/storage/posted-core";
import { trashNotice } from "../lib/storage/notice-core";

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: () => undefined,
  delete: () => undefined,
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

// The same switch round-1193, round-1209 and round-1477 use, so whichever mock of lib/storage is installed last behaves the same.
const g = globalThis as unknown as { __r1193Storage?: StorageDriver; __queueBackend?: unknown };
const proxied = new Proxy(realStorage.storage, { get: (t, k) => Reflect.get(g.__r1193Storage ?? t, k) });
mock.module("../lib/storage", () => ({ ...realStorage, storage: proxied }));
let failRemove = false;
const removed: string[] = [];
const fake = {
  remove: async (key: string) => {
    if (failRemove) throw new Error("bucket says no");
    removed.push(key);
  },
} as unknown as StorageDriver;

let db: typeof import("../lib/db").db;
let L: typeof import("../lib/storage/lifecycle");
let decideTrash: typeof import("../lib/storage/trash").decideTrash;
let notifyTrashDue: typeof import("../lib/storage/monitor").notifyTrashDue;
let storageFiles: typeof import("../lib/storage/manager").storageFiles;
let storedBytes: typeof import("../lib/storage/quota").storedBytes;
let setKeepOriginals: typeof import("../lib/storage/keep-originals").setKeepOriginals;
let runCleanups: typeof import("../lib/account-cleanup").runCleanups;
let duplicatePost: typeof import("../lib/posts/duplicate").duplicatePost;
let mediaView: typeof import("../lib/services").mediaView;
let previousBackend: unknown;

beforeAll(async () => {
  g.__r1193Storage = fake;
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async () => undefined };
  ({ db } = await import("../lib/db"));
  L = await import("../lib/storage/lifecycle");
  ({ decideTrash } = await import("../lib/storage/trash"));
  ({ notifyTrashDue } = await import("../lib/storage/monitor"));
  ({ storageFiles } = await import("../lib/storage/manager"));
  ({ storedBytes } = await import("../lib/storage/quota"));
  ({ setKeepOriginals } = await import("../lib/storage/keep-originals"));
  ({ runCleanups } = await import("../lib/account-cleanup"));
  ({ duplicatePost } = await import("../lib/posts/duplicate"));
  ({ mediaView } = await import("../lib/services"));
}, 60_000);
afterAll(() => {
  if (g.__r1193Storage === fake) g.__r1193Storage = undefined;
  g.__queueBackend = previousBackend;
});

const DAY = 86_400_000;
const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const ago = (days: number, from = new Date()) => new Date(from.getTime() - days * DAY);
const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

async function owner(o: { keep?: boolean } = {}) {
  const t = tag();
  const now = new Date();
  const user = await db.user.create({ data: { name: "Posted", email: `po-${t}@test.dev`, passwordHash: "x", createdAt: ago(90), keepOriginals: o.keep ?? false } });
  const plan = await db.plan.create({
    data: { slug: `po1536-${t}`, name: "Creator", priceMinor: 49900, state: "hidden", sortOrder: 50, uploadMonthlyMb: 2048, storageMb: 4096, quotaPolicy: "auto", cycleAnchor: "signup", maxUploadMb: 0 },
  });
  await db.subscription.create({
    data: { userId: user.id, planId: plan.id, status: "active", priceMinor: plan.priceMinor, currency: "INR", interval: "month", provider: "mock", currentPeriodStart: ago(5, now), currentPeriodEnd: new Date(now.getTime() + 25 * DAY), createdAt: ago(5, now) },
  });
  return user;
}

type FileOpts = { thumb?: boolean; mime?: string; deletedAt?: Date | null; trashNoticeAt?: Date | null; keptAt?: Date | null };
const video = (userId: string, o: FileOpts = {}) => {
  const t = tag();
  return db.media.create({
    data: {
      userId, originalFilename: "launch.mp4", storageKey: `po1536/${userId}/${t}.mp4`, thumbnailKey: o.thumb === false ? null : `po1536/${userId}/${t}.jpg`,
      mimeType: o.mime ?? "video/mp4", size: 5 * MB, sizeBytes: BigInt(5 * MB), status: "ready", deletedAt: o.deletedAt ?? null, trashNoticeAt: o.trashNoticeAt ?? null, keptAt: o.keptAt ?? null,
    },
  });
};

type TargetOpts = { platformStatus?: string; practice?: boolean; publishedAt?: Date | null };
async function post(userId: string, mediaId: string, o: { status?: string; targets?: TargetOpts[]; slide?: boolean } = {}) {
  const targets = (o.targets ?? [{ publishedAt: ago(10) }, { publishedAt: ago(8) }]).map((t, i) => ({
    platform: ["instagram", "youtube", "linkedin"][i % 3]!,
    platformStatus: t.platformStatus ?? "published",
    practice: t.practice ?? false,
    publishedAt: t.publishedAt === undefined ? ago(8) : t.publishedAt,
  }));
  return db.post.create({
    data: {
      userId, mediaId: o.slide ? null : mediaId, title: "Launch", status: o.status ?? "published", format: o.slide ? "carousel" : "video",
      ...(o.slide ? { items: { create: [{ mediaId, position: 0 }] } } : {}),
      targets: { create: targets },
    },
  });
}

const row = (id: string) => db.media.findUnique({ where: { id } });
const audits = (mediaId: string) => db.auditLog.findMany({ where: { action: "media.purge", targetType: "media", targetId: mediaId } });

describe("the rule (pure)", () => {
  const now = new Date("2026-12-19T06:00:00Z");
  const live = (days: number) => ({ platformStatus: "published", practice: false, publishedAt: ago(days, now) });
  const p = (o: Partial<PostedPost> = {}): PostedPost => ({ status: "published", targets: [live(10), live(8)], recycleRules: [], ...o });
  const file = { mimeType: "video/mp4", thumbnailKey: "t.jpg", storageKey: "u/v.mp4", status: "ready", keptAt: null, originalGoneAt: null };

  test("the week counts from the last destination that went live, across every post using the file", () => {
    expect(POSTED_KEEP_DAYS).toBe(7);
    expect(postedSince([])).toBeNull();
    expect(postedSince([p(), p({ targets: [live(9), live(7)] })])!.getTime()).toBe(ago(7, now).getTime());
    expect(postedDue(file, [p({ targets: [live(7)] })], now)).toBe(true);
    expect(postedDue(file, [p({ targets: [live(6.9)] })], now)).toBe(false);
    expect(postedDue(file, [p(), p({ targets: [live(2)] })], now)).toBe(false);
  });

  test("anything not settled keeps the original", () => {
    for (const status of ["draft", "scheduled", "publishing", "partial", "failed"]) expect(postedSince([p({ status })])).toBeNull();
    for (const platformStatus of ["pending", "queued", "uploading", "processing", "failed"]) expect(postedSince([p({ targets: [live(9), { ...live(9), platformStatus }] })])).toBeNull();
    expect(postedSince([p({ targets: [{ ...live(9), practice: true }] })])).toBeNull();
    expect(postedSince([p({ targets: [{ ...live(9), publishedAt: null }] })])).toBeNull();
    expect(postedSince([p({ targets: [] })])).toBeNull();
    expect(postedSince([p({ recycleRules: [{ status: "active" }] })])).toBeNull();
    expect(postedSince([p({ recycleRules: [{ status: "paused" }] })])).toBeNull();
    expect(postedSince([p({ recycleRules: [{ status: "done" }, { status: "stopped" }] })])).not.toBeNull();
  });

  test("only a stored video with a thumbnail, never kept, still here", () => {
    expect(postedCandidate(file)).toBe(true);
    expect(postedCandidate({ ...file, mimeType: "image/jpeg" })).toBe(false);
    expect(postedCandidate({ ...file, mimeType: "application/pdf" })).toBe(false);
    expect(postedCandidate({ ...file, thumbnailKey: null })).toBe(false);
    expect(postedCandidate({ ...file, keptAt: now })).toBe(false);
    expect(postedCandidate({ ...file, originalGoneAt: now })).toBe(false);
    expect(postedCandidate({ ...file, storageKey: "sample/demo.mp4" })).toBe(false);
    expect(postedCandidate({ ...file, status: "uploading" })).toBe(false);
    expect(postedCandidate({ ...file, status: "failed" })).toBe(false);
  });

  test("the Trash notice says a posted video loses its original only", () => {
    const all = trashNotice({ files: 1, bytes: 5 * MB, purgeFrom: now, capacity: null, posted: 1 });
    expect(all.body).toContain("It is the original video of a post that went live over a week ago.");
    expect(all.body).toContain("the post, its captions, numbers and thumbnail stay");
    const some = trashNotice({ files: 3, bytes: 5 * MB, purgeFrom: now, capacity: null, posted: 2 });
    expect(some.body).toContain("2 of them are original videos of posts");
    expect(trashNotice({ files: 2, bytes: 5 * MB, purgeFrom: now, capacity: null }).body).not.toContain("original video");
  });
});

describe("the daily move to Trash", () => {
  test("a video live everywhere for a week goes to Trash; everything else stays where it is", async () => {
    const u = await owner();
    const due = await video(u.id);
    const duePost = await post(u.id, due.id);
    const slide = await video(u.id);
    await post(u.id, slide.id, { slide: true });
    const recent = await video(u.id);
    await post(u.id, recent.id, { targets: [{ publishedAt: ago(3) }] });
    const withDraft = await video(u.id);
    await post(u.id, withDraft.id);
    await post(u.id, withDraft.id, { status: "draft", targets: [{ platformStatus: "pending", publishedAt: null }] });
    const partial = await video(u.id);
    await post(u.id, partial.id, { status: "partial", targets: [{}, { platformStatus: "failed", publishedAt: null }] });
    const practice = await video(u.id);
    await post(u.id, practice.id, { targets: [{ practice: true }] });
    const repeating = await video(u.id);
    const rp = await post(u.id, repeating.id);
    await db.recycleRule.create({ data: { userId: u.id, sourcePostId: rp.id, platforms: '["linkedin"]', nextAt: new Date(), status: "active" } });
    const photo = await video(u.id, { mime: "image/jpeg" });
    await post(u.id, photo.id);
    const noThumb = await video(u.id, { thumb: false });
    await post(u.id, noThumb.id);
    const kept = await video(u.id, { keptAt: ago(1) });
    await post(u.id, kept.id);
    const unused = await video(u.id);

    const keeper = await owner({ keep: true });
    const theirs = await video(keeper.id);
    await post(keeper.id, theirs.id);

    const n = await L.trashPostedOriginals(new Date());
    expect(n).toBeGreaterThanOrEqual(2);
    for (const m of [due, slide]) expect((await row(m.id))!.deletedAt).not.toBeNull();
    for (const m of [recent, withDraft, partial, practice, repeating, photo, noThumb, kept, unused, theirs]) expect((await row(m.id))!.deletedAt).toBeNull();
    // Moving to Trash changes nothing else: the file, its size and the post are all still there.
    const d = (await row(due.id))!;
    expect(d.trashNoticeAt).toBeNull();
    expect(d.originalGoneAt).toBeNull();
    expect(Number(d.sizeBytes)).toBe(5 * MB);
    expect(await db.post.count({ where: { id: duePost.id } })).toBe(1);
    expect(removed.some((k) => k.includes(u.id))).toBe(false);
  });

  test("a second run is a no-op, and the Trash notice names the posted video", async () => {
    const u = await owner();
    const m = await video(u.id);
    await post(u.id, m.id);
    await L.trashPostedOriginals(new Date());
    const at = (await row(m.id))!.deletedAt!;
    await L.trashPostedOriginals(new Date());
    expect((await row(m.id))!.deletedAt!.getTime()).toBe(at.getTime());
    // Told about on its third day in Trash, like any file.
    await db.media.update({ where: { id: m.id }, data: { deletedAt: ago(4) } });
    await notifyTrashDue(new Date(), { owners: 5000 });
    const notice = await db.notice.findFirst({ where: { userId: u.id }, orderBy: { createdAt: "desc" } });
    expect(notice?.body).toContain("It is the original video of a post that went live over a week ago.");
    expect((await row(m.id))!.trashNoticeAt).not.toBeNull();
  });
});

describe("from Trash, only the original goes", () => {
  async function inTrash(o: { keep?: boolean } = {}) {
    const u = await owner(o);
    const m = await video(u.id, { deletedAt: ago(40), trashNoticeAt: ago(9) });
    const p = await post(u.id, m.id);
    return { u, m, p };
  }

  test("the daily purge removes the original, keeps the row, the thumbnail and the post, and frees the bytes", async () => {
    const { u, m, p } = await inTrash();
    expect((await storedBytes(u.id)).stored).toBe(5 * MB);
    const r = await L.purgeTrash(new Date(), 5000);
    expect(r.originals).toBeGreaterThanOrEqual(1);
    expect(removed).toContain(m.storageKey);
    expect(removed).not.toContain(m.thumbnailKey!);
    const after = (await row(m.id))!;
    expect(after.originalGoneAt).not.toBeNull();
    expect(after.size).toBe(0);
    expect(Number(after.sizeBytes)).toBe(0);
    expect(after.thumbnailKey).toBe(m.thumbnailKey);
    expect(after.deletedAt).not.toBeNull();
    expect(await db.post.count({ where: { id: p.id } })).toBe(1);
    expect(await db.postTarget.count({ where: { postId: p.id } })).toBe(2);
    expect((await storedBytes(u.id)).stored).toBe(0);
    expect(await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } })).toBe(0);
    const a = await audits(m.id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actor: "system", note: "posted" });
    expect(JSON.parse(a[0]!.before!).bytes).toBe(5 * MB);

    // Gone is final: not listed, not in Trash, nothing more to delete, can't be kept, can't be copied.
    const before = removed.length;
    await L.purgeTrash(new Date(), 5000);
    expect(removed.length).toBe(before);
    const list = await storageFiles(u.id);
    expect(list.files.map((f) => f.id)).not.toContain(m.id);
    expect(list.totals.trash).toBe(0);
    expect((await decideTrash(u.id, "keep", "all")).done).toBe(0);
    await expect(L.restoreMedia(u.id, m.id)).rejects.toMatchObject({ status: 409, message: ORIGINAL_GONE_KEEP });
    expect(await L.purgeMedia(u.id, m.id)).toMatchObject({ alreadyGone: true, freedBytes: 0 });
    await expect(duplicatePost(u.id, p.id)).rejects.toMatchObject({ status: 409, message: ORIGINAL_GONE });

    // The post still shows its thumbnail; there is no file to play.
    const view = await mediaView(after);
    expect(view.url).toBe("");
    expect(view.originalGone).toBe(true);
    expect(view.thumbnailUrl).toBeTruthy();
  });

  test("an owner who keeps originals, or a post that needs the file again, gets it back instead", async () => {
    const a = await inTrash({ keep: true });
    const b = await inTrash();
    await post(b.u.id, b.m.id, { status: "scheduled", targets: [{ platformStatus: "pending", publishedAt: null }] });
    const r = await L.purgeTrash(new Date(), 5000);
    expect(r.restored).toBeGreaterThanOrEqual(2);
    for (const m of [a.m, b.m]) {
      const now = (await row(m.id))!;
      expect(now.deletedAt).toBeNull();
      expect(now.originalGoneAt).toBeNull();
      expect(removed).not.toContain(m.storageKey);
    }
  });

  test("a bucket failure keeps the bytes counted; the sweeper finishes it as a posted original", async () => {
    const { u, m } = await inTrash();
    failRemove = true;
    const r = await L.purgeTrash(new Date(), 5000);
    failRemove = false;
    expect(r.queued).toBeGreaterThanOrEqual(1);
    expect((await row(m.id))!.originalGoneAt).toBeNull();
    expect((await storedBytes(u.id)).stored).toBe(5 * MB);
    const claim = await db.storageCleanup.findFirst({ where: { mediaId: m.id, doneAt: null } });
    expect(claim?.key).toBe(m.storageKey);
    await db.storageCleanup.update({ where: { id: claim!.id }, data: { nextAt: ago(1) } });
    await runCleanups({ limit: 500 });
    const after = (await row(m.id))!;
    expect(after.originalGoneAt).not.toBeNull();
    expect(after.thumbnailKey).toBe(m.thumbnailKey);
    expect((await storedBytes(u.id)).stored).toBe(0);
    expect((await audits(m.id))[0]).toMatchObject({ actor: "system", note: "posted" });
  });

  test("Keep brings it back for good: the job never moves it to Trash again", async () => {
    const { u, m } = await inTrash();
    await L.restoreMedia(u.id, m.id);
    const kept = (await row(m.id))!;
    expect(kept.deletedAt).toBeNull();
    expect(kept.keptAt).not.toBeNull();
    await L.trashPostedOriginals(new Date());
    expect((await row(m.id))!.deletedAt).toBeNull();
  });

  test("Delete original on the Trash card frees the bytes now and keeps the post", async () => {
    const { u, m, p } = await inTrash();
    await db.media.update({ where: { id: m.id }, data: { deletedAt: ago(5), trashNoticeAt: null } });
    const list = await storageFiles(u.id);
    expect(list.files.find((f) => f.id === m.id)).toMatchObject({ status: "trash", posted: true });
    const r = await decideTrash(u.id, "purge", [m.id], { actor: u.id });
    expect(r).toMatchObject({ done: 1, freedBytes: 5 * MB, left: 0 });
    expect(r.failed).toHaveLength(0);
    expect((await row(m.id))!.originalGoneAt).not.toBeNull();
    expect(removed).toContain(m.storageKey);
    expect(removed).not.toContain(m.thumbnailKey!);
    expect(await db.post.count({ where: { id: p.id } })).toBe(1);
    expect((await audits(m.id))[0]).toMatchObject({ actor: u.id, note: "posted" });
  });

  test("once the last post of a gone original is deleted, its thumbnail and row go too", async () => {
    const { u, m, p } = await inTrash();
    await L.purgeTrash(new Date(), 5000);
    expect((await row(m.id))!.originalGoneAt).not.toBeNull();
    await db.post.delete({ where: { id: p.id } });
    const r = await L.purgeTrash(new Date(), 5000);
    expect(r.cleared).toBeGreaterThanOrEqual(1);
    expect(await row(m.id)).toBeNull();
    expect(removed).toContain(m.thumbnailKey!);
    expect(await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } })).toBe(0);
    expect((await storedBytes(u.id)).stored).toBe(0);
  });

  test("Trash says original only just for a file the purge would treat that way", async () => {
    const { u, m, p } = await inTrash();
    expect((await storageFiles(u.id)).files.find((f) => f.id === m.id)?.posted).toBe(true);
    // A repeat still running needs the file again: the purge would put it back, so it is not "original only".
    await db.recycleRule.create({ data: { userId: u.id, sourcePostId: p.id, status: "active", platforms: '["linkedin"]', nextAt: new Date(Date.now() + 7 * DAY) } });
    expect((await storageFiles(u.id)).files.find((f) => f.id === m.id)?.posted).toBe(false);
    await db.recycleRule.deleteMany({ where: { sourcePostId: p.id } });
    expect((await storageFiles(u.id)).files.find((f) => f.id === m.id)?.posted).toBe(true);
    await db.user.update({ where: { id: u.id }, data: { keepOriginals: true } });
    expect((await storageFiles(u.id)).files.find((f) => f.id === m.id)?.posted).toBe(false);
  });

  test("a file a draft or a scheduled post uses can't be deleted from Trash", async () => {
    const { u, m } = await inTrash();
    await post(u.id, m.id, { status: "draft", targets: [{ platformStatus: "pending", publishedAt: null }] });
    await expect(L.purgeMedia(u.id, m.id, new Date(), { trashOnly: true })).rejects.toMatchObject({ status: 409, code: "in_use" });
    expect(removed).not.toContain(m.storageKey);
  });

  test("turning Keep originals on takes posted videos back out of Trash; only the owner may change it", async () => {
    const { u, m } = await inTrash();
    const loose = await video(u.id, { deletedAt: ago(5) });
    await expect(setKeepOriginals({ id: u.id, role: "editor" }, true)).rejects.toMatchObject({ status: 403 });
    const r = await setKeepOriginals({ id: u.id, role: "owner" }, true);
    expect(r).toEqual({ keepOriginals: true, restored: 1 });
    expect((await row(m.id))!.deletedAt).toBeNull();
    expect((await row(loose.id))!.deletedAt).not.toBeNull();
    expect((await db.user.findUnique({ where: { id: u.id } }))!.keepOriginals).toBe(true);
    expect((await storageFiles(u.id)).keepOriginals).toBe(true);
    expect(await setKeepOriginals({ id: u.id, role: "owner" }, false)).toEqual({ keepOriginals: false, restored: 0 });
  });

  test("Duplicate of a post whose video waits in Trash takes the video back out", async () => {
    const u = await owner();
    const m = await video(u.id, { deletedAt: ago(2) });
    const p = await post(u.id, m.id);
    const copy = await duplicatePost(u.id, p.id);
    expect(copy.id).not.toBe(p.id);
    expect((await row(m.id))!.deletedAt).toBeNull();
  });
});

describe("every way back to a gone original is closed", () => {
  test("publish, save, copy, repeat, the Vault, the library and Pip check it", () => {
    const handlers = src("lib/queue/handlers.ts");
    expect(handlers).toContain("if (files.some((m) => m.originalGoneAt)) {");
    expect(handlers).toContain('new PublisherError("MEDIA_REJECTED", "The original file was removed", ORIGINAL_GONE, false)');
    const compose = src("lib/posts/compose.ts");
    expect(compose).toContain('if (main?.originalGoneAt && (!existing || existing.status === "draft" || !goneBefore.has(main.id))) throw new HttpError(409, ORIGINAL_GONE, "original_gone");');
    expect(compose).toContain("uploadedById: true, originalGoneAt: true } }));");
    expect(src("lib/recycle/run.ts")).toContain("m!.deletedAt || m!.originalGoneAt ||");
    expect(src("lib/vault/actions.ts")).toContain("!m.deletedAt && !m.originalGoneAt &&");
    expect(src("lib/media/library.ts")).toContain("const LISTED = { deletedAt: null, originalGoneAt: null,");
    expect(src("lib/vault/list.ts")).toContain("const LISTED = { deletedAt: null, originalGoneAt: null,");
    expect(src("lib/pip/tools-content.ts")).toContain("createdAt: within(range), originalGoneAt: null,");
    expect(src("lib/storage/monitor.ts").match(/originalGoneAt: null/g)?.length).toBe(3);
    expect(src("lib/storage/trash.ts").match(/originalGoneAt: null/g)?.length).toBe(3);
  });

  test("the daily job runs the move before the Trash notice and the purge", () => {
    const prune = src("lib/retention/prune.ts");
    const [a, b, c] = ["trashPostedOriginals(now)", "notifyTrashDue(now)", "purgeTrash(now)"].map((s) => prune.indexOf(s));
    expect(a).toBeGreaterThan(prune.indexOf("trashOrphanMedia(now)"));
    expect(a).toBeLessThan(b!);
    expect(b).toBeLessThan(c!);
    expect(prune).toContain("originalsRemoved: trash.originals,");
  });

  test("both schemas carry the columns; the switch, its route and the privacy page say the same rule", () => {
    for (const p of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const s = src(p);
      expect(s).toContain("originalGoneAt   DateTime?");
      expect(s).toContain("keptAt           DateTime?");
      expect(s).toMatch(/keepOriginals\s+Boolean\s+@default\(false\)/);
    }
    const ui = src("components/settings/StorageManager.tsx");
    expect(ui).toContain("Keep original videos after posting");
    expect(ui).toContain('role="switch"');
    expect(ui).toContain('"/api/storage/keep-originals"');
    expect(ui).toContain('{f.posted ? "Delete original" : "Delete for good"}');
    const route = src("app/api/storage/keep-originals/route.ts");
    expect(route).toContain("setKeepOriginals(user, b.on)");
    expect(route).toContain("limit: [20, 60_000]");
    expect(src("app/api/storage/files/route.ts")).toContain('canChangeKeep: user.role === "owner" && !user.viewAs');
    const privacy = src("app/(marketing)/privacy/page.tsx");
    expect(privacy).toContain('updated="19 December 2026"');
    expect(privacy).toContain("Keep original videos after");
    expect(privacy).not.toContain("Source files your drafts and posts use stay downloadable from the library for as long as your account exists.");
  });
});
