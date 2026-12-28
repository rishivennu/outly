/**
 * R1558 (lead): batch identity, the 30-video cap, Quick Edit, the wide frame for workspaces, and the 429 wait.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { BATCH_ID_RE, BULK_MAX, BULK_PHOTO_MAX, BULK_POSTS_MAX, newBatchId } from "../lib/posts/bulk";
import { bulkScheduleSchema } from "../lib/validation";
import { quickCount, quickFields, quickIssues, quickPatch, quickRows } from "../lib/posts/quick-edit";
import { ApiError } from "../lib/client/api";
import { RATE_WAIT_MS, withRetries } from "../lib/client/bulk-captions";

const src = (p: string) => readFileSync(p, "utf8");
const soon = (h: number) => new Date(Date.now() + h * 3600e3).toISOString();
const cuid = (n: number) => `c${String(n).padStart(24, "0")}`;

describe("batch caps", () => {
  test("videos go to 30 a batch, photos and text stay at 10", () => {
    expect(BULK_MAX).toBe(30);
    expect(BULK_PHOTO_MAX).toBe(10);
    expect(BULK_POSTS_MAX).toBe(100);
    const vids = (n: number) => Array.from({ length: n }, (_, i) => ({ mediaId: cuid(i + 1), caption: `v${i}`, scheduledAt: soon(i + 1) }));
    expect(bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: vids(30) }).success).toBe(true);
    const over = bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: vids(31) });
    expect(over.success).toBe(false);
    expect(JSON.stringify(over.error?.issues)).toContain("Thirty videos at a time, please.");
    const photos = bulkScheduleSchema.safeParse({ format: "photo", platforms: ["instagram"], items: vids(11) });
    expect(photos.success).toBe(false);
    expect(JSON.stringify(photos.error?.issues)).toContain("Ten posts at a time, please.");
  });
  test("the planners say the right limit", () => {
    expect(src("components/create/BulkPostsPlanner.tsx")).toContain("BULK_PHOTO_MAX as BULK_MAX");
    expect(src("components/create/BulkPlanner.tsx")).toContain("Drop up to {BULK_MAX} videos.");
  });
});

describe("batch identity", () => {
  test("ids are url-safe and match the server's pattern", () => {
    const ids = new Set(Array.from({ length: 200 }, newBatchId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(BATCH_ID_RE.test(id)).toBe(true);
  });
  test("the schema takes a batch id and name, and refuses a bad id or an empty name", () => {
    const base = { platforms: ["instagram"], items: [{ mediaId: cuid(1), caption: "a", scheduledAt: soon(2) }] };
    expect(bulkScheduleSchema.safeParse({ ...base, batch: { id: newBatchId(), name: "December reels" } }).success).toBe(true);
    expect(bulkScheduleSchema.safeParse({ ...base, batch: { id: "../../x", name: "December reels" } }).success).toBe(false);
    expect(bulkScheduleSchema.safeParse({ ...base, batch: { id: newBatchId(), name: "" } }).success).toBe(false);
    expect(bulkScheduleSchema.safeParse({ ...base, batch: { id: newBatchId(), name: "x".repeat(81) } }).success).toBe(false);
  });
  test("both planners send one batch id per session; the video planner lets the creator name it", () => {
    const v = src("components/create/BulkPlanner.tsx");
    expect(v).toContain("const [batchId] = useState(newBatchId);");
    expect(v).toContain("batch: { id: batchId, name: batchName.trim().slice(0, 80) || defaultBatchName(rows.length) }");
    expect(v).toContain('<Label htmlFor="bulk-name">Batch name</Label>');
    const p = src("components/create/BulkPostsPlanner.tsx");
    expect(p).toContain("const [batchId] = useState(newBatchId);");
    // R1589: how the batch was placed goes with it, for the server's calendar check.
    expect(p).toContain("const payload = { format: kind, platforms, accountIds: sendIds, items, batch, schedule: cal.placement(placed) };");
  });
  test("schema files carry the columns and the index", () => {
    for (const f of ["prisma/schema.prisma", "prisma/schema.template.prisma"]) {
      const s = src(f);
      expect(s).toMatch(/batchId\s+String\?/);
      expect(s).toMatch(/batchName\s+String\?/);
      expect(s).toContain("@@index([userId, batchId])");
    }
    expect(src("lib/services.ts")).toContain("batchId: p.batchId ?? null,");
  });
});

describe("Quick Edit helpers", () => {
  const targets = [
    { platform: "instagram" as const, caption: "Hi there", hashtags: "#a" },
    { platform: "instagram" as const, caption: "second account, same words", hashtags: "#b" },
    { platform: "youtube" as const, title: "My video", caption: null, description: "Long words", hashtags: "#yt" },
    { platform: "x" as const, caption: "Short #x", hashtags: null },
  ];
  test("one row per platform; YouTube edits its description; X has no hashtag box", () => {
    const rows = quickRows(targets);
    expect(rows.map((r) => r.platform)).toEqual(["instagram", "youtube", "x"]);
    expect(rows[0]).toEqual({ platform: "instagram", title: "", body: "Hi there", hashtags: "#a" });
    expect(rows[1]).toEqual({ platform: "youtube", title: "My video", body: "Long words", hashtags: "#yt" });
    expect(quickFields("x")).toEqual({ title: false, body: "caption", hashtags: false });
    expect(quickFields("youtube").body).toBe("description");
  });
  test("the patch has only changed places, with the fields each place takes", () => {
    const before = quickRows(targets);
    const after = before.map((r) => (r.platform === "youtube" ? { ...r, body: " New words " } : r));
    expect(quickPatch(after, before)).toEqual([{ platform: "youtube", title: "My video", description: "New words", hashtags: "#yt" }]);
    const x = before.map((r) => (r.platform === "x" ? { ...r, body: "Changed" } : r));
    expect(quickPatch(x, before)).toEqual([{ platform: "x", caption: "Changed" }]);
    expect(quickPatch(before, before)).toEqual([]);
  });
  test("counts the way the platform does, and says what's over", () => {
    const r = { platform: "x" as const, title: "", body: "a".repeat(290), hashtags: "" };
    expect(quickCount(r)).toEqual({ n: 290, max: 280, over: 10 });
    expect(quickIssues([r], { text: false })[0]!.message).toBe("X is 10 characters over.");
    const ig = { platform: "instagram" as const, title: "", body: "", hashtags: "" };
    expect(quickIssues([ig], { text: false })).toEqual([]);
    expect(quickIssues([ig], { text: true })[0]!.message).toBe("Write something for Instagram.");
  });
});

describe("Quick Edit in Post Details", () => {
  const s = src("components/posts/PostSheet.tsx");
  const q = src("components/posts/QuickEdit.tsx");
  test("Edit post opens it in place; a card can open straight on it", () => {
    expect(s).toContain('acts.push({ key: "edit", label: "Edit post", icon: PenLine, onClick: () => { setError(null); setView("edit"); } });');
    // R1603: the Calendar card menu's Delete opens straight on the remove step too.
    expect(s).toContain('setView(initialView === "edit" && canEdit ? "edit" : initialView === "remove" ? "remove" : "detail");');
    expect(s).toContain('window.confirm("Discard the changes you haven\'t saved?")');
  });
  test("saves on its base copy, reloads on a conflict, keeps the full editor a link away", () => {
    expect(q).toContain("baseUpdatedAt: base.stamp");
    expect(q).toContain('if (e instanceof ApiError && e.code === "draft_conflict") setStale(true);');
    expect(q).toContain("Load the latest copy");
    expect(q).toContain("href={`/create?post=${post.id}`}");
    expect(q).toContain('"/api/ai/adapt"');
    expect(q).toContain("fresh: true, noClarify: true");
    // An effect that returned onDirty's value crashed the panel on the first key (React ran `true` as a cleanup).
    expect(q).not.toContain("useEffect(() => onDirty?.(dirty)");
    expect(s).not.toContain("onDirty={(d) => (editDirty.current = d)}");
  });
});

describe("workspace width", () => {
  test("Calendar and Content may use the whole width; other pages keep the 1680px frame", () => {
    const css = src("app/globals.css");
    expect(css).toContain(":root { --frame-max: 1680px;");
    expect(css).toContain(".page-frame.frame-wide { --frame-max: none; }");
  });
});

describe("AI retries in a big batch", () => {
  test("a 429 waits for most of a minute, other passing problems keep the short backoff", async () => {
    const waits: number[] = [];
    let n = 0;
    await withRetries(async () => {
      n++;
      if (n === 1) throw new ApiError(429, "slow down");
      if (n === 2) throw new ApiError(503, "busy");
      return "ok";
    }, { wait: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([RATE_WAIT_MS, 8_000]);
    expect(RATE_WAIT_MS).toBeGreaterThanOrEqual(20_000);
  });
});

/* ---------------- against the test database ---------------- */

let db: typeof import("../lib/db").db;
let bulk: typeof import("../lib/posts/bulk-server");
let encrypt: typeof import("../lib/crypto").encrypt;
let searchWhere: typeof import("../lib/posts/library").searchWhere;
const g = globalThis as unknown as { __queueBackend?: unknown };
let previousBackend: unknown;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  bulk = await import("../lib/posts/bulk-server");
  ({ encrypt } = await import("../lib/crypto"));
  ({ searchWhere } = await import("../lib/posts/library"));
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async () => {} };
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
});

describe("bookBatch keeps the batch", () => {
  test("every post of one booking gets the batch id and name; a booking without one still gets an id", async () => {
    const u = await db.user.create({ data: { name: "Batch", email: `r1558-${Date.now()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata" } });
    await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `ig-${u.id}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
    const media = await Promise.all([1, 2, 3].map((i) => db.media.create({ data: { userId: u.id, originalFilename: `clip${i}.mp4`, storageKey: `r1558/${u.id}-${i}.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, status: "ready" } })));
    const id = newBatchId();
    const r = await bulk.bookBatch(u.id, {
      platforms: ["instagram"],
      items: media.slice(0, 2).map((m, i) => ({ mediaId: m.id, title: `Clip ${i + 1}`, caption: `Words ${i + 1}`, scheduledAt: soon(5 + i) })),
      batch: { id, name: "December reels" },
    });
    expect(r.failed).toEqual([]);
    expect(r.batchId).toBe(id);
    const rows = await db.post.findMany({ where: { userId: u.id, batchId: id } });
    expect(rows.length).toBe(2);
    expect(new Set(rows.map((p) => p.batchName))).toEqual(new Set(["December reels"]));
    const found = await db.post.findMany({ where: { userId: u.id, AND: searchWhere("december") } });
    expect(found.length).toBe(2);
    const r2 = await bulk.bookBatch(u.id, { platforms: ["instagram"], items: [{ mediaId: media[2]!.id, title: "Clip 3", caption: "Words 3", scheduledAt: soon(9) }] });
    expect(BATCH_ID_RE.test(r2.batchId)).toBe(true);
    expect(r2.batchId).not.toBe(id);
  });
});
