/**
 * R1366 clip-plans: server clips are a paid-plan allowance of source minutes, prices moved with the cost.
 * The one-time migration (only where clips are sold, only unedited values), the allowance (minutes, limits, period,
 * races, release, grants), the new economics floors, the admin plan input and the copy built from the plans.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { DEFAULT_ECONOMICS as E, PRE_CLIP_COST, floorMinor, withoutClipCost } from "../lib/subscriptions/economics";
import { minutesFor, resetDay, serverClipsOf, type ClipAllowance } from "../lib/clipper/allowance-core";
import { clipAnswer, faqsFor, planLimits, pricingBrief, CLIP_FAQ_Q, type CopyPlan } from "../lib/marketing/plan-copy";
import { clipsMeter } from "../lib/billing/overview-core";
import { PlanInput } from "../lib/admin/schemas";
import { parsePatch } from "../lib/patch-body";
import { llmsText } from "../lib/marketing/llms";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

let db: typeof import("../lib/db").db;
let plans: typeof import("../lib/billing/plans");
let policy: typeof import("../lib/subscriptions/policy");
let allow: typeof import("../lib/clipper/allowance");
let env: typeof import("../lib/env").env;
let n = 0;
const DAY = 86_400_000;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ env } = await import("../lib/env"));
  plans = await import("../lib/billing/plans");
  policy = await import("../lib/subscriptions/policy");
  allow = await import("../lib/clipper/allowance");
  await plans.ensurePlans();
}, 60_000);

const NOW = { starter: 37900, creator: 97900, studio: 149900, "pro-manager": 347900 } as const;
const OLD_INTRO = {
  starter: { INR: 27900, USD: 600, EUR: 600, GBP: 500 },
  creator: { INR: 79900, USD: 1300, EUR: 1300, GBP: 1100 },
  "pro-manager": { INR: 279900, USD: 2700, EUR: 2700, GBP: 2200 },
};

/** Puts every plan row, the policy and the economics back to what was live on 12-03, with the marker cleared. */
async function liveOn1203() {
  for (const [slug, [features]] of Object.entries(plans.FEATURES_1366)) {
    const yearly = plans.PLANS_1366[slug].yearlyMinor?.[0] ?? 0;
    const data = { priceMinor: NOW[slug as keyof typeof NOW], yearlyMinor: yearly, features: JSON.stringify(features), clipMinutes: 0, currency: "INR", interval: "month", state: "available" };
    await db.plan.upsert({ where: { slug }, update: data, create: { slug, name: slug === "pro-manager" ? "Agency" : slug[0].toUpperCase() + slug.slice(1), ...data } });
  }
  await db.setting.deleteMany({ where: { key: { in: [plans.CLIP_PLANS_KEY, plans.CLIP_STARTED_KEY, plans.CLIP_BACKUP_KEY, policy.POLICY_KEY, policy.ECONOMICS_KEY] } } });
  policy.clearPolicyCache();
}
const row = (slug: string) => db.plan.findUniqueOrThrow({ where: { slug } });
const featuresOf = async (slug: string) => JSON.parse((await row(slug)).features);
async function withMode<T>(mode: "off" | "inline", fn: () => Promise<T>) {
  const was = env.CLIPPER_RENDER_MODE;
  env.CLIPPER_RENDER_MODE = mode;
  try {
    return await fn();
  } finally {
    env.CLIPPER_RENDER_MODE = was;
    policy.clearPolicyCache();
  }
}

describe("migrate:clip-plans-1366", () => {
  test("moves every unedited value to the contract numbers and saves the before values", async () => {
    await liveOn1203();
    await db.setting.create({ data: { key: policy.POLICY_KEY, value: JSON.stringify({ ...policy.DEFAULT_POLICY, intro: OLD_INTRO, version: "1" }) } });
    await db.setting.create({ data: { key: policy.ECONOMICS_KEY, value: JSON.stringify({ ...E, typicalCost: PRE_CLIP_COST.typicalCost, fullCost: PRE_CLIP_COST.fullCost }) } });
    await plans.migrateClipPlans();

    for (const [slug, c] of Object.entries(plans.PLANS_1366)) {
      const r = await row(slug);
      expect(r.clipMinutes).toBe(c.clipMinutes);
      expect(r.priceMinor).toBe(c.priceMinor![1]);
      expect(r.yearlyMinor).toBe(c.yearlyMinor?.[1] ?? 0);
      expect(JSON.parse(r.features)).toEqual(plans.FEATURES_1366[slug][1]);
    }
    expect((await row("starter")).priceMinor).toBe(39900);
    expect((await row("pro-manager")).yearlyMinor).toBe(3679000);

    policy.clearPolicyCache();
    const p = await policy.getPolicy();
    expect(p.intro.starter.INR).toBe(29900);
    expect(p.intro.creator.INR).toBe(84900);
    expect(p.intro["pro-manager"]).toMatchObject({ INR: 299900, USD: 2900, EUR: 2900, GBP: 2400 });
    expect(p.intro.creator.USD).toBe(1300);
    expect(p.version).toBe("2");
    const e = await policy.getEconomics();
    expect(e.typicalCost).toMatchObject({ starter: 83.7, creator: 248.05, "pro-manager": 870.58 });
    expect(e.fullCost).toMatchObject({ starter: 235.29, creator: 627.34, "pro-manager": 1928.17 });

    const before = JSON.parse((await db.setting.findUniqueOrThrow({ where: { key: plans.CLIP_BACKUP_KEY } })).value);
    expect(before.plans.creator).toMatchObject({ priceMinor: 97900, yearlyMinor: 979000, clipMinutes: 0 });
    expect(before.plans.creator.features).toEqual(plans.FEATURES_1366.creator[0]);
    expect(before.policy["pro-manager"]).toEqual({ INR: 279900, USD: 2700, EUR: 2700, GBP: 2200 });
    expect(before.economics.typicalCost.creator).toBe(226.45);
  });

  test("an admin's edit is never overwritten, field by field", async () => {
    await liveOn1203();
    await db.plan.update({ where: { slug: "creator" }, data: { priceMinor: 99900 } });
    await db.plan.update({ where: { slug: "starter" }, data: { features: JSON.stringify(["My own line"]) } });
    await db.plan.update({ where: { slug: "studio" }, data: { clipMinutes: 30 } });
    await db.plan.update({ where: { slug: "pro-manager" }, data: { yearlyMinor: 3000000 } });
    await db.setting.create({ data: { key: policy.POLICY_KEY, value: JSON.stringify({ ...policy.DEFAULT_POLICY, intro: { ...OLD_INTRO, "pro-manager": { ...OLD_INTRO["pro-manager"], GBP: 2300 } }, version: "4" }) } });
    await db.setting.create({ data: { key: policy.ECONOMICS_KEY, value: JSON.stringify({ ...E, typicalCost: { ...PRE_CLIP_COST.typicalCost, creator: 300 }, fullCost: PRE_CLIP_COST.fullCost }) } });
    await plans.migrateClipPlans();

    const c = await row("creator");
    expect(c.priceMinor).toBe(99900);
    expect(c.yearlyMinor).toBe(1029000);
    expect(c.clipMinutes).toBe(180);
    expect(await featuresOf("starter")).toEqual(["My own line"]);
    expect((await row("starter")).priceMinor).toBe(39900);
    expect((await row("studio")).clipMinutes).toBe(30);
    expect((await row("studio")).priceMinor).toBe(159900);
    expect((await row("pro-manager")).yearlyMinor).toBe(3000000);
    expect((await row("pro-manager")).priceMinor).toBe(367900);

    policy.clearPolicyCache();
    const p = await policy.getPolicy();
    expect(p.intro["pro-manager"]).toMatchObject({ USD: 2900, GBP: 2300 });
    expect(p.version).toBe("5");
    const e = await policy.getEconomics();
    expect(e.typicalCost.creator).toBe(300);
    expect(e.typicalCost.starter).toBe(83.7);
  });

  test("runs once: a second call is a no-op, and a missing policy row is covered by the new defaults", async () => {
    await liveOn1203();
    await plans.migrateClipPlans();
    await db.plan.update({ where: { slug: "starter" }, data: { priceMinor: 37900 } });
    await plans.migrateClipPlans();
    expect((await row("starter")).priceMinor).toBe(37900);
    expect(await db.setting.findUnique({ where: { key: policy.POLICY_KEY } })).toBeNull();
    policy.clearPolicyCache();
    expect((await policy.getPolicy()).intro.creator.INR).toBe(84900);
    expect(policy.DEFAULT_POLICY.intro["pro-manager"]).toMatchObject({ INR: 299900, USD: 2900, EUR: 2900, GBP: 2400 });
  });

  test("two processes at once: one winner, values moved exactly once", async () => {
    await liveOn1203();
    await Promise.all([plans.migrateClipPlans(), plans.migrateClipPlans(), plans.migrateClipPlans()]);
    expect((await row("creator")).priceMinor).toBe(102900);
    expect(await db.setting.count({ where: { key: plans.CLIP_PLANS_KEY } })).toBe(1);
  });

  test("while the renderer is off: not expected by the settled check, not run, and no clip cost in the model", async () => {
    await liveOn1203();
    await withMode("off", async () => {
      expect(plans.migrationKeys()).not.toContain(plans.CLIP_PLANS_KEY);
      expect(plans.migrationKeys()).toHaveLength(4);
      await plans.ensurePlans();
      expect((await row("creator")).priceMinor).toBe(97900);
      expect((await row("creator")).clipMinutes).toBe(0);
      expect(await db.setting.findUnique({ where: { key: plans.CLIP_PLANS_KEY } })).toBeNull();
      // Every expected marker is present, so the settled check is satisfied without the clip key.
      expect(await db.setting.count({ where: { key: { in: plans.migrationKeys() } } })).toBe(plans.migrationKeys().length);
      policy.clearPolicyCache();
      expect((await policy.getEconomics()).typicalCost.creator).toBe(226.45);
    });
    expect(plans.migrationKeys()).toContain(plans.CLIP_PLANS_KEY);
    await plans.ensurePlans();
    expect((await row("creator")).priceMinor).toBe(102900);
    expect(await db.setting.count({ where: { key: { in: plans.migrationKeys() } } })).toBe(plans.migrationKeys().length);
  });

  test("the render worker (CLIPPER_WORKER=1, mode inline) never migrates and its ensurePlans settles; the web process does", async () => {
    await liveOn1203();
    const was = env.CLIPPER_WORKER;
    env.CLIPPER_WORKER = "1";
    try {
      await withMode("inline", async () => {
        expect(plans.migrationKeys()).not.toContain(plans.CLIP_PLANS_KEY);
        await plans.ensurePlans();
        expect((await row("creator")).priceMinor).toBe(97900);
        expect((await row("starter")).clipMinutes).toBe(0);
        expect(await db.setting.findUnique({ where: { key: plans.CLIP_PLANS_KEY } })).toBeNull();
        expect(await db.setting.count({ where: { key: { in: plans.migrationKeys() } } })).toBe(plans.migrationKeys().length);
      });
    } finally {
      env.CLIPPER_WORKER = was;
    }
    await withMode("inline", async () => {
      expect(plans.migrationKeys()).toContain(plans.CLIP_PLANS_KEY);
      await plans.ensurePlans();
      expect((await row("creator")).priceMinor).toBe(102900);
    });
  });

  test("once the clip pricing ran, all six preset buttons refuse with 409 CLIP_PRICING_APPLIED and change nothing", async () => {
    const preset = await import("../lib/billing/pricing-preset");
    await liveOn1203();
    expect(await preset.clipPricingLock()).toBeNull();
    await plans.migrateClipPlans();
    expect(await preset.clipPricingLock()).toBe(preset.CLIP_PRICING_LOCK);
    const before = JSON.stringify(await db.plan.findMany({ orderBy: { slug: "asc" } }));
    const actor = { login: "admin-test", role: "owner" } as never;
    const calls = [
      () => preset.applyPricingPreset(actor, {}), () => preset.undoPricingPreset(actor),
      () => preset.applyPricingRevision(actor), () => preset.undoPricingRevision(actor),
      () => preset.applyPricingRevision3(actor), () => preset.undoPricingRevision3(actor),
    ];
    for (const c of calls) {
      const e = await c().then(() => null, (x) => x);
      expect(e).toMatchObject({ status: 409, code: "CLIP_PRICING_APPLIED", message: preset.CLIP_PRICING_LOCK });
    }
    expect(JSON.stringify(await db.plan.findMany({ orderBy: { slug: "asc" } }))).toBe(before);
    expect(preset.CLIP_PRICING_LOCK).not.toMatch(/\u2014|\u2013/);
  });

  describe("crash-safe: started key, backup, steps, final marker", () => {
    async function seedOld() {
      await liveOn1203();
      await db.setting.create({ data: { key: policy.POLICY_KEY, value: JSON.stringify({ ...policy.DEFAULT_POLICY, intro: OLD_INTRO, version: "1" }) } });
      await db.setting.create({ data: { key: policy.ECONOMICS_KEY, value: JSON.stringify({ ...E, typicalCost: PRE_CLIP_COST.typicalCost, fullCost: PRE_CLIP_COST.fullCost }) } });
    }
    async function endState() {
      const rows = await db.plan.findMany({ where: { slug: { in: Object.keys(plans.PLANS_1366) } }, orderBy: { slug: "asc" }, select: { slug: true, clipMinutes: true, priceMinor: true, yearlyMinor: true, features: true } });
      const value = async (key: string) => JSON.parse((await db.setting.findUniqueOrThrow({ where: { key } })).value);
      const { updatedAt: _u, ...pol } = await value(policy.POLICY_KEY);
      const { at: _a, ...backup } = await value(plans.CLIP_BACKUP_KEY);
      return { rows, pol, eco: await value(policy.ECONOMICS_KEY), backup };
    }
    const crashAt = (stage: string) => plans.migrateClipPlans((s) => { if (s === stage) throw new Error(`crash at ${s}`); }).then(() => "finished", (e: Error) => e.message);
    const ageStarted = () => db.setting.update({ where: { key: plans.CLIP_STARTED_KEY }, data: { value: new Date(Date.now() - 3 * 60_000).toISOString() } });

    for (const stage of ["backup", "creator.priceMinor", "subs.policy"]) {
      test(`a crash at ${stage} is finished by the next run, ending exactly like a clean run`, async () => {
        const preset = await import("../lib/billing/pricing-preset");
        await seedOld();
        await plans.migrateClipPlans();
        const clean = await endState();

        await seedOld();
        expect(await crashAt(stage)).toBe(`crash at ${stage}`);
        expect(await db.setting.findUnique({ where: { key: plans.CLIP_PLANS_KEY } })).toBeNull();
        expect(await db.setting.findUnique({ where: { key: plans.CLIP_STARTED_KEY } })).not.toBeNull();
        expect(await preset.clipPricingLock()).toBe(preset.CLIP_PRICING_LOCK);
        if (stage === "creator.priceMinor") {
          expect((await row("creator")).priceMinor).toBe(102900);
          expect((await row("studio")).priceMinor).toBe(149900);
        }
        await plans.migrateClipPlans();
        expect(await db.setting.findUnique({ where: { key: plans.CLIP_PLANS_KEY } })).toBeNull();

        await ageStarted();
        await plans.migrateClipPlans();
        expect(await db.setting.findUnique({ where: { key: plans.CLIP_PLANS_KEY } })).not.toBeNull();
        expect(await endState()).toEqual(clean);
        expect(clean.backup.plans.creator).toMatchObject({ priceMinor: 97900, yearlyMinor: 979000, clipMinutes: 0 });
        expect(clean.backup.policy["pro-manager"]).toEqual({ INR: 279900, USD: 2700, EUR: 2700, GBP: 2200 });
        expect(clean.pol.version).toBe("2");
      });
    }

    test("an existing backup is never overwritten by a resumed run", async () => {
      await seedOld();
      expect(await crashAt("starter.priceMinor")).toBe("crash at starter.priceMinor");
      const first = (await db.setting.findUniqueOrThrow({ where: { key: plans.CLIP_BACKUP_KEY } })).value;
      await ageStarted();
      await plans.migrateClipPlans();
      expect((await db.setting.findUniqueOrThrow({ where: { key: plans.CLIP_BACKUP_KEY } })).value).toBe(first);
      expect(JSON.parse(first).plans.starter.priceMinor).toBe(37900);
    });

    test("an admin's 0 clip minutes set after the migration survives a restart", async () => {
      await liveOn1203();
      await plans.migrateClipPlans();
      await db.plan.update({ where: { slug: "creator" }, data: { clipMinutes: 0 } });
      await withMode("inline", async () => {
        await plans.ensurePlans();
        await plans.migrateClipPlans();
      });
      expect((await row("creator")).clipMinutes).toBe(0);
      expect((await row("studio")).clipMinutes).toBe(240);
      await db.plan.update({ where: { slug: "creator" }, data: { clipMinutes: 180 } });
    });
  });

  test("withoutClipCost reverts only seeds still at the new default", () => {
    const off = withoutClipCost({ ...E, typicalCost: { ...E.typicalCost, creator: 300 } });
    expect(off.typicalCost).toMatchObject({ starter: 76.5, creator: 300, "pro-manager": 798.58 });
    expect(off.fullCost["pro-manager"]).toBe(1748.17);
  });
});

describe("economics floors for the new seeds", () => {
  test("starter 284, creator 842, pro-manager 2953 INR; every new price clears its floor", () => {
    const f = (plan: string, currency = "INR", interval: "month" | "year" = "month") => floorMinor({ plan, currency, interval, econ: E });
    expect(f("starter")).toBe(28400);
    expect(f("creator")).toBe(84200);
    expect(f("pro-manager")).toBe(295300);
    for (const [slug, c] of Object.entries(plans.PLANS_1366)) if (slug !== "studio") expect(c.priceMinor![1]).toBeGreaterThanOrEqual(f(slug));
    for (const [slug, curs] of Object.entries(plans.INTRO_1366)) for (const [cur, [, to]] of Object.entries(curs)) expect(to).toBeGreaterThanOrEqual(f(slug, cur));
    expect(E.rates.clip_render).toBe(0.0009);
    expect(E.typicalUsage["pro-manager"].clipMinutes).toBe(240);
  });

  test("pro-manager first-time USD 2900 is accepted, 2700 is refused under its floor", async () => {
    await db.setting.deleteMany({ where: { key: { in: [policy.POLICY_KEY, policy.ECONOMICS_KEY] } } });
    policy.clearPolicyCache();
    // The live Plan.prices (CONTRACT-1366), so no first-time price sits over its returning price.
    const live: Record<string, Record<string, number>> = { starter: { USD: 900, EUR: 900, GBP: 800 }, creator: { USD: 1900, EUR: 1900, GBP: 1600 }, "pro-manager": { USD: 4900, EUR: 4900, GBP: 4200 } };
    for (const [slug, prices] of Object.entries(live)) await db.plan.update({ where: { slug }, data: { prices: JSON.stringify(prices) } });
    const base = await policy.getPolicy();
    const at = (usd: number) => ({ intro: { ...base.intro, "pro-manager": { ...base.intro["pro-manager"], USD: usd } } });
    const bad = await policy.savePolicy(at(2700), "admin-test");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.some((e) => e.field === "intro.pro-manager.USD")).toBe(true);
    expect((await policy.savePolicy(at(2900), "admin-test")).ok).toBe(true);
    await db.setting.deleteMany({ where: { key: { in: [policy.POLICY_KEY, policy.POLICY_PREV_KEY] } } });
    policy.clearPolicyCache();
  });
});

const user = async () => {
  n++;
  return db.user.create({ data: { name: `Clip ${n}`, email: `r1366cp-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
};
async function grant(userId: string, email: string, planSlug: string, endsAt = new Date(Date.now() + 30 * DAY)) {
  const p = await row(planSlug);
  return db.planGrant.create({ data: { userId, email, planId: p.id, source: "admin", status: "active", startsAt: new Date(Date.now() - DAY), endsAt } });
}
let tiny: string;
async function tinyPlan() {
  tiny ??= (await db.plan.upsert({ where: { slug: "clip-test-1366" }, update: {}, create: { slug: "clip-test-1366", name: "Clip test", priceMinor: 1000000, currency: "INR", interval: "month", features: "[]", clipMinutes: 10, state: "hidden" } })).slug;
  return tiny;
}
const job = (ownerId: string, durationSec: number | null) => db.clipJob.create({ data: { ownerId, durationSec } });

describe("allowance", () => {
  test("minutesFor rounds a source video up to whole minutes, at least 1", () => {
    expect([null, undefined, 0, -5, Number.NaN, 1, 59, 60, 61, 420, 421].map((s) => minutesFor(s as number | null))).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 7, 8]);
    expect(resetDay("2027-01-01T00:00:00.000Z")).toBe("1 Jan");
  });

  test("the sentence for each state, no em-dashes", () => {
    const a: ClipAllowance = { limit: 60, used: 57, left: 3, period: "2026-12", resetsAt: "2027-01-01T00:00:00.000Z", planSlug: "starter", planName: "Starter", upgrade: { slug: "creator", name: "Creator", clipMinutes: 180 } };
    const q = serverClipsOf(a, { rendererOn: true, job: { durationSec: 420, clipMinutes: 0 } });
    expect(q).toMatchObject({ state: "quota", need: 7, held: false });
    expect(q.line).toBe("This 7 minute video needs 7 of your 3 clip minutes left this month. The meter resets on 1 Jan. Creator has 180 clip minutes a month.");
    expect(serverClipsOf(a, { rendererOn: true, job: { durationSec: 420, clipMinutes: 7 } })).toMatchObject({ state: "on", need: 7, held: true });
    expect(serverClipsOf(a, { rendererOn: false }).state).toBe("off");
    expect(serverClipsOf({ ...a, limit: 0, left: 0, used: 0, planName: "Free" }, { rendererOn: true }).state).toBe("plan");
    expect(serverClipsOf(a, { rendererOn: true })).toMatchObject({ state: "on", need: 0, line: "57 of 60 clip minutes used this month. The meter resets on 1 Jan." });
    for (const s of [q, serverClipsOf(a, { rendererOn: false })]) expect(s.line).not.toMatch(/\u2014|\u2013/);
  });

  test("Free has no server minutes; a grant of a paid plan gives its minutes; an expired grant takes them away", async () => {
    await plans.ensurePlans();
    const u = await user();
    const free = await allow.clipAllowance(u.id);
    expect(free).toMatchObject({ limit: 0, used: 0, left: 0 });
    expect(free.upgrade?.clipMinutes ?? 0).toBeGreaterThan(0);
    const j = await job(u.id, 300);
    const r = await allow.reserveClipMinutes(u.id, j.id);
    expect(r).toMatchObject({ ok: false, state: "plan" });
    if (!r.ok) {
      const e = allow.clipLimitError(r.clips);
      expect(e).toMatchObject({ status: 402, code: "CLIP_PLAN", message: r.clips.line });
    }
    const g = await grant(u.id, u.email, "creator");
    expect((await allow.clipAllowance(u.id)).limit).toBe(180);
    expect(await allow.reserveClipMinutes(u.id, j.id)).toEqual({ ok: true, minutes: 5, booked: true });
    expect(await allow.reserveClipMinutes(u.id, j.id)).toEqual({ ok: true, minutes: 5, booked: false });
    expect(await allow.clipAllowance(u.id)).toMatchObject({ limit: 180, used: 5, left: 175 });
    const view = await allow.serverClipsFor(u.id, true, { id: j.id, durationSec: 300, clipMinutes: 5, clipPeriod: null });
    expect(view).toMatchObject({ state: "on", held: true });
    await db.planGrant.update({ where: { id: g.id }, data: { endsAt: new Date(Date.now() - 1000) } });
    expect((await allow.clipAllowance(u.id)).limit).toBe(0);
    expect((await allow.serverClipsFor(u.id, true)).state).toBe("plan");
  });

  test("the same job booked twice at once books once", async () => {
    const u = await user();
    await grant(u.id, u.email, "creator");
    const j = await job(u.id, 600);
    const rs = await Promise.all([allow.reserveClipMinutes(u.id, j.id), allow.reserveClipMinutes(u.id, j.id), allow.reserveClipMinutes(u.id, j.id)]);
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(rs.filter((r) => r.ok && r.booked)).toHaveLength(1);
    expect((await allow.clipAllowance(u.id)).used).toBe(10);
    expect(await db.featureUse.count({ where: { userId: u.id, feature: "clip-minutes" } })).toBe(1);
  });

  test("two jobs that together pass the limit: exactly one wins", async () => {
    const u = await user();
    await grant(u.id, u.email, await tinyPlan());
    const [a, b] = await Promise.all([job(u.id, 7 * 60), job(u.id, 6 * 60)]);
    const rs = await Promise.all([allow.reserveClipMinutes(u.id, a.id), allow.reserveClipMinutes(u.id, b.id)]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const lost = rs.find((r) => !r.ok);
    expect(lost).toMatchObject({ ok: false, state: "quota" });
    const used = (await allow.clipAllowance(u.id)).used;
    expect(used === 7 || used === 6).toBe(true);
    const loser = rs[0].ok ? b : a;
    expect((await db.clipJob.findUniqueOrThrow({ where: { id: loser.id } })).clipMinutes).toBe(0);
    if (lost && !lost.ok) expect(allow.clipLimitError(lost.clips)).toMatchObject({ status: 402, code: "CLIP_QUOTA" });
  });

  test("the meter resets with the UTC calendar month; a job holding minutes stays free in the next month", async () => {
    const u = await user();
    await grant(u.id, u.email, await tinyPlan(), new Date(Date.now() + 90 * DAY));
    const jan = new Date(Date.UTC(2027, 0, 15, 12));
    const feb = new Date(Date.UTC(2027, 1, 1, 0, 0, 1));
    const a = await job(u.id, 10 * 60);
    expect(await allow.reserveClipMinutes(u.id, a.id, jan)).toEqual({ ok: true, minutes: 10, booked: true });
    expect(await allow.clipAllowance(u.id, jan)).toMatchObject({ used: 10, left: 0, period: "2027-01", resetsAt: "2027-02-01T00:00:00.000Z" });
    const b = await job(u.id, 60);
    expect(await allow.reserveClipMinutes(u.id, b.id, jan)).toMatchObject({ ok: false, state: "quota" });
    expect(await allow.clipAllowance(u.id, feb)).toMatchObject({ used: 0, left: 10, period: "2027-02" });
    expect(await allow.reserveClipMinutes(u.id, a.id, feb)).toEqual({ ok: true, minutes: 10, booked: false });
    expect(await allow.reserveClipMinutes(u.id, b.id, feb)).toEqual({ ok: true, minutes: 1, booked: true });
    expect((await db.clipJob.findUniqueOrThrow({ where: { id: b.id } })).clipPeriod).toBe("2027-02");
  });

  test("release gives minutes back only when nothing of the job ever rendered", async () => {
    const u = await user();
    await grant(u.id, u.email, "creator");
    const [a, b, c] = await Promise.all([job(u.id, 120), job(u.id, 180), job(u.id, 240)]);
    for (const j of [a, b, c]) expect((await allow.reserveClipMinutes(u.id, j.id)).ok).toBe(true);
    expect((await allow.clipAllowance(u.id)).used).toBe(9);
    await db.generatedClip.create({ data: { jobId: b.id, ownerId: u.id, start: 0, end: 30, title: "b", renderStatus: "rendered", renderedAt: new Date() } });
    await db.clipEvent.create({ data: { jobId: c.id, ownerId: u.id, type: "render_rendered" } });
    expect(await allow.releaseClipMinutes(u.id, a.id)).toBe(true);
    expect(await allow.releaseClipMinutes(u.id, a.id)).toBe(false);
    expect(await allow.releaseClipMinutes(u.id, b.id)).toBe(false);
    expect(await allow.releaseClipMinutes(u.id, c.id)).toBe(false);
    expect(await db.clipJob.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ clipMinutes: 0, clipPeriod: null });
    expect((await allow.clipAllowance(u.id)).used).toBe(7);
    // A deleted job that rendered keeps its minutes: the ledger belongs to the account.
    await db.clipJob.delete({ where: { id: b.id } });
    expect((await allow.clipAllowance(u.id)).used).toBe(7);
  });

  test("the allowance belongs to the owner: another account's job is not found", async () => {
    const [u, v] = await Promise.all([user(), user()]);
    const j = await job(u.id, 60);
    expect(await allow.reserveClipMinutes(v.id, j.id).then(() => 0, (e) => e.status)).toBe(404);
  });
});

describe("plan input and copy", () => {
  test("PlanInput takes whole clip minutes 0..100000; a PATCH without it leaves it alone", () => {
    expect(PlanInput.partial().parse({ clipMinutes: 60 }).clipMinutes).toBe(60);
    for (const bad of [-1, 1.5, 100_001]) expect(PlanInput.partial().safeParse({ clipMinutes: bad }).success).toBe(false);
    expect("clipMinutes" in parsePatch(PlanInput, { name: "Starter" })).toBe(false);
  });

  const cp = (o: Partial<CopyPlan>): CopyPlan => ({
    slug: "x", name: "X", note: "", features: [], state: "available", priceMinor: 0, currency: "INR", interval: "month", accountLimit: 0, storageMb: 1024,
    maxUploadMb: 100, postLimit: 3, postPeriod: "week", replyLimit: 10, aiCaptions: true, captionVideos: 3, burnCaptions: true, aiMonthly: 15, xPostLimit: -1,
    platformLimit: 3, analyticsDays: 30, uploadMonthlyMb: null, quotaPolicy: "storage", clipMinutes: 0, ...o,
  });
  const live = [
    cp({ slug: "free", name: "Free" }),
    cp({ slug: "starter", name: "Starter", priceMinor: 39900, clipMinutes: 60 }),
    cp({ slug: "creator", name: "Creator", priceMinor: 102900, clipMinutes: 180 }),
    cp({ slug: "studio", name: "Studio", priceMinor: 159900, clipMinutes: 240, state: "hidden" }),
    cp({ slug: "pro-manager", name: "Agency", priceMinor: 367900, clipMinutes: 600 }),
  ];

  test("one FAQ answer while a visible plan sells clips, none otherwise", () => {
    const a = clipAnswer(live);
    expect(a).toContain("A clip minute is one minute of the long video you upload.");
    expect(a).toContain("Each video counts once");
    expect(a).toContain("edits and re-renders of those clips are free");
    expect(a).toContain("Each month you get 60 minutes on Starter, 180 on Creator and 600 on Agency.");
    expect(a).toContain("On Free, Outlly still finds the moments worth posting and you export the clips from your browser tab."); // R1367: no "best" in public copy
    expect(a).not.toContain("Studio");
    expect(a).not.toMatch(/\u2014|\u2013|no Clipper/);
    const faqs = faqsFor([{ q: "Q", a: "A" }], live);
    expect(faqs.map((f) => f.q)).toEqual(["Q", CLIP_FAQ_Q]);
    const none = live.map((p) => ({ ...p, clipMinutes: 0 }));
    expect(clipAnswer(none)).toBe("");
    expect(faqsFor([{ q: "Q", a: "A" }], none)).toHaveLength(1);
  });

  test("Pip quotes each plan's clip minutes only while clips are sold", () => {
    expect(pricingBrief(live)).toContain("ready-to-post clips from 180 minutes of video a month");
    expect(pricingBrief(live)).toContain("no ready-to-post clips on the server; Outlly still finds the moments");
    expect(pricingBrief(live.map((p) => ({ ...p, clipMinutes: 0 })))).not.toContain("clips");
    expect(planLimits(live[1]).join(" ")).not.toContain("clips");
  });

  test("/llms.txt states the clip fact only when asked to", () => {
    expect(llmsText("https://outlly.com", { clips: true })).toContain("Ready-to-post clips");
    expect(llmsText("https://outlly.com")).not.toContain("Ready-to-post clips");
  });

  test("the Billing meter: minutes used, reset day, the paid-plan line at 0, hidden while nothing sells clips", () => {
    const a: ClipAllowance = { limit: 60, used: 14, left: 46, period: "2026-12", resetsAt: "2027-01-01T00:00:00.000Z", planSlug: "starter", planName: "Starter", upgrade: null };
    const m = clipsMeter(a, live);
    expect(m).toMatchObject({ key: "clips", label: "Clips" });
    expect(JSON.stringify(m)).toContain("14 of 60 minutes used this month");
    expect(JSON.stringify(m)).toContain("1 Jan");
    expect(JSON.stringify(clipsMeter({ ...a, limit: 0, used: 0, left: 0 }, live))).toContain("Ready-to-post clips are on paid plans");
    expect(clipsMeter(a, live.map((p) => ({ ...p, clipMinutes: 0 })) as never)).toBeNull();
  });
});
