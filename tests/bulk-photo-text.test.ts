/**
 * Bulk photo and text batches: the same /api/posts/bulk booking as videos, with a format. Pure copy and schema
 * rules first, then bookBatch against the throwaway test database, then the page wiring.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bulkCopyIssues, bulkKindOf, bulkTargets, splitTextPosts, titleFromText } from "../lib/posts/bulk";
import { bulkScheduleSchema } from "../lib/validation";
import { BULK_UNCERTAIN, bookingFailure, isBookingAnswer, keyForPayload, newIdempotencyKey } from "../lib/posts/bulk-submit";

const at = () => new Date(Date.now() + 3600e3).toISOString();
const cuid = (i: number) => `c${String(i).padStart(24, "0")}`;

describe("bulkScheduleSchema with a format", () => {
  test("no format is a video batch and still needs a file per item", () => {
    expect(bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: [{ mediaId: cuid(1), scheduledAt: at() }] }).success).toBe(true);
    expect(bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: [{ scheduledAt: at() }] }).success).toBe(false);
  });
  test("a text batch has words and no files", () => {
    const ok = bulkScheduleSchema.safeParse({ format: "text", platforms: ["threads"], items: [{ caption: "Hello", scheduledAt: at() }] });
    expect(ok.success).toBe(true);
    const empty = bulkScheduleSchema.safeParse({ format: "text", platforms: ["threads"], items: [{ caption: "  ", scheduledAt: at() }] });
    expect(empty.success).toBe(false);
    expect(empty.error!.issues[0].message).toBe("Post 1: write something for it.");
    expect(bulkScheduleSchema.safeParse({ format: "text", platforms: ["threads"], items: [{ mediaId: cuid(1), caption: "Hi", scheduledAt: at() }] }).success).toBe(false);
  });
  test("a text batch refuses the same words twice; a photo batch the same photo twice", () => {
    const twice = bulkScheduleSchema.safeParse({ format: "text", platforms: ["threads"], items: [{ caption: "Same", scheduledAt: at() }, { caption: " Same ", scheduledAt: at() }] });
    expect(twice.error?.issues.map((i) => i.message)).toContain("Two posts in the batch have the same words.");
    const photo = bulkScheduleSchema.safeParse({ format: "photo", platforms: ["instagram"], items: [{ mediaId: cuid(1), scheduledAt: at() }, { mediaId: cuid(1), scheduledAt: at() }] });
    expect(photo.error?.issues.map((i) => i.message)).toContain("The same photo is in the batch twice.");
    expect(bulkScheduleSchema.safeParse({ format: "photo", platforms: ["instagram"], items: [{ scheduledAt: at() }] }).error?.issues[0].message).toBe("Photo 1: add the photo first.");
  });
  test("still ten at a time and an unknown format is refused", () => {
    const items = Array.from({ length: 11 }, (_, i) => ({ caption: `Post ${i}`, scheduledAt: at() }));
    expect(bulkScheduleSchema.safeParse({ format: "text", platforms: ["threads"], items }).success).toBe(false);
    expect(bulkScheduleSchema.safeParse({ format: "carousel", platforms: ["instagram"], items: [{ mediaId: cuid(1), scheduledAt: at() }] }).success).toBe(false);
  });
});

describe("photo and text copy", () => {
  test("exact keeps the words whole and never puts the title in their place", () => {
    const [x] = bulkTargets({ title: "IMG 2041", caption: "a".repeat(400) }, ["x"], { exact: true });
    expect(x.caption).toBe("a".repeat(400));
    const [bare] = bulkTargets({ title: "IMG 2041" }, ["x"], { exact: true });
    expect(bare.caption).toBeNull();
    // Video batches keep their old shaping.
    expect(bulkTargets({ caption: "a".repeat(400) }, ["x"])[0].caption!.endsWith("…")).toBe(true);
  });
  test("bulkCopyIssues uses the platform's own text rules", () => {
    expect(bulkCopyIssues({ caption: "" }, ["threads"], "text")).toEqual(["Write something for this post."]);
    expect(bulkCopyIssues({ caption: "Short and fine" }, ["threads", "linkedin"], "text")).toEqual([]);
    const long = bulkCopyIssues({ caption: "a".repeat(600) }, ["threads", "linkedin"], "text");
    expect(long).toHaveLength(1);
    expect(long[0]).toMatch(/Threads post is .* its 500 character limit/);
    expect(bulkCopyIssues({ caption: "" }, ["instagram"], "photo")).toEqual([]);
  });
  test("pasted posts split on blank lines; a title comes from the first line", () => {
    expect(splitTextPosts("One\nstill one\n\n\nTwo\r\n \r\nThree\n\n")).toEqual(["One\nstill one", "Two", "Three"]);
    expect(splitTextPosts("  \n\n ")).toEqual([]);
    expect(titleFromText("Launch day!\nMore below")).toBe("Launch day!");
    expect(titleFromText("x".repeat(120)).length).toBe(80);
  });
});

describe("what a booking answer proves", () => {
  test("only the server's own 4xx refusals mean nothing was booked", () => {
    for (const [status, code] of [[400, undefined], [400, "VALIDATION"], [402, "PLAN_LIMIT"], [403, "ROLE"], [409, "schedule_conflict"], [409, "NOT_CONNECTED"], [422, "platform_limit"], [429, undefined]] as const)
      expect(bookingFailure({ status, code, data: { error: "No." } })).toBe("refused");
    // A 4xx page from a proxy or the edge has no Outlly body: it proves nothing.
    expect(bookingFailure({ status: 403, data: {} })).toBe("unknown");
    expect(bookingFailure({ status: 413 })).toBe("unknown");
  });
  test("no answer, a 5xx, a timeout, a request still running or a failure after writing are unknown", () => {
    expect(bookingFailure(new TypeError("Failed to fetch"))).toBe("unknown");
    expect(bookingFailure({ status: 0 })).toBe("unknown");
    expect(bookingFailure({ status: 500, code: "INTERNAL" })).toBe("unknown");
    expect(bookingFailure({ status: 502 })).toBe("unknown");
    expect(bookingFailure({ status: 408 })).toBe("unknown");
    expect(bookingFailure({ status: 409, code: "IDEMPOTENCY_IN_PROGRESS" })).toBe("unknown");
    expect(bookingFailure({ status: 400, code: BULK_UNCERTAIN })).toBe("unknown");
    expect(bookingFailure(null)).toBe("unknown");
  });
  test("a 2xx body has to look like a booking to count as one", () => {
    expect(isBookingAnswer({ posts: [{ id: "p1", status: "scheduled" }], failed: [] })).toBe(true);
    expect(isBookingAnswer({})).toBe(false);
    expect(isBookingAnswer({ posts: [{}], failed: [] })).toBe(false);
    expect(isBookingAnswer(null)).toBe(false);
  });
  test("one key per frozen payload: unchanged keeps it, changed gets a new one", () => {
    let n = 0;
    const fresh = () => `k${++n}`;
    const a = keyForPayload(null, "A", fresh);
    expect(a).toEqual({ fingerprint: "A", key: "k1" });
    expect(keyForPayload(a, "A", fresh)).toBe(a);
    expect(keyForPayload(a, "B", fresh)).toEqual({ fingerprint: "B", key: "k2" });
    expect(newIdempotencyKey()).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });
});

/* ---------------- against the test database ---------------- */

let db: typeof import("../lib/db").db;
let bulk: typeof import("../lib/posts/bulk-server");
let encrypt: typeof import("../lib/crypto").encrypt;
const g = globalThis as unknown as { __queueBackend?: unknown };
let jobs: { name: string }[] = [];
let previousBackend: unknown;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  bulk = await import("../lib/posts/bulk-server");
  ({ encrypt } = await import("../lib/crypto"));
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string) => void jobs.push({ name }) };
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
});

let n = 0;
async function creator(platforms: string[]) {
  const u = await db.user.create({ data: { name: "Bulk", email: `bulk-pt-${++n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata" } });
  for (const p of platforms) await db.socialAccount.create({ data: { userId: u.id, platform: p, platformUserId: `${p}-${u.id}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  const file = (i: number, mimeType: string) => db.media.create({ data: { userId: u.id, originalFilename: `f${i}`, storageKey: `bulk-pt/${u.id}-${i}`, mimeType, size: 1000, width: 1080, height: 1080, duration: mimeType.startsWith("video/") ? 20 : null, status: "ready" } });
  const photos = await Promise.all([1, 2].map((i) => file(i, "image/jpeg")));
  const video = await file(3, "video/mp4");
  return { u, photos, video };
}
const inHours = (h: number) => new Date(Date.now() + h * 3600e3).toISOString();

describe("bookBatch photo", () => {
  test("books one photo post per photo, saved like Create's photo post", async () => {
    jobs = [];
    const { u, photos } = await creator(["instagram", "facebook"]);
    const r = await bulk.bookBatch(u.id, { format: "photo", platforms: ["instagram", "facebook"], items: photos.map((m, i) => ({ mediaId: m.id, title: `Pic ${i + 1}`, caption: "Hi", hashtags: "#a", scheduledAt: inHours(2 + i * 24) })) });
    expect(r.failed).toEqual([]);
    expect(r.posts).toHaveLength(2);
    expect(r.posts.every((p) => p.status === "scheduled" && p.targets.length === 2)).toBe(true);
    const stored = await db.post.findMany({ where: { userId: u.id }, include: { items: true, targets: true }, orderBy: { createdAt: "asc" } });
    expect(stored.map((p) => p.format)).toEqual(["photo", "photo"]);
    expect(stored.map((p) => p.items.map((i) => [i.mediaId, i.position]))).toEqual(photos.map((m) => [[m.id, 0]]));
    expect(stored[0].targets.find((t) => t.platform === "instagram")).toMatchObject({ caption: "Hi", hashtags: "#a" });
    expect(jobs.filter((j) => j.name === "SCHEDULED_POST")).toHaveLength(2);
  });

  test("refuses a video in a photo batch, and a place that takes no photos, before creating anything", async () => {
    const { u, photos, video } = await creator(["instagram", "youtube"]);
    await expect(bulk.bookBatch(u.id, { format: "photo", platforms: ["instagram"], items: [{ mediaId: video.id, scheduledAt: inHours(3) }] })).rejects.toThrow("Photo 1 is a video. Videos go in a video batch.");
    await expect(bulk.bookBatch(u.id, { format: "photo", platforms: ["instagram", "youtube"], items: [{ mediaId: photos[0].id, scheduledAt: inHours(3) }] })).rejects.toThrow(/YouTube can't take a photo from Outlly yet/);
    expect(await db.post.count({ where: { userId: u.id } })).toBe(0);
  });

  test("someone else's photo is not found; a video batch still refuses a photo", async () => {
    const { u, photos } = await creator(["instagram"]);
    const other = await creator(["instagram"]);
    await expect(bulk.bookBatch(u.id, { format: "photo", platforms: ["instagram"], items: [{ mediaId: other.photos[0].id, scheduledAt: inHours(3) }] })).rejects.toThrow("We couldn't find photo 1.");
    await expect(bulk.bookBatch(u.id, { platforms: ["instagram"], items: [{ mediaId: photos[0].id, scheduledAt: inHours(3) }] })).rejects.toThrow(/Video 1 is a photo/);
    expect(await db.post.count({ where: { userId: u.id } })).toBe(0);
  });
});

describe("bookBatch text", () => {
  test("books words-only posts with no file", async () => {
    jobs = [];
    const { u } = await creator(["threads", "linkedin"]);
    const r = await bulk.bookBatch(u.id, { format: "text", platforms: ["threads", "linkedin"], items: [{ title: "First", caption: "First post", scheduledAt: inHours(2) }, { title: "Second", caption: "Second post", scheduledAt: inHours(26) }] });
    expect(r.failed).toEqual([]);
    expect(r.posts.map((p) => p.status)).toEqual(["scheduled", "scheduled"]);
    const stored = await db.post.findMany({ where: { userId: u.id }, include: { items: true, targets: true }, orderBy: { createdAt: "asc" } });
    expect(stored.map((p) => [p.format, p.mediaId, p.items.length])).toEqual([["text", null, 0], ["text", null, 0]]);
    expect(stored[1].targets.map((t) => t.caption)).toEqual(["Second post", "Second post"]);
    expect(jobs.filter((j) => j.name === "SCHEDULED_POST")).toHaveLength(2);
  });

  test("refuses Instagram, and words over a platform's limit, instead of cutting them", async () => {
    const { u } = await creator(["instagram", "threads"]);
    await expect(bulk.bookBatch(u.id, { format: "text", platforms: ["instagram"], items: [{ caption: "Hi", scheduledAt: inHours(3) }] })).rejects.toThrow(/Instagram needs a photo or a video/);
    await expect(bulk.bookBatch(u.id, { format: "text", platforms: ["threads"], items: [{ caption: "ok", scheduledAt: inHours(3) }, { caption: "a".repeat(600), scheduledAt: inHours(30) }] })).rejects.toThrow(/^Post 2: The Threads post is/);
    await expect(bulk.bookBatch(u.id, { format: "text", platforms: ["threads"], items: [{ caption: "Hi", scheduledAt: new Date(Date.now() - 1000).toISOString() }] })).rejects.toThrow("Post 1: pick a time at least a minute from now.");
    expect(await db.post.count({ where: { userId: u.id } })).toBe(0);
  });

  test("editors can't book a batch of any kind", async () => {
    const { u } = await creator(["threads"]);
    await expect(bulk.bookBatch(u.id, { format: "text", platforms: ["threads"], items: [{ caption: "Hi", scheduledAt: inHours(3) }] }, { role: "editor" })).rejects.toThrow(/Editors can't publish/);
    expect(await db.post.count({ where: { userId: u.id } })).toBe(0);
  });

  test("the plan's post limit counts a text batch whole", async () => {
    const { u } = await creator(["threads"]);
    await bulk.planBatch(u.id, ["threads"], 1, "Asia/Kolkata");
    const free = await db.plan.findUniqueOrThrow({ where: { slug: "free" } });
    await db.plan.update({ where: { slug: "free" }, data: { postLimit: 1, postPeriod: "month" } });
    try {
      await expect(bulk.bookBatch(u.id, { format: "text", platforms: ["threads"], items: [{ caption: "A", scheduledAt: inHours(3) }, { caption: "B", scheduledAt: inHours(30) }] })).rejects.toThrow(/1 post left this month and this batch is 2/);
      expect(await db.post.count({ where: { userId: u.id } })).toBe(0);
    } finally {
      await db.plan.update({ where: { slug: "free" }, data: { postLimit: free.postLimit, postPeriod: free.postPeriod } });
    }
  });
});

describe("bookBatch after the first write", () => {
  test("a failure once posts exist is answered as uncertain, never as a refusal", async () => {
    const { u } = await creator(["threads"]);
    const post = db.post as unknown as { create: (...a: unknown[]) => Promise<unknown> };
    const real = post.create;
    let calls = 0;
    post.create = async (...a: unknown[]) => {
      if (++calls === 2) throw new Error("connection reset");
      return real.apply(db.post, a);
    };
    try {
      const err = await bulk.bookBatch(u.id, { format: "text", platforms: ["threads"], items: [{ caption: "One", scheduledAt: inHours(3) }, { caption: "Two", scheduledAt: inHours(30) }] }).then(() => null, (e) => e);
      expect(err).toMatchObject({ status: 500, code: BULK_UNCERTAIN });
      expect(bookingFailure(err)).toBe("unknown");
    } finally {
      post.create = real;
    }
    // The first post was really booked: exactly why the planner can't say "nothing was booked".
    expect(await db.post.count({ where: { userId: u.id, status: "scheduled" } })).toBe(1);
  });
});

describe("the bulk page", () => {
  const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
  test("the server page parses the kind with a shared helper, not a client export", () => {
    const page = read("app/(studio)/create/bulk/page.tsx");
    expect(page).toContain('import { bulkKindOf } from "@/lib/posts/bulk";');
    expect(read("lib/posts/bulk.ts")).not.toMatch(/^["']use client["'];/m);
    expect(read("components/create/BulkKindTabs.tsx")).not.toContain("bulkKindOf");
    expect([undefined, "bad", "video", "photo", "text"].map(bulkKindOf)).toEqual(["video", "video", "video", "photo", "text"]);
  });
  test("?kind=photo and ?kind=text open their own planner; videos keep theirs and the CSV import", () => {
    const page = read("app/(studio)/create/bulk/page.tsx");
    expect(page).toContain('if (kind !== "video") return <BulkPostsPlanner key={kind} kind={kind}');
    expect(page).toContain("return <BulkPlanner accounts=");
    expect(read("components/create/BulkPlanner.tsx")).toContain("Import CSV");
    expect(read("components/create/BulkPostsPlanner.tsx")).not.toContain("Import CSV");
  });
  test("both planners guard the tabs: a filled batch asks first, a batch being booked can't switch", () => {
    expect(read("components/create/BulkPlanner.tsx")).toContain('<BulkKindTabs current="video" count={rows.length + missing.length} locked={busy} />');
    expect(read("components/create/BulkPostsPlanner.tsx")).toContain("<BulkKindTabs current={kind} count={rows.length} locked={busy} />");
    const tabs = read("components/create/BulkKindTabs.tsx");
    expect(tabs).toContain("if (locked || (count > 0 && !window.confirm(switchQuestion(count, k.kind)))) e.preventDefault();");
  });
  test("the planner books once, with a key, pinned accounts, and only says nothing was booked on a refusal", () => {
    const src = read("components/create/BulkPostsPlanner.tsx");
    expect(src).toContain("if (inFlight.current) return;");
    expect(src).toContain("const payload = { format: kind, platforms, accountIds: sendIds, items, batch, schedule: cal.placement(placed) };");
    expect(src).toContain('headers: { "idempotency-key": idem.key }');
    expect(src).toContain('if (bookingFailure(e) === "refused") setBookError((e as ApiError).message);');
    expect(src).toContain("else setUnsure(");
    expect(src).toContain("Nothing was booked. {bookError}");
    expect(src).toContain("<div inert={busy || undefined}>");
    expect(src).toContain('window.addEventListener("beforeunload", warn);');
    // The not-confirmed screen sends people to the Calendar and offers no way to send the batch again.
    const unsure = src.slice(src.indexOf("function NotConfirmed"), src.indexOf("function Booked"));
    expect(unsure).toContain('href="/calendar"');
    expect(unsure).not.toMatch(/onClick|book\(|Try again|Plan another/);
  });
});
