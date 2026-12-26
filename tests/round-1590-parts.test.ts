/**
 * R1590 the Clipper's parts on the server (lib/clipper/jobs.ts createParts, settings-core, prefs):
 *  - a Sequential Split job goes from listening (or no listening at all) straight to review with its parts, numbered
 *    Part 01.. in order, keeping the source's frame, with no caption, hashtags or subtitles when Raw Split is on;
 *  - the parts are checked again on the server: a gap, an overlap or a missing end is refused in words;
 *  - the same parts again change nothing; new parts replace the old ones (a made one goes to Trash, one with a post
 *    stops the change); an AI job has no parts;
 *  - Manual Clipping keeps the creator's order, 5 s to 10 min each; a part may be trimmed past the 90 s moment limit;
 *  - old job settings still read as an AI job with everything on; each person's preferences round-trip.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { nextState, settingsOf } from "../lib/clipper/settings-core";
import { defaultEnhancements, ENHANCEMENTS } from "../lib/clipper/modes-core";

mock.module("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

let db: typeof import("../lib/db").db;
let jobs: typeof import("../lib/clipper/jobs");
let prefs: typeof import("../lib/clipper/prefs");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  jobs = await import("../lib/clipper/jobs");
  prefs = await import("../lib/clipper/prefs");
}, 60_000);

const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

async function setup(settings: Record<string, unknown>, o: { status?: string; stage?: string; duration?: number } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { email: `r1590-${t}@test.dev`, name: "Series Maker", passwordHash: "x" } });
  const duration = o.duration ?? 120;
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "talk.mp4", storageKey: `r1590/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration, width: 1920, height: 1080, status: "ready" } });
  const job = await db.clipJob.create({ data: { ownerId: user.id, mediaId: media.id, status: o.status ?? "running", stage: o.stage ?? "transcribe", settings: JSON.stringify(settingsOf(settings)), durationSec: duration, executor: "browser" } });
  const actor = { id: user.id, role: "owner" };
  return { user, media, job, actor };
}

const thirds = [
  { start: 0, end: 40 },
  { start: 40, end: 80 },
  { start: 80, end: 120 },
];

describe("R1590 settings", () => {
  test("a job from before the modes is an AI job with everything it had; switches shape the subtitles", () => {
    const old = settingsOf({ subtitle: { style: "box", pos: "top", burn: false } });
    expect(old.mode).toBe("ai");
    expect(old.subtitle).toEqual({ style: "box", pos: "top", burn: false });
    expect(old.enhance.socialCaptions && old.enhance.hashtags && old.enhance.viralScore).toBe(true);
    const split = settingsOf({ mode: "split", enhance: { ...defaultEnhancements("split"), subtitles: true } });
    expect(split.subtitle).toMatchObject({ style: "clean", burn: true });
    expect(split.output).toBe("original");
    const raw = settingsOf({ mode: "split", raw: true, enhance: Object.fromEntries(ENHANCEMENTS.map((k) => [k, true])), brandText: "@me" });
    expect(ENHANCEMENTS.some((k) => raw.enhance[k])).toBe(false);
    expect(raw.subtitle.burn).toBe(false);
    expect(raw.brandText).toBe("");
    expect(settingsOf({ mode: "ai", raw: true }).raw).toBe(false);
  });

  test("parted: from listening, or from no listening at all, straight to review", () => {
    expect(nextState({ status: "running", stage: "transcribe" }, "parted")).toEqual({ status: "ready", stage: "review" });
    expect(nextState({ status: "running", stage: "detect" }, "parted")).toEqual({ status: "ready", stage: "review" });
    expect(nextState({ status: "queued", stage: "transcribe" }, "parted")).toBeNull();
    expect(nextState({ status: "ready", stage: "review" }, "parted")).toBeNull();
  });
});

describe("R1590 createParts", () => {
  test("Raw Split: parts in order, Part 01.., the source's frame, no copy or subtitles, job to review", async () => {
    const { user, job, actor } = await setup({ mode: "split", raw: true });
    const out = await jobs.createParts(user.id, job.id, { parts: thirds }, actor);
    expect(out.created).toBe(3);
    expect(out.job.status).toBe("ready");
    expect(out.job.stage).toBe("review");
    expect(out.clips.map((c) => [c.seq, c.title, c.start, c.end])).toEqual([
      [1, "Part 01", 0, 40],
      [2, "Part 02", 40, 80],
      [3, "Part 03", 80, 120],
    ]);
    for (const c of out.clips) {
      expect(c.frame).toBe("original");
      expect(c.aspect).toBe("16:9");
      expect(c.caption).toBeNull();
      expect(c.hashtags).toBeNull();
      expect(c.hook).toBeNull();
      expect(c.subtitle.burn).toBe(false);
      expect(c.renderStatus).toBe("pending");
      expect(c.kept).toBe(true);
    }
    // Asking again changes nothing.
    const again = await jobs.createParts(user.id, job.id, { parts: thirds }, actor);
    expect(again.created).toBe(0);
    expect(again.clips.map((c) => c.id)).toEqual(out.clips.map((c) => c.id));
    const detail = await jobs.jobDetail(user.id, job.id);
    expect(detail.clips.map((c) => c.seq)).toEqual([1, 2, 3]);
  });

  test("the server checks the cover again: a gap, an overlap or a short end is refused", async () => {
    const { user, job, actor } = await setup({ mode: "split" });
    const bad = async (parts: { start: number; end: number }[]) => jobs.createParts(user.id, job.id, { parts }, actor).then(() => null, (e) => (e as { code?: string; message: string }));
    expect((await bad([{ start: 0, end: 40 }, { start: 45, end: 120 }]))?.message).toMatch(/doesn't start where part 1 ends/);
    expect((await bad([{ start: 0, end: 50 }, { start: 40, end: 120 }]))?.message).toMatch(/doesn't start where/);
    expect((await bad([{ start: 0, end: 40 }, { start: 40, end: 100 }]))?.message).toMatch(/run to the end/);
    expect((await bad([{ start: 0, end: 60 }, { start: 60, end: 120 }]))).toBeNull();
  });

  test("new parts replace the old: unmade ones go, a made one goes to Trash, one with a post stops the change", async () => {
    const { user, job, actor } = await setup({ mode: "split", raw: true });
    const first = await jobs.createParts(user.id, job.id, { parts: thirds }, actor);
    const made = await db.media.create({ data: { userId: user.id, originalFilename: "part2.mp4", storageKey: `r1590/${tag()}-p2.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
    await db.generatedClip.update({ where: { id: first.clips[1]!.id }, data: { mediaId: made.id, renderStatus: "rendered", renderedAt: new Date() } });
    const halves = [
      { start: 0, end: 40 },
      { start: 40, end: 120 },
    ];
    const next = await jobs.createParts(user.id, job.id, { parts: halves }, actor);
    expect(next.kept).toBe(1);
    expect(next.created).toBe(1);
    expect(next.trashed).toBe(1);
    expect(next.clips.map((c) => [c.seq, c.title, c.start, c.end])).toEqual([
      [1, "Part 01", 0, 40],
      [2, "Part 02", 40, 120],
    ]);
    expect(next.clips[0]!.id).toBe(first.clips[0]!.id);
    const trashed = await db.generatedClip.findUnique({ where: { id: first.clips[1]!.id } });
    expect(trashed?.deletedAt).not.toBeNull();
    expect(trashed?.seq).toBeNull();
    expect(await db.generatedClip.findUnique({ where: { id: first.clips[2]!.id } })).toBeNull();
    // A part with a post keeps the series as it is.
    const post = await db.post.create({ data: { userId: user.id, title: "Part 2", status: "draft" } });
    if (post) {
      await db.generatedClip.update({ where: { id: next.clips[1]!.id }, data: { postId: post.id } });
      const e = await jobs.createParts(user.id, job.id, { parts: thirds }, actor).then(() => null, (x) => x as { code?: string });
      expect(e?.code).toBe("HAS_POST");
    }
  });

  test("an AI job has no parts; a job still waiting can't take them", async () => {
    const ai = await setup({ mode: "ai" });
    expect(await jobs.createParts(ai.user.id, ai.job.id, { parts: thirds }, ai.actor).then(() => null, (e) => (e as { code?: string }).code)).toBe("BAD_MODE");
    const queued = await setup({ mode: "split" }, { status: "queued" });
    expect(await jobs.createParts(queued.user.id, queued.job.id, { parts: thirds }, queued.actor).then(() => null, (e) => (e as { code?: string }).code)).toBe("BAD_TRANSITION");
  });

  test("Manual Clipping keeps the creator's order and length rule; a part trims past 90 s", async () => {
    const { user, job, actor } = await setup({ mode: "manual", output: "9:16" }, { duration: 900 });
    const out = await jobs.createParts(user.id, job.id, { parts: [{ start: 600, end: 650, title: "The ending" }, { start: 10, end: 30 }] }, actor);
    expect(out.clips.map((c) => [c.seq, c.title, c.start])).toEqual([
      [1, "The ending", 600],
      [2, "Clip 02", 10],
    ]);
    expect(out.clips[0]!.frame).toBeNull();
    expect(out.clips[0]!.aspect).toBe("9:16");
    const e = await jobs.createParts(user.id, job.id, { parts: [{ start: 0, end: 700 }] }, actor).then(() => null, (x) => x as { message: string });
    expect(e?.message).toMatch(/Clip 1: A clip is at most 10 minutes/);
    const longer = await jobs.updateClip(user.id, out.clips[1]!.id, { end: 160 }, actor);
    expect(longer.end).toBe(160);
  });
});

describe("R1590 preferences", () => {
  test("each person's choices round-trip, cleaned", async () => {
    const { user } = await setup({});
    expect((await prefs.readClipPrefs(user.id)).mode).toBe("ai");
    const saved = await prefs.saveClipPrefs(user.id, { mode: "split", raw: true, split: { parts: 15 }, enhance: { split: { subtitles: true } }, junk: 1 });
    expect(saved.mode).toBe("split");
    const back = await prefs.readClipPrefs(user.id);
    expect(back).toEqual(saved);
    expect(back.split.parts).toBe(15);
    expect(back.enhance.split.subtitles).toBe(true);
    expect("junk" in back).toBe(false);
  });
});
