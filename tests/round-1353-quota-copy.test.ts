/**
 * R1353 (12-02): the R1352 review found the copy described the storage total as the Free limit, but uploads are judged
 * by the plan's quota policy (lib/storage/quota.ts reserveUpload). The live Free row is on "auto", which on a free plan
 * means the monthly upload allowance (2 GB, the server default) and no storage total at all: GET /api/storage/usage
 * answered policy "monthly", storage null. Every limit sentence now names only what the policy turns on.
 * Also from the review: the 4K hint follows the largest file that can actually fit, a paid plan without burned-in
 * captions no longer reads "on paid plans", and an empty note or card leaves no ". Card: ." behind.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";
import { invalidate } from "@/lib/cache";
import { copyPlans } from "@/lib/billing/plans";
import { invalidateFaq, listFaq } from "@/lib/support/faq";
import { productBrief } from "@/lib/support/knowledge";
import { SIZE_FAQ_A, SIZE_FAQ_Q, STEPS } from "@/lib/marketing/content";
import { OLD_SIZE_ANSWERS } from "@/lib/support/faq";
import { DEFAULT_MONTHLY_UPLOAD_MB } from "@/lib/storage/quota-core";
import { freeUploadClause, planLimits, pricingBrief, sizeAnswer, stepsFor, uploadLimits, type CopyPlan } from "@/lib/marketing/plan-copy";

const src = (p: string) => readFileSync(p, "utf8");
const GB = 1024;
const plan = (o: Partial<CopyPlan>): CopyPlan => ({
  slug: "x", name: "X", note: "A plan.", features: ["A line"], state: "available", priceMinor: 0, currency: "INR", interval: "month", accountLimit: 0,
  storageMb: 0, maxUploadMb: 0, postLimit: 0, postPeriod: "month", replyLimit: 0, aiCaptions: true, captionVideos: 0, burnCaptions: true,
  aiMonthly: 0, xPostLimit: 0, platformLimit: 0, analyticsDays: 0, quotaPolicy: "auto", uploadMonthlyMb: null, ...o,
});
/** Production on 12-02: every row on "auto", Free with no monthly figure of its own (so the 2 GB default). */
const FREE = plan({ slug: "free", name: "Free", storageMb: GB, maxUploadMb: 100 });
const PAID = [
  plan({ slug: "starter", name: "Starter", priceMinor: 37900, storageMb: 5 * GB, maxUploadMb: 500 }),
  plan({ slug: "creator", name: "Creator", priceMinor: 79900, storageMb: 25 * GB, maxUploadMb: 500 }),
  plan({ slug: "studio", name: "Studio", priceMinor: 149900, storageMb: 50 * GB, maxUploadMb: 500 }),
  plan({ slug: "pro-manager", name: "Agency", priceMinor: 279900, storageMb: 100 * GB, maxUploadMb: 500 }),
];
const LIVE = [FREE, ...PAID];

describe("R1353 limits follow the quota policy", () => {
  test("auto is the monthly allowance on Free and storage on a paid plan, exactly as entitlements() resolves it", () => {
    expect(DEFAULT_MONTHLY_UPLOAD_MB).toBe(2048);
    expect(uploadLimits(FREE)).toEqual({ policy: "monthly", fileMb: 100, storageMb: 0, monthlyMb: 2048 });
    expect(uploadLimits(PAID[0])).toEqual({ policy: "storage", fileMb: 500, storageMb: 5 * GB, monthlyMb: 0 });
    expect(src("lib/billing/entitlements.ts")).toContain("quotaPolicy: resolvePolicy(plan.quotaPolicy, plan.priceMinor > 0)");
    expect(src("lib/marketing/plan-copy.ts")).toContain("resolvePolicy(p.quotaPolicy, p.priceMinor > 0)");
  });

  test("the live FAQ answer names the monthly allowance, not a storage total Free does not have", () => {
    expect(sizeAnswer(LIVE)).toBe(
      "Yes. On the Free plan one file can be up to 100 MB, and you can upload 2 GB in total each month; deleting a file does not give that back, and the allowance starts again every month. A trimmed vertical clip usually fits; a long 4K export will not. Paid plans count the storage you keep instead: 5 GB on Starter, 25 GB on Creator, 50 GB on Studio and 100 GB on Agency. One file can be up to 500 MB on any paid plan.",
    );
    expect(sizeAnswer(LIVE)).not.toContain("1 GB");
  });

  test("How it works step 01 says the same", () => {
    expect(freeUploadClause(LIVE)).toBe("up to 100 MB a file, 2 GB of uploads a month on Free");
    expect(stepsFor(STEPS, LIVE)[0].body).toStartWith("Drag in a file (up to 100 MB a file, 2 GB of uploads a month on Free) and it lands");
  });

  test("both: the allowance and the storage total are named together", () => {
    const both = [plan({ ...FREE, quotaPolicy: "both" })];
    expect(freeUploadClause(both)).toBe("up to 100 MB a file, 2 GB of uploads a month and 1 GB in total on Free");
    expect(sizeAnswer(both)).toStartWith("Yes. On the Free plan one file can be up to 100 MB, and you can upload 2 GB a month and keep up to 1 GB in storage.");
  });

  test("an admin's allowance wins over the default, and 0 means no monthly cap", () => {
    expect(freeUploadClause([plan({ ...FREE, uploadMonthlyMb: 500 })])).toBe("up to 100 MB a file, 500 MB of uploads a month on Free");
    expect(sizeAnswer([plan({ ...FREE, uploadMonthlyMb: 0 })])).toStartWith("Yes. On the Free plan one file can be up to 100 MB, with no monthly upload cap.");
  });

  test("Pip's limits say the storage is not capped on Free, and give the allowance", () => {
    const l = planLimits(FREE);
    expect(l).toContain("2 GB of uploads a month (deleting a file does not give it back; the allowance starts again each month)");
    expect(l).toContain("the storage kept is not capped on this plan; only the monthly upload allowance counts");
    expect(l.join("; ")).not.toContain("1 GB");
    expect(planLimits(PAID[0])).toContain("5 GB of storage in total");
    expect(planLimits(PAID[0]).join("; ")).not.toContain("uploads a month");
  });

  test("paid plans on a monthly policy are described by their allowance", () => {
    const a = sizeAnswer([FREE, plan({ name: "Starter", priceMinor: 1, quotaPolicy: "monthly", uploadMonthlyMb: 10 * GB, maxUploadMb: 500 }), plan({ name: "Pro", priceMinor: 2, quotaPolicy: "both", uploadMonthlyMb: 20 * GB, storageMb: 50 * GB, maxUploadMb: 500 })]);
    expect(a).toContain("On paid plans: 10 GB of uploads a month on Starter and 20 GB of uploads a month and 50 GB of storage on Pro.");
  });
});

describe("R1353 review nits", () => {
  test("the 4K hint follows the largest file that can actually fit", () => {
    expect(sizeAnswer([plan({ ...FREE, quotaPolicy: "storage", storageMb: 200, maxUploadMb: 2 * GB })])).toContain("a long 4K export will not");
    expect(sizeAnswer([plan({ ...FREE, quotaPolicy: "storage", storageMb: 10 * GB, maxUploadMb: 2 * GB })])).not.toContain("4K");
  });

  test("a plan without burned-in captions says so about itself, never 'on paid plans'", () => {
    for (const p of [plan({ ...FREE, burnCaptions: false }), plan({ ...PAID[0], burnCaptions: false })]) {
      expect(planLimits(p)).toContain("captions cannot be burned into the video on this plan");
      expect(planLimits(p).join("; ")).not.toContain("on paid plans");
    }
  });

  test("an empty note or card leaves no empty sentence in Pip's brief", () => {
    const line = pricingBrief([plan({ ...FREE, note: "  ", features: [] })]).split("\n").find((x) => x.startsWith("- Free"))!;
    expect(line).toStartWith("- Free (on sale, Free): Limits: ");
    expect(line).not.toContain(". Card: .");
    expect(line).not.toContain("): .");
  });
});

describe("R1353 second review", () => {
  test("the number-free fallback claims no storage total, and the R1352 fallback is migrated away", () => {
    expect(SIZE_FAQ_A).not.toContain("storage total");
    expect(OLD_SIZE_ANSWERS[2]).toContain("a storage total for everything you upload");
    expect(OLD_SIZE_ANSWERS).not.toContain(SIZE_FAQ_A);
  });

  test("'instead' only when Free counts uploads, not storage; 'hold more' only when Free has a storage total", () => {
    const paid = sizeAnswer([plan({ ...FREE, quotaPolicy: "both" }), ...PAID]);
    expect(paid).not.toContain("instead");
    expect(paid).toContain("On paid plans: 5 GB of storage on Starter");
    expect(sizeAnswer([plan({ ...FREE, quotaPolicy: "storage", storageMb: 0 }), ...PAID])).not.toContain("instead");
    expect(sizeAnswer(LIVE)).toContain("Paid plans count the storage you keep instead");
  });

  test("a monthly plan with no allowance cap does not tell Pip the allowance is what counts", () => {
    const l = planLimits(plan({ ...FREE, quotaPolicy: "monthly", uploadMonthlyMb: 0 }));
    expect(l).toContain("no monthly upload cap");
    expect(l).toContain("the storage kept is not capped on this plan");
    expect(l.join("; ")).not.toContain("only the monthly upload allowance counts");
  });
});

describe("R1353 with the database", () => {
  let before: { storageMb: number; maxUploadMb: number; quotaPolicy: string; uploadMonthlyMb: number | null } | null = null;
  beforeAll(async () => {
    await copyPlans();
    before = await db.plan.findUnique({ where: { slug: "free" }, select: { storageMb: true, maxUploadMb: true, quotaPolicy: true, uploadMonthlyMb: true } });
    await db.plan.update({ where: { slug: "free" }, data: { storageMb: GB, maxUploadMb: 100, quotaPolicy: "auto", uploadMonthlyMb: null } });
    invalidate("plans:");
    invalidateFaq();
  });
  afterAll(async () => {
    if (before) await db.plan.update({ where: { slug: "free" }, data: before });
    invalidate("plans:");
    invalidateFaq();
  });

  test("the help centre answer on an auto Free row names the 2 GB monthly allowance", async () => {
    const a = (await listFaq()).find((f) => f.question === SIZE_FAQ_Q)!.answer;
    expect(a).toContain("you can upload 2 GB in total each month");
    expect(a).not.toContain("1 GB");
  });

  test("Pip's brief carries the same rule", async () => {
    const brief = await productBrief();
    const free = brief.split("\n").find((x) => x.startsWith("- Free"))!;
    expect(free).toContain("2 GB of uploads a month");
    expect(free).toContain("the storage kept is not capped on this plan");
  });
});
