/**
 * R1485: stored metric rows are increases, never decreases. On 12-14 Instagram answered four old Reels with about
 * 0 views and the signed delta stored -554, -621, -109 and -36, so Home showed -748 views, -4255.6%, -0.5%
 * engagement, top posts with negative views and a chart that dropped under its zero line.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

let db: typeof import("../lib/db").db;
let ins: typeof import("../lib/insights/post");
let core: typeof import("../lib/dashboard/pulse-core");
let n = 0;
const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ins = await import("../lib/insights/post");
  core = await import("../lib/dashboard/pulse-core");
});

async function target() {
  n++;
  const user = await db.user.create({ data: { name: "Ig", email: `r1485-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1485/${n}-${Date.now()}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "published", title: "Logo" } });
  return db.postTarget.create({ data: { postId: post.id, platform: "instagram", platformStatus: "published", platformPostId: `ig-${n}`, publishedAt: new Date() } });
}
const live = (targetId: string, metrics: Record<string, number>) =>
  ({ targetId, platform: "instagram", status: "live", metrics, notes: [], unavailable: [], supported: [] }) as unknown as Parameters<typeof ins.snapshotTarget>[0];
const rows = (targetId: string) => db.targetMetric.findMany({ where: { targetId }, orderBy: { capturedAt: "asc" } });
const old = (ms: number) => new Date(Date.now() - ms);

describe("writing", () => {
  test("a platform answering about 0 views stores nothing negative and keeps the total", async () => {
    const t = await target();
    await db.targetMetric.create({ data: { targetId: t.id, views: 453, likes: 9, capturedAt: old(3 * 864e5) } });
    await db.targetMetric.create({ data: { targetId: t.id, views: 101, likes: 1, capturedAt: old(2 * 864e5) } });
    await ins.snapshotTarget(live(t.id, { views: 0, likes: 12 }));
    const rs = await rows(t.id);
    expect(rs.every((r) => r.views >= 0 && r.likes >= 0 && r.comments >= 0 && r.shares >= 0 && r.saves >= 0)).toBe(true);
    expect(rs.reduce((a, r) => a + r.views, 0)).toBe(554);
    expect(rs.at(-1)).toMatchObject({ views: 0, likes: 2 });
  });
  test("an old negative row counts as 0, so the next good answer is not counted twice", async () => {
    const t = await target();
    await db.targetMetric.create({ data: { targetId: t.id, views: 554, capturedAt: old(3 * 864e5) } });
    await db.targetMetric.create({ data: { targetId: t.id, views: -554, capturedAt: old(864e5) } }); // written before R1485
    await ins.snapshotTarget(live(t.id, { views: 560 }));
    const rs = await rows(t.id);
    expect(rs.map((r) => r.views)).toEqual([554, -554, 6]);
  });
  test("a lower count on every platform keeps the highest one until it is passed", () => {
    const s = src("lib/insights/post.ts");
    expect(s).toContain("for (const k of keys) delta[k] = Math.max(0, delta[k]);");
    expect(s).not.toContain('if (r.platform === "x") for (const k of keys) delta[k] = Math.max(0, delta[k]);');
  });
  test("snapshotTarget and the X sheet share one stored-total rule", () => {
    expect(src("lib/insights/post.ts")).toContain("const sum = { _sum: await storedTotals(r.targetId) };");
    expect(src("lib/insights/x-numbers.ts")).toContain("const st = await storedTotals(t.id);");
    expect(src("lib/insights/stored.ts")).toContain("out[k] += Math.max(0, r[k]);");
  });
});

describe("reading", () => {
  const now = Date.UTC(2026, 11, 14, 12);
  const m = (dayAgo: number, postId: string, views: number, likes = 0) => ({ at: now - dayAgo * 864e5, platform: "instagram", postId, views, likes, comments: 0, shares: 0 });
  test("Home: a negative stored row counts as 0 in views, interactions and top posts", () => {
    const b = core.bucket(now, 7, ["instagram"], [m(3, "a", 10, 1), m(0, "a", -554), m(0, "b", 5, -2), m(2, "c", -609)], []);
    expect(Math.min(...b.cur.all.views, ...b.cur.all.interactions)).toBeGreaterThanOrEqual(0);
    expect(core.total(b.cur.all.views)).toBe(15);
    expect(b.ranked.every((r) => r.views >= 0)).toBe(true);
    expect(b.ranked.map((r) => r.postId)).toEqual(["a", "b", "c"]);
  });
  test("positive() keeps saves only when the row has them", () => {
    expect(core.positive({ views: -3, likes: 2, comments: -1, shares: 0 })).toEqual({ views: 0, likes: 2, comments: 0, shares: 0 });
    expect(core.positive({ views: 1, likes: 0, comments: 0, shares: 0, saves: -4 }).saves).toBe(0);
  });
  test("Analytics, the library's views and the retention alert read increases only", () => {
    expect(src("lib/analytics.ts")).toContain(".map(positive); // R1485");
    expect(src("lib/posts/library.ts")).toContain("views: { gt: 0 } }, _sum: { views: true } });");
    expect(src("lib/retention/alerts.ts").match(/views: \{ gt: 0 \}, target: inPage/g)).toHaveLength(2);
  });
  test("the chart never fills under its zero line", () => {
    const s = src("components/dashboard/ViewsChart.tsx");
    expect(s).toContain("resample(cur.map((v) => Math.max(0, v)), N)");
    expect(s).toContain("resample(prev.map((v) => Math.max(0, v)), N)");
  });
});
