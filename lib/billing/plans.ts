import "server-only";
import { revalidatePath } from "next/cache";
import { db } from "../db";
import { autoRepliesOn, loadKeys } from "../social/keys";
import { cached, invalidate } from "../cache";
import { priceLabel, type Currency, type PublicPlan } from "./money";
import { localPrice, parsePrices } from "./currency";
import { parsePerks } from "./plan-rules";
import { env } from "../env";
import { clipMigrationHere } from "./clips-sold";
import { clearPolicyCache, ECONOMICS_KEY, POLICY_KEY } from "../subscriptions/policy";
import { DEFAULT_ECONOMICS, PRE_CLIP_COST } from "../subscriptions/economics";

const FREE_FEATURES = ["One workspace", "3 posts a week", "50 MB of storage", "Instagram Reels, YouTube Shorts and X", "AI captions on 2 videos a month", "10 inbox replies a week", "Scheduling, statuses and retries"];

/**
 * Total storage per plan (1052), in MB: everything the account has uploaded, across every device. Over it,
 * new uploads stop until files are deleted or the plan grows; nothing already uploaded is ever removed.
 */
export const STORAGE_MB: Record<string, number> = { free: 50, creator: 500, studio: 50 * 1024, "pro-manager": 100 * 1024 };
const STORAGE_MIGRATION_KEY = "migrate:storage-1052";
/** Feature lines 1052 rewrites, only while they still read what earlier versions shipped. */
const STORAGE_LINES: Record<string, { from?: string; to: string; after?: string; merge?: [string, string, string] }> = {
  free: { from: "Uploads up to 50 MB per file", to: "50 MB of storage" },
  creator: { from: "Uploads up to 500 MB", to: "500 MB of storage" },
  // Cards stay at 5 lines (1038): the new storage line takes the room of two lines folded into one.
  studio: { to: "50 GB of storage", after: "Everything in Creator", merge: ["Review links before publish", "Team roles", "Team roles and review links"] },
  "pro-manager": { to: "100 GB of storage", after: "Everything in Studio", merge: ["Up to 10 connected accounts", "5 team seats, access per account", "10 accounts, 5 team seats"] },
};

const SEED = [
  { slug: "free", name: "Free", priceMinor: 0, note: "What you get today", highlight: false, sortOrder: 0,
    postLimit: 3, postPeriod: "week", maxUploadMb: 50, replyLimit: 10, captionVideos: 2, burnCaptions: false, storageMb: STORAGE_MB.free, clipMinutes: 0,
    features: FREE_FEATURES },
  { slug: "creator", name: "Creator", priceMinor: 49900, note: "For one creator going faster", highlight: true, sortOrder: 1, storageMb: STORAGE_MB.creator, clipMinutes: 180,
    features: ["Everything in Free", "500 MB of storage", "Higher AI generation limits", "Longer analytics history", "Priority support"] },
  { slug: "studio", name: "Studio", priceMinor: 149900, note: "For a creator plus the people who help", highlight: false, sortOrder: 2, storageMb: STORAGE_MB.studio, clipMinutes: 240,
    features: ["Everything in Creator", "50 GB of storage", "Multiple workspaces", "Shared media library", "Team roles and review links"] },
];

/**
 * Pro (1037, named "Pro Multi-Account Manager" until 1038): for people running several accounts. Added to
 * existing databases by a one-time migration, so an admin who later edits or hides it is never overwritten.
 */
export const PRO_MANAGER = {
  slug: "pro-manager", name: "Pro", priceMinor: 249900, note: "For agencies and managers", highlight: false, sortOrder: 3,
  seats: 5, accountLimit: 10, prices: { USD: 2900 }, storageMb: STORAGE_MB["pro-manager"], clipMinutes: 600,
  features: ["Everything in Studio", "100 GB of storage", "10 accounts, 5 team seats", "Bulk schedule across accounts", "Client reports and spike alerts"],
};
const PRO_MIGRATION_KEY = "migrate:pro-manager-1037";
/** What 1037 shipped, so the 1038 rename only touches rows nobody has edited since. */
const PRO_1037 = {
  name: "Pro Multi-Account Manager", note: "For managers running 5 or more accounts",
  features: ["Everything in Studio", "Up to 10 connected accounts", "Switch profiles in one tap", "Bulk schedule across accounts", "Per-account team access", "Combined analytics with drilldown", "PDF and CSV client reports", "Spike and failed-post alerts"],
};
const PRO_RENAME_KEY = "migrate:pro-rename-1038";

const proRow = () => ({ ...PRO_MANAGER, currency: "INR", interval: "month", features: JSON.stringify(PRO_MANAGER.features), prices: JSON.stringify(PRO_MANAGER.prices) });

const FREE_MIGRATION_KEY = "migrate:free-limits-1026";

const BASE_MIGRATION_KEYS = [FREE_MIGRATION_KEY, PRO_MIGRATION_KEY, PRO_RENAME_KEY, STORAGE_MIGRATION_KEY];
export const CLIP_PLANS_KEY = "migrate:clip-plans-1366";
/** R1366: the clip-plans migration is only expected where it may run (clipMigrationHere); otherwise the settled check would never settle. */
export const migrationKeys = () => (clipMigrationHere() ? [...BASE_MIGRATION_KEYS, CLIP_PLANS_KEY] : BASE_MIGRATION_KEYS);
let ensuring: Promise<void> | null = null;
/**
 * R1225: once an instance has seen the plans seeded and every migration marked, that cannot un-happen on its own, so
 * the two-query check is skipped for SETTLED_MS. Production only: dev and the tests delete markers to re-run migrations.
 */
let settledAt = 0;
const SETTLED_MS = 10 * 60_000;

/**
 * Seeds plans on an empty database and runs the one-time migrations. 1142: it runs on every free account's
 * entitlements read (several per Home render), so the common case is one round trip (the plan count and the four
 * migration markers read together) and calls made at the same moment share it.
 */
export function ensurePlans(): Promise<void> {
  if (process.env.NODE_ENV === "production" && Date.now() - settledAt < SETTLED_MS) return Promise.resolve();
  return (ensuring ??= ensurePlansNow().finally(() => (ensuring = null)));
}

async function ensurePlansNow() {
  const keys = migrationKeys();
  const [count, done] = await Promise.all([db.plan.count(), db.setting.count({ where: { key: { in: keys } } })]);
  if (count > 0 && done === keys.length) {
    settledAt = Date.now();
    return;
  }
  if (count > 0) {
    await migrateFreeLimits();
    await migrateProManager();
    await migrateProRename();
    await migrateStorage();
    if (clipMigrationHere()) await migrateClipPlans();
    return;
  }
  // upsert so two processes seeding at once can't collide on the unique slug
  for (const p of SEED) await db.plan.upsert({ where: { slug: p.slug }, update: {}, create: { ...p, currency: "INR", interval: "month", features: JSON.stringify(p.features) } }).catch(() => {});
  await db.plan.upsert({ where: { slug: PRO_MANAGER.slug }, update: {}, create: proRow() }).catch(() => {});
  await db.setting.create({ data: { key: PRO_MIGRATION_KEY, value: new Date().toISOString() } }).catch(() => {});
  await db.setting.create({ data: { key: PRO_RENAME_KEY, value: new Date().toISOString() } }).catch(() => {});
  // A fresh database is seeded with the current limits already, so the one-time migration is marked done here.
  // Otherwise the first ensurePlans() after seeding ran it and overwrote any Free limits an admin had set (1027).
  await db.setting.create({ data: { key: FREE_MIGRATION_KEY, value: new Date().toISOString() } }).catch(() => {});
  await db.setting.create({ data: { key: STORAGE_MIGRATION_KEY, value: new Date().toISOString() } }).catch(() => {});
  // CLIP_PLANS_KEY is not marked here: SEED carries the clip minutes but not the R1366 prices (the preset writes
  // those), so the migration still has to look at a fresh database once clips are sold.
}

/**
 * R1366 (CONTRACT-1366): server clips join the paid plans and prices move with the cost. Each value moves only
 * while it still reads exactly what was live on 12-03 ([from, to]); clipMinutes only while it is 0.
 */
export const FEATURES_1366: Record<string, [string[], string[]]> = {
  starter: [
    ["Every platform, 1 brand", "45 posts a month, 15 to X", "AI captions on 25 videos a month", "60 AI requests a month, 5 GB of storage", "90 days of analytics and a weekly digest"],
    ["Every platform, 1 brand", "45 posts a month, 15 to X", "Ready-to-post clips from 60 min of video a month", "AI captions on 25 videos, 60 AI requests", "5 GB of storage, 90 days of analytics, weekly digest"],
  ],
  creator: [
    ["2 brands on every platform", "150 posts a month, 40 to X", "AI captions on 60 videos, in your voice", "200 AI requests a month, 25 GB of storage", "1 year of analytics, CSV export, 1 helper"],
    ["2 brands on every platform", "150 posts a month, 40 to X", "Ready-to-post clips from 180 min of video a month", "AI captions on 60 videos, in your voice", "200 AI requests, 25 GB, 1 year of analytics, 1 helper"],
  ],
  studio: [
    ["Everything in Creator", "50 GB of storage", "Multiple workspaces", "Shared media library", "Team roles and review links"],
    ["Everything in Creator", "Ready-to-post clips from 240 min of video a month", "50 GB of storage, multiple workspaces", "Shared media library", "Team roles and review links"],
  ],
  "pro-manager": [
    ["5 brands on every platform", "5 team seats with approvals", "600 posts a month, 150 to X", "AI captions on 200 videos, 600 AI requests", "2 years of analytics, client PDF reports, 100 GB"],
    ["5 brands, 5 team seats with approvals", "600 posts a month, 150 to X", "Ready-to-post clips from 600 min of video a month", "AI captions on 200 videos, 600 AI requests", "2 years of analytics, client PDF reports, 100 GB"],
  ],
};
export const PLANS_1366: Record<string, { clipMinutes: number; priceMinor?: [number, number]; yearlyMinor?: [number, number] }> = {
  starter: { clipMinutes: 60, priceMinor: [37900, 39900], yearlyMinor: [379000, 399000] },
  creator: { clipMinutes: 180, priceMinor: [97900, 102900], yearlyMinor: [979000, 1029000] },
  studio: { clipMinutes: 240, priceMinor: [149900, 159900] },
  "pro-manager": { clipMinutes: 600, priceMinor: [347900, 367900], yearlyMinor: [3479000, 3679000] },
};
export const INTRO_1366: Record<string, Record<string, [number, number]>> = {
  starter: { INR: [27900, 29900] },
  creator: { INR: [79900, 84900] },
  "pro-manager": { INR: [279900, 299900], USD: [2700, 2900], EUR: [2700, 2900], GBP: [2200, 2400] },
};
const sameList = (a: unknown, b: string[]) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);
const readJson = (s: string | null | undefined): unknown => {
  try { return s ? JSON.parse(s) : null; } catch { return null; }
};

export const CLIP_STARTED_KEY = `${CLIP_PLANS_KEY}:started`;
export const CLIP_BACKUP_KEY = `${CLIP_PLANS_KEY}:before`;
/** A run that has not finished by then is taken to have died with its process, and the next boot may take it over. */
const CLIP_TAKEOVER_MS = 2 * 60_000;

/** One runner at a time: a fresh `:started` row, or one left behind by a run that died. */
async function claimClipRun(): Promise<boolean> {
  const now = new Date().toISOString();
  if (await db.setting.create({ data: { key: CLIP_STARTED_KEY, value: now } }).then(() => true, () => false)) return true;
  const s = await db.setting.findUnique({ where: { key: CLIP_STARTED_KEY } });
  if (!s) return false;
  const at = Date.parse(s.value);
  if (Number.isFinite(at) && Date.now() - at < CLIP_TAKEOVER_MS) return false;
  return (await db.setting.updateMany({ where: { key: CLIP_STARTED_KEY, value: s.value }, data: { value: now } })).count === 1;
}

type ClipBefore = { plans: Record<string, Record<string, unknown>>; policy: Record<string, Record<string, number>>; economics: Record<string, Record<string, number>> };
type ClipPlanStep = { slug: string; id: string; field: "clipMinutes" | "priceMinor" | "yearlyMinor" | "features"; from: number | string; to: number | string; was: unknown };
type ClipSettingStep = { key: string; from: string; to: string };

/** What is still at its 12-03 value, read fresh each run, so a resumed run only finds what the dead one left. */
async function clipSteps() {
  const before: ClipBefore = { plans: {}, policy: {}, economics: {} };
  const plan: ClipPlanStep[] = [];
  const settings: ClipSettingStep[] = [];
  for (const [slug, c] of Object.entries(PLANS_1366)) {
    const row = await db.plan.findUnique({ where: { slug }, select: { id: true, priceMinor: true, yearlyMinor: true, features: true, clipMinutes: true } });
    if (!row) continue;
    const add = (field: ClipPlanStep["field"], from: number | string, to: number | string, was: unknown = from) => {
      plan.push({ slug, id: row.id, field, from, to, was });
      (before.plans[slug] ??= {})[field] = was;
    };
    // An admin's 0 is safe: this only runs before the final marker, and the column is new, so 0 here means never set.
    if (row.clipMinutes === 0) add("clipMinutes", 0, c.clipMinutes);
    if (c.priceMinor && row.priceMinor === c.priceMinor[0]) add("priceMinor", c.priceMinor[0], c.priceMinor[1]);
    if (c.yearlyMinor && row.yearlyMinor === c.yearlyMinor[0]) add("yearlyMinor", c.yearlyMinor[0], c.yearlyMinor[1]);
    const f = FEATURES_1366[slug];
    if (f && sameList(readJson(row.features), f[0])) add("features", row.features, JSON.stringify(f[1]), f[0]);
  }

  // subs.policy: only intro prices still at their 12-03 value. No row = DEFAULT_POLICY.intro, which already has the new ones.
  const pol = await db.setting.findUnique({ where: { key: POLICY_KEY } });
  const p = readJson(pol?.value) as { intro?: Record<string, Record<string, number>>; version?: string } | null;
  if (pol && p && p.intro && typeof p.intro === "object") {
    let moved = false;
    for (const [slug, curs] of Object.entries(INTRO_1366))
      for (const [cur, [from, to]] of Object.entries(curs))
        if (p.intro[slug]?.[cur] === from) {
          p.intro[slug][cur] = to;
          (before.policy[slug] ??= {})[cur] = from;
          moved = true;
        }
    if (moved) settings.push({ key: POLICY_KEY, from: pol.value, to: JSON.stringify({ ...p, version: String((Number(p.version) || 0) + 1), updatedAt: new Date().toISOString(), updatedBy: CLIP_PLANS_KEY }) });
  }

  // subs.economics: cost seeds still at their pre-R1366 value move to the new ones.
  const eco = await db.setting.findUnique({ where: { key: ECONOMICS_KEY } });
  const e = readJson(eco?.value) as Record<string, unknown> | null;
  if (eco && e) {
    let moved = false;
    for (const group of ["typicalCost", "fullCost"] as const) {
      const g = e[group] as Record<string, number> | undefined;
      if (!g || typeof g !== "object") continue;
      for (const [slug, old] of Object.entries(PRE_CLIP_COST[group]))
        if (g[slug] === old) {
          g[slug] = DEFAULT_ECONOMICS[group][slug];
          (before.economics[group] ??= {})[slug] = old;
          moved = true;
        }
    }
    if (moved) settings.push({ key: ECONOMICS_KEY, from: eco.value, to: JSON.stringify(e) });
  }
  return { before, plan, settings };
}

/**
 * Crash-safe order: `:started` (one runner), the backup if there is none yet (a resumed run keeps the first one, which
 * holds the true pre-migration values), the steps (each a compare-and-set on its old value), the final marker last.
 * `:started` without the marker is a run that died; the next boot finishes it. `stop` lets the tests crash it.
 */
export async function migrateClipPlans(stop?: (stage: string) => void) {
  if (await db.setting.findUnique({ where: { key: CLIP_PLANS_KEY }, select: { key: true } })) return;
  if (!(await claimClipRun())) return;
  const { before, plan, settings } = await clipSteps();
  await db.setting.create({ data: { key: CLIP_BACKUP_KEY, value: JSON.stringify({ at: new Date().toISOString(), ...before }) } }).catch(() => {});
  stop?.("backup");
  for (const s of plan) {
    await db.plan.updateMany({ where: { id: s.id, [s.field]: s.from }, data: { [s.field]: s.to } });
    stop?.(`${s.slug}.${s.field}`);
  }
  for (const s of settings) {
    await db.setting.updateMany({ where: { key: s.key, value: s.from }, data: { value: s.to } });
    stop?.(s.key);
  }
  await db.setting.create({ data: { key: CLIP_PLANS_KEY, value: new Date().toISOString() } }).catch(() => {});
  clearPolicyCache();
  invalidate("plans:");
  invalidate("faq:");
}

/** The storage line a feature list should have (pure, tested). Leaves a list an admin rewrote alone. */
export function storageFeatures(slug: string, features: string[]) {
  const l = STORAGE_LINES[slug];
  if (!l || features.includes(l.to)) return features;
  if (l.from) return features.includes(l.from) ? features.map((f) => (f === l.from ? l.to : f)) : features;
  const at = l.after ? features.indexOf(l.after) : -1;
  if (at < 0) return features;
  let out = [...features.slice(0, at + 1), l.to, ...features.slice(at + 1)];
  if (l.merge && out.includes(l.merge[0]) && out.includes(l.merge[1])) {
    const [a, b, into] = l.merge;
    out = out.filter((f) => f !== b).map((f) => (f === a ? into : f));
  }
  return out;
}

/** One-time (1052): existing plans get their storage allowance and the matching feature line. */
async function migrateStorage() {
  const key = STORAGE_MIGRATION_KEY;
  if (await db.setting.findUnique({ where: { key }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key, value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  for (const [slug, mb] of Object.entries(STORAGE_MB)) {
    const row = await db.plan.findUnique({ where: { slug }, select: { id: true, features: true, storageMb: true } });
    if (!row) continue;
    let list: string[] = [];
    try { list = JSON.parse(row.features); } catch { /* keep [] */ }
    const next = storageFeatures(slug, Array.isArray(list) ? list : []);
    await db.plan.update({ where: { id: row.id }, data: { ...(row.storageMb ? {} : { storageMb: mb }), features: JSON.stringify(next) } });
  }
  invalidate("plans:");
}

/** One-time: existing databases get the 2026-10 Free limits. Admin can change them afterwards in Pricing. */
async function migrateFreeLimits() {
  const key = FREE_MIGRATION_KEY;
  if (await db.setting.findUnique({ where: { key }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key, value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  await db.plan.updateMany({
    where: { slug: "free" },
    data: { postLimit: 3, postPeriod: "week", maxUploadMb: 50, replyLimit: 10, captionVideos: 2, burnCaptions: false, features: JSON.stringify(FREE_FEATURES) },
  });
  invalidate("plans:");
}

/** One-time (1037): existing databases get the Pro Multi-Account Manager plan. A slug already taken is left alone. */
async function migrateProManager() {
  const key = PRO_MIGRATION_KEY;
  if (await db.setting.findUnique({ where: { key }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key, value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  await db.plan.upsert({ where: { slug: PRO_MANAGER.slug }, update: {}, create: proRow() }).catch(() => {});
  invalidate("plans:");
}

/**
 * One-time (1038): "Pro Multi-Account Manager" becomes "Pro" with a shorter list. Each field changes only
 * while it still reads exactly what 1037 shipped, so anything an admin typed in Pricing is kept.
 */
async function migrateProRename() {
  const key = PRO_RENAME_KEY;
  if (await db.setting.findUnique({ where: { key }, select: { key: true } })) return;
  const won = await db.setting.create({ data: { key, value: new Date().toISOString() } }).then(() => true, () => false);
  if (!won) return;
  const where = { slug: PRO_MANAGER.slug };
  await db.plan.updateMany({ where: { ...where, name: PRO_1037.name }, data: { name: PRO_MANAGER.name } });
  await db.plan.updateMany({ where: { ...where, note: PRO_1037.note }, data: { note: PRO_MANAGER.note } });
  await db.plan.updateMany({ where: { ...where, features: JSON.stringify(PRO_1037.features) }, data: { features: JSON.stringify(PRO_MANAGER.features) } });
  invalidate("plans:");
}

type PlanRow = { id: string; slug: string; name: string; priceMinor: number; currency: string; interval: string; note: string; features: string; state: string; highlight: boolean; sortOrder: number; prices: string; yearlyMinor: number; postLimit: number; aiCaptions: boolean; seats: number; postPeriod: string; maxUploadMb: number; replyLimit: number; captionVideos: number; burnCaptions: boolean; accountLimit?: number; storageMb?: number; yearlyPrices?: string; platformLimit?: number; brandLimit?: number; xPostLimit?: number; analyticsDays?: number; fairUsePosts?: number; perks?: string; aiMonthly?: number; aiDaily?: number; uploadMonthlyMb?: number | null; quotaPolicy?: string; cycleAnchor?: string; clipMinutes?: number; agentRuns?: number; agentReplies?: number; editorExportP?: number; editorMinutes?: number };

export function toPublic(p: PlanRow): PublicPlan {
  let features: string[] = [];
  try {
    features = JSON.parse(p.features);
  } catch {}
  return {
    id: p.id, slug: p.slug, name: p.name, priceMinor: p.priceMinor, currency: p.currency, interval: p.interval, note: p.note,
    highlight: p.highlight, sortOrder: p.sortOrder, postLimit: p.postLimit, aiCaptions: p.aiCaptions, seats: p.seats,
    postPeriod: p.postPeriod === "week" ? "week" : "month", maxUploadMb: p.maxUploadMb ?? 0, replyLimit: p.replyLimit ?? 0, captionVideos: p.captionVideos ?? 0, burnCaptions: p.burnCaptions ?? true, accountLimit: p.accountLimit ?? 0, storageMb: p.storageMb ?? 0,
    features,
    prices: parsePrices(p.prices),
    yearlyMinor: p.yearlyMinor ?? 0,
    yearlyPrices: parsePrices(p.yearlyPrices ?? "{}"),
    platformLimit: p.platformLimit ?? 0, brandLimit: p.brandLimit ?? 0, xPostLimit: p.xPostLimit ?? 0, analyticsDays: p.analyticsDays ?? 0, fairUsePosts: p.fairUsePosts ?? 0,
    perks: parsePerks(p.perks ?? ""),
    aiMonthly: p.aiMonthly ?? 0, aiDaily: p.aiDaily ?? 0,
    uploadMonthlyMb: p.uploadMonthlyMb ?? null, quotaPolicy: p.quotaPolicy ?? "auto", cycleAnchor: p.cycleAnchor ?? "billing",
    clipMinutes: p.clipMinutes ?? 0,
    agentRuns: p.agentRuns ?? 0, agentReplies: p.agentReplies ?? 0,
    editorExportP: p.editorExportP ?? 0,
    editorMinutes: p.editorMinutes ?? 0,
    state: (["available", "soon", "hidden"].includes(p.state) ? p.state : "available") as PublicPlan["state"],
  };
}

/** Plans priced for one visitor currency. Same shape, so every card renders unchanged. */
export function inCurrency(plans: PublicPlan[], target: Currency): (PublicPlan & { converted: boolean; baseLabel: string })[] {
  return plans.map((p) => {
    const lp = localPrice(p, target);
    return { ...p, priceMinor: lp.priceMinor, currency: lp.currency, converted: lp.converted, baseLabel: priceLabel(p) };
  });
}

export async function listPlans(opts: { includeHidden?: boolean } = {}): Promise<PublicPlan[]> {
  // Shared by every visitor: one read per 10 s per instance, however many people load pricing.
  const all = await cached("plans:all", 10_000, async () => {
    await ensurePlans();
    const rows = await db.plan.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
    return rows.map(toPublic);
  });
  // R1455b: keyword auto-replies come with every paid plan while the admin switch is on (lib/auto-replies/access.ts
  // applies the same rule), so the cards, Billing, /pricing and Pip name them only then. 15 s config cache underneath.
  const keyword = await loadKeys().then(() => autoRepliesOn(), () => false);
  return all
    .filter((p) => opts.includeHidden || p.state !== "hidden")
    .map((p) => (keyword && p.priceMinor > 0 ? { ...p, keywordReplies: true } : p));
}

/**
 * R1352: the plans as the copy describes them (How it works, the FAQ, the help centre, Pip): visible plans, each file
 * limit as an upload meets it (the plan's own, 0 meaning the server maximum, never above it; uploadLimitBytes()).
 * Never throws: on a database error the copy falls back to its number-free text rather than failing the page.
 */
export async function copyPlans(): Promise<PublicPlan[]> {
  const plans = await listPlans().catch(() => [] as PublicPlan[]);
  // R1591: no plan limits the size of one file; storage (or the monthly allowance) is what the copy quotes.
  return plans.map((p) => ({ ...p, maxUploadMb: 0 }));
}

/** Every surface that shows a price. Called after any plan edit so the change is live on the next request. */
export function revalidatePricing() {
  invalidate("plans:");
  // R1352: the help centre's size answer is built from the plans (listFaq), so it follows an edit at once too.
  invalidate("faq:");
  for (const p of ["/", "/billing", "/help", "/admin/pricing"]) revalidatePath(p);
}
