/**
 * R1476: delete and restore in Clipper history. A rendered clip the person deletes (or rejects) is soft deleted and
 * its file goes to the storage Trash, never purged here; a whole-video delete takes every clip without a post and
 * keeps the rest; Undo brings back exactly what the delete took. Deleted clips and jobs are out of every list,
 * count, download and Create; foreign ids are 404; repeats change nothing; the retention sweep never brings a
 * deleted job back. Then the pure copy and the source of the history actions.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DELETE_COPY, RUNNING_DELETE, clipFileUrl, deletable, deletedJobLine, renderedOnly, restoreLostLine, withJob } from "../components/clipper/view-core";

mock.module("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

let db: typeof import("../lib/db").db;
let jobs: typeof import("../lib/clipper/jobs");
let publish: typeof import("../lib/clipper/publish");
let retention: typeof import("../lib/clipper/retention");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  jobs = await import("../lib/clipper/jobs");
  publish = await import("../lib/clipper/publish");
  retention = await import("../lib/clipper/retention");
}, 60_000);

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

async function person() {
  const t = tag();
  const user = await db.user.create({ data: { email: `r1476-${t}@test.dev`, name: "Clip Deleter", passwordHash: "x" } });
  return { user, actor: { id: user.id, role: "user" } };
}

async function video(ownerId: string, job: Record<string, unknown> = {}) {
  const t = tag();
  const source = await db.media.create({ data: { userId: ownerId, originalFilename: "talk.mp4", storageKey: `r1476/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 120, width: 1920, height: 1080, status: "ready" } });
  return db.clipJob.create({ data: { ownerId, mediaId: source.id, status: "ready", stage: "review", settings: "{}", durationSec: 120, executor: "browser", ...job } });
}

async function clip(ownerId: string, jobId: string, o: { rendered?: boolean; start?: number; status?: string; postId?: string } = {}) {
  const t = tag();
  const media = o.rendered === false ? null : await db.media.create({ data: { userId: ownerId, originalFilename: `clip-${t}.mp4`, storageKey: `r1476/${t}-clip.mp4`, mimeType: "video/mp4", size: 500, duration: 30, width: 1080, height: 1920, status: "ready" } });
  const start = o.start ?? 10;
  const row = await db.generatedClip.create({
    data: { jobId, ownerId, start, end: start + 30, title: `Clip at ${start}`, status: o.status ?? "approved", ...(media ? { renderStatus: "rendered", mediaId: media.id, renderedAt: new Date() } : { renderStatus: "pending", renderPhase: "queued" }), ...(o.postId ? { postId: o.postId } : {}) },
  });
  return { clip: row, media };
}

const mediaRow = (id: string) => db.media.findUnique({ where: { id } });
const clipRow = (id: string) => db.generatedClip.findUniqueOrThrow({ where: { id } });

describe("R1476 deleting one clip", () => {
  test("a deleted clip leaves the job, the counts, the download and Create; its file is in Trash, not purged", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const a = await clip(user.id, job.id, { start: 10 });
    const b = await clip(user.id, job.id, { start: 50 });
    expect((await jobs.listJobs(user.id)).find((j) => j.id === job.id)?.counts.clips).toBe(2);

    const r = await jobs.trashClip(user.id, a.clip.id, actor);
    expect(r.trashed).toBe(true);
    expect((await clipRow(a.clip.id)).deletedAt).not.toBeNull();
    const file = await mediaRow(a.media!.id);
    expect(file).not.toBeNull();
    expect(file!.deletedAt).not.toBeNull();

    const detail = await jobs.jobDetail(user.id, job.id);
    expect(detail.clips.map((c) => c.id)).toEqual([b.clip.id]);
    expect(detail.job.counts.clips).toBe(1);
    expect(detail.job.counts.rendered).toBe(1);
    expect((await jobs.listJobs(user.id)).find((j) => j.id === job.id)?.counts.clips).toBe(1);
    await expect(jobs.clipDownload(user.id, a.clip.id)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.clipFile(user.id, a.clip.id)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.ownedClip(user.id, a.clip.id)).rejects.toMatchObject({ status: 404, code: "NO_CLIP" });
    await expect(publish.clipForCreate(user.id, a.clip.id)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.updateClip(user.id, a.clip.id, { title: "x" }, actor)).rejects.toMatchObject({ status: 404 });
    const post = await db.post.create({ data: { userId: user.id, mediaId: a.media!.id, status: "draft" } });
    expect(await publish.attachClipToPost(user.id, a.clip.id, post.id)).toEqual({ ok: false, reason: "deleted" });
    const events = await db.clipEvent.findMany({ where: { clipId: a.clip.id, type: "deleted" } });
    expect(events.length).toBe(1);
  });

  test("Reject (DELETE clips/:id) on a rendered clip goes to Trash too; an unrendered one is discarded as before", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const a = await clip(user.id, job.id, { start: 10 });
    const u = await clip(user.id, job.id, { start: 50, rendered: false });
    await jobs.discardClip(user.id, a.clip.id, actor);
    const row = await clipRow(a.clip.id);
    expect(row.deletedAt).not.toBeNull();
    expect(row.status).toBe("approved");
    expect((await mediaRow(a.media!.id))?.deletedAt).not.toBeNull();
    // A repeat is quiet.
    await jobs.discardClip(user.id, a.clip.id, actor);
    expect((await db.clipEvent.findMany({ where: { clipId: a.clip.id, type: "deleted" } })).length).toBe(1);
    const gone = await jobs.discardClip(user.id, u.clip.id, actor);
    expect(gone.status).toBe("discarded");
    expect((await clipRow(u.clip.id)).deletedAt).toBeNull();
  });

  test("published clips and clips with a post are refused, and nothing changes", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const pub = await clip(user.id, job.id, { start: 10, status: "published" });
    const withPost = await clip(user.id, job.id, { start: 50 });
    const post = await db.post.create({ data: { userId: user.id, mediaId: withPost.media!.id, status: "draft" } });
    await db.generatedClip.update({ where: { id: withPost.clip.id }, data: { postId: post.id } });
    await expect(jobs.trashClip(user.id, pub.clip.id, actor)).rejects.toMatchObject({ status: 409, code: "PUBLISHED" });
    await expect(jobs.trashClip(user.id, withPost.clip.id, actor)).rejects.toMatchObject({ status: 409, code: "HAS_POST" });
    await expect(jobs.discardClip(user.id, withPost.clip.id, actor)).rejects.toMatchObject({ status: 409, code: "HAS_POST" });
    for (const c of [pub, withPost]) {
      expect((await clipRow(c.clip.id)).deletedAt).toBeNull();
      expect((await mediaRow(c.media!.id))?.deletedAt).toBeNull();
    }
  });

  test("a file another post uses keeps the clip (HAS_POST), and the clip is not half deleted", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const a = await clip(user.id, job.id);
    await db.post.create({ data: { userId: user.id, mediaId: a.media!.id, status: "draft" } });
    await expect(jobs.trashClip(user.id, a.clip.id, actor)).rejects.toMatchObject({ status: 409, code: "HAS_POST" });
    expect((await clipRow(a.clip.id)).deletedAt).toBeNull();
    expect((await mediaRow(a.media!.id))?.deletedAt).toBeNull();
  });

  test("restore brings the clip, its file and its video back; twice changes nothing; a file deleted for good is 410", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const a = await clip(user.id, job.id);
    await jobs.deleteJob(user.id, job.id, actor);
    expect((await jobs.listJobs(user.id)).some((j) => j.id === job.id)).toBe(false);
    const back = await jobs.restoreClip(user.id, a.clip.id, actor);
    expect(back.id).toBe(a.clip.id);
    expect(back.media?.id).toBe(a.media!.id);
    expect((await mediaRow(a.media!.id))?.deletedAt).toBeNull();
    expect((await db.clipJob.findUniqueOrThrow({ where: { id: job.id } })).deletedAt).toBeNull();
    expect((await jobs.listJobs(user.id)).some((j) => j.id === job.id)).toBe(true);
    expect((await jobs.clipDownload(user.id, a.clip.id)).media.url).toBe(clipFileUrl(a.clip.id));
    await jobs.restoreClip(user.id, a.clip.id, actor);
    expect((await db.clipEvent.findMany({ where: { clipId: a.clip.id, type: "restored" } })).length).toBe(1);

    const b = await clip(user.id, job.id, { start: 60 });
    await jobs.trashClip(user.id, b.clip.id, actor);
    await db.media.delete({ where: { id: b.media!.id } });
    await expect(jobs.restoreClip(user.id, b.clip.id, actor)).rejects.toMatchObject({ status: 410, code: "FILE_GONE" });
    expect((await clipRow(b.clip.id)).deletedAt).not.toBeNull();
  });
});

describe("R1476 deleting a whole video", () => {
  test("refused while queued or running, with the way out in the words", async () => {
    const { user, actor } = await person();
    for (const status of ["queued", "running"]) {
      const job = await video(user.id, { status, stage: "transcribe" });
      const err = await jobs.deleteJob(user.id, job.id, actor).catch((e) => e);
      expect(err).toMatchObject({ status: 409, code: "RUNNING" });
      expect(String(err.message)).toContain("Cancel it first");
      expect((await db.clipJob.findUniqueOrThrow({ where: { id: job.id } })).deletedAt).toBeNull();
    }
  });

  test("only clips without a post go to Trash; posted ones stay and keep the video listed with just them", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const free = await clip(user.id, job.id, { start: 10 });
    const queued = await clip(user.id, job.id, { start: 30, rendered: false });
    const pub = await clip(user.id, job.id, { start: 50, status: "published" });
    const posted = await clip(user.id, job.id, { start: 70 });
    const post = await db.post.create({ data: { userId: user.id, mediaId: posted.media!.id, status: "scheduled" } });
    await db.generatedClip.update({ where: { id: posted.clip.id }, data: { postId: post.id } });

    const r = await jobs.deleteJob(user.id, job.id, actor);
    expect({ trashed: r.trashed, kept: r.kept }).toEqual({ trashed: 2, kept: 2 });
    expect(r.job?.id).toBe(job.id);
    expect(r.job?.counts.clips).toBe(2);
    expect((await mediaRow(free.media!.id))?.deletedAt).not.toBeNull();
    const q = await clipRow(queued.clip.id);
    expect(q.deletedAt).not.toBeNull();
    // Out of the render queue: nothing renders a clip nobody can see.
    expect(q.renderPhase).toBeNull();
    for (const c of [pub, posted]) {
      expect((await clipRow(c.clip.id)).deletedAt).toBeNull();
      expect((await mediaRow(c.media!.id))?.deletedAt).toBeNull();
    }
    const detail = await jobs.jobDetail(user.id, job.id);
    expect(detail.clips.map((c) => c.id).sort()).toEqual([pub.clip.id, posted.clip.id].sort());
    expect((await jobs.listJobs(user.id)).some((j) => j.id === job.id)).toBe(true);
    // A repeat finds nothing more to take and logs nothing new.
    const again = await jobs.deleteJob(user.id, job.id, actor);
    expect({ trashed: again.trashed, kept: again.kept }).toEqual({ trashed: 0, kept: 2 });
    expect((await db.clipEvent.findMany({ where: { jobId: job.id, clipId: null, type: "deleted" } })).length).toBe(1);
    // A deleted video cannot be restarted from the screen.
    await expect(jobs.moveJob(user.id, job.id, "retry", actor)).rejects.toMatchObject({ status: 409 });
  });

  test("a video with nothing left leaves history; Undo brings back exactly what the delete took", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const early = await clip(user.id, job.id, { start: 10 });
    await jobs.trashClip(user.id, early.clip.id, actor, new Date(Date.now() - 60_000));
    const a = await clip(user.id, job.id, { start: 40 });
    const b = await clip(user.id, job.id, { start: 70 });

    const r = await jobs.deleteJob(user.id, job.id, actor);
    expect(r).toMatchObject({ job: null, trashed: 2, kept: 0 });
    expect((await jobs.listJobs(user.id)).some((j) => j.id === job.id)).toBe(false);
    await expect(jobs.jobDetail(user.id, job.id)).rejects.toMatchObject({ status: 404, code: "NO_JOB" });
    await expect(jobs.ownedJob(user.id, job.id)).rejects.toMatchObject({ status: 404 });

    const back = await jobs.restoreJob(user.id, job.id, actor);
    expect({ restored: back.restored, lost: back.lost }).toEqual({ restored: 2, lost: 0 });
    expect(back.job.id).toBe(job.id);
    expect(back.job.counts.clips).toBe(2);
    for (const c of [a, b]) expect((await mediaRow(c.media!.id))?.deletedAt).toBeNull();
    // The clip deleted on its own before stays in Trash.
    expect((await clipRow(early.clip.id)).deletedAt).not.toBeNull();
    expect((await mediaRow(early.media!.id))?.deletedAt).not.toBeNull();
    expect((await jobs.listJobs(user.id)).some((j) => j.id === job.id)).toBe(true);
    // A second Undo changes nothing.
    expect(await jobs.restoreJob(user.id, job.id, actor)).toMatchObject({ restored: 0, lost: 0 });
  });

  test("Undo counts a clip whose file was deleted for good as lost and still brings the video back", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const a = await clip(user.id, job.id, { start: 10 });
    const b = await clip(user.id, job.id, { start: 50 });
    await jobs.deleteJob(user.id, job.id, actor);
    await db.media.delete({ where: { id: b.media!.id } });
    const back = await jobs.restoreJob(user.id, job.id, actor);
    expect({ restored: back.restored, lost: back.lost }).toEqual({ restored: 1, lost: 1 });
    expect((await clipRow(a.clip.id)).deletedAt).toBeNull();
    expect((await clipRow(b.clip.id)).deletedAt).not.toBeNull();
  });

  test("another person's ids are 404 everywhere and nothing of theirs moves", async () => {
    const { user: owner, actor: ownerActor } = await person();
    const { user: other, actor } = await person();
    const job = await video(owner.id);
    const a = await clip(owner.id, job.id);
    await expect(jobs.trashClip(other.id, a.clip.id, actor)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.discardClip(other.id, a.clip.id, actor)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.deleteJob(other.id, job.id, actor)).rejects.toMatchObject({ status: 404 });
    expect((await clipRow(a.clip.id)).deletedAt).toBeNull();
    expect((await mediaRow(a.media!.id))?.deletedAt).toBeNull();
    await jobs.deleteJob(owner.id, job.id, ownerActor);
    await expect(jobs.restoreClip(other.id, a.clip.id, actor)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.restoreJob(other.id, job.id, actor)).rejects.toMatchObject({ status: 404 });
    expect((await clipRow(a.clip.id)).deletedAt).not.toBeNull();
  });

  test("the retention sweep never brings a deleted video back and deletes no clip or file", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const a = await clip(user.id, job.id);
    await db.clipTranscript.create({ data: { jobId: job.id, ownerId: user.id, engine: "test", language: "en", words: "[]", cues: "[]", wordCount: 0 } });
    await jobs.deleteJob(user.id, job.id, actor);
    const later = new Date(Date.now() + 400 * 86_400_000);
    await retention.sweepClipper(later);
    const j = await db.clipJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(j.deletedAt).not.toBeNull();
    expect(j.status).toBe("ready");
    expect((await clipRow(a.clip.id)).deletedAt).not.toBeNull();
    expect(await mediaRow(a.media!.id)).not.toBeNull();
    // Its clip file is still in Trash, so Keep or Undo can bring the video back: the transcript stays.
    expect(await db.clipTranscript.findUnique({ where: { jobId: job.id } })).not.toBeNull();
  });

  test("retention keeps a deleted video's transcript and moments while a clip file is in Trash, then prunes them", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const a = await clip(user.id, job.id);
    await db.clipTranscript.create({ data: { jobId: job.id, ownerId: user.id, engine: "test", language: "en", words: "[]", cues: "[]", wordCount: 0 } });
    const cand = await db.clipCandidate.create({ data: { jobId: job.id, ownerId: user.id, start: 70, end: 100, kind: "hook", title: "Spare", reason: "r", scores: "{}", score: 0.5, rank: 2, status: "rejected" } });
    await jobs.deleteJob(user.id, job.id, actor);
    const later = new Date(Date.now() + 400 * 86_400_000);
    await retention.sweepClipper(later);
    expect(await db.clipTranscript.findUnique({ where: { jobId: job.id } })).not.toBeNull();
    expect(await db.clipCandidate.findUnique({ where: { id: cand.id } })).not.toBeNull();
    // The file is deleted for good: nothing of the video can come back, so the usual clock applies.
    await db.media.delete({ where: { id: a.media!.id } });
    await retention.sweepClipper(later);
    expect(await db.clipTranscript.findUnique({ where: { jobId: job.id } })).toBeNull();
    expect(await db.clipCandidate.findUnique({ where: { id: cand.id } })).toBeNull();
  });
});

describe("R1476 re-check", () => {
  test("a clip refused with 409 is counted once as refused, never as more, and the toast names it", async () => {
    const { user, actor } = await person();
    const job = await video(user.id);
    const free = await clip(user.id, job.id, { start: 10 });
    const shared = await clip(user.id, job.id, { start: 50 });
    // Its file is used by another post: trashMedia refuses, trashClip answers 409 HAS_POST.
    await db.post.create({ data: { userId: user.id, mediaId: shared.media!.id, status: "draft" } });
    const r = await jobs.deleteJob(user.id, job.id, actor);
    expect({ trashed: r.trashed, kept: r.kept, refused: r.refused, more: r.more }).toEqual({ trashed: 1, kept: 0, refused: 1, more: false });
    expect((await clipRow(free.clip.id)).deletedAt).not.toBeNull();
    expect((await clipRow(shared.clip.id)).deletedAt).toBeNull();
    expect(r.job?.id).toBe(job.id);
    const again = await jobs.deleteJob(user.id, job.id, actor);
    expect({ trashed: again.trashed, refused: again.refused, more: again.more }).toEqual({ trashed: 0, refused: 1, more: false });
    expect(deletedJobLine(r)).toBe("1 clip moved to Trash. 1 clip is in use by a post or just changed, so it stays. Try again in a minute.");
    expect(deletedJobLine({ trashed: 0, kept: 1, refused: 2 })).toBe("Nothing moved to Trash. 1 posted clip stays with its post, so the video stays in your list. 2 clips are in use by a post or just changed, so they stay. Try again in a minute.");
    expect(`${deletedJobLine(r)}${deletedJobLine({ trashed: 3, kept: 0, refused: 2, more: true })}`).not.toContain("\u2014");
  });
});

describe("R1476 review fixes", () => {
  test("Home pulse counts leave out deleted videos and deleted clips", async () => {
    const { clipperPulse } = await import("../lib/intelligence/pulse");
    const { user, actor } = await person();
    const job = await video(user.id);
    const a = await clip(user.id, job.id, { start: 10 });
    await clip(user.id, job.id, { start: 50 });
    const failed = await video(user.id, { status: "failed" });
    expect(await clipperPulse(user.id)).toMatchObject({ review: 1, failed: 1, readyToPost: 2 });
    await jobs.trashClip(user.id, a.clip.id, actor);
    expect(await clipperPulse(user.id)).toMatchObject({ review: 1, readyToPost: 1 });
    await jobs.deleteJob(user.id, job.id, actor);
    await jobs.deleteJob(user.id, failed.id, actor);
    expect(await clipperPulse(user.id)).toMatchObject({ queued: 0, running: 0, review: 0, failed: 0, readyToPost: 0 });
  });

  test("a clip deleted while it renders keeps the finished file in Trash, and Undo brings it back rendered", async () => {
    const { keepDeletedRender } = await import("../lib/clipper/render");
    const { user, actor } = await person();
    const job = await video(user.id);
    const old = await clip(user.id, job.id, { start: 10 });
    await db.generatedClip.update({ where: { id: old.clip.id }, data: { renderStatus: "rendering", renderPhase: "encoding" } });
    const r = await jobs.trashClip(user.id, old.clip.id, actor);
    expect(r.trashed).toBe(true);
    // Not a finished render yet, so the old file was not moved; the new one lands in Trash with the clip.
    expect((await mediaRow(old.media!.id))?.deletedAt).toBeNull();
    const fresh = await db.media.create({ data: { userId: user.id, originalFilename: "new.mp4", storageKey: `r1476/${tag()}-new.mp4`, mimeType: "video/mp4", size: 500, status: "ready" } });
    const c = await clipRow(old.clip.id);
    const cap = { start: c.start, end: c.end, aspect: c.aspect, reframe: c.reframe, subtitle: c.subtitle };
    expect(await keepDeletedRender(c, fresh.id, cap)).toBe(true);
    const after = await clipRow(old.clip.id);
    expect(after).toMatchObject({ renderStatus: "rendered", mediaId: fresh.id });
    expect(after.deletedAt).not.toBeNull();
    expect((await mediaRow(fresh.id))?.deletedAt).toBeInstanceOf(Date);
    const back = await jobs.restoreClip(user.id, old.clip.id, actor);
    expect(back.renderStatus).toBe("rendered");
    expect((await mediaRow(fresh.id))?.deletedAt).toBeNull();
    // An edit while it rendered still makes the file stale: nothing is linked.
    const other = await clip(user.id, job.id, { start: 60 });
    await db.generatedClip.update({ where: { id: other.clip.id }, data: { renderStatus: "rendering", deletedAt: new Date() } });
    const oc = await clipRow(other.clip.id);
    expect(await keepDeletedRender(oc, fresh.id, { start: oc.start + 1, end: oc.end, aspect: oc.aspect, reframe: oc.reframe, subtitle: oc.subtitle })).toBe(false);
  });

  test("a queued clip leaves the queue when deleted and is queued again on restore when this server renders", async () => {
    const { renderer } = await import("../lib/clipper/tools");
    const { user, actor } = await person();
    const job = await video(user.id);
    const q = await clip(user.id, job.id, { rendered: false });
    await jobs.trashClip(user.id, q.clip.id, actor);
    expect((await clipRow(q.clip.id)).renderPhase).toBeNull();
    const ev = await db.clipEvent.findFirstOrThrow({ where: { clipId: q.clip.id, type: "deleted" } });
    expect(JSON.parse(ev.data!)).toMatchObject({ queued: true });
    await jobs.restoreClip(user.id, q.clip.id, actor);
    const row = await clipRow(q.clip.id);
    expect(row.deletedAt).toBeNull();
    if ((await renderer()) === "none") expect(row.renderPhase).toBeNull();
  });

  test("counts, retries and the minutes release skip deleted clips; long videos finish over more than one call", () => {
    const jobsSrc = read("lib/clipper/jobs.ts");
    expect(jobsSrc).toContain('renderStatus: "failed", deletedAt: null } }),');
    expect(jobsSrc).toContain('renderStatus: "failed", status: { not: "discarded" }, deletedAt: null }, select: { id: true }, take: Math.min(50, room) });');
    expect(jobsSrc).toContain("return { job: shown ? await viewJob(ownerId, shown) : null, trashed, kept, refused, more };");
    expect(jobsSrc).toContain("batch < RESTORE_BATCHES");
    const pulse = read("lib/intelligence/pulse.ts");
    expect(pulse.match(/deletedAt: null/g)?.length).toBe(5);
    const studio = read("components/clipper/ClipperStudio.tsx");
    expect(studio).toContain("r.more && i < DELETE_ROUNDS");
    expect(deletedJobLine({ trashed: 500, kept: 0, more: true })).toBe("500 clips moved to Trash. Some clips are still in the list: delete the video again to finish.");
    expect(read("lib/clipper/render.ts")).toContain("!done.count && (await keepDeletedRender(c, media.id, cap))");
  });
});

describe("R1476 history copy (pure)", () => {
  test("the toast says what the server did, in plain words", () => {
    expect(deletedJobLine({ trashed: 0, kept: 0 })).toBe("Video deleted.");
    expect(deletedJobLine({ trashed: 3, kept: 0 })).toBe("Video deleted. 3 clips moved to Trash.");
    expect(deletedJobLine({ trashed: 1, kept: 1 })).toBe("1 clip moved to Trash. 1 posted clip stays with its post, so the video stays in your list.");
    expect(deletedJobLine({ trashed: 0, kept: 2 })).toBe("Nothing moved to Trash. 2 posted clips stay with their posts, so the video stays in your list.");
    expect(restoreLostLine({ lost: 0 })).toBeNull();
    expect(restoreLostLine({ lost: 2 })).toContain("2 clips couldn't come back");
  });

  test("confirm words name Trash and the posted-clips rule; no em dashes anywhere", () => {
    for (const c of [DELETE_COPY.job, DELETE_COPY.clip]) {
      expect(c.body).toContain("Trash");
      expect(c.body).toContain("already posted stay");
      expect(`${c.title}${c.body}${c.confirm}`).not.toContain("\u2014");
    }
    expect(RUNNING_DELETE).toContain("Cancel it first");
    expect(deletable({ status: "running" })).toBe(false);
    expect(deletable({ status: "queued" })).toBe(false);
    expect(deletable({ status: "ready" })).toBe(true);
    expect(deletable({ status: "failed" })).toBe(true);
  });

  test("withJob puts a row back once, newest first; renderedOnly keeps clips with a file", () => {
    const rows = [{ id: "c", createdAt: "2026-12-03" }, { id: "a", createdAt: "2026-12-01" }];
    expect(withJob(rows, { id: "b", createdAt: "2026-12-02" }).map((r) => r.id)).toEqual(["c", "b", "a"]);
    expect(withJob(rows, { id: "a", createdAt: "2026-12-01" }).map((r) => r.id)).toEqual(["c", "a"]);
    expect(renderedOnly([{ id: "1", renderStatus: "rendered", media: {} }, { id: "2", renderStatus: "rendered", media: null }, { id: "3", renderStatus: "pending", media: null }]).map((c) => c.id)).toEqual(["1"]);
    expect(clipFileUrl("a b")).toBe("/api/clipper/clips/a%20b/download?file=1");
  });
});

describe("R1476 wiring", () => {
  test("history rows: actions beside the open button, never inside it", () => {
    const src = read("components/clipper/ClipperStudio.tsx");
    const list = src.slice(src.indexOf('id="clipper-jobs"'), src.indexOf("</aside>"));
    const button = list.slice(list.indexOf("<button"), list.indexOf("</button>"));
    expect(button.length).toBeGreaterThan(0);
    expect(button).not.toContain("HistoryActions");
    expect(button).not.toContain("<Button");
    expect(list.indexOf("<HistoryActions")).toBeGreaterThan(list.indexOf("</button>"));
    // Optimistic, rolled back on a refusal, Undo through restore.
    expect(src).toContain('method: "DELETE"');
    expect(src).toContain("/restore`");
    expect(src).toContain('label: "Undo"');
    expect(src).toContain("withJob(all, j)");
  });

  test("history actions: labelled icon buttons, a confirm before delete, one file or a list to download", () => {
    const src = read("components/clipper/HistoryActions.tsx");
    expect(src).toContain("ConfirmDialog");
    expect(src).toContain("DELETE_COPY.job.body");
    expect(src).toContain("aria-label={`Download clips of ${label}`}");
    expect(src).toContain("aria-label={`Delete ${label}`}");
    expect(src).toContain('size="icon-sm"');
    expect(src).toContain("RUNNING_DELETE");
    expect(src).toContain("<Sheet");
    expect(src).toContain("<DownloadButton");
    expect(src).toContain("clipFileUrl(ready[0].id)");
  });

  test("review: a rendered clip has Delete behind a confirm, Download stays, Reject only for unrendered clips", () => {
    const src = read("components/clipper/ReviewScreen.tsx");
    expect(src).toContain("DELETE_COPY.clip.body");
    expect(src).toContain("<ConfirmDialog");
    expect(src).toContain("aria-label={`Delete ${c.title}`}");
    expect(src).toContain('c.renderStatus === "rendered" && <DownloadButton clip={c} />');
    expect(src).toContain('c.renderStatus !== "rendered" && <Button type="button" variant="ghost" size="sm" disabled={isBusy} onClick={reject}');
    expect(src).toContain("/restore`");
    expect(src).toContain('label: "Undo"');
  });

  test("routes: DELETE jobs/:id and the two restores, owner-scoped with the real actor", () => {
    const job = read("app/api/clipper/jobs/[id]/route.ts");
    expect(job).toContain("export const DELETE = route(");
    expect(job).toContain("deleteJob(user.id, params.id, { id: realUserId(user)");
    expect(read("app/api/clipper/jobs/[id]/restore/route.ts")).toContain("restoreJob(user.id, params.id, { id: realUserId(user)");
    expect(read("app/api/clipper/clips/[id]/restore/route.ts")).toContain("restoreClip(user.id, params.id, { id: realUserId(user)");
    expect(read("app/api/clipper/jobs/[id]/clips/route.ts")).toContain("deletedAt: null");
  });

  test("the hard purge stays for superseded renders only; render and worker skip deleted clips", () => {
    const jobsSrc = read("lib/clipper/jobs.ts");
    const discard = jobsSrc.slice(jobsSrc.indexOf("export async function discardClip"), jobsSrc.indexOf("/* ------------------------------------------------------------------ delete and restore"));
    expect(discard).toContain("hasRender(c)) return clipView((await trashClip(");
    const trash = jobsSrc.slice(jobsSrc.indexOf("export async function trashClip"), jobsSrc.indexOf("export async function restoreClip"));
    expect(trash).toContain("trashMedia(");
    expect(trash).not.toContain("binMedia(");
    expect(trash).not.toContain("purgeMedia(");
    expect(read("lib/clipper/render.ts")).toContain('status: { not: "discarded" }, deletedAt: null, ...cap');
    expect(read("lib/clipper/worker.ts")).toContain('status: { not: "discarded" }, deletedAt: null } as const;');
  });
});
