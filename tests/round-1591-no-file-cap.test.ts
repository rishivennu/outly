/**
 * R1591: no plan limits the size of one file. What binds is the plan's storage (or Free's monthly upload
 * allowance); the one route that streams a file through the server keeps MAX_UPLOAD_MB as a technical ceiling.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { limitsLine, limitsProblem, noFileCap, type UploadLimits } from "../lib/client/upload";
import { validateVideoFile } from "../lib/client/handoff";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const MB = 1048576;
const GB = 1024 * MB;
const FORMATS = { extensions: [".mp4", ".mov"], mimeTypes: ["video/mp4", "video/quicktime"], label: "MP4 or MOV" };
const open: UploadLimits = { direct: true, maxBytes: Number.MAX_SAFE_INTEGER, maxMb: 0, planLimited: false, planName: "Free", formats: FORMATS };

describe("the client reads 'no per-file limit'", () => {
  test("noFileCap knows both spellings, and an old server's real number is still a cap", () => {
    expect(noFileCap(open)).toBe(true);
    expect(noFileCap({ maxMb: 0, maxBytes: 500 * MB })).toBe(true);
    expect(noFileCap({ maxMb: 500, maxBytes: 500 * MB })).toBe(false);
  });
  test("a 40 GB file is not a problem when storage has room; the line names no per-file size", () => {
    const withRoom: UploadLimits = { ...open, storage: { limitBytes: 100 * GB, remainingBytes: 60 * GB, over: false, label: "100 GB", kind: "storage" } };
    expect(limitsProblem({ name: "long.mp4", type: "video/mp4", size: 40 * GB }, withRoom)).toBeNull();
    expect(limitsLine(open)).toBe("MP4 or MOV");
    expect(limitsLine(open)).not.toContain("per file");
  });
  test("the wrong type is still refused", () => {
    expect(limitsProblem({ name: "page.html", type: "text/html", size: 1 }, open)?.kind).toBe("type");
  });
  test("the handoff check looks at the type only", () => {
    expect(validateVideoFile({ name: "big.mp4", type: "video/mp4", size: 30 * GB } as File)).toBeNull();
    expect(validateVideoFile({ name: "x.txt", type: "text/plain", size: 1 } as File)).toContain("MP4 or MOV");
  });
});

describe("the server", () => {
  let ent: typeof import("../lib/billing/entitlements");
  let env: typeof import("../lib/env").env;
  let db: typeof import("../lib/db").db;
  let userId = "";
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    ({ env } = await import("../lib/env"));
    ent = await import("../lib/billing/entitlements");
    const p = await db.plan.upsert({
      where: { slug: "t1591-old-cap" },
      create: { slug: "t1591-old-cap", name: "Old cap", priceMinor: 0, maxUploadMb: 50, state: "hidden" },
      update: { maxUploadMb: 50 },
    });
    const u = await db.user.create({ data: { name: "R1591", email: `r1591-${Date.now()}@test.dev`, passwordHash: "x" } });
    await db.subscription.create({ data: { userId: u.id, planId: p.id, status: "active", priceMinor: 0, currency: "INR", interval: "month", provider: "test", currentPeriodEnd: new Date(Date.now() + 30 * 864e5) } });
    userId = u.id;
  }, 60_000);

  test("uploadLimitBytes ignores the stored per-file column and reports the proxy ceiling apart", async () => {
    const l = await ent.uploadLimitBytes(userId);
    expect(l.mb).toBe(0);
    expect(l.bytes).toBe(ent.NO_FILE_CAP);
    expect(l.planLimited).toBe(false);
    expect(l.proxyMb).toBe(env.MAX_UPLOAD_MB);
    expect(l.proxyBytes).toBe(env.MAX_UPLOAD_MB * MB);
    await ent.assertUploadSize(userId, 50 * GB);
  });

  test("the streamed route and the YouTube import keep MAX_UPLOAD_MB; the studio's direct path does not meet it", () => {
    const up = src("lib/media/upload-server.ts");
    expect(up).toContain("if (declared > lim.proxyBytes) throw proxyTooBig(lim.proxyMb);");
    expect(up).toContain('"TOO_LARGE"');
    expect(src("lib/clipper/youtube.ts")).toContain("env.MAX_UPLOAD_MB * 1024 * 1024");
    expect(src("lib/billing/plans.ts")).toContain("maxUploadMb: 0");
  });
});
