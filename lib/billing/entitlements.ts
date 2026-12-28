import "server-only";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { HttpError } from "../http";
import { assertBudget, recordCost } from "../subscriptions/costs";
import { env } from "../env";
import { accessFor } from "./access";
import { fitsStorage, fmtBytes, storageFigures, type AccessSource } from "./access-core";
import { activeExtras, consumeCredit, creditsLeft, refundCredit } from "./topups";
import { normalizeTopups, type TopUpKind } from "./topups-core";
import { getConfig } from "../settings";
import { activeAiGrant } from "../ai/entitlements";
import { brandsBlock, fairUseCrossed, parsePerks, perkBlock, platformsBlock, type Perk } from "./plan-rules";
import { resolveAnchor, resolvePolicy, type CycleAnchor, type QuotaPolicy } from "../storage/quota-core";

export interface Entitlements {
  planSlug: string;
  planName: string;
  postLimit: number; // per postPeriod (UTC); 0 = unlimited
  postPeriod: "week" | "month";
  aiCaptions: boolean;
  seats: number;
  maxUploadMb: number; // 0 = server maximum
  replyLimit: number; // per week; 0 = unlimited
  captionVideos: number; // per month; 0 = unlimited
  burnCaptions: boolean;
  accountLimit: number; // connected accounts in total, several per platform; 0 = one per platform (1037)
  storageMb: number; // total storage across all files; 0 = no cap (1052)
  source: AccessSource; // where the winning plan comes from (1052): paid, gift, admin, referral or free
  accessEndsAt: Date | null; // when that source ends (null for Free)
  // 1096. Each 0 = not limited, perks null = every perk, so plans made before 1096 work as they did.
  platformLimit: number; // different platforms connected at once
  brandLimit: number; // accounts per platform (brands), plus extraBrands from packs
  extraBrands: number;
  extraSeats: number; // already included in `seats`
  xPostLimit: number; // posts to X per calendar month (UTC); 1112: -1 = X is not on this plan
  analyticsDays: number;
  fairUsePosts: number;
  perks: Perk[] | null;
  aiMonthly: number; // 1112: AI requests per calendar month (UTC); 0 = no monthly cap
  aiDaily: number; // 1112: AI requests per UTC day; 0 = the server default (AI_DAILY_LIMIT)
  // R1209 (lib/storage/quota.ts): null = the server default allowance, 0 = no monthly cap.
  uploadMonthlyMb: number | null;
  quotaPolicy: QuotaPolicy;
  cycleAnchor: CycleAnchor;
  accessId: string | null; // the subscription or grant row the plan comes from
  clipMinutes: number; // R1366: source minutes a month the server Clipper renders; 0 = not in this plan (lib/clipper/allowance.ts)
  agentRuns: number; // R1410: Outlly Agent workflows a month; 0 = the agent is not on this plan (lib/agent/access.ts)
  agentReplies: number; // R1410: automatic agent replies a month; 0 = no automatic replies
  editorExportP: number; // R1562: the Editor's tallest export (short side, px); 0 = the plan's default (lib/editor/doc-core.ts exportMaxP)
  editorMinutes: number; // R1564: Editor export minutes a month; 0 = the plan's default (lib/editor/export-minutes.ts editorMinutesFor)
}

/** Which limit a 402 is about, so the upgrade popup can say the right thing. */
export type LimitFeature = "posts" | "upload" | "replies" | "captions" | "burn" | "ai" | "seats" | "accounts" | "storage" | "platforms" | "brands" | "x" | "perk" | "intelligence";

const limit = (message: string, feature: LimitFeature) => new HttpError(402, message, "PLAN_LIMIT", { feature, upgrade: "/billing" });

const UNLIMITED: Omit<Entitlements, "planSlug" | "planName"> = { postLimit: 0, postPeriod: "month", aiCaptions: true, seats: 0, maxUploadMb: 0, replyLimit: 0, captionVideos: 0, burnCaptions: true, accountLimit: 0, storageMb: 0, source: "free", accessEndsAt: null, platformLimit: 0, brandLimit: 0, extraBrands: 0, extraSeats: 0, xPostLimit: 0, analyticsDays: 0, fairUsePosts: 0, perks: null, aiMonthly: 0, aiDaily: 0, uploadMonthlyMb: 0, quotaPolicy: "storage", cycleAnchor: "billing", accessId: null, clipMinutes: 0, agentRuns: 0, agentReplies: 0, editorExportP: 0, editorMinutes: 0 };

/**
 * What this account may do (1052): the best plan live right now across paid and gift subscriptions, admin
 * grants and referral rewards (lib/billing/access.ts), else the Free plan, else no limits.
 * R1225: computed once per request (React cache, like getCurrentUser). A studio page and the API calls it makes
 * asked this 2-3 times each (Settings: three times, 7 queries a time, measured); within one request the answer
 * cannot change, so the later asks share the first. Outside a request (sweeps, tests) it simply runs.
 */
export const entitlements = cache(entitlementsNow);
async function entitlementsNow(userId: string): Promise<Entitlements> {
  const [{ best }, extras] = await Promise.all([accessFor(userId), activeExtras(userId)]);
  if (!best) return { planSlug: "free", planName: "Free", ...UNLIMITED };
  const plan = best.plan;
  return {
    planSlug: plan.slug, planName: plan.name, postLimit: plan.postLimit, postPeriod: plan.postPeriod === "week" ? "week" : "month",
    aiCaptions: plan.aiCaptions, seats: plan.seats + extras.seats, maxUploadMb: plan.maxUploadMb, replyLimit: plan.replyLimit, captionVideos: plan.captionVideos, burnCaptions: plan.burnCaptions, accountLimit: plan.accountLimit ?? 0,
    storageMb: plan.storageMb ?? 0, source: best.source, accessEndsAt: best.endsAt,
    platformLimit: plan.platformLimit ?? 0, brandLimit: plan.brandLimit ?? 0, extraBrands: (plan.brandLimit ?? 0) > 0 ? extras.brands : 0, extraSeats: extras.seats,
    xPostLimit: plan.xPostLimit ?? 0, analyticsDays: plan.analyticsDays ?? 0, fairUsePosts: plan.fairUsePosts ?? 0, perks: parsePerks(plan.perks),
    aiMonthly: plan.aiMonthly ?? 0, aiDaily: plan.aiDaily ?? 0,
    uploadMonthlyMb: plan.uploadMonthlyMb ?? null, quotaPolicy: resolvePolicy(plan.quotaPolicy, plan.priceMinor > 0), cycleAnchor: resolveAnchor(plan.cycleAnchor), accessId: best.id ?? null,
    clipMinutes: plan.clipMinutes ?? 0,
    agentRuns: plan.agentRuns ?? 0, agentReplies: plan.agentReplies ?? 0,
    editorExportP: plan.editorExportP ?? 0,
    editorMinutes: plan.editorMinutes ?? 0,
  };
}

export const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
/** Monday 00:00 UTC of the current week. */
export const weekStart = (now = new Date()) => {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
};
export const periodStart = (p: "week" | "month", now = new Date()) => (p === "week" ? weekStart(now) : monthStart(now));

/** Stable key for a usage window: "2026-10" for months, "2026-W43" (ISO week) for weeks. */
export function periodKey(p: "week" | "month", now = new Date()) {
  if (p === "month") return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7)); // Thursday of this week decides the ISO year
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const thisPeriod = (p: "week" | "month") => (p === "week" ? "this week" : "this month");
const resetHint = (p: "week" | "month") => (p === "week" ? "wait until Monday" : "wait until the 1st");

/** Posts launched (published or scheduled) this period and what's left. Drafts are free. `left` is Infinity on unlimited plans. */
export async function postUsage(userId: string, now = new Date()) {
  const e = await entitlements(userId);
  const from = periodStart(e.postPeriod, now);
  // launchedAt is when the post was sent or booked; older rows only have createdAt.
  // Spent slots (FeatureUse "post"); the post count covers posts sent before slots existed. 1142: deleting a post
  // through Outlly (lib/posts/delete.ts) gives its slot back; a row removed any other way does not.
  // R1601: the posts one batch item was split into (separate times per platform) are one post: one per group.
  const launched = { userId, status: { not: "draft" }, OR: [{ launchedAt: { gte: from } }, { launchedAt: null, createdAt: { gte: from } }] };
  const [spent, legacy, groups] = await Promise.all([
    e.postLimit > 0 ? db.featureUse.count({ where: { userId, feature: "post", period: periodKey(e.postPeriod, now) } }) : 0,
    db.post.count({ where: { ...launched, splitGroup: null } }),
    db.post.findMany({ where: { ...launched, splitGroup: { not: null } }, distinct: ["splitGroup"], select: { splitGroup: true } }),
  ]);
  const used = Math.max(spent, legacy + groups.length);
  return { ...e, used, left: e.postLimit > 0 ? Math.max(0, e.postLimit - used) : Infinity };
}

/** Pure check, unit-tested: throws the upgrade message when the period's posts are used up. */
export function checkPostLimit(e: Pick<Entitlements, "postLimit" | "planName"> & { postPeriod?: "week" | "month" }, used: number) {
  const p = e.postPeriod ?? "month";
  if (e.postLimit > 0 && used >= e.postLimit)
    throw limit(`You've used all ${e.postLimit} posts on ${e.planName} ${thisPeriod(p)}. Upgrade to post more, or ${resetHint(p)}.`, "posts");
}

export async function assertCanPost(userId: string) {
  const u = await postUsage(userId);
  checkPostLimit(u, u.used);
  return u;
}

const isClash = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

/**
 * Race-safe slot: insert the use first, then count, and back out if the count is over. Whichever request looks
 * last sees every row that raced in, so the total can never pass `max`. (Two requests landing at the exact same
 * instant may both back out; that errs on the safe side and a retry goes through.)
 * `fresh:false` = this ref was already counted this period (a retry). `release()` gives the slot back.
 */
/** 1096: limit messages offer a top-up only when one is actually on sale for this kind. */
async function packOnSale(kind: TopUpKind) {
  try {
    const c = normalizeTopups(await getConfig("topups"));
    return c.enabled && c.packs.some((p) => p.kind === kind);
  } catch {
    return false;
  }
}

async function reserve(userId: string, feature: string, period: string, ref: string, max: number, onFull: () => HttpError, credit?: TopUpKind) {
  const key = ref.slice(0, 120);
  // Cheap look first, so an ordinary retry doesn't make Prisma log a unique-constraint error.
  if (await db.featureUse.findFirst({ where: { userId, feature, period, ref: key }, select: { id: true } })) return { fresh: false, release: async () => {} };
  let row: { id: string };
  try {
    row = await db.featureUse.create({ data: { userId, feature, period, ref: key }, select: { id: true } });
  } catch (err) {
    if (isClash(err)) return { fresh: false, release: async () => {} };
    throw err;
  }
  const release = async () => { await db.featureUse.deleteMany({ where: { id: row.id } }); };
  const n = await db.featureUse.count({ where: { userId, feature, period } });
  if (n > max) {
    // 1096: over the plan's allowance, a top-up pack pays for this one use (and gets it back on release).
    const pack = credit ? await consumeCredit(userId, credit) : null;
    if (!pack) {
      await release();
      throw onFull();
    }
    await db.featureUse.update({ where: { id: row.id }, data: { topUpId: pack } });
    return { fresh: true, release: async () => { await release(); await refundCredit(pack); } };
  }
  return { fresh: true, release };
}

/**
 * Spends one post for `postId` in the current period, before the launch claim. Same post again in the same
 * period (retry, reschedule) costs nothing; a failed post relaunched in a later period costs one there.
 * 1142: deleting the post in Outlly gives the slot back (releasePostSlot). Returns release() to call if the launch then fails.
 */
export async function spendPost(userId: string, postId: string, now = new Date()) {
  const [u, ref] = await Promise.all([postUsage(userId, now), postSlotRef(postId)]);
  if (u.postLimit <= 0) {
    // 1096: "unlimited" plans with a fair-use line never block; crossing it once a period tells the admin.
    if (fairUseCrossed(u.fairUsePosts, u.used, u.used + 1)) {
      const { adminEvent } = await import("../admin/route");
      await adminEvent("fair_use", `Fair use passed on ${u.planName}`, `An account passed ${u.fairUsePosts} posts this ${u.postPeriod}. Nothing was blocked.`, `/admin/users/${encodeURIComponent(userId)}`);
    }
    return { fresh: false, release: async () => {} };
  }
  const p = u.postPeriod;
  const full = () => limit(`You've used all ${u.postLimit} posts on ${u.planName} ${thisPeriod(p)}. Upgrade to post more, or ${resetHint(p)}.`, "posts");
  // Posts sent before slots existed still count (legacy), so the room left is postLimit minus those.
  const legacyOnly = Math.max(0, u.used - (await db.featureUse.count({ where: { userId, feature: "post", period: periodKey(p, now) } })));
  return reserve(userId, "post", periodKey(p, now), ref, Math.max(0, u.postLimit - legacyOnly), full);
}

/** R1601: what a post's slot is spent on: the post, or the group it was split into (its parts share one slot). */
export const splitRef = (group: string) => `split:${group}`;
export async function postSlotRef(postId: string): Promise<string> {
  const g = (await db.post.findUnique({ where: { id: postId }, select: { splitGroup: true } }).catch(() => null))?.splitGroup;
  return g ? splitRef(g) : postId;
}

/** R1591: "no limit" for one file. Plain JSON number, so the client reads it as it reads any limit. */
export const NO_FILE_CAP = Number.MAX_SAFE_INTEGER;

/**
 * Largest file this account may upload, in bytes. R1591: no plan limits the size of one file any more; what binds is
 * the plan's storage (or monthly upload allowance), checked by reserveUpload. `mb` 0 = no per-file limit.
 * `proxyBytes` is the technical ceiling of the one path that streams a file through this server (MAX_UPLOAD_MB):
 * uploads from the studio go straight to the bucket and never meet it. `planLimited` stays for older clients: always false.
 */
export async function uploadLimitBytes(userId: string) {
  const e = await entitlements(userId);
  return { bytes: NO_FILE_CAP, mb: 0, planName: e.planName, planLimited: false as boolean, proxyBytes: env.MAX_UPLOAD_MB * 1024 * 1024, proxyMb: env.MAX_UPLOAD_MB };
}

/** R1591: no plan caps one file; only the server-streamed path has a technical ceiling (its caller checks proxyBytes). */
export async function assertUploadSize(userId: string, size: number) {
  const l = await uploadLimitBytes(userId);
  if (size > l.bytes) throw new HttpError(413, "That file is too big to upload.", "TOO_LARGE");
  return l;
}

/**
 * Bytes this account keeps in storage (1052): every file except failed or abandoned uploads. A direct upload
 * in progress counts at its declared size, so two tabs can't both squeeze into the last few MB.
 */
export async function storageUsedBytes(userId: string) {
  // R1209: sizeBytes is exact past 2 GiB; rows written before it only have size.
  const [exact, legacy] = await Promise.all([
    db.media.aggregate({ where: { userId, status: { not: "failed" }, sizeBytes: { not: null } }, _sum: { sizeBytes: true } }),
    db.media.aggregate({ where: { userId, status: { not: "failed" }, sizeBytes: null }, _sum: { size: true } }),
  ]);
  return Number(exact._sum.sizeBytes ?? 0) + (legacy._sum.size ?? 0);
}

/** The storage meter: "200 MB used, 300 MB remaining out of 500 MB". Same figures on every device. */
export async function storageUsage(userId: string) {
  const [e, used] = await Promise.all([entitlements(userId), storageUsedBytes(userId)]);
  return { planName: e.planName, planSlug: e.planSlug, storageMb: e.storageMb, ...storageFigures(used, e.storageMb) };
}

/**
 * Refuses a file that doesn't fit the plan's total storage. After a downgrade the files already stored stay,
 * but nothing new goes in while usage is over the new allowance.
 */
export async function assertStorage(userId: string, incoming: number) {
  const u = await storageUsage(userId);
  if (fitsStorage(u.usedBytes, u.storageMb, incoming)) {
    await recordCost({ userId, category: "storage", units: incoming / 1e9 }); // 1147: GB-month (never throws)
    return u;
  }
  if (u.over) throw limit(`You're using ${fmtBytes(u.usedBytes)} of the ${fmtBytes(u.limitBytes)} on ${u.planName}, so new uploads are paused. Your files are safe. Delete some, or upgrade for more room.`, "storage");
  throw limit(`This file is ${fmtBytes(incoming)} and ${u.planName} has ${fmtBytes(u.remainingBytes)} of storage left. Delete some files, or upgrade for more room.`, "storage");
}

export async function assertAiCaptions(userId: string) {
  const e = await entitlements(userId);
  if (!e.aiCaptions) throw limit(`AI captions aren't part of ${e.planName}. Upgrade in Billing, or type your captions yourself.`, "ai");
  return e;
}

/** Inbox replies this week, and what's left. */
export async function replyUsage(userId: string, now = new Date()) {
  const e = await entitlements(userId);
  const used = e.replyLimit > 0 ? await db.featureUse.count({ where: { userId, feature: "reply", period: periodKey("week", now) } }) : 0;
  return { ...e, used, left: e.replyLimit > 0 ? Math.max(0, e.replyLimit - used) : Infinity };
}

export async function assertCanReply(userId: string) {
  const u = await replyUsage(userId);
  if (u.replyLimit > 0 && u.used >= u.replyLimit)
    throw limit(`You've sent all ${u.replyLimit} replies on ${u.planName} this week. Your allowance resets Monday at 00:00 UTC. Check Billing to compare plans.`, "replies");
  return u;
}

/** Holds one reply slot before sending; call release() if the reply fails or doesn't count (practice account). */
export async function reserveReply(userId: string, ref: string, now = new Date()) {
  const e = await entitlements(userId);
  if (e.replyLimit <= 0) return { ...e, left: Infinity, release: async () => {} };
  const r = await reserve(userId, "reply", periodKey("week", now), ref, e.replyLimit, () =>
    limit(`You've sent all ${e.replyLimit} replies on ${e.planName} this week. Your allowance resets Monday at 00:00 UTC. Check Billing to compare plans.`, "replies"),
  );
  const used = await db.featureUse.count({ where: { userId, feature: "reply", period: periodKey("week", now) } });
  return { ...e, left: Math.max(0, e.replyLimit - used), release: r.release };
}

/** Counts one use. `ref` makes it idempotent: the same ref in the same period is counted once. */
export async function recordUse(userId: string, feature: "reply" | "captions", ref: string, now = new Date()) {
  const period = periodKey(feature === "reply" ? "week" : "month", now);
  await db.featureUse.create({ data: { userId, feature, period, ref: ref.slice(0, 120) } }).catch((err) => {
    if (!isClash(err)) throw err; // unique clash = already counted; anything else must not pass silently
  });
}

/**
 * Audio chunks (~1 min each) a capped plan may transcribe per allowed video, re-runs included. 1112: 4, so a
 * plan's videos average up to 4 minutes of audio (Shorts and Reels run 1 to 3); was 15.
 */
export const CHUNKS_PER_CAPTION_VIDEO = 4;

/**
 * Videos with AI captions this month. One video (ref) can be transcribed in many chunks and re-run; it counts once.
 * Phase 3: AI captions on videos are transcription, so an Unlimited AI Access grant on "transcription" (or all) lifts the video cap.
 */
export async function captionUsage(userId: string, now = new Date()) {
  const [e, grant] = await Promise.all([entitlements(userId), activeAiGrant(userId, "transcription", now)]);
  if (grant) {
    const used = await db.featureUse.count({ where: { userId, feature: "captions", period: periodKey("month", now) } });
    return { ...e, aiCaptions: true, captionVideos: 0, used, credits: 0, left: Infinity, unlimited: true, unlimitedUntil: grant.expiresAt };
  }
  const [used, credits] = e.captionVideos > 0 ? await Promise.all([db.featureUse.count({ where: { userId, feature: "captions", period: periodKey("month", now) } }), creditsLeft(userId, "ai", now)]) : [0, 0];
  return { ...e, used, credits, left: e.captionVideos > 0 ? Math.max(0, e.captionVideos - used) + credits : Infinity, unlimited: false, unlimitedUntil: null as Date | null };
}

/**
 * Gate for AI captions on one video. Passes again for a video already counted this month.
 * Returns release(): call it when the transcription then fails, so a failed run doesn't use up the
 * chunk, nor the video slot when this chunk was the one that took it (1027).
 */
/** `chunkRef` (Phase 3) names one chunk of one run, so the same chunk re-sent in that run (a lost answer, a race) takes no second slot. */
export async function assertCaptionVideo(userId: string, ref: string, now = new Date(), chunkRef = "") {
  // Phase 3: a grant covering transcription skips the plan gate and the monthly video and chunk caps. Size, type
  // and rate limits stay in the route; the per-call AI quota is decided by chargeAi with feature "transcription".
  if (await activeAiGrant(userId, "transcription", now)) return { ...(await entitlements(userId)), unlimited: true, release: async () => {} };
  const e = await assertAiCaptions(userId);
  if (e.captionVideos <= 0) return { ...e, release: async () => {} };
  const period = periodKey("month", now);
  const key = ref.slice(0, 120) || "unknown";
  const seen = await db.featureUse.findFirst({ where: { userId, feature: "captions", period, ref: key }, select: { id: true } });
  const sell = await packOnSale("ai");
  const full = () => limit(`${e.planName} includes AI captions on ${e.captionVideos} video${e.captionVideos === 1 ? "" : "s"} a month and you've used them. ${sell ? "Add a top-up, upgrade," : "Upgrade"} or type captions yourself.`, "captions");
  // The video ref comes from the browser (the clip isn't uploaded yet), so the audio itself is metered too:
  // every chunk takes a slot from a monthly budget the server owns. Reusing one ref can't stretch 2 videos into 20.
  // 1096: AI top-up packs widen the chunk budget by the videos they can still pay for.
  const extra = await creditsLeft(userId, "ai", now);
  const chunk = await reserve(userId, "caption-chunk", period, chunkRef ? `c:${chunkRef}`.slice(0, 120) : randomUUID(), (e.captionVideos + extra) * CHUNKS_PER_CAPTION_VIDEO, full);
  if (seen) return { ...e, release: chunk.release };
  let video: Awaited<ReturnType<typeof reserve>>;
  try {
    video = await reserve(userId, "captions", period, key, e.captionVideos, full, "ai");
  } catch (err) {
    await chunk.release();
    throw err;
  }
  return { ...e, release: async () => { await chunk.release(); await video.release(); } };
}

export async function assertBurnCaptions(userId: string) {
  const e = await entitlements(userId);
  if (!e.burnCaptions) throw limit(`Burning captions into the video is a paid feature. Upgrade to burn them in; on ${e.planName} you can still post with captions in the text.`, "burn");
  return e;
}

/**
 * Connected accounts (1037). Plans without an account limit keep one account per platform (reconnecting
 * replaces it). A multi-account plan keeps several per platform up to `accountLimit` in total.
 * Pure, so the rule is unit-tested: `others` = accounts already saved, not counting the one being (re)connected.
 */
export function checkAccounts(e: Pick<Entitlements, "accountLimit" | "planName">, others: number) {
  if (e.accountLimit > 0 && others >= e.accountLimit)
    throw limit(`${e.planName} includes ${e.accountLimit} connected accounts and they're all in use. Disconnect one, or upgrade to add more.`, "accounts");
}

/** Seats: invited + active members must stay within the owner's plan. */
export function checkSeats(e: Pick<Entitlements, "seats" | "planName">, taken: number) {
  if (taken >= e.seats)
    throw limit(e.seats === 0 ? `${e.planName} doesn't include team seats. Upgrade in Billing to invite people.` : `${e.planName} includes ${e.seats} seat${e.seats === 1 ? "" : "s"} and they're all taken. Remove someone or upgrade.`, "seats");
}

// ------------------------------------------------------------------ 1096

/** Free connects "any 3 platforms". Reconnecting one already in use is always fine. */
export function checkPlatforms(e: Pick<Entitlements, "platformLimit" | "planName">, connected: readonly string[], platform: string) {
  const m = platformsBlock(e, connected, platform);
  if (m) throw limit(m, "platforms");
}

/** 1112: a plan with xPostLimit -1 (Free) doesn't post to X at all. X bills per post, so Free can't carry it. */
export function checkX(e: Pick<Entitlements, "xPostLimit" | "planName">) {
  if (e.xPostLimit < 0) throw limit(`Posting to X isn't part of ${e.planName}. Upgrade to post to X, or untick X for this one.`, "x");
}

/** Brands: up to brandLimit (+ packs) accounts on each platform. */
export function checkBrands(e: Pick<Entitlements, "brandLimit" | "extraBrands" | "planName">, onPlatform: number, platform: string) {
  const m = brandsBlock(e, onPlatform, platform);
  if (m) throw limit(m, "brands");
}

/**
 * R1432: X post numbers are paid-plans-only. Per-post analytics is on every plan, but every X read is billed, so a
 * plan that posts to X (xPostLimit >= 0, never Free) and comes from paid, gift, admin or referral access carries it.
 */
export const xNumbersOn = (e: Pick<Entitlements, "source" | "xPostLimit">) => e.source !== "free" && e.xPostLimit >= 0;

export function checkPerkOn(e: Pick<Entitlements, "perks" | "planName">, perk: Perk) {
  const m = perkBlock(e, perk);
  if (m) throw limit(m, "perk");
}

/** Throws the upgrade popup when this account's plan doesn't include `perk`. */
export async function assertPerk(userId: string, perk: Perk) {
  const e = await entitlements(userId);
  checkPerkOn(e, perk);
  return e;
}

/** Posts to X this month (1096). X charges per post, so capped plans count every X destination sent. */
export async function xPostUsage(userId: string, now = new Date()) {
  const e = await entitlements(userId);
  const [used, credits] = e.xPostLimit > 0 ? await Promise.all([db.featureUse.count({ where: { userId, feature: "x-post", period: periodKey("month", now) } }), creditsLeft(userId, "x", now)]) : [0, 0];
  return { ...e, used, credits, left: e.xPostLimit > 0 ? Math.max(0, e.xPostLimit - used) + credits : e.xPostLimit < 0 ? 0 : Infinity };
}

/**
 * An X destination that failed for good gives its slot back (and the pack unit that paid for it, if any).
 * Sending it again counts again. Never throws: it runs inside the failure path.
 */
export async function releaseXPost(targetId: string) {
  try {
    const rows = await db.featureUse.findMany({ where: { feature: "x-post", ref: targetId.slice(0, 120) }, select: { id: true, topUpId: true } });
    for (const r of rows) {
      const gone = await db.featureUse.deleteMany({ where: { id: r.id } });
      if (gone.count === 1 && r.topUpId) await refundCredit(r.topUpId);
    }
  } catch (e) {
    console.error("[x-post release]", targetId, e);
  }
}

/**
 * Holds one X post per X destination (`refs` = target ids) for this month, before the launch claim. A
 * destination already counted this month costs nothing again (retry, reschedule). Past the plan's allowance
 * an X top-up pack pays. Returns release() to give back every slot this call took.
 */
/**
 * `now` = when the posts go out (the scheduled time, or now for Send now), so booking next month's calendar
 * uses next month's X allowance. After the launch claim wins, call settle(): a destination moved to another
 * month gives back the slot it held in the old one.
 */
export async function spendXPosts(userId: string, refs: string[], now = new Date()) {
  const none = { fresh: false, release: async () => {}, settle: async () => {} };
  if (!refs.length) return none;
  const e = await entitlements(userId);
  checkX(e);
  await assertBudget(userId, "x_post", now); // 1147: X API posts pause at 100% of the monthly cost budget
  if (e.xPostLimit <= 0) return none;
  const sell = await packOnSale("x");
  const full = () => limit(`${e.planName} includes ${e.xPostLimit} posts to X a month and they're used up. ${sell ? "Add an X top-up, upgrade," : "Upgrade"} or untick X for this one.`, "x");
  const held: Awaited<ReturnType<typeof reserve>>[] = [];
  try {
    for (const ref of refs) held.push(await reserve(userId, "x-post", periodKey("month", now), ref, e.xPostLimit, full, "x"));
  } catch (err) {
    for (const h of held) if (h.fresh) await h.release();
    throw err;
  }
  const period = periodKey("month", now);
  const keys = refs.map((r) => r.slice(0, 120));
  const fresh = held.filter((h) => h.fresh).length;
  const settle = async () => {
    if (fresh) await recordCost({ userId, category: "x_post", units: fresh }); // 1147: once the post really goes out (never throws)
    try {
      const stale = await db.featureUse.findMany({ where: { userId, feature: "x-post", ref: { in: keys }, period: { not: period } }, select: { id: true, topUpId: true } });
      for (const r of stale) {
        const gone = await db.featureUse.deleteMany({ where: { id: r.id } });
        if (gone.count === 1 && r.topUpId) await refundCredit(r.topUpId);
      }
    } catch (e) {
      console.error("[x-post settle]", e);
    }
  };
  return { fresh: held.some((h) => h.fresh), release: async () => { for (const h of held) if (h.fresh) await h.release(); }, settle };
}
