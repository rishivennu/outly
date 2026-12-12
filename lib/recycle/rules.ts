import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import type { SessionUser } from "../auth";
import { PLATFORM_META, isPlatform } from "../domain";
import { ownedPost, postView } from "../services";
import { entitlements } from "../billing/entitlements";
import { loadSlots, nextSlotFor, NO_SLOTS_REASON } from "../slots-server";
import { assertDocumentsOpen, featureOn } from "../release3";
import { postText } from "@/components/shared/TextTile";
import {
  RECYCLE_CLOSED,
  RECYCLE_DEFAULTS,
  RECYCLE_KEEP_DAYS,
  RECYCLE_PLATFORMS,
  RuleInput,
  RulePatch,
  firstRepeatAt,
  parsePlatforms,
  resumeAt,
  type RecycleStatus,
} from "./core";

/** R1447: what a creator hears while automatic reposting is switched off. */
export const REPEATS_OFF = "Repeats aren't open yet.";
export const FREE_WORDS = "Repeats are part of the paid plans.";
export const APPROVAL_WORDS = "Posts that need approval can't repeat on their own yet.";

export async function assertRepeatsOpen() {
  if (!(await featureOn("recycling"))) throw new HttpError(403, REPEATS_OFF, "FEATURE_OFF");
}

/** Free has no repeats; every paid plan has them. */
export const onPaidPlan = async (userId: string) => (await entitlements(userId)).planSlug !== "free";

const platformName = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);
type Source = Awaited<ReturnType<typeof ownedPost>>;

/** The destinations of a post that may repeat: live on a platform that is open for repeats, and not taken down. */
export function repeatable(src: Source, picked?: string[]) {
  return src.targets.filter((t) => RECYCLE_PLATFORMS.includes(t.platform) && t.platformStatus === "published" && !t.removedAt && (!picked || picked.includes(t.platform)));
}

/** Why a post can't repeat, or null when it can. Checked when a rule is made, and again (in run.ts) before each repeat. */
export function blockedReason(src: Source, picked?: string[]): string | null {
  if (src.requireApproval) return APPROVAL_WORDS;
  if (!repeatable(src, picked).length) {
    const closed = src.targets.map((t) => t.platform).find((p) => RECYCLE_CLOSED[p] && !RECYCLE_PLATFORMS.includes(p));
    return closed && !src.targets.some((t) => RECYCLE_PLATFORMS.includes(t.platform))
      ? `Repeats work for posts that are live on LinkedIn for now. ${platformName(closed)}: ${RECYCLE_CLOSED[closed]}`
      : "Repeats work for posts that are live on LinkedIn for now.";
  }
  return null;
}

const lastOut = (targets: { publishedAt: Date | null }[], fallback: Date | null) =>
  targets.reduce<Date | null>((a, t) => (t.publishedAt && (!a || t.publishedAt > a) ? t.publishedAt : a), null) ?? fallback;

const OPEN: RecycleStatus[] = ["active", "paused"];

/**
 * What the Repeat sheet shows for one post: the rule it already has, which destinations can repeat (and the closed
 * ones with why), whether the studio has queue times, and when the first repeat would be made.
 */
export async function repeatOptions(user: SessionUser, postId: string, now = new Date()) {
  const src = await ownedPost(user.id, postId);
  const [paid, slots, existing] = await Promise.all([onPaidPlan(user.id), loadSlots(user.id), db.recycleRule.findFirst({ where: { sourcePostId: src.id, status: { in: OPEN } }, orderBy: { createdAt: "desc" } })]);
  const can = repeatable(src);
  const firstAt = firstRepeatAt(now, lastOut(can, src.publishedAt), RECYCLE_DEFAULTS.everyWeeks);
  // Repeats are booked by the sweep with no workspace picked (run.ts), so on the studio's queue: preview that one too.
  const slot = slots.length ? (await nextSlotFor({ ...user, ws: null }, firstAt).catch(() => null))?.at ?? null : null;
  return {
    postId: src.id,
    title: src.title ?? "",
    platforms: src.targets.map((t) => ({
      platform: t.platform,
      open: can.some((c) => c.id === t.id),
      why: can.some((c) => c.id === t.id) ? null : RECYCLE_CLOSED[t.platform] && !RECYCLE_PLATFORMS.includes(t.platform) ? RECYCLE_CLOSED[t.platform] : t.removedAt ? "Taken down from the platform." : "Not live there.",
    })).sort((a, b) => Number(b.open) - Number(a.open)),
    blocked: !paid ? FREE_WORDS : blockedReason(src),
    hasSlots: slots.length > 0,
    lastOut: lastOut(can, src.publishedAt)?.toISOString() ?? null,
    firstSlot: slot,
    noCover: !!src.coverKey,
    rule: existing ? { id: existing.id, status: existing.status, everyWeeks: existing.everyWeeks, maxRuns: existing.maxRuns, runs: existing.runs, nextAt: existing.nextAt.toISOString() } : null,
  };
}

/** Sets a post repeating. The rule belongs to the studio; the person who made it is kept for the list. */
export async function createRule(user: SessionUser, raw: unknown, now = new Date()) {
  await assertRepeatsOpen();
  const b = RuleInput.parse(raw);
  if (!(await onPaidPlan(user.id))) throw new HttpError(402, FREE_WORDS, "PLAN");
  const src = await ownedPost(user.id, b.postId);
  const why = blockedReason(src, b.platforms);
  if (why) throw new HttpError(400, why, "NOT_REPEATABLE");
  if (src.format === "document") await assertDocumentsOpen();
  if (!(await loadSlots(user.id)).length) throw new HttpError(409, NO_SLOTS_REASON, "NO_QUEUE_SLOTS");
  const can = repeatable(src, b.platforms);
  const open = await db.recycleRule.findFirst({ where: { sourcePostId: src.id, status: { in: OPEN } }, select: { id: true } });
  if (open) throw new HttpError(409, "This post is already repeating. Change it in Repeats.", "ALREADY_REPEATING", { ruleId: open.id });
  const rule = await db.recycleRule.create({
    data: {
      userId: user.id,
      sourcePostId: src.id,
      everyWeeks: b.everyWeeks,
      maxRuns: b.maxRuns,
      platforms: JSON.stringify([...new Set(can.map((t) => t.platform))]),
      nextAt: firstRepeatAt(now, lastOut(can, src.publishedAt), b.everyWeeks),
      createdById: user.actor?.id ?? null,
    },
  });
  return rule;
}

async function ownedRule(user: SessionUser, id: string) {
  const rule = await db.recycleRule.findFirst({ where: { id, userId: user.id } });
  if (!rule) throw new HttpError(404, "We couldn't find that repeat.");
  // A teammate limited to some accounts only reaches rules on posts they can see.
  await ownedPost(user.id, rule.sourcePostId).catch(() => {
    throw new HttpError(404, "We couldn't find that repeat.");
  });
  return rule;
}

/** Pause, resume, stop, or change the gap and the count. Done and stopped rules are final. */
export async function changeRule(user: SessionUser, id: string, raw: unknown, now = new Date()) {
  const b = RulePatch.parse(raw);
  const rule = await ownedRule(user, id);
  if (rule.status === "done" || rule.status === "stopped") throw new HttpError(409, rule.status === "done" ? "This repeat has finished." : "This repeat was stopped. Set up a new one from Home.", "FINAL");
  const data: Record<string, unknown> = {};
  if (b.maxRuns !== undefined) {
    if (b.maxRuns < rule.runs) throw new HttpError(400, `It has already repeated ${rule.runs} ${rule.runs === 1 ? "time" : "times"}.`, "VALIDATION");
    data.maxRuns = b.maxRuns;
  }
  if (b.everyWeeks !== undefined) {
    data.everyWeeks = b.everyWeeks;
    // The gap counts from the last repeat (or the post itself), so a shorter gap never makes one at once by surprise.
    if (rule.lastRunAt) data.nextAt = firstRepeatAt(now, rule.lastRunAt, b.everyWeeks);
    else {
      const src = await ownedPost(user.id, rule.sourcePostId).catch(() => null);
      if (src) data.nextAt = firstRepeatAt(now, lastOut(repeatable(src, parsePlatforms(rule.platforms)), src.publishedAt), b.everyWeeks);
    }
  }
  if (b.status === "stopped") Object.assign(data, { status: "stopped", lockUntil: null });
  else if (b.status === "paused") Object.assign(data, { status: "paused", pausedReason: null });
  else if (b.status === "active" && rule.status === "paused") {
    await assertRepeatsOpen();
    if (!(await onPaidPlan(user.id))) throw new HttpError(402, FREE_WORDS, "PLAN");
    const src = await ownedPost(user.id, rule.sourcePostId);
    const why = blockedReason(src, parsePlatforms(rule.platforms));
    if (why) throw new HttpError(400, why, "NOT_REPEATABLE");
    if (!(await loadSlots(user.id)).length) throw new HttpError(409, NO_SLOTS_REASON, "NO_QUEUE_SLOTS");
    Object.assign(data, { status: "active", pausedReason: null, nextAt: resumeAt((data.nextAt as Date | undefined) ?? rule.nextAt, now) });
  }
  const max = (data.maxRuns as number | undefined) ?? rule.maxRuns;
  if (data.status !== "stopped" && rule.runs >= max) data.status = "done";
  if (!Object.keys(data).length) return rule;
  return db.recycleRule.update({ where: { id: rule.id }, data });
}

export type RepeatRow = {
  id: string;
  postId: string;
  title: string;
  thumb: string | null;
  words: string | null;
  platforms: string[];
  status: RecycleStatus;
  everyWeeks: number;
  maxRuns: number;
  runs: number;
  nextAt: string | null;
  lastPostId: string | null;
  pausedReason: string | null;
};

/** The Repeats page: open rules first (soonest next), then the finished ones, newest change first. */
export async function listRules(user: SessionUser, now = new Date()): Promise<RepeatRow[]> {
  const rows = await db.recycleRule.findMany({ where: { userId: user.id }, orderBy: [{ updatedAt: "desc" }], take: 100 });
  const out: RepeatRow[] = [];
  for (const r of rows) {
    const src = await ownedPost(user.id, r.sourcePostId).catch(() => null);
    if (!src) continue;
    const v = await postView(src);
    const status = r.status as RecycleStatus;
    out.push({
      id: r.id,
      postId: r.sourcePostId,
      title: src.title || src.hook?.split("\n")[0] || "Untitled",
      thumb: src.format === "text" || src.format === "document" ? null : (v.coverUrl ?? v.media?.thumbnailUrl ?? null),
      words: src.format === "text" ? postText(src) : null,
      platforms: parsePlatforms(r.platforms),
      status,
      everyWeeks: r.everyWeeks,
      maxRuns: r.maxRuns,
      runs: r.runs,
      nextAt: status === "active" || status === "paused" ? resumeAt(r.nextAt, now).toISOString() : null,
      lastPostId: r.lastPostId,
      pausedReason: r.pausedReason,
    });
  }
  const rank = (s: RecycleStatus) => (s === "active" ? 0 : s === "paused" ? 1 : 2);
  return out.sort((a, b) => rank(a.status) - rank(b.status) || (a.nextAt && b.nextAt ? a.nextAt.localeCompare(b.nextAt) : 0));
}

/** Finished and stopped rules leave the list RECYCLE_KEEP_DAYS after their last change (housekeeping, never fatal). */
export const pruneRules = (now = new Date()) =>
  db.recycleRule.deleteMany({ where: { status: { in: ["done", "stopped"] }, updatedAt: { lt: new Date(now.getTime() - RECYCLE_KEEP_DAYS * 86_400_000) } } }).then((r) => r.count);
