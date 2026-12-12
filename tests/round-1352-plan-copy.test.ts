/**
 * R1352 (12-02): the live Free plan holds 1 GB with 100 MB files, but How it works said "the Free plan holds 50 MB in
 * total", the FAQ and its JSON-LD said "50 MB of storage", the help centre's row (seeded long ago) said "50 MB per file
 * on the free beta", and Pip quoted a static plan list ("50 MB of storage", "AI captions on 2 videos"). The copy now
 * reads the plan rows: lib/marketing/plan-copy.ts builds every limit sentence, copyPlans() feeds it, the help-centre row
 * is moved to a number-free default that listFaq() fills in, and an admin's own wording is never touched.
 * R1353: limits now follow the quota policy, so these fixtures pin the "storage" policy (a storage total, no monthly
 * allowance) and keep testing what they were written for; the live "auto" Free row is in round-1353-quota-copy.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { invalidate } from "@/lib/cache";
import { copyPlans, revalidatePricing } from "@/lib/billing/plans";
import { ensureFaq, invalidateFaq, listFaq, OLD_SIZE_ANSWERS } from "@/lib/support/faq";
import { productBrief } from "@/lib/support/knowledge";
import * as content from "@/lib/marketing/content";
import { FAQS, PRICING_NOTE, PRICING_PAID_NOTE, SIZE_FAQ_A, SIZE_FAQ_Q, STEPS } from "@/lib/marketing/content";
import { faqsFor, freePlan, freeUploadClause, planLimits, pricingBrief, sizeAnswer, sizeLabel, stepsFor, type CopyPlan } from "@/lib/marketing/plan-copy";

const src = (p: string) => readFileSync(p, "utf8");
const GB = 1024;
const plan = (o: Partial<CopyPlan>): CopyPlan => ({
  slug: "x", name: "X", note: "A plan.", features: [], state: "available", priceMinor: 0, currency: "INR", interval: "month", accountLimit: 0,
  storageMb: 0, maxUploadMb: 0, postLimit: 0, postPeriod: "month", replyLimit: 0, aiCaptions: true, captionVideos: 0, burnCaptions: true,
  aiMonthly: 0, xPostLimit: 0, platformLimit: 0, analyticsDays: 0, quotaPolicy: "storage", uploadMonthlyMb: null, ...o,
});
/** The numbers production held on 12-02 (GET /api/plan/limits and the pricing cards), measured by storage. */
const LIVE: CopyPlan[] = [
  plan({ slug: "free", name: "Free", note: "Try it on 3 platforms", storageMb: GB, maxUploadMb: 100, postLimit: 3, postPeriod: "week", replyLimit: 10, captionVideos: 3, burnCaptions: false, aiMonthly: 15, xPostLimit: -1, platformLimit: 3, analyticsDays: 30, features: ["Any 3 platforms (X is on paid plans)", "3 posts a week"] }),
  plan({ slug: "starter", name: "Starter", priceMinor: 37900, storageMb: 5 * GB, maxUploadMb: 500 }),
  plan({ slug: "creator", name: "Creator", priceMinor: 79900, storageMb: 25 * GB, maxUploadMb: 500 }),
  plan({ slug: "studio", name: "Studio", priceMinor: 149900, storageMb: 50 * GB, maxUploadMb: 500 }),
  plan({ slug: "pro-manager", name: "Agency", priceMinor: 279900, storageMb: 100 * GB, maxUploadMb: 500 }),
];
const NUMBERS = /\d+(\.\d+)? ?(MB|GB)\b/;
/** revalidatePricing() also calls Next's revalidatePath, which needs a request; the cache drops before it, which is what is under test. */
const reval = () => {
  try {
    revalidatePricing();
  } catch (e) {
    if (!String(e).includes("static generation store")) throw e;
  }
};

describe("R1352 plan copy (pure)", () => {
  test("sizes read like the storage meter", () => {
    expect([sizeLabel(100), sizeLabel(GB), sizeLabel(1536), sizeLabel(50 * GB), sizeLabel(50)]).toEqual(["100 MB", "1 GB", "1.5 GB", "50 GB", "50 MB"]);
  });

  test("the free plan is the free row on sale, never a hidden or coming-soon one", () => {
    expect(freePlan(LIVE)?.slug).toBe("free");
    expect(freePlan([plan({ slug: "free", state: "hidden" }), plan({ slug: "basic", priceMinor: 0 })])?.slug).toBe("basic");
    expect(freePlan([plan({ slug: "free", state: "soon" })])).toBeNull();
    expect(freePlan([])).toBeNull();
  });

  test("the FAQ size answer states the live Free limits and what each paid plan holds", () => {
    expect(sizeAnswer(LIVE)).toBe(
      "Yes. On the Free plan one file can be up to 100 MB, and everything you upload shares 1 GB of storage. A trimmed vertical clip usually fits; a long 4K export will not. Paid plans hold more storage: 5 GB on Starter, 25 GB on Creator, 50 GB on Studio and 100 GB on Agency. One file can be up to 500 MB on any paid plan.",
    );
  });

  test("a plan whose file limit covers its whole storage says so; a fresh database's seed reads 50 MB", () => {
    expect(sizeAnswer([plan({ slug: "free", name: "Free", storageMb: 50, maxUploadMb: 50 })])).toBe("Yes. The Free plan gives you 50 MB of storage, and one file can use all of it. A trimmed vertical clip usually fits; a long 4K export will not.");
    expect(sizeAnswer([plan({ slug: "free", name: "Free", storageMb: 0, maxUploadMb: 100 })])).toStartWith("Yes. On the Free plan one file can be up to 100 MB, with no cap on total storage.");
    // A big free file limit drops the clip line, which only holds while a file is small.
    expect(sizeAnswer([plan({ slug: "free", name: "Free", storageMb: 10 * GB, maxUploadMb: 2 * GB })])).not.toContain("4K");
  });

  test("paid plans with different file limits are named one by one; coming-soon and hidden plans are left out", () => {
    const a = sizeAnswer([LIVE[0], plan({ name: "Starter", priceMinor: 1, storageMb: 5 * GB, maxUploadMb: 200 }), plan({ name: "Pro", priceMinor: 2, storageMb: 0, maxUploadMb: 1000 }), plan({ name: "Soon", priceMinor: 3, state: "soon", storageMb: 9 * GB })]);
    expect(a).toContain("Paid plans hold more storage: 5 GB on Starter and no cap on Pro.");
    expect(a).toContain("One file can be up to 200 MB on Starter and 1000 MB on Pro.");
    expect(a).not.toContain("Soon");
  });

  test("with no plan to read, every surface falls back to copy that names no number", () => {
    expect(sizeAnswer([])).toBe(SIZE_FAQ_A);
    expect(stepsFor(STEPS, [])).toEqual(STEPS);
    expect(faqsFor(FAQS, [])).toEqual(FAQS);
    expect(pricingBrief([])).toContain("Do not state any plan limit or price");
    for (const s of [SIZE_FAQ_A, STEPS[0].body, ...FAQS.map((f) => f.a)]) expect(s).not.toMatch(NUMBERS);
  });

  test("How it works step 01 carries the live Free limits; the other steps are untouched", () => {
    expect(freeUploadClause(LIVE)).toBe("up to 100 MB a file, 1 GB in total on Free");
    const steps = stepsFor(STEPS, LIVE);
    expect(steps[0].body).toBe("Drag in a file (up to 100 MB a file, 1 GB in total on Free) and it lands in your library straight away. We read duration, aspect ratio and resolution so nothing surprises you later.");
    expect(steps.slice(1)).toEqual(STEPS.slice(1));
    expect(stepsFor(STEPS, [plan({ slug: "free", name: "Free", storageMb: 50, maxUploadMb: 50 })])[0].body).toStartWith("Drag in a file (the Free plan holds 50 MB in total) and");
  });

  test("the FAQ swaps only the shipped size answer; an edited one is left as written", () => {
    const out = faqsFor(FAQS, LIVE);
    const size = out.find((f) => f.q === SIZE_FAQ_Q)!;
    expect(size.a).toBe(sizeAnswer(LIVE));
    expect(out.filter((f) => f.q !== SIZE_FAQ_Q)).toEqual(FAQS.filter((f) => f.q !== SIZE_FAQ_Q));
    const edited = [{ q: SIZE_FAQ_Q, a: "Our own words." }];
    expect(faqsFor(edited, LIVE)).toEqual(edited);
  });

  test("Pip's pricing lists each plan with the limits the server enforces", () => {
    expect(planLimits(LIVE[0])).toEqual([
      "3 posts a week", "X is not on this plan", "up to 3 supported platforms connected at once", "AI captions on 3 videos a month",
      "captions cannot be burned into the video on this plan", "15 AI requests a month", "10 inbox replies a week",
      "one file up to 100 MB", "1 GB of storage in total", "30 days of analytics history",
    ]);
    const b = pricingBrief(LIVE);
    expect(b.split("\n")[0]).toBe(PRICING_PAID_NOTE);
    expect(b).toContain("regular monthly price in INR");
    expect(b).toContain("- Free (on sale, Free): Try it on 3 platforms. Card: Up to 3 supported platforms (X is on paid plans); 3 posts a week. Limits: 3 posts a week;");
    expect(b).toContain("- Agency (on sale, ");
    expect(b).not.toContain("50 MB");
    // Before anything is on sale, Pip says what the pricing section says.
    expect(pricingBrief([LIVE[0], plan({ name: "Creator", state: "soon" })]).split("\n")[0]).toBe(PRICING_NOTE);
  });

  test("new copy has no em dashes and the static plan list is gone", () => {
    for (const s of [SIZE_FAQ_A, PRICING_PAID_NOTE, sizeAnswer(LIVE), pricingBrief(LIVE), stepsFor(STEPS, LIVE)[0].body]) expect(s).not.toMatch(/[\u2013\u2014]/);
    expect("PLANS" in content).toBe(false);
    expect(src("lib/marketing/content.ts")).not.toMatch(NUMBERS);
  });
});

describe("R1352 wiring", () => {
  test("the landing page reads the plans once and passes the live copy to How it works, the FAQ and its JSON-LD", () => {
    const page = src("app/(marketing)/page.tsx");
    expect(page).toContain("copyPlans()]);");
    expect(page).toContain("const faqs = faqsFor(FAQS, plans);");
    expect(page).toContain("const faqLd = faqJsonLd(faqs);");
    expect(page).toContain("JSON.stringify(faqLd).replace(/</g, ");
    expect(page).toContain("<HowItWorks steps={stepsFor(STEPS, plans)} />");
    expect(page).toContain("<Faq items={faqs} />");
    expect(src("components/marketing/HowItWorks.tsx")).toContain("export function HowItWorks({ steps = STEPS }");
    expect(src("components/marketing/Faq.tsx")).toContain("export function Faq({ items = FAQS }");
    expect(src("components/marketing/Pricing.tsx")).toContain("paid ? PRICING_PAID_NOTE : PRICING_NOTE}");
  });

  test("a plan edit reaches the help centre at once, and Pip's brief no longer reads a static plan list", () => {
    const plans = src("lib/billing/plans.ts");
    const reval = plans.slice(plans.indexOf("export function revalidatePricing"));
    expect(reval).toContain('invalidate("faq:");');
    const k = src("lib/support/knowledge.ts");
    expect(k).toContain("`Pricing: ${pricingBrief(plans)}`");
    expect(k).not.toContain("PLANS");
    // Pure module: no DB, no server-only, no client directive, so server pages and tests can both import it.
    const pc = src("lib/marketing/plan-copy.ts");
    expect(pc).not.toMatch(/^\s*import ["']server-only["']/m);
    expect(pc).not.toMatch(/^\s*["']use client["']/m);
    expect(pc).not.toMatch(/from ["'][./]*db["']/);
  });
});

describe("R1352 with the database", () => {
  let before: { storageMb: number; maxUploadMb: number; quotaPolicy: string } | null = null;
  const ids: string[] = [];
  beforeAll(async () => {
    await ensureFaq(); // seed first, so the rows below do not stand in for a seeded table
    await copyPlans(); // and the plans
    before = await db.plan.findUnique({ where: { slug: "free" }, select: { storageMb: true, maxUploadMb: true, quotaPolicy: true } });
    await db.plan.update({ where: { slug: "free" }, data: { storageMb: GB, maxUploadMb: 100, quotaPolicy: "storage" } });
    invalidate("plans:");
    invalidateFaq();
  });
  afterAll(async () => {
    if (before) await db.plan.update({ where: { slug: "free" }, data: before });
    if (ids.length) await db.faqItem.deleteMany({ where: { id: { in: ids } } });
    invalidate("plans:");
    invalidateFaq();
  });

  test("copyPlans caps every file limit at the server maximum, and 0 means the server maximum", async () => {
    const free = (await copyPlans()).find((p) => p.slug === "free")!;
    expect(free.maxUploadMb).toBe(Math.min(100, env.MAX_UPLOAD_MB));
    expect(free.storageMb).toBe(GB);
    for (const p of await copyPlans()) expect(p.maxUploadMb).toBeGreaterThan(0);
    for (const p of await copyPlans()) expect(p.maxUploadMb).toBeLessThanOrEqual(env.MAX_UPLOAD_MB);
  });

  test("rows still reading a shipped 50 MB answer move to the default; an admin's wording stays", async () => {
    expect(OLD_SIZE_ANSWERS[0]).toStartWith("Yes \u2014 50 MB per file on the free beta");
    for (const answer of [...OLD_SIZE_ANSWERS, "Up to 100 MB, we promise."]) {
      const r = await db.faqItem.create({ data: { category: "Technical", question: `R1352 ${ids.length}`, answer, sortOrder: 900 + ids.length } });
      ids.push(r.id);
    }
    await ensureFaq();
    const rows = await db.faqItem.findMany({ where: { id: { in: ids } }, orderBy: { sortOrder: "asc" } });
    expect(rows.map((r) => r.answer)).toEqual([...OLD_SIZE_ANSWERS.map(() => SIZE_FAQ_A), "Up to 100 MB, we promise."]);
  });

  test("the help centre and Pip read the live numbers; the admin list keeps the stored default", async () => {
    invalidateFaq();
    const shown = (await listFaq()).find((f) => f.question === SIZE_FAQ_Q)!;
    expect(shown.answer).toStartWith(`Yes. On the Free plan one file can be up to ${sizeLabel(Math.min(100, env.MAX_UPLOAD_MB))}, and everything you upload shares 1 GB of storage.`);
    const stored = (await listFaq({ all: true })).find((f) => f.question === SIZE_FAQ_Q)!;
    expect(stored.answer).toBe(SIZE_FAQ_A);
    for (const f of await listFaq()) expect(f.answer).not.toContain("50 MB");
  });

  test("a plan edit shows in the help centre on the next read", async () => {
    await listFaq();
    await db.plan.update({ where: { slug: "free" }, data: { storageMb: 2 * GB } });
    reval();
    expect((await listFaq()).find((f) => f.question === SIZE_FAQ_Q)!.answer).toContain("shares 2 GB of storage");
    await db.plan.update({ where: { slug: "free" }, data: { storageMb: GB } });
    reval();
  });

  test("Pip's product brief states the live Free plan, not the old static list", async () => {
    const brief = await productBrief();
    const pricing = brief.slice(brief.indexOf("Pricing: "), brief.indexOf("Clipper: "));
    expect(pricing).toContain("- Free (on sale, Free)");
    expect(pricing).toContain("1 GB of storage in total");
    expect(pricing).toContain("When a card line and a limit disagree, the limit is what Outlly enforces");
  });
});
