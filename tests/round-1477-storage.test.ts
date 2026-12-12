/**
 * R1477: Trash is told about after 3 days and deleted for good only with a week's notice, every delete for good is
 * audited, Keep brings rendered clips back, snoozes hold, and storage notices never repeat.
 */
import { afterAll, describe, expect, mock, test } from "bun:test";
import * as realStorage from "../lib/storage";
import type { StorageDriver } from "../lib/storage";
import { db } from "../lib/db";
import { MB } from "../lib/storage/quota-core";
import { NOTICE_KINDS, STORAGE_REPEAT_DAYS, capacityNotice, purgeDate, storageNoticeDue, trashNotice } from "../lib/storage/notice-core";
import { deleteDraftWithMedia, purgeMedia, purgeTrash, restoreMedia } from "../lib/storage/lifecycle";
import { checkOwner, notifyTrashDue, runStorageMonitor } from "../lib/storage/monitor";
import { decideTrash, snoozeStorage } from "../lib/storage/trash";
import { runCleanups } from "../lib/account-cleanup";
import { pruneRelaunchMarks } from "../lib/retention/prune";
import { CLEANUP_MAX_ATTEMPTS } from "../lib/account-cleanup-core";

// The same switch round-1193 and round-1209 use, so whichever mock of lib/storage is installed last behaves the same.
const g = globalThis as unknown as { __r1193Storage?: StorageDriver };
const proxied = new Proxy(realStorage.storage, { get: (t, k) => Reflect.get(g.__r1193Storage ?? t, k) });
mock.module("../lib/storage", () => ({ ...realStorage, storage: proxied }));
let failRemove = false;
let onRemove: ((key: string) => Promise<void>) | null = null;
const removed: string[] = [];
const fake = {
  remove: async (key: string) => {
    if (failRemove) throw new Error("bucket says no");
    if (onRemove) await onRemove(key);
    removed.push(key);
  },
} as unknown as StorageDriver;
g.__r1193Storage = fake;
afterAll(() => {
  if (g.__r1193Storage === fake) g.__r1193Storage = undefined;
});

const GB = 1024 * MB;
const DAY = 86_400_000;
const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const ago = (days: number, from = new Date()) => new Date(from.getTime() - days * DAY);

async function account(o: { paid?: boolean; storageMb?: number } = {}) {
  const t = tag();
  const now = new Date();
  const user = await db.user.create({ data: { name: "Store", email: `st-${t}@test.dev`, passwordHash: "x", createdAt: ago(60) } });
  const paid = o.paid ?? true;
  const plan = await db.plan.create({
    data: { slug: `st1477-${t}`, name: paid ? "Creator" : "Free", priceMinor: paid ? 49900 : 0, state: "hidden", sortOrder: 50, uploadMonthlyMb: 2048, storageMb: o.storageMb ?? 4096, quotaPolicy: "auto", cycleAnchor: "signup", maxUploadMb: 0 },
  });
  await db.subscription.create({
    data: { userId: user.id, planId: plan.id, status: "active", priceMinor: plan.priceMinor, currency: "INR", interval: "month", provider: paid ? "mock" : "beta", currentPeriodStart: ago(5, now), currentPeriodEnd: new Date(now.getTime() + 25 * DAY), createdAt: ago(5, now) },
  });
  return user;
}

const file = (userId: string, bytes: number, o: { deletedAt?: Date | null; trashNoticeAt?: Date | null; name?: string } = {}) =>
  db.media.create({
    data: { userId, originalFilename: o.name ?? "clip.mp4", storageKey: `st1477/${userId}/${tag()}.mp4`, mimeType: "video/mp4", size: Math.min(bytes, 2_147_483_647), sizeBytes: BigInt(bytes), status: "ready", deletedAt: o.deletedAt ?? null, trashNoticeAt: o.trashNoticeAt ?? null },
  });

const audits = (mediaId: string) => db.auditLog.findMany({ where: { action: "media.purge", targetType: "media", targetId: mediaId } });

describe("pure rules", () => {
  const now = new Date("2026-12-12T06:00:00Z");
  test("a capacity notice: once per level, sooner only when worse, a snooze holds except the first full", () => {
    expect(storageNoticeDue("normal", null, now)).toBe(false);
    expect(storageNoticeDue("warning", null, now)).toBe(true);
    const warned = { snoozeUntil: null, lastLevel: "warning", lastNoticeAt: ago(2, now) };
    expect(storageNoticeDue("warning", warned, now)).toBe(false);
    expect(storageNoticeDue("critical", warned, now)).toBe(true);
    expect(storageNoticeDue("warning", { ...warned, lastNoticeAt: ago(STORAGE_REPEAT_DAYS, now) }, now)).toBe(true);
    const snoozed = { ...warned, snoozeUntil: new Date(now.getTime() + 7 * DAY) };
    expect(storageNoticeDue("critical", snoozed, now)).toBe(false);
    expect(storageNoticeDue("full", snoozed, now)).toBe(true);
    expect(storageNoticeDue("full", { ...snoozed, lastLevel: "full" }, now)).toBe(false);
    expect(storageNoticeDue("full", { ...warned, lastLevel: "full" }, now)).toBe(false);
  });

  test("purge date: 30 days in Trash and a week after the notice, whichever is later", () => {
    const deleted = ago(1, now);
    expect(purgeDate(deleted, null, now).getTime()).toBe(deleted.getTime() + 30 * DAY);
    const lateNotice = ago(-25, deleted); // told on day 25
    expect(purgeDate(deleted, lateNotice, now).getTime()).toBe(lateNotice.getTime() + 7 * DAY);
    const snooze = new Date(now.getTime() + 40 * DAY);
    expect(purgeDate(deleted, null, now, snooze).getTime()).toBe(snooze.getTime() + 7 * DAY);
  });

  test("copy: says what is true, with used, capacity and what Trash frees, and no em dashes", () => {
    const c = { usedBytes: 3.9 * GB, capacityBytes: 4 * GB, percent: 97.5 };
    const crit = capacityNotice("critical", c, 200 * MB);
    expect(crit).toMatchObject({ kind: NOTICE_KINDS.critical, tone: "danger" });
    expect(crit.body).toContain("new uploads are refused");
    expect(crit.body).toContain("Clipper can't save new clips");
    expect(crit.body).toContain("200 MB");
    expect(crit.body).toContain("of 4 GB used");
    const warn = capacityNotice("warning", { ...c, percent: 82 }, 0);
    expect(warn).toMatchObject({ tone: "warn", title: "You've used 82% of your storage" });
    const full = capacityNotice("full", c, 0);
    expect(full.title).toBe("Your storage is full");
    const t = trashNotice({ files: 2, bytes: 30 * MB, purgeFrom: new Date("2027-01-10T00:00:00Z"), capacity: null });
    expect(t).toMatchObject({ kind: NOTICE_KINDS.trash, tone: "info", href: "/settings#storage" });
    expect(t.body).toContain("30 MB");
    expect(t.body).toContain("10 Jan 2027");
    for (const s of [crit.body, crit.title, warn.body, full.body, t.title, t.body]) expect(s).not.toContain("\u2014");
  });
});

describe("Trash notice", () => {
  test("one notice per owner, covering every untold file, marked in the same step; a rerun adds nothing", async () => {
    const user = await account();
    const old = await file(user.id, 10 * MB, { deletedAt: ago(4) });
    const fresh = await file(user.id, 5 * MB, { deletedAt: ago(1) });
    const active = await file(user.id, 7 * MB);
    const r = await notifyTrashDue();
    expect(r.sent).toBeGreaterThanOrEqual(1);
    const notices = await db.notice.findMany({ where: { userId: user.id, kind: NOTICE_KINDS.trash } });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ tone: "info", href: "/settings#storage" });
    expect(notices[0]!.title).toContain("2 files");
    expect(notices[0]!.body).toContain("15 MB");
    expect(notices[0]!.body).toContain("of 4 GB");
    for (const m of [old, fresh]) expect((await db.media.findUnique({ where: { id: m.id } }))!.trashNoticeAt).not.toBeNull();
    expect((await db.media.findUnique({ where: { id: active.id } }))!.trashNoticeAt).toBeNull();
    await notifyTrashDue();
    expect(await db.notice.count({ where: { userId: user.id, kind: NOTICE_KINDS.trash } })).toBe(1);
  });

  test("nothing before 3 days, and nothing while snoozed; after the snooze the files are told again", async () => {
    const user = await account({ paid: false });
    await file(user.id, 1 * MB, { deletedAt: ago(2) });
    await notifyTrashDue();
    expect(await db.notice.count({ where: { userId: user.id } })).toBe(0);
    const m = await file(user.id, 1 * MB, { deletedAt: ago(5), trashNoticeAt: ago(1) });
    const s = await snoozeStorage(user.id, 7);
    expect(new Date(s.snoozeUntil).getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
    expect((await db.media.findUnique({ where: { id: m.id } }))!.trashNoticeAt).toBeNull();
    await notifyTrashDue(new Date(Date.now() + 3 * DAY));
    expect(await db.notice.count({ where: { userId: user.id } })).toBe(0);
    await notifyTrashDue(new Date(Date.now() + 8 * DAY));
    const n = await db.notice.findFirst({ where: { userId: user.id, kind: NOTICE_KINDS.trash } });
    expect(n?.body).toContain("monthly upload allowance stays the same");
  });
});

describe("backstop purge", () => {
  test("only Trash told about a week ago goes, bucket first, with an audit row that holds no key", async () => {
    const user = await account();
    const untold = await file(user.id, 3 * MB, { deletedAt: ago(40) });
    const recent = await file(user.id, 3 * MB, { deletedAt: ago(40), trashNoticeAt: ago(2) });
    const told = await file(user.id, 3 * MB, { deletedAt: ago(40), trashNoticeAt: ago(8), name: "old-take.mp4" });
    const used = await file(user.id, 3 * MB, { deletedAt: ago(40), trashNoticeAt: ago(8) });
    await db.post.create({ data: { userId: user.id, mediaId: used.id, status: "draft" } });
    removed.length = 0;
    await purgeTrash(new Date(), 1000);
    expect(await db.media.findUnique({ where: { id: untold.id } })).not.toBeNull();
    expect(await db.media.findUnique({ where: { id: recent.id } })).not.toBeNull();
    expect(await db.media.findUnique({ where: { id: told.id } })).toBeNull();
    expect(removed).toContain(told.storageKey!);
    expect((await db.media.findUnique({ where: { id: used.id } }))!).toMatchObject({ deletedAt: null, trashNoticeAt: null });
    const [a] = await audits(told.id);
    expect(a).toMatchObject({ actor: "system", note: "backstop" });
    const before = JSON.parse(a!.before!);
    expect(before).toMatchObject({ name: "old-take.mp4", bytes: 3 * MB, storageKey: true, userId: user.id });
    expect(a!.before).not.toContain(told.storageKey!);
  });

  test("a bucket failure keeps the file counted and queued; the sweeper finishes it and audits it", async () => {
    const user = await account();
    const m = await file(user.id, 2 * MB, { deletedAt: ago(40), trashNoticeAt: ago(9) });
    failRemove = true;
    const r = await purgeTrash(new Date(), 1000);
    failRemove = false;
    expect(r.queued).toBeGreaterThanOrEqual(1);
    expect(await db.media.findUnique({ where: { id: m.id } })).not.toBeNull();
    const row = await db.storageCleanup.findFirst({ where: { mediaId: m.id, doneAt: null } });
    expect(row).not.toBeNull();
    await db.storageCleanup.update({ where: { id: row!.id }, data: { nextAt: ago(1) } });
    await runCleanups({ limit: 500 });
    expect(await db.media.findUnique({ where: { id: m.id } })).toBeNull();
    expect((await audits(m.id))[0]).toMatchObject({ actor: "system", note: "sweeper" });
  });
});

describe("Keep and Delete for good", () => {
  test("Delete all for good: audited per file, a refused file is named and stays, foreign ids change nothing", async () => {
    const user = await account();
    const other = await account();
    const a = await file(user.id, 4 * MB, { deletedAt: ago(4) });
    const b = await file(user.id, 6 * MB, { deletedAt: ago(4) });
    const theirs = await file(other.id, 1 * MB, { deletedAt: ago(4) });
    const r = await decideTrash(user.id, "purge", [a.id, theirs.id]);
    expect(r).toMatchObject({ done: 1, skipped: 1, freedBytes: 4 * MB, left: 1, failed: [] });
    expect(await db.media.findUnique({ where: { id: theirs.id } })).not.toBeNull();
    expect((await audits(a.id))[0]).toMatchObject({ actor: user.id, note: "user" });
    const again = await decideTrash(user.id, "purge", [a.id]);
    expect(again).toMatchObject({ done: 0, skipped: 1, freedBytes: 0 });
    expect(await audits(a.id)).toHaveLength(1);

    failRemove = true;
    const f = await decideTrash(user.id, "purge", "all");
    failRemove = false;
    expect(f.failed).toHaveLength(1);
    expect(f.failed[0]).toMatchObject({ id: b.id, retryable: true });
    expect((await db.media.findUnique({ where: { id: b.id } }))!.deletedAt).not.toBeNull();
    expect(await audits(b.id)).toHaveLength(0);
  });

  test("Keep restores the file, clears its notice mark, and brings its clips and their job back", async () => {
    const user = await account();
    const m = await file(user.id, 4 * MB, { deletedAt: ago(4), trashNoticeAt: ago(1) });
    const job = await db.clipJob.create({ data: { ownerId: user.id, deletedAt: ago(4) } });
    const clip = await db.generatedClip.create({ data: { jobId: job.id, ownerId: user.id, start: 0, end: 10, title: "Hook", mediaId: m.id, deletedAt: ago(4) } });
    await db.notice.create({ data: { userId: user.id, kind: NOTICE_KINDS.trash, tone: "info", title: "t", body: "b", key: `trash:test:${tag()}` } });
    const r = await decideTrash(user.id, "keep", "all");
    expect(r).toMatchObject({ done: 1, left: 0 });
    expect(await db.media.findUnique({ where: { id: m.id } })).toMatchObject({ deletedAt: null, trashNoticeAt: null });
    expect((await db.generatedClip.findUnique({ where: { id: clip.id } }))!.deletedAt).toBeNull();
    expect((await db.clipJob.findUnique({ where: { id: job.id } }))!.deletedAt).toBeNull();
    expect(await db.notice.count({ where: { userId: user.id, kind: NOTICE_KINDS.trash, readAt: null } })).toBe(0);
    // A repeat is a no-op success.
    expect(await restoreMedia(user.id, m.id)).toMatchObject({ ok: true, status: "active" });
  });

  test("deleting a draft with its media audits each file it removed", async () => {
    const user = await account();
    const m = await file(user.id, 2 * MB);
    const p = await db.post.create({ data: { userId: user.id, mediaId: m.id, status: "draft" } });
    await deleteDraftWithMedia(user, p.id);
    expect((await audits(m.id))[0]).toMatchObject({ actor: user.id, note: "draft" });
  });
});

describe("storage monitor", () => {
  test("warning once, then a worse level; full breaks a snooze once; never twice the same day", async () => {
    const user = await account({ storageMb: 1024 });
    await file(user.id, 850 * MB);
    const t1 = new Date();
    expect(await checkOwner(user.id, t1)).toBe(true);
    expect(await checkOwner(user.id, t1)).toBe(false);
    const warn = await db.notice.findFirst({ where: { userId: user.id, kind: NOTICE_KINDS.warning } });
    expect(warn).toMatchObject({ tone: "warn" });
    expect(warn!.body).toContain("of 1 GB used");
    await snoozeStorage(user.id, 21, t1);
    await file(user.id, 130 * MB, { deletedAt: ago(1) });
    expect(await checkOwner(user.id, new Date(t1.getTime() + DAY))).toBe(false); // critical waits out the snooze
    await file(user.id, 60 * MB);
    const t3 = new Date(t1.getTime() + 2 * DAY);
    expect(await checkOwner(user.id, t3)).toBe(true);
    const full = await db.notice.findFirst({ where: { userId: user.id, kind: NOTICE_KINDS.critical } });
    expect(full).toMatchObject({ tone: "danger", title: "Your storage is full" });
    expect(full!.body).toContain("Deleting your Trash for good frees 130 MB");
    expect(await checkOwner(user.id, new Date(t3.getTime() + DAY))).toBe(false);
  });

  test("a free plan counted by monthly uploads gets no capacity notice; the run walks owners and resumes", async () => {
    const user = await account({ paid: false });
    await file(user.id, 1900 * MB);
    expect(await checkOwner(user.id)).toBe(false);
    const r = await runStorageMonitor(new Date(), { batch: 2 });
    expect(r.checked).toBeLessThanOrEqual(2);
    const cursor = await db.setting.findUnique({ where: { key: "storage:monitor-cursor" } });
    expect(cursor).not.toBeNull();
  });
});

describe("relaunch marks (R1478)", () => {
  test("marks older than a week go, newer ones and other settings stay", async () => {
    const t = tag();
    await db.setting.create({ data: { key: `relaunch:old-${t}`, value: ago(10).toISOString(), updatedAt: ago(10) } });
    await db.setting.create({ data: { key: `relaunch:new-${t}`, value: ago(1).toISOString(), updatedAt: ago(1) } });
    await db.setting.create({ data: { key: `other-${t}`, value: "x", updatedAt: ago(30) } });
    expect(await pruneRelaunchMarks()).toBeGreaterThanOrEqual(1);
    expect(await db.setting.findUnique({ where: { key: `relaunch:old-${t}` } })).toBeNull();
    expect(await db.setting.findUnique({ where: { key: `relaunch:new-${t}` } })).not.toBeNull();
    expect(await db.setting.findUnique({ where: { key: `other-${t}` } })).not.toBeNull();
    expect(await pruneRelaunchMarks()).toBe(0);
  });
});

describe("cleanup sweeper", () => {
  test("a Trash file that fails its last try tells staff", async () => {
    const user = await account();
    const m = await file(user.id, 1 * MB, { deletedAt: ago(40) });
    await db.storageCleanup.create({ data: { key: m.storageKey!, purpose: "media", userId: user.id, mediaId: m.id, attempts: CLEANUP_MAX_ATTEMPTS - 1, nextAt: ago(1) } });
    const since = new Date();
    failRemove = true;
    await runCleanups({ limit: 500 });
    failRemove = false;
    const ev = await db.adminEvent.findFirst({ where: { title: "File cleanup needs a hand", createdAt: { gte: since } } });
    expect(ev?.body).toContain("Trash");
  });
});

describe("review fixes", () => {
  test("Delete all for good and Keep all touch only what was listed, and the audit names who asked", async () => {
    const user = await account();
    const listedAt = new Date();
    const listed = await file(user.id, 2 * MB, { deletedAt: ago(3) });
    const later = await file(user.id, 2 * MB, { deletedAt: new Date(listedAt.getTime() + 1000) });
    const r = await decideTrash(user.id, "purge", "all", { before: listedAt, actor: "member-1" });
    expect(r).toMatchObject({ done: 1, left: 1 });
    expect(await db.media.findUnique({ where: { id: listed.id } })).toBeNull();
    expect((await audits(listed.id))[0]).toMatchObject({ actor: "member-1", note: "user" });
    const k = await decideTrash(user.id, "keep", "all", { before: listedAt });
    expect(k).toMatchObject({ done: 0, left: 1 });
    expect((await db.media.findUnique({ where: { id: later.id } }))!.deletedAt).not.toBeNull();
  });

  test("the Trash card's delete leaves a file that was kept in the meantime", async () => {
    const user = await account();
    const m = await file(user.id, 2 * MB);
    await expect(purgeMedia(user.id, m.id, new Date(), { trashOnly: true })).rejects.toMatchObject({ status: 409 });
    expect(await db.media.findUnique({ where: { id: m.id } })).toMatchObject({ deletedAt: null });
    expect(await audits(m.id)).toHaveLength(0);
  });

  test("a file being deleted for good can't be restored", async () => {
    const user = await account();
    const m = await file(user.id, 2 * MB, { deletedAt: ago(3) });
    await db.storageCleanup.create({ data: { key: m.storageKey!, purpose: "media", userId: user.id, mediaId: m.id, attempts: 0, nextAt: new Date(Date.now() + 60_000) } });
    await expect(restoreMedia(user.id, m.id)).rejects.toMatchObject({ status: 409 });
    expect((await db.media.findUnique({ where: { id: m.id } }))!.deletedAt).not.toBeNull();
  });

  test("Keep puts back the moment a deleted clip came from", async () => {
    const user = await account();
    const m = await file(user.id, 2 * MB, { deletedAt: ago(3) });
    const job = await db.clipJob.create({ data: { ownerId: user.id, deletedAt: ago(3) } });
    const cand = await db.clipCandidate.create({ data: { jobId: job.id, ownerId: user.id, start: 0, end: 10, kind: "hook", title: "Hook", reason: "r", scores: "{}", score: 1, rank: 1, status: "rejected" } });
    await db.generatedClip.create({ data: { jobId: job.id, ownerId: user.id, start: 0, end: 10, title: "Hook", mediaId: m.id, candidateId: cand.id, deletedAt: ago(3) } });
    await restoreMedia(user.id, m.id);
    expect((await db.clipCandidate.findUnique({ where: { id: cand.id } }))!.status).not.toBe("rejected");
  });

  test("a failed upload left in Trash goes after 30 days without a notice", async () => {
    const user = await account();
    const m = await db.media.create({
      data: { userId: user.id, originalFilename: "broken.mp4", storageKey: `st1477/${user.id}/${tag()}.mp4`, mimeType: "video/mp4", size: 1, sizeBytes: BigInt(1), status: "failed", deletedAt: ago(31) },
    });
    await purgeTrash(new Date(), 1000);
    expect(await db.media.findUnique({ where: { id: m.id } })).toBeNull();
    expect((await audits(m.id))[0]).toMatchObject({ actor: "system", note: "backstop" });
  });
});

describe("re-check fixes", () => {
  test("a Keep that lands between the bucket and the row delete never leaves an active file without its object", async () => {
    const user = await account();
    const m = await file(user.id, 2 * MB, { deletedAt: ago(3) });
    // The restore's first check ran before the claim; its write lands while the object is being removed.
    onRemove = async () => {
      await expect(restoreMedia(user.id, m.id)).rejects.toMatchObject({ status: 409 });
      await db.media.update({ where: { id: m.id }, data: { deletedAt: null } });
    };
    await expect(purgeMedia(user.id, m.id, new Date(), { trashOnly: true })).rejects.toMatchObject({ status: 503 });
    onRemove = null;
    expect(await db.media.findUnique({ where: { id: m.id } })).not.toBeNull();
    expect(await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } })).toBeGreaterThanOrEqual(1);
    // The losing restore's re-check sees the open claim and puts the file back in Trash; the sweeper then finishes.
    await db.media.update({ where: { id: m.id }, data: { deletedAt: ago(3) } });
    await db.storageCleanup.updateMany({ where: { mediaId: m.id, doneAt: null }, data: { nextAt: ago(1) } });
    await runCleanups({ limit: 500 });
    expect(await db.media.findUnique({ where: { id: m.id } })).toBeNull();
  });

  test("a claim stays open until the row is gone, then closes", async () => {
    const user = await account();
    const m = await file(user.id, 2 * MB, { deletedAt: ago(3) });
    let openDuring = 0;
    onRemove = async () => {
      openDuring = await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } });
    };
    await purgeMedia(user.id, m.id, new Date(), { trashOnly: true });
    onRemove = null;
    expect(openDuring).toBe(1);
    expect(await db.media.findUnique({ where: { id: m.id } })).toBeNull();
    expect(await db.storageCleanup.count({ where: { mediaId: m.id, doneAt: null } })).toBe(0);
  });

  test("a Keep that loses to a delete for good puts its clips back as they were", async () => {
    const user = await account();
    const m = await file(user.id, 2 * MB, { deletedAt: ago(3) });
    const jobAt = ago(3);
    const job = await db.clipJob.create({ data: { ownerId: user.id, deletedAt: jobAt } });
    const cand = await db.clipCandidate.create({ data: { jobId: job.id, ownerId: user.id, start: 0, end: 10, kind: "hook", title: "Hook", reason: "r", scores: "{}", score: 1, rank: 1, status: "rejected" } });
    const clip = await db.generatedClip.create({ data: { jobId: job.id, ownerId: user.id, start: 0, end: 10, title: "Hook", mediaId: m.id, candidateId: cand.id, deletedAt: ago(3) } });
    // The delete for good claims the file after the restore's first check, while it brings the clips back.
    // The hook wraps the delegate for this one call and puts the original back after.
    const delegate = db.generatedClip;
    let fired = false;
    const hooked = new Proxy(delegate, {
      get: (t, k) =>
        k === "updateMany" && !fired
          ? async (a: Parameters<typeof delegate.updateMany>[0]) => {
              fired = true;
              await db.storageCleanup.create({ data: { key: m.storageKey!, purpose: "media", userId: user.id, mediaId: m.id, attempts: 0, nextAt: new Date(Date.now() + 60_000) } });
              return t.updateMany(a);
            }
          : Reflect.get(t, k),
    });
    Object.defineProperty(db, "generatedClip", { value: hooked, configurable: true });
    try {
      await expect(restoreMedia(user.id, m.id)).rejects.toMatchObject({ status: 409 });
    } finally {
      Object.defineProperty(db, "generatedClip", { value: delegate, configurable: true });
    }
    expect(fired).toBe(true);
    expect((await db.media.findUnique({ where: { id: m.id } }))!.deletedAt).not.toBeNull();
    expect((await db.generatedClip.findUnique({ where: { id: clip.id } }))!.deletedAt).not.toBeNull();
    expect((await db.clipJob.findUnique({ where: { id: job.id } }))!.deletedAt).not.toBeNull();
    expect((await db.clipCandidate.findUnique({ where: { id: cand.id } }))!.status).toBe("rejected");
  });

  test("the 30-day purge without a notice is only for failed uploads", async () => {
    const user = await account();
    const ready = await file(user.id, 2 * MB, { deletedAt: ago(31) });
    await purgeTrash(new Date(), 1000);
    expect(await db.media.findUnique({ where: { id: ready.id } })).not.toBeNull();
  });
});
