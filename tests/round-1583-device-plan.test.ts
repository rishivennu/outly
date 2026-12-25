/**
 * R1583 (Phase 5 of the Editor brief): GET /api/clipper/clips/:id/plan, the instructions a phone app makes a clip
 * from (the Android app's Media3 render). Built with the same device-plan-core the web device render uses, from the
 * clip as saved: its own lines or the transcript's, none when the words are off; refused in plain words when the
 * source is gone, its size unknown, the clip posted or the framing impossible. Owner only.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ClipInstructions } from "../lib/clipper/device-plan-core";

mock.module("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

let db: typeof import("../lib/db").db;
let plans: typeof import("../lib/clipper/device-plan");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  plans = await import("../lib/clipper/device-plan");
}, 60_000);

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

async function setup(o: { media?: Record<string, unknown>; clip?: Record<string, unknown>; cues?: { start: number; end: number; text: string }[] } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { email: `r1583-${t}@test.dev`, name: "Phone Maker", passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "talk.mp4", storageKey: `r1583/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 120, width: 1920, height: 1080, status: "ready", ...o.media } });
  const job = await db.clipJob.create({ data: { ownerId: user.id, mediaId: media.id, status: "ready", stage: "review", settings: "{}", durationSec: 120, executor: "browser" } });
  const cues = o.cues ?? [{ start: 9, end: 11, text: "before" }, { start: 11, end: 13, text: "first line" }, { start: 14, end: 16, text: "second line" }, { start: 50, end: 52, text: "after" }];
  await db.clipTranscript.create({ data: { jobId: job.id, ownerId: user.id, engine: "test", language: "en", words: "[]", cues: JSON.stringify(cues), wordCount: 6 } });
  const clip = await db.generatedClip.create({
    data: { jobId: job.id, ownerId: user.id, start: 10, end: 40, title: "Phone clip", aspect: "9:16", reframe: JSON.stringify({ mode: "crop", x: 0.3, y: 0.5 }), subtitle: JSON.stringify({ style: "box", pos: "top", burn: true }), status: "approved", ...o.clip },
  });
  return { user, media, job, clip };
}

describe("R1583 device plan", () => {
  test("a clip becomes checked instructions with the transcript's lines on the clip's time, and a source link", async () => {
    const { user, media, clip } = await setup();
    const p = await plans.devicePlan(user.id, clip.id);
    expect(ClipInstructions.safeParse(p.instructions).success).toBe(true);
    expect(p.clipId).toBe(clip.id);
    expect(p.title).toBe("Phone clip");
    expect(p.updatedAt).toBe(clip.updatedAt.toISOString());
    expect(p.instructions).toMatchObject({ aspect: "9:16", start: 10, end: 40, source: { width: 1920, height: 1080, duration: 120, hasAudio: true }, reframe: { mode: "crop", x: 0.3, y: 0.5 }, style: "box", pos: "top" });
    // Lines that overlap the clip, on its own time; the ones before and after it are left out.
    expect(p.instructions.captions.map((c) => c.text)).toEqual(["before", "first line", "second line"]);
    expect(p.instructions.captions[1]).toEqual({ start: 1, end: 3, text: "first line" });
    expect(p.source.mediaId).toBe(media.id);
    expect(p.source.url.length).toBeGreaterThan(0);
    expect(p.source.filename).toBe("talk.mp4");
    expect(Date.parse(p.source.urlExpiresAt!)).toBeGreaterThan(Date.now());
  });

  test("own lines win over the transcript, and words turned off mean no captions", async () => {
    const own = await setup({ clip: { subtitle: JSON.stringify({ style: "pop", pos: "bottom", burn: true, cues: [{ start: 2, end: 4, text: "my words" }] }) } });
    expect((await plans.devicePlan(own.user.id, own.clip.id)).instructions.captions).toEqual([{ start: 2, end: 4, text: "my words" }]);
    const off = await setup({ clip: { subtitle: JSON.stringify({ style: "pop", pos: "bottom", burn: false }) } });
    expect((await plans.devicePlan(off.user.id, off.clip.id)).instructions.captions).toEqual([]);
  });

  test("split keeps both speaker positions", async () => {
    const s = await setup({ clip: { reframe: JSON.stringify({ mode: "split", x: 0.5, y: 0.5, a: 0.2, b: 0.8 }) } });
    expect((await plans.devicePlan(s.user.id, s.clip.id)).instructions.reframe).toEqual({ mode: "split", x: 0.5, y: 0.5, a: 0.2, b: 0.8 });
  });

  test("refusals say why: someone else's clip, a posted clip, a source that is gone or not measured, a clip past the end", async () => {
    const a = await setup();
    const b = await setup();
    await expect(plans.devicePlan(b.user.id, a.clip.id)).rejects.toMatchObject({ status: 404 });
    const posted = await setup({ clip: { status: "published" } });
    await expect(plans.devicePlan(posted.user.id, posted.clip.id)).rejects.toMatchObject({ status: 409, code: "PUBLISHED" });
    const gone = await setup();
    await db.clipJob.update({ where: { id: gone.job.id }, data: { mediaId: null } });
    await expect(plans.devicePlan(gone.user.id, gone.clip.id)).rejects.toMatchObject({ status: 409, code: "NO_SOURCE" });
    const unread = await setup({ media: { width: null, height: null } });
    await expect(plans.devicePlan(unread.user.id, unread.clip.id)).rejects.toMatchObject({ status: 409, code: "SOURCE_UNREAD" });
    const past = await setup({ media: { duration: 30 } });
    await expect(plans.devicePlan(past.user.id, past.clip.id)).rejects.toMatchObject({ status: 422, code: "BAD_PLAN", message: "The clip runs past the end of the video." });
  });

  test("the route is the owner's, never cached, and rate limited", () => {
    const r = read("app/api/clipper/clips/[id]/plan/route.ts");
    expect(r).toContain("devicePlan(user.id, params.id)");
    expect(r).toContain('"cache-control": "private, no-store"');
    expect(r).toContain("limit: [60, 60_000]");
    const lib = read("lib/clipper/device-plan.ts");
    expect(lib).toContain('import "server-only"');
    expect(lib).toContain("clipInstructions(");
  });
});
