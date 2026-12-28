/**
 * R1557: a video batch writes each video's captions with the assistant (watch, then write for every place), never
 * uses a file name as a caption, and books each place's reviewed words. Plus the Calendar's order and live refresh.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bulkTargets } from "../lib/posts/bulk";
import { bulkScheduleSchema } from "../lib/validation";
import { ApiError } from "../lib/client/api";
import {
  BusyError,
  GEN_CONCURRENT,
  NoFramesError,
  captionProgress,
  copyPayload,
  editCopyOf,
  genErrorText,
  hasWords,
  mergeTags,
  missingCopy,
  stopsTheBatch,
  timedCall,
  titleFromCopy,
  transientError,
  withRetries,
  writeVideoCopy,
  type GenDeps,
} from "../lib/client/bulk-captions";
import { byPlacedAt, groupByDay, upcomingOf } from "../lib/calendar/range";
import { changeOf } from "../lib/client/posts-changed";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const noWait = async () => {};

describe("bulkTargets with each place's own words", () => {
  const item = {
    title: "Shared title",
    caption: "Shared caption",
    hashtags: "#shared",
    copy: [
      { platform: "instagram" as const, caption: "IG words", hashtags: "#ig #reels" },
      { platform: "youtube" as const, title: "YT title", caption: "YT description", hashtags: "#yt" },
      { platform: "x" as const, caption: "X words", hashtags: "#x" },
    ],
  };
  test("a place with its own words takes them, YouTube's as its description", () => {
    const [ig, yt, x, th] = bulkTargets(item, ["instagram", "youtube", "x", "threads"]);
    expect(ig).toMatchObject({ platform: "instagram", caption: "IG words", hashtags: "#ig #reels" });
    expect(yt).toMatchObject({ platform: "youtube", title: "YT title", caption: null, description: "YT description", hashtags: "#yt" });
    expect(x).toMatchObject({ platform: "x", caption: "X words #x", hashtags: null });
    // A place without its own words shares the item's, as before.
    expect(th).toMatchObject({ platform: "threads", caption: "Shared caption", hashtags: "#shared" });
  });
  test("own hashtags left empty mean none, never the shared ones", () => {
    const [ig] = bulkTargets({ ...item, copy: [{ platform: "instagram", caption: "IG", hashtags: "" }] }, ["instagram"]);
    expect(ig.hashtags).toBeNull();
  });
  test("own words are still held to the place's limit", () => {
    const [x] = bulkTargets({ copy: [{ platform: "x", caption: "a".repeat(400) }] }, ["x"]);
    expect(x.caption!.length).toBeLessThanOrEqual(280);
    expect(x.caption!.endsWith("…")).toBe(true);
  });
});

describe("bulkScheduleSchema copy and story", () => {
  const base = { mediaId: "ckabcdefghijklmnopqrstuvw", scheduledAt: new Date(Date.now() + 3600e3).toISOString() };
  test("takes each place's words and the story", () => {
    const r = bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: [{ ...base, copy: [{ platform: "instagram", caption: "Hi", hashtags: "#a" }], story: "A dog on a beach." }] });
    expect(r.success).toBe(true);
  });
  test("one set of words per place", () => {
    const r = bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: [{ ...base, copy: [{ platform: "instagram", caption: "A" }, { platform: "instagram", caption: "B" }] }] });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain("one set of words per place");
  });
  test("an older client without copy still books", () => {
    expect(bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: [base] }).success).toBe(true);
  });
});

describe("retries", () => {
  test("a passing problem is tried again, up to three times", async () => {
    let n = 0;
    const out = await withRetries(async () => {
      if (++n < 3) throw new ApiError(503, "busy", "AI_BUSY");
      return "ok";
    }, { wait: noWait });
    expect(out).toBe("ok");
    expect(n).toBe(3);
  });
  test("gives up after the third try", async () => {
    let n = 0;
    await expect(withRetries(async () => (n++, Promise.reject(new BusyError())), { wait: noWait })).rejects.toBeInstanceOf(BusyError);
    expect(n).toBe(3);
  });
  test("a refusal is not tried again", async () => {
    let n = 0;
    await expect(withRetries(async () => (n++, Promise.reject(new ApiError(402, "out of AI", "PLAN_LIMIT"))), { wait: noWait })).rejects.toThrow("out of AI");
    expect(n).toBe(1);
  });
  test("what counts as passing", () => {
    for (const s of [0, 408, 429, 500, 502, 503, 504]) expect(transientError(new ApiError(s, "x"))).toBe(true);
    for (const s of [400, 401, 402, 403, 404, 413]) expect(transientError(new ApiError(s, "x"))).toBe(false);
    expect(transientError(new TypeError("Failed to fetch"))).toBe(true);
    expect(transientError(new NoFramesError())).toBe(false);
  });
  test("a call that goes quiet is given up as a passing problem", async () => {
    const e = await timedCall((s) => new Promise((_, no) => s.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError")))), undefined, 20).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(transientError(e)).toBe(true);
  });
  test("the plan stopping one video stops the batch", () => {
    expect(stopsTheBatch(new ApiError(402, "x"))).toBe(true);
    expect(stopsTheBatch(new ApiError(503, "x"))).toBe(false);
  });
});

describe("writeVideoCopy", () => {
  const items = [
    { platform: "instagram" as const, caption: "Golden hour at the pier 🌅", hashtags: "#sunset #pier" },
    { platform: "youtube" as const, title: "Golden hour at the pier", caption: "short", description: "A slow walk down the pier at sunset.", hashtags: "#shorts" },
  ];
  const fake = (o: { story?: (n: number) => unknown; adapt?: (n: number) => unknown; frames?: string[] } = {}) => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    let watch = 0;
    let write = 0;
    const deps: GenDeps = {
      frames: async () => ({ frames: o.frames ?? ["f".repeat(300)], duration: 12 }),
      post: async <T,>(url: string, body: unknown) => {
        calls.push({ url, body: body as Record<string, unknown> });
        if (url === "/api/ai/video-caption") {
          const r = o.story ? o.story(++watch) : { story: "Someone walks down a pier at sunset.", seen: "pier, sunset" };
          if (r instanceof Error) throw r;
          return r as T;
        }
        const r = o.adapt ? o.adapt(++write) : { core: "Golden hour", items, source: "ai" };
        if (r instanceof Error) throw r;
        return r as T;
      },
      wait: noWait,
    };
    return { deps, calls };
  };
  const signal = new AbortController().signal;

  test("watches the video, then writes for each place", async () => {
    const { deps, calls } = fake();
    const r = await writeVideoCopy({ ask: "all", platforms: ["instagram", "youtube"] }, deps, signal);
    expect(calls.map((c) => c.url)).toEqual(["/api/ai/video-caption", "/api/ai/adapt"]);
    expect(calls[1]!.body).toMatchObject({ text: "Someone walks down a pier at sunset.", platforms: ["instagram", "youtube"], seen: "pier, sunset", noClarify: true, duration: 12 });
    expect(calls[1]!.body.fresh).toBeUndefined();
    expect(r.from).toBe("video");
    expect(r.copy.youtube).toEqual({ title: "Golden hour at the pier", caption: "A slow walk down the pier at sunset.", hashtags: "#shorts" });
    expect(r.copy.instagram?.caption).toBe("Golden hour at the pier 🌅");
  });
  test("a busy assistant is asked again on its own", async () => {
    const { deps, calls } = fake({ story: (n) => (n === 1 ? new ApiError(503, "busy", "AI_BUSY") : { story: "A pier." }) });
    await writeVideoCopy({ ask: "all", platforms: ["instagram"] }, deps, signal);
    expect(calls.filter((c) => c.url === "/api/ai/video-caption")).toHaveLength(2);
  });
  test("the offline template is never taken as the captions", async () => {
    const { deps, calls } = fake({ adapt: () => ({ core: "x", items, source: "offline" }) });
    await expect(writeVideoCopy({ ask: "all", platforms: ["instagram"] }, deps, signal)).rejects.toBeInstanceOf(BusyError);
    expect(calls.filter((c) => c.url === "/api/ai/adapt")).toHaveLength(3);
  });
  test("an unreadable video says so, and nothing is charged", async () => {
    const { deps, calls } = fake({ frames: [] });
    await expect(writeVideoCopy({ ask: "all", platforms: ["instagram"] }, deps, signal)).rejects.toBeInstanceOf(NoFramesError);
    expect(calls).toHaveLength(0);
  });
  test("the creator's own words are written from, with no watching", async () => {
    const { deps, calls } = fake();
    const r = await writeVideoCopy({ ask: "all", platforms: ["instagram"], words: "My first marathon, 42 km in the rain." }, deps, signal);
    expect(calls.map((c) => c.url)).toEqual(["/api/ai/adapt"]);
    expect(calls[0]!.body.text).toBe("My first marathon, 42 km in the rain.");
    expect(r.from).toBe("words");
  });
  test("a place switched on later is written from the same understanding", async () => {
    const { deps, calls } = fake();
    await writeVideoCopy({ ask: "missing", platforms: ["youtube"], story: "A pier at sunset.", seen: "pier" }, deps, signal);
    expect(calls.map((c) => c.url)).toEqual(["/api/ai/adapt"]);
    expect(calls[0]!.body).toMatchObject({ text: "A pier at sunset.", platforms: ["youtube"], fresh: true });
  });
  test("Regenerate watches again with the last take passed along, and writes fresh", async () => {
    const { deps, calls } = fake();
    await writeVideoCopy({ ask: "redo", platforms: ["instagram"], story: "The old take." }, deps, signal);
    expect(calls[0]!.body.redo).toEqual({ previous: "The old take." });
    expect(calls[1]!.body.fresh).toBe(true);
  });
  test("stopping a run stops it", async () => {
    const ctrl = new AbortController();
    const { deps } = fake({ story: () => (ctrl.abort(), new ApiError(503, "busy")) });
    await expect(writeVideoCopy({ ask: "all", platforms: ["instagram"] }, deps, ctrl.signal)).rejects.toThrow();
  });
});

describe("the words as reviewed", () => {
  test("only the places asked for, and none without a caption", () => {
    const c = editCopyOf([{ platform: "instagram", caption: "  " }, { platform: "x", caption: "Hi", hashtags: "#a" }], ["instagram", "x"]);
    expect(c).toEqual({ x: { title: "", caption: "Hi", hashtags: "#a" } });
    expect(missingCopy(c, ["instagram", "x"])).toEqual(["instagram"]);
  });
  test("the batch's hashtags are added once each", () => {
    expect(mergeTags("#Sunset #pier", "#sunset travel")).toBe("#Sunset #pier #travel");
    expect(copyPayload({ instagram: { title: "", caption: "Hi", hashtags: "#a" } }, ["instagram", "youtube"], "#b")).toEqual([{ platform: "instagram", title: null, caption: "Hi", hashtags: "#a #b" }]);
    expect(copyPayload(undefined, ["instagram"], "#b")).toBeUndefined();
  });
  test("the title comes from the words, never a file name", () => {
    expect(titleFromCopy({ youtube: { title: "Pier at sunset", caption: "x", hashtags: "" } })).toBe("Pier at sunset");
    expect(titleFromCopy({ instagram: { title: "", caption: "First line\nsecond", hashtags: "" } })).toBe("First line");
    expect(titleFromCopy({}, "Golden hour")).toBe("Golden hour");
  });
  test("progress and what blocks booking", () => {
    const rows = [
      { gen: "ready" as const, copy: { instagram: { title: "", caption: "A", hashtags: "" } }, caption: "" },
      { gen: "working" as const, caption: "" },
      { gen: "failed" as const, caption: "" },
      { gen: "failed" as const, caption: "My own words" },
    ];
    expect(captionProgress(rows, () => ["instagram"])).toEqual({ ready: 2, working: 1, failed: 2, total: 4, pct: 50 });
    expect(hasWords(rows[0]!, ["instagram", "x"])).toBe(false);
    expect(hasWords(rows[3]!, ["instagram", "x"])).toBe(true);
  });
  test("failures are said plainly", () => {
    expect(genErrorText(new ApiError(503, "x"))).toMatch(/busy/);
    expect(genErrorText(new NoFramesError())).toMatch(/couldn't read this video/);
    expect(genErrorText(new TypeError("Failed to fetch"))).toMatch(/connection/);
    expect(genErrorText(new ApiError(402, "You've used all your AI captions this month."))).toBe("You've used all your AI captions this month.");
  });
});

describe("the planner", () => {
  const p = src("components/create/BulkPlanner.tsx");
  test("a new video is never titled or captioned with its file name, and is queued for writing", () => {
    expect(p).not.toContain("title: titleFromFilename(file.name)");
    expect(p).toContain('title: "", caption: "", state: "waiting", progress: 0, at: null, pinned: false, gen: "queued"');
    expect(p).toContain('placeholder={r.gen === "failed" ? "Or write the caption yourself" : "Caption"}');
    expect(p).toContain("&& !sameFile(r.title, r.file);");
  });
  test("writes three at a time, and books only with words for every place", () => {
    expect(GEN_CONCURRENT).toBe(3);
    expect(p).toContain(".slice(0, Math.max(0, GEN_CONCURRENT - running))");
    expect(p).toContain("!writing && wordless < 0");
    expect(p).toContain("has no caption yet. Try again, or write one.");
    // R1589: each group books its own rows, at the times the calendar check settled on (R1601: and each place's own time).
    expect(p).toContain("items: g.indexes.map((i) => bookItem(rows[i]!, g.platforms, atOf(i), placeTimes(i)))");
    expect(p).toMatch(/copyPayload\(x\.copy, places, tags\)/);
  });
  test("each failure has an alert with Try again; the batch has Try again and Regenerate all", () => {
    expect(p).toContain('<div role="alert"');
    expect(p).toContain("Try again: write captions for video");
    expect(p).toContain("Regenerate all");
    expect(p).toContain("Write the missing captions for video");
    expect(p).toContain('if (ask === "missing" && !asked.length) {');
    expect(p).toContain('aria-label="Caption writing progress"');
  });
  test("bookBatch keeps the story on a video post", () => {
    expect(src("lib/posts/bulk-server.ts")).toContain('...(format === "video" && it.story?.trim() ? { story: it.story.trim() } : {})');
  });
  test("no em dashes in the new files", () => {
    for (const f of ["lib/client/bulk-captions.ts", "lib/client/posts-changed.ts", "components/create/BulkPlanner.tsx"]) expect(src(f)).not.toContain("\u2014");
  });
});

describe("the Calendar's order", () => {
  const post = (id: string, at: string | null, createdAt: string, publishedAt: string | null = null, status = "scheduled") => ({ id, scheduledAt: at, publishedAt, createdAt, status });
  test("earliest first by when it goes out, whatever order it was made in", () => {
    const list = [post("c", "2026-12-24T12:30:00Z", "2026-12-01T00:00:00Z"), post("a", "2026-12-24T03:30:00Z", "2026-12-20T00:00:00Z"), post("b", null, "2026-12-02T00:00:00Z", "2026-12-24T08:00:00Z", "published")];
    const day = groupByDay(list, "Asia/Kolkata").get("2026-12-24")!;
    expect(day.map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
  test("a batch at the same minute keeps the order it was made, then the id", () => {
    const at = "2026-12-24T12:30:00Z";
    const list = [post("z", at, "2026-12-20T10:00:02Z"), post("y", at, "2026-12-20T10:00:01Z"), post("x", at, "2026-12-20T10:00:01Z")];
    expect([...list].sort(byPlacedAt).map((p) => p.id)).toEqual(["x", "y", "z"]);
  });
  test("days follow the creator's time zone", () => {
    // 23:45 UTC on the 23rd is 05:15 on the 24th in India.
    const m = groupByDay([post("late", "2026-12-23T23:45:00Z", "2026-12-01T00:00:00Z")], "Asia/Kolkata");
    expect([...m.keys()]).toEqual(["2026-12-24"]);
  });
  test("coming up: soonest first", () => {
    const now = Date.parse("2026-12-21T00:00:00Z");
    const list = [post("b", "2026-12-25T00:00:00Z", "2026-12-01T00:00:00Z"), post("a", "2026-12-22T00:00:00Z", "2026-12-10T00:00:00Z"), post("old", "2026-12-20T00:00:00Z", "2026-12-01T00:00:00Z")];
    expect(upcomingOf(list, now, null).map((p) => p.id)).toEqual(["a", "b"]);
  });
});

describe("the Calendar updates itself", () => {
  test("writes that touch posts are announced; reads and AI writing are not", () => {
    expect(changeOf("/api/posts/bulk", "POST")).toEqual({});
    expect(changeOf("/api/posts/abc/launch", "POST")).toEqual({});
    expect(changeOf("/api/posts/abc", "PATCH")).toEqual({});
    expect(changeOf("/api/posts/abc", "DELETE")).toEqual({ removed: "abc" });
    expect(changeOf("/api/posts", "GET")).toBeNull();
    expect(changeOf("/api/ai/adapt", "POST")).toBeNull();
    expect(changeOf("/api/postsomething", "POST")).toBeNull();
    expect(changeOf("/api/agent/runs/x/advance", "POST")).toBeNull();
  });
  test("api() announces after a write lands, and the Calendar listens, refetches and re-sorts", () => {
    const a = src("lib/client/api.ts");
    expect(a).toContain("const change = writes && (res.ok || res.status >= 500) ? changeOf(url, rest.method ?? \"GET\") : null;");
    expect(a).toContain("announcePostsChanged(res.ok ? change : {});");
    const c = src("components/calendar/CalendarView.tsx");
    expect(c).toContain("onPostsChanged((c) => {");
    expect(c).toContain("if (c.removed) removeLocal(c.removed);");
    expect(c).toContain('document.addEventListener("visibilitychange", back);');
    expect(c).toContain("setPosts((ps) => mergeWindow(ps, r.posts, f, t));");
    expect(c).toContain('forgetCached("/api/calendar");');
  });
});

/* ---------------- against the test database ---------------- */

let db: typeof import("../lib/db").db;
let bulk: typeof import("../lib/posts/bulk-server");
let encrypt: typeof import("../lib/crypto").encrypt;
const g = globalThis as unknown as { __queueBackend?: unknown };
let previousBackend: unknown;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  bulk = await import("../lib/posts/bulk-server");
  ({ encrypt } = await import("../lib/crypto"));
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async () => {} };
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
});

describe("bookBatch with written captions", () => {
  test("each place gets its own reviewed words, and the post keeps the story", async () => {
    const u = await db.user.create({ data: { name: "Batch", email: `r1557-${Date.now()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata" } });
    for (const p of ["instagram", "youtube"])
      await db.socialAccount.create({ data: { userId: u.id, platform: p, platformUserId: `${p}-${u.id}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
    const m = await db.media.create({ data: { userId: u.id, originalFilename: "IMG_2041.mp4", storageKey: `r1557/${u.id}.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, status: "ready" } });
    const r = await bulk.bookBatch(u.id, {
      platforms: ["instagram", "youtube"],
      items: [
        {
          mediaId: m.id,
          title: "Golden hour at the pier",
          caption: "",
          hashtags: "#travel",
          scheduledAt: new Date(Date.now() + 5 * 3600e3).toISOString(),
          story: "Someone walks down a pier at sunset.",
          copy: [
            { platform: "instagram", caption: "Golden hour hits different", hashtags: "#sunset #travel" },
            { platform: "youtube", title: "Pier walk at golden hour", caption: "A slow walk down the pier as the sun goes.", hashtags: "#shorts #travel" },
          ],
        },
      ],
    });
    expect(r.failed).toEqual([]);
    const post = await db.post.findUniqueOrThrow({ where: { id: r.posts[0]!.id }, include: { targets: true } });
    expect(post.status).toBe("scheduled");
    expect(post.story).toBe("Someone walks down a pier at sunset.");
    expect(post.title).toBe("Golden hour at the pier");
    const ig = post.targets.find((t) => t.platform === "instagram")!;
    const yt = post.targets.find((t) => t.platform === "youtube")!;
    expect(ig).toMatchObject({ caption: "Golden hour hits different", hashtags: "#sunset #travel" });
    expect(yt).toMatchObject({ title: "Pier walk at golden hour", description: "A slow walk down the pier as the sun goes.", hashtags: "#shorts #travel" });
    expect(JSON.stringify(post.targets)).not.toContain("IMG_2041");
  });
});
