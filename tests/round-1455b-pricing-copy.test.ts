/**
 * R1455b: keyword auto-replies on the pricing copy. The plan cards, Billing, /pricing and Pip name them on every paid
 * plan only while the admin switch is on: listPlans() marks the paid plans, planFeatures() adds the card line after
 * the Outlly Agent line, and planLimits() adds the enforced limit. The catalogue, the workflow page and the inbox
 * guide describe the feature in words.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

import { CARD_FEATURES, KEYWORD_LINE, keywordLine, planFeatures } from "../lib/billing/money";
import { planLimits, type CopyPlan } from "../lib/marketing/plan-copy";
import { PRODUCT_FEATURES, featureById } from "../lib/marketing/product";
import { PRODUCT_PAGES } from "../lib/marketing/product-pages";

const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8").replace(/\r\n/g, "\n");
const LONG_DASH = /[\u2013\u2014]/;
const five = ["Every supported platform, 1 brand", "45 posts a month, 15 to X", "Clips from 60 min", "AI captions on 25 videos", "5 GB of storage"];
const AGENT = "Outlly Agent: 10 tasks and 10 auto-replies a month";

describe("R1455b the card line", () => {
  test("seven lines: the agent line, then keyword auto-replies, and nothing visible is pushed out on a five-line plan", () => {
    expect(CARD_FEATURES).toBe(7);
    const f = planFeatures({ features: five, accountLimit: 0, agentRuns: 10, agentReplies: 10, perks: ["agent"], keywordReplies: true });
    expect(f).toEqual([...five, AGENT, KEYWORD_LINE]);
    // Switch off: exactly the R1440 card.
    expect(planFeatures({ features: five, accountLimit: 0, agentRuns: 10, agentReplies: 10, perks: ["agent"] })).toEqual([...five, AGENT]);
    expect(planFeatures({ features: five, accountLimit: 0, agentRuns: 10, agentReplies: 10, perks: ["agent"], keywordReplies: false })).toEqual([...five, AGENT]);
  });

  test("a six-line plan keeps both lines visible and folds its last line", () => {
    const g = planFeatures({ features: ["Everything in Creator", ...five.slice(1)], accountLimit: 6, agentRuns: 60, agentReplies: 100, perks: null, keywordReplies: true });
    expect(g).toHaveLength(8);
    expect(g.indexOf(KEYWORD_LINE)).toBe(CARD_FEATURES - 1);
    expect(g.indexOf("Outlly Agent: 60 tasks and 100 auto-replies a month")).toBe(CARD_FEATURES - 2);
    expect(g[CARD_FEATURES]).toBe(five[4]);
  });

  test("a plan without the agent still gets the line; a card never says it twice or while it is off", () => {
    expect(planFeatures({ features: ["Reports"], accountLimit: 0, keywordReplies: true })).toEqual(["Reports", KEYWORD_LINE]);
    const typed = ["Keyword auto-replies included", "Reports"];
    expect(planFeatures({ features: typed, accountLimit: 0 })).toEqual(["Reports"]);
    expect(planFeatures({ features: typed, accountLimit: 0, keywordReplies: true }).filter((x) => /keyword/i.test(x))).toEqual([KEYWORD_LINE]);
    expect(keywordLine({})).toBeNull();
    expect(keywordLine({ keywordReplies: true })).toBe(KEYWORD_LINE);
    // Older callers keep their exact list.
    expect(planFeatures({ features: ["Reports"], accountLimit: 5 })).toEqual(["Up to 5 connected accounts", "Reports"]);
  });

  test("the line reads like the other card lines", () => {
    expect(KEYWORD_LINE.length).toBeLessThanOrEqual(52);
    expect(LONG_DASH.test(KEYWORD_LINE)).toBe(false);
    expect(KEYWORD_LINE).not.toMatch(/unlimited/i);
  });
});

describe("R1455b the limits Pip and /pricing quote", () => {
  const plan = { slug: "starter", name: "Starter", note: "", features: five, state: "available", priceMinor: 40900, currency: "INR", interval: "month", accountLimit: 0, storageMb: 5120, maxUploadMb: 500, postLimit: 45, postPeriod: "month", replyLimit: 0, aiCaptions: true, captionVideos: 25, burnCaptions: true, aiMonthly: 60, xPostLimit: 15, platformLimit: 0, analyticsDays: 90, uploadMonthlyMb: null, quotaPolicy: "storage", clipMinutes: 60 } as CopyPlan;
  test("named only while the plan is marked, with the hourly pacing and no 'unlimited'", () => {
    expect(planLimits(plan).join(" ")).not.toMatch(/keyword/i);
    const on = planLimits({ ...plan, keywordReplies: true }).find((l) => /keyword/i.test(l));
    expect(on).toBe("keyword auto-replies on Instagram comments (a public reply and a private message) with no monthly cap, up to 500 messages an hour per account");
    expect(on).not.toMatch(/unlimited/i);
  });
});

describe("R1455b listPlans follows the admin switch", () => {
  let settings: typeof import("../lib/settings");
  let keys: typeof import("../lib/social/keys");
  let plans: typeof import("../lib/billing/plans");
  let db: typeof import("../lib/db").db;
  const setSwitch = async (on: boolean) => {
    await settings.saveConfig("platforms", { instagram: { clientId: "ig-id-1455", clientSecret: "ig-app-secret-1455", autoReplies: on } });
    keys.__setKeys(undefined);
  };
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    settings = await import("../lib/settings");
    keys = await import("../lib/social/keys");
    plans = await import("../lib/billing/plans");
  }, 60_000);
  afterAll(async () => {
    await setSwitch(false);
    await db.$disconnect();
  });

  test("on: every paid plan is marked and the free plan is not; off: none is", async () => {
    await setSwitch(true);
    const on = await plans.listPlans({ includeHidden: true });
    expect(on.some((p) => p.priceMinor > 0)).toBe(true);
    for (const p of on) expect([p.slug, p.keywordReplies === true]).toEqual([p.slug, p.priceMinor > 0]);
    const free = on.find((p) => p.priceMinor === 0);
    if (free) expect(planFeatures(free)).not.toContain(KEYWORD_LINE);
    const paid = on.find((p) => p.priceMinor > 0)!;
    expect(planFeatures(paid)).toContain(KEYWORD_LINE);

    await setSwitch(false);
    const off = await plans.listPlans({ includeHidden: true });
    expect(off.filter((p) => p.keywordReplies)).toEqual([]);
    expect(off.every((p) => !planFeatures(p).includes(KEYWORD_LINE))).toBe(true);
  });
});

describe("R1455b wiring and words", () => {
  test("saving the switch refreshes the pricing pages; /pricing lists the extra only while plans are marked", () => {
    const route = read("app/api/admin/platforms/route.ts");
    expect(route).toContain('import { revalidatePricing } from "@/lib/billing/plans";');
    expect(route).toContain("if (storeAuto) revalidatePricing();");
    const page = read("app/(marketing)/pricing/page.tsx");
    expect(page).toContain('const keyword = and(plans.filter((p) => p.keywordReplies && p.state === "available").map((p) => p.name));');
    expect(page).toContain("{keyword && (");
    expect(read("lib/billing/plans.ts")).toContain("keyword && p.priceMinor > 0 ? { ...p, keywordReplies: true } : p");
  });

  test("the catalogue entry is on the workflow page, honest, and never says unlimited", () => {
    const f = featureById("keyword-replies")!;
    expect(f.name).toBe("Keyword auto-replies");
    expect(f.pillar).toBe("workflow");
    expect(f.platforms).toBe("Instagram");
    expect(f.plans).toMatch(/^Paid plans/);
    expect(PRODUCT_FEATURES.filter((x) => x.id === "keyword-replies")).toHaveLength(1);
    expect(PRODUCT_PAGES.some((p) => p.features.includes("keyword-replies"))).toBe(true);
    const all = JSON.stringify(f);
    expect(LONG_DASH.test(all)).toBe(false);
    expect(all).not.toMatch(/unlimited/i);
    expect(f.limits.join(" ")).toContain("7 days");
  });

  test("no page still says Outlly never replies on its own", () => {
    const pages = read("lib/marketing/product-pages.ts");
    expect(pages).not.toContain('a: "No. Reply suggestions, on higher paid plans, are drafts you read, change and send yourself."');
    expect(pages).toContain("Keyword auto-replies on Instagram comments are on every paid plan.");
    const guides = read("lib/marketing/guides.ts");
    expect(guides).not.toContain("Nothing goes out on its own.");
    expect(guides).toContain("keyword auto-replies, which answer an Instagram comment");
  });
});
