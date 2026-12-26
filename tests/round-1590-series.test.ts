/**
 * R1590 a Clipper series on the calendar (lib/clipper/series-core.ts rules, series-schedule.ts bookSeries):
 *  - the parts go out in watching order: Part 01 strictly first, checked on the server whatever order the screen sent;
 *  - "Part 1 of 3" goes on top of the creator's own words only when asked, never over them, never twice;
 *  - each booked post links back to its clip, so a booked part can't be booked again (not even by two tabs at once);
 *  - only a made part can be booked; editors can't book; picked AI clips keep the order they were sent in, untagged.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { addDays, atLocal, civilAt } from "../lib/agent/dates-core";
import { SERIES_CAPTION_MAX, bookedOrderProblem, inOrder, orderProblem, partProblem, seriesItems, seriesOrder, seriesTitle, seriesTotal, startAfter, type SeriesClip } from "../lib/clipper/series-core";
import { withSeriesTag } from "../lib/clipper/modes-core";
import { settingsOf } from "../lib/clipper/settings-core";

mock.module("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

const clip = (seq: number | null, start: number, o: Partial<SeriesClip> = {}): SeriesClip => ({ id: `c${seq ?? "x"}-${start}`, seq, start, title: seq ? `Part ${String(seq).padStart(2, "0")}` : "Clip", caption: null, hashtags: null, mediaId: `m${start}`, renderStatus: "rendered", post: null, ...o });

describe("R1590 series rules", () => {
  test("watching order: by part number, then start; a clip with no number goes last", () => {
    expect(seriesOrder([clip(3, 80), clip(null, 5), clip(1, 0), clip(2, 40)]).map((c) => c.seq)).toEqual([1, 2, 3, null]);
    expect(seriesTotal([clip(1, 0), clip(7, 1), clip(null, 2)])).toBe(7);
    expect(seriesTitle({ seq: 3, title: "  " }, 10)).toBe("Part 03");
    expect(seriesTitle({ seq: 3, title: "The twist" }, 10)).toBe("The twist");
    expect(seriesTitle({ seq: 12, title: "" }, 120)).toBe("Part 012");
    expect(seriesTitle({ seq: null, title: "" }, 3)).toBe("Clip");
  });

  test("each part goes out strictly after the one before; found times are dealt earliest first", () => {
    const parts = [1, 2, 3].map((seq) => ({ seq, title: `Part 0${seq}` }));
    const d = (day: number) => `2027-01-0${day}T10:00:00.000Z`;
    expect(orderProblem(parts, [d(1), d(2), d(3)])).toBeNull();
    expect(orderProblem(parts, [d(1), d(1), d(3)])).toMatch(/^Part 02 would go out before or with Part 01/);
    expect(orderProblem(parts, [d(1), d(3), d(2)])).toMatch(/^Part 03 would go out before or with Part 02/);
    expect(orderProblem(parts, [d(1), null, d(3)])).toBe("Part 02 needs a time.");
    expect(inOrder([d(3), d(1), d(2)], 2)).toEqual([d(1), d(2)]);
  });

  test("the next booking starts the day after the last booked part, in the creator's zone", () => {
    expect(startAfter([{ post: null }], "Asia/Kolkata")).toBe("");
    // 20:00 UTC on 5 Jan is 01:30 on 6 Jan in India: the next part starts on 7 Jan there, on 6 Jan in UTC.
    const booked = [{ post: { id: "p1", status: "scheduled", scheduledAt: "2027-01-05T20:00:00.000Z" } }, { post: { id: "p0", status: "scheduled", scheduledAt: "2027-01-02T08:00:00.000Z" } }, { post: null }];
    expect(startAfter(booked, "Asia/Kolkata")).toBe("2027-01-07");
    expect(startAfter(booked, "UTC")).toBe("2027-01-06");
  });

  test("only a made part with no post can be booked", () => {
    expect(partProblem({ title: "Part 01", mediaId: "m1", renderStatus: "rendered", post: null })).toBeNull();
    expect(partProblem({ title: "Part 01", mediaId: "m1", renderStatus: "rendered", post: { id: "p", status: "scheduled", scheduledAt: null } })).toBe("Part 01 already has a post.");
    expect(partProblem({ title: "Part 02", mediaId: null, renderStatus: "pending", post: null })).toBe("Part 02 isn't made yet.");
    expect(partProblem({ title: "Part 02", mediaId: "m2", renderStatus: "rendering", post: null })).toBe("Part 02 isn't made yet.");
  });

  test("'Part 3 of 10' goes on top of the creator's words only when asked, never over them or twice", () => {
    const parts = [clip(3, 80, { caption: "The twist", hashtags: "#story" }), clip(4, 120, { hashtags: "  " }), clip(5, 160, { caption: "Part 5 of 10\n\nAlready tagged" })];
    const times = ["t3", "t4", "t5"];
    const tagged = seriesItems(parts, times, { tag: true, total: 10 });
    expect(tagged.map((i) => i.caption)).toEqual(["Part 3 of 10\n\nThe twist", "Part 4 of 10", "Part 5 of 10\n\nAlready tagged"]);
    expect(tagged.map((i) => i.hashtags)).toEqual(["#story", null, null]);
    expect(tagged.map((i) => i.title)).toEqual(["Part 03", "Part 04", "Part 05"]);
    expect(tagged.map((i) => i.scheduledAt)).toEqual(times);
    expect(seriesItems(parts, times, { tag: false, total: 10 }).map((i) => i.caption)).toEqual(["The twist", "", "Part 5 of 10\n\nAlready tagged"]);
  });

  test("review fixes: 'Part 1 of 100' is not 'Part 1 of 10'; a caption with no room keeps every word and goes untagged", () => {
    expect(withSeriesTag("Part 1 of 100\n\nHi", 1, 10)).toBe("Part 1 of 10\n\nPart 1 of 100\n\nHi");
    expect(withSeriesTag("Part 1 of 10 begins", 1, 10)).toBe("Part 1 of 10 begins");
    const long = "w".repeat(SERIES_CAPTION_MAX - 3);
    const [item] = seriesItems([clip(1, 0, { caption: long })], ["t1"], { tag: true, total: 10 });
    expect(item!.caption).toBe(long);
  });

  test("new parts fit between the parts already on the calendar, in part order", () => {
    const d = (day: number) => `2027-01-0${day}T10:00:00.000Z`;
    const booked = [{ seq: 2, title: "Part 02", at: d(4) }, { seq: 5, title: "Part 05", at: d(6) }];
    expect(bookedOrderProblem([{ seq: 3, title: "Part 03", at: d(5) }], booked)).toBeNull();
    expect(bookedOrderProblem([{ seq: 1, title: "Part 01", at: d(5) }], booked)).toMatch(/^Part 01 would go out after or with Part 02, which is already scheduled/);
    expect(bookedOrderProblem([{ seq: 6, title: "Part 06", at: d(6) }], booked)).toMatch(/^Part 06 would go out before or with Part 05/);
    expect(bookedOrderProblem([{ seq: 3, title: "Part 03", at: null }], booked)).toBeNull();
  });
});

/* ------------------------------------------------------------------ booking against the test database */

const TZ = "Asia/Kolkata";
let db: typeof import("../lib/db").db;
let jobs: typeof import("../lib/clipper/jobs");
let series: typeof import("../lib/clipper/series-schedule");
let encrypt: typeof import("../lib/crypto").encrypt;
type QJob = { name: string; data: unknown; opts?: { jobId?: string; delayMs?: number } };
const g = globalThis as unknown as { __queueBackend?: unknown };
const queued: QJob[] = [];
let previous: unknown;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  jobs = await import("../lib/clipper/jobs");
  series = await import("../lib/clipper/series-schedule");
  ({ encrypt } = await import("../lib/crypto"));
  previous = g.__queueBackend;
  g.__queueBackend = {
    add: async (name: string, data: unknown, opts?: QJob["opts"]) => void queued.push({ name, data, opts }),
    waiting: async (_q: string, jobId: string) => queued.some((j) => j.opts?.jobId === jobId),
  };
}, 60_000);
afterAll(() => {
  g.__queueBackend = previous;
});

/** `days` from today in India at h:00, as the ISO time the screen sends. */
const at = (days: number, h: number) => atLocal(addDays(civilAt(new Date(), TZ), days), { h, min: 0 }, TZ).toISOString();
type Fail = { status?: number; code?: string; message: string };
const err = (p: Promise<unknown>) => p.then(() => null, (e) => e as Fail);

let n = 0;
/** A creator with one Instagram account and a made Sequential Split ("My talk", `parts` x 40 s). */
async function madeSeries(parts = 3) {
  const t = `${Date.now().toString(36)}${++n}`;
  const user = await db.user.create({ data: { email: `r1590s-${t}@test.dev`, name: "Series Booker", passwordHash: "x", timezone: TZ } });
  const account = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `ig-${user.id}`, username: "me_ig", accessToken: encrypt("tok"), status: "connected" } });
  const duration = parts * 40;
  const source = await db.media.create({ data: { userId: user.id, originalFilename: "My talk.mp4", storageKey: `r1590s/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration, width: 1920, height: 1080, status: "ready" } });
  const job = await db.clipJob.create({ data: { ownerId: user.id, mediaId: source.id, status: "running", stage: "transcribe", settings: JSON.stringify(settingsOf({ mode: "split", raw: true })), durationSec: duration, executor: "browser" } });
  const actor = { id: user.id, role: "owner", timezone: TZ };
  const out = await jobs.createParts(user.id, job.id, { parts: Array.from({ length: parts }, (_, i) => ({ start: i * 40, end: (i + 1) * 40 })) }, actor);
  const clips: { id: string; seq: number | null; mediaId: string }[] = [];
  for (const c of out.clips) {
    const m = await db.media.create({ data: { userId: user.id, originalFilename: `part${c.seq}.mp4`, storageKey: `r1590s/${t}-${c.seq}.mp4`, mimeType: "video/mp4", size: 100, duration: 40, width: 1920, height: 1080, status: "ready" } });
    await db.generatedClip.update({ where: { id: c.id }, data: { mediaId: m.id, renderStatus: "rendered", renderedAt: new Date() } });
    clips.push({ id: c.id, seq: c.seq, mediaId: m.id });
  }
  const base = { platforms: ["instagram"], accountIds: [account.id] };
  return { user, account, job, actor, clips, base };
}
const captionOf = async (postId: string) => (await db.postTarget.findFirst({ where: { postId } }))?.caption ?? null;

describe("R1590 bookSeries", () => {
  test("an editor can't book; the same part twice or a missing time is refused; nothing is written", async () => {
    const s = await madeSeries();
    const [p1, p2] = s.clips;
    expect((await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id], times: [at(1, 10)] }, { ...s.actor, role: "editor" })))?.code).toBe("ROLE");
    expect((await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id, p1!.id], times: [at(1, 10), at(2, 10)] }, s.actor)))?.code).toBe("DUPLICATE");
    expect((await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id, p2!.id], times: [at(1, 10)] }, s.actor)))?.code).toBe("BAD_TIMES");
    expect(await db.post.count({ where: { userId: s.user.id } })).toBe(0);
  });

  test("the parts go out in watching order, whatever order the screen sent them in", async () => {
    const s = await madeSeries();
    const [p1, p2, p3] = s.clips;
    const bad = await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id, p2!.id], times: [at(2, 10), at(1, 10)] }, s.actor));
    expect(bad?.status).toBe(400);
    expect(bad?.code).toBe("SERIES_ORDER");
    expect(bad?.message).toMatch(/^Part 02 would go out before or with Part 01/);
    expect(await db.post.count({ where: { userId: s.user.id } })).toBe(0);
    // Back to front, each with its own time: booked in watching order.
    const r = await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p3!.id, p2!.id, p1!.id], times: [at(3, 10), at(2, 10), at(1, 10)] }, s.actor);
    expect(r.failed).toEqual([]);
    expect(r.parts.map((p) => [p.seq, p.at, p.linked])).toEqual([
      [1, at(1, 10), true],
      [2, at(2, 10), true],
      [3, at(3, 10), true],
    ]);
    expect(r.linked).toBe(3);
  });

  test("booked parts link to their clips; 'Part 1 of 3' sits on top of the creator's words; a booked part can't be booked again", async () => {
    const s = await madeSeries();
    const [p1, p2, p3] = s.clips;
    await db.generatedClip.update({ where: { id: p1!.id }, data: { caption: "My own words" } });
    const r = await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id, p2!.id], times: [at(1, 10), at(2, 10)], seriesTag: true }, s.actor);
    expect(r.failed).toEqual([]);
    expect(r.verified).toBe(2);
    expect(r.linked).toBe(2);
    const rows = await db.generatedClip.findMany({ where: { id: { in: [p1!.id, p2!.id, p3!.id] } }, orderBy: { seq: "asc" } });
    expect(rows.map((c) => !!c.postId)).toEqual([true, true, false]);
    // The clip keeps its own caption; the post carries the series line on top of it.
    expect(rows[0]!.caption).toBe("My own words");
    expect(await captionOf(rows[0]!.postId!)).toBe("Part 1 of 3\n\nMy own words");
    expect(await captionOf(rows[1]!.postId!)).toBe("Part 2 of 3");
    const post = await db.post.findUnique({ where: { id: rows[0]!.postId! } });
    expect(post?.status).toBe("scheduled");
    expect(post?.title).toBe("Part 01");
    expect(post?.mediaId).toBe(p1!.mediaId);
    expect(post?.batchId).toBe(`clip${s.job.id}`.slice(0, 40));
    expect(post?.batchName).toBe("Series · My talk · 3 parts");
    const again = await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id], times: [at(5, 10)] }, s.actor));
    expect(again?.status).toBe(409);
    expect(again?.code).toBe("PART_NOT_READY");
    expect(again?.message).toBe("Part 01 already has a post.");
    // The rest of the series books later into the same batch.
    const rest = await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p3!.id], times: [at(3, 10)], seriesTag: true }, s.actor);
    expect(rest.linked).toBe(1);
    const third = await db.generatedClip.findUnique({ where: { id: p3!.id } });
    expect((await db.post.findUnique({ where: { id: third!.postId! } }))?.batchId).toBe(post?.batchId);
  });

  test("a part not made yet or rejected is refused; two tabs booking one part at once book it once", async () => {
    const s = await madeSeries();
    const [p1, p2, p3] = s.clips;
    await db.generatedClip.update({ where: { id: p3!.id }, data: { renderStatus: "pending" } });
    await db.generatedClip.update({ where: { id: p2!.id }, data: { status: "discarded" } });
    const notMade = await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p3!.id], times: [at(3, 10)] }, s.actor));
    expect(notMade?.code).toBe("PART_NOT_READY");
    expect(notMade?.message).toBe("Part 03 isn't made yet.");
    expect((await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p2!.id], times: [at(2, 10)] }, s.actor)))?.code).toBe("DISCARDED");
    const both = await Promise.allSettled([0, 1].map(() => series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id], times: [at(1, 10)] }, s.actor)));
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const lost = both.find((x) => x.status === "rejected") as PromiseRejectedResult | undefined;
    expect((lost?.reason as Fail | undefined)?.code).toBe("PART_NOT_READY");
    expect(await db.post.count({ where: { userId: s.user.id } })).toBe(1);
  });

  test("a later booking can't put a part out of order with parts already booked", async () => {
    const s = await madeSeries();
    const [p1, p2, p3] = s.clips;
    await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p2!.id], times: [at(2, 10)] }, s.actor);
    const early = await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p3!.id], times: [at(1, 10)] }, s.actor));
    expect(early?.code).toBe("SERIES_ORDER");
    expect(early?.message).toMatch(/^Part 03 would go out before or with Part 02, which is already scheduled/);
    const late = await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id], times: [at(3, 10)] }, s.actor));
    expect(late?.code).toBe("SERIES_ORDER");
    expect(await db.post.count({ where: { userId: s.user.id } })).toBe(1);
    const ok = await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id, p3!.id], times: [at(1, 10), at(3, 10)] }, s.actor);
    expect(ok.linked).toBe(2);
  });

  test("a post booked for a part but never linked is found and linked, not booked twice; a deleted post frees its part", async () => {
    const s = await madeSeries(2);
    const [p1, p2] = s.clips;
    const r = await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id], times: [at(1, 10)] }, s.actor);
    const postId = (await db.generatedClip.findUnique({ where: { id: p1!.id } }))!.postId!;
    expect(r.linked).toBe(1);
    // The link lost (an answer that never came back): the retry finds the post and refuses.
    await db.generatedClip.update({ where: { id: p1!.id }, data: { postId: null } });
    const again = await err(series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p1!.id], times: [at(1, 10)] }, s.actor));
    expect(again?.code).toBe("PART_NOT_READY");
    expect((await db.generatedClip.findUnique({ where: { id: p1!.id } }))?.postId).toBe(postId);
    expect(await db.post.count({ where: { userId: s.user.id } })).toBe(1);
    // A part whose post was deleted can be booked again.
    await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p2!.id], times: [at(2, 10)] }, s.actor);
    const old = (await db.generatedClip.findUnique({ where: { id: p2!.id } }))!.postId!;
    await db.post.delete({ where: { id: old } });
    const freed = await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [p2!.id], times: [at(2, 11)] }, s.actor);
    expect(freed.linked).toBe(1);
    const now = (await db.generatedClip.findUnique({ where: { id: p2!.id } }))?.postId;
    expect(now && now !== old).toBe(true);
  });

  test("picked AI clips keep the order they were sent in, with no part line", async () => {
    const s = await madeSeries();
    await db.clipJob.update({ where: { id: s.job.id }, data: { settings: JSON.stringify(settingsOf({ mode: "ai" })) } });
    const make = async (start: number, title: string, caption: string) => {
      const m = await db.media.create({ data: { userId: s.user.id, originalFilename: `${title}.mp4`, storageKey: `r1590s/${s.job.id}-${start}.mp4`, mimeType: "video/mp4", size: 100, duration: 50, status: "ready" } });
      return db.generatedClip.create({ data: { jobId: s.job.id, ownerId: s.user.id, start, end: start + 50, title, caption, mediaId: m.id, renderStatus: "rendered", renderedAt: new Date() } });
    };
    const a = await make(10, "The hook", "Watch this");
    const b = await make(200, "The payoff", "And then");
    // b first, at the later time first: allowed for picked moments.
    const r = await series.bookSeries(s.user.id, s.job.id, { ...s.base, clipIds: [b.id, a.id], times: [at(2, 10), at(1, 10)], seriesTag: true }, s.actor);
    expect(r.failed).toEqual([]);
    expect(r.parts.map((p) => p.clipId)).toEqual([b.id, a.id]);
    const rows = await db.generatedClip.findMany({ where: { id: { in: [a.id, b.id] } } });
    for (const c of rows) expect(await captionOf(c.postId!)).toBe(c.caption);
    expect((await db.post.findUnique({ where: { id: rows[0]!.postId! } }))?.batchName).toMatch(/^Clips · My talk · /);
  });
});
