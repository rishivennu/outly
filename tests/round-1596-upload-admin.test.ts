/**
 * R1596: Admin > Uploads. The aggregation math (speed, buckets, success, failures, retries per GB), the loader on a
 * real database, and the guard: super and support only, never cached.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { can } from "../lib/admin/perms";
import { mbps, parseUploadWindow, quantile, sizeBucket, summarizeUploads, uploadDiagnostics, type UploadRow } from "../lib/admin/upload-diagnostics";

const MB = 1_000_000;
const GiB = 1024 ** 3;
let n = 0;
const row = (p: Partial<UploadRow>): UploadRow => ({
  correlationId: `c${++n}`, mediaId: null, status: "ok", failureCode: null, mode: "multipart", source: null, platform: "web", browser: "chrome",
  effectiveType: "4g", bytes: BigInt(50 * MB), retries: 0, stalls: 0, uploadMs: 10_000, readyMs: 5_000, serverCompleteMs: 300, createdAt: new Date(), ...p,
});

describe("math", () => {
  test("quantile interpolates and is null when empty", () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([5], 0.9)).toBe(5);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([10, 1, 9, 2, 8, 3, 7, 4, 6, 5], 0.9)).toBeCloseTo(9.1);
  });
  test("speed is bits over the upload phase", () => {
    expect(mbps({ bytes: BigInt(50 * MB), uploadMs: 10_000 })).toBe(40);
    expect(mbps({ bytes: null, uploadMs: 10_000 })).toBeNull();
    expect(mbps({ bytes: BigInt(1), uploadMs: 0 })).toBeNull();
  });
  test("size buckets, with 2 GB and up on its own", () => {
    expect(sizeBucket(99 * MB)).toBe("<100 MB");
    expect(sizeBucket(100 * MB)).toBe("<500 MB");
    expect(sizeBucket(999 * MB)).toBe("<1 GB");
    expect(sizeBucket(1500 * MB)).toBe("<2 GB");
    expect(sizeBucket(2 * GiB)).toBe(">=2 GB");
    expect(sizeBucket(5 * GiB)).toBe(">=2 GB");
  });
  test("unknown windows fall back to 7 days", () => {
    expect(parseUploadWindow("24h")).toBe("24h");
    expect(parseUploadWindow("1y")).toBe("7d");
    expect(parseUploadWindow(undefined)).toBe("7d");
    for (const v of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf"]) expect(parseUploadWindow(v)).toBe("7d");
  });
});

describe("summarizeUploads", () => {
  const rows = [
    row({ bytes: BigInt(50 * MB), uploadMs: 10_000 }), // 40 Mbps
    row({ bytes: BigInt(50 * MB), uploadMs: 20_000, platform: "android", browser: "webview", effectiveType: "3g", retries: 2 }), // 20 Mbps
    row({ bytes: BigInt(3 * GiB), uploadMs: 600_000, retries: 3, readyMs: 60_000, serverCompleteMs: 900 }),
    row({ status: "failed", failureCode: "SIZE_MISMATCH", bytes: BigInt(200 * MB), retries: 1 }),
    row({ status: "aborted", failureCode: null, bytes: BigInt(200 * MB), platform: null, retries: 0 }),
    row({ status: "started", bytes: BigInt(20 * MB), retries: null }),
  ];
  const s = summarizeUploads(rows);
  test("success counts finished uploads, cancels apart; open ones are counted apart", () => {
    expect(s.total.n).toBe(6);
    expect(s.total.finished).toBe(5);
    expect(s.total.ok).toBe(3);
    expect(s.total.successRate).toBeCloseTo(0.75); // 3 ok of 4: the user's own cancel is left out
    expect(s.total.aborted).toBe(1);
    expect(s.open).toBe(1);
  });
  test("speed percentiles come from successful uploads", () => {
    const big = (3 * GiB * 8) / MB / 600;
    expect(s.total.p50Mbps).toBe(40);
    expect(s.total.p90Mbps).toBeCloseTo(40 + (big - 40) * 0.8); // sorted 20, 40, big: rank 1.8
    expect(s.bySize.map((b) => b.key)).toEqual(["<100 MB", "<500 MB", ">=2 GB"]);
    expect(s.bySize[0]).toMatchObject({ n: 3, ok: 2, finished: 2, p50Mbps: 30 });
    expect(s.bySize[1]).toMatchObject({ n: 2, ok: 0, finished: 2, aborted: 1, successRate: 0, p50Mbps: null });
  });
  test("breakdowns by platform, browser and network, biggest first, blanks as unknown", () => {
    expect(s.byPlatform.map((p) => [p.key, p.n])).toEqual([["web", 4], ["android", 1], ["unknown", 1]]);
    expect(s.byBrowser.find((b) => b.key === "webview")).toMatchObject({ n: 1, p50Mbps: 20 });
    expect(s.byNetwork.find((b) => b.key === "3g")?.n).toBe(1);
  });
  test("failure codes list failed uploads only; a failure without a code reads UNKNOWN", () => {
    expect(s.failures).toEqual([{ code: "SIZE_MISMATCH", n: 1 }]);
    expect(summarizeUploads([row({ status: "failed", failureCode: null })]).failures).toEqual([{ code: "UNKNOWN", n: 1 }]);
  });
  test("retries per GB over finished uploads that reported retries", () => {
    const gb = (50 * MB * 2 + 3 * GiB + 200 * MB * 2) / GiB;
    expect(s.retriesPerGb).toBeCloseTo(6 / gb);
  });
  test("phase times: upload, server complete, processing", () => {
    expect(s.phases.uploadP50).toBe(20_000);
    expect(s.phases.processingP90).toBeCloseTo(5_000 + (60_000 - 5_000) * 0.8);
    expect(s.phases.serverCompleteP50).toBe(300);
  });
  test("20,000 rows in one group summarize fast (grouping is linear)", () => {
    const many = Array.from({ length: 20_000 }, (_, i) => row({ uploadMs: 1000 + i }));
    const t0 = performance.now();
    const big = summarizeUploads(many);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(big.byPlatform).toEqual([expect.objectContaining({ key: "web", n: 20_000 })]);
  });
  test("an empty window has no rates", () => {
    const e = summarizeUploads([]);
    expect(e.total).toMatchObject({ n: 0, successRate: null, p50Mbps: null });
    expect(e.retriesPerGb).toBeNull();
    expect(e.bySize).toEqual([]);
  });
});

describe("loader", () => {
  test("reads the window from UploadTelemetry, newest first, 50 recent rows", async () => {
    const { db } = await import("../lib/db");
    const u = await db.user.create({ data: { name: "Adm", email: `adm1596-${Date.now()}@test.dev`, passwordHash: "x" } });
    const now = Date.now();
    await db.uploadTelemetry.create({ data: { userId: u.id, correlationId: "old-job", status: "ok", bytes: BigInt(MB), uploadMs: 1000, createdAt: new Date(now - 9 * 86_400_000) } });
    for (let i = 0; i < 55; i++)
      await db.uploadTelemetry.create({ data: { userId: u.id, correlationId: `job-${i}`, status: i % 5 ? "ok" : "failed", failureCode: i % 5 ? null : "NOT_VIDEO", bytes: BigInt(10 * MB), uploadMs: 2000, createdAt: new Date(now - i * 60_000) } });
    const d = await uploadDiagnostics("7d", now + 1);
    expect(d.recent).toHaveLength(50);
    expect(d.recent[0].correlationId).toBe("job-0");
    expect(d.summary.total.n).toBeGreaterThanOrEqual(55);
    expect(d.recent.some((r) => r.correlationId === "old-job")).toBe(false);
    expect(d.summary.failures.find((f) => f.code === "NOT_VIDEO")?.n).toBeGreaterThanOrEqual(11);
  }, 60_000);
});

describe("guard", () => {
  const page = readFileSync(new URL("../app/admin/(panel)/uploads/page.tsx", import.meta.url), "utf8");
  test("the page guards on the health area: super and support only", () => {
    expect(page).toContain('await requireAdmin("health")');
    expect(can("super", "health")).toBe(true);
    expect(can("support", "health")).toBe(true);
    expect(can("finance", "health")).toBe(false);
    expect(can("marketing", "health")).toBe(false);
  });
  test("never cached", () => {
    expect(page).toContain('export const dynamic = "force-dynamic"');
    expect(page).toContain('export const fetchCache = "force-no-store"');
    expect(page).toContain("noStore();");
    expect(page.indexOf("noStore();")).toBeLessThan(page.indexOf("uploadDiagnostics(window)"));
  });
});
