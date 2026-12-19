import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { apiKeyUser } from "../auth";
import { PLATFORM_META, isPlatform } from "../domain";
import { ownedPost } from "../services";
import { copyPost } from "../posts/duplicate";
import { schedulePost } from "../posts/compose";
import { firstSwitchedOff, switchedOffRefusal } from "../social/switch";
import { DOCUMENTS_OFF, featureOn } from "../release3";
import { notify } from "../retention/notices";
import { FREE_WORDS, blockedReason, onPaidPlan, pruneRules, repeatable } from "./rules";
import { RECYCLE_LOCK_MS, nextRepeatAt, parsePlatforms, repeatTitle } from "./core";

/**
 * R1447: the sweep step that makes due repeats (app/api/cron/sweep, on the housekeeping slot, skipped when the heap is
 * under pressure). For each due rule, claimed with lockUntil so two sweeps never work on the same one:
 *   1. checks the plan, the post, its accounts, the platform and document switches and the file,
 *   2. reserves the run (RecycleCopy, unique per rule and run number), so a doubled or retried sweep can't book twice,
 *   3. copies the post (only the destinations that repeat) and books the copy into the next free queue slot as the
 *      studio owner, through the same schedulePost the composer and the API use (plan limits, platform rules), never "now",
 *   4. on any refusal deletes the copy, frees the run and pauses the rule with the reason, and tells the creator.
 */
export async function runDueRecycles(now = new Date(), opts: { limit?: number; budgetMs?: number; prune?: boolean } = {}) {
  if (!(await featureOn("recycling"))) return { off: true as const };
  const started = Date.now();
  const due = await db.recycleRule.findMany({
    where: { status: "active", nextAt: { lte: now }, OR: [{ lockUntil: null }, { lockUntil: { lt: now } }] },
    orderBy: { nextAt: "asc" },
    take: opts.limit ?? 20,
    select: { id: true, lockUntil: true },
  });
  const out = { booked: 0, paused: 0, done: 0, skipped: 0, pruned: 0 };
  for (const r of due) {
    if (Date.now() - started > (opts.budgetMs ?? 15_000)) break;
    const claim = await db.recycleRule.updateMany({ where: { id: r.id, status: "active", lockUntil: r.lockUntil }, data: { lockUntil: new Date(Date.now() + RECYCLE_LOCK_MS) } });
    if (claim.count !== 1) {
      out.skipped++;
      continue;
    }
    try {
      const res = await runOne(r.id, now);
      out[res]++;
    } catch (e) {
      console.error("[recycle] run", e);
      out.skipped++;
      // Try it again in an hour, so a rule that keeps failing never holds the front of the due list.
      await db.recycleRule.updateMany({ where: { id: r.id, status: "active" }, data: { nextAt: new Date(Date.now() + RETRY_MS) } }).catch(() => {});
    } finally {
      await db.recycleRule.updateMany({ where: { id: r.id }, data: { lockUntil: null } }).catch(() => {});
    }
  }
  if (opts.prune) out.pruned = await pruneRules(now).catch(() => 0);
  return out;
}

type Outcome = "booked" | "paused" | "done" | "skipped";
const RETRY_MS = 3600_000;
const name = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);

async function runOne(ruleId: string, now: Date): Promise<Outcome> {
  const rule = await db.recycleRule.findUnique({ where: { id: ruleId } });
  if (!rule || rule.status !== "active") return "skipped";
  if (rule.runs >= rule.maxRuns) {
    const d = await db.recycleRule.updateMany({ where: { id: rule.id, status: "active" }, data: { status: "done" } });
    return d.count ? "done" : "skipped";
  }
  const owner = await apiKeyUser(rule.userId, rule.userId);
  if (!owner) return "skipped"; // the account is going; its rules go with it
  const src = await ownedPost(rule.userId, rule.sourcePostId).catch(() => null);
  if (!src) return pause(rule, "The post is gone.");
  const title = src.title || src.hook?.split("\n")[0] || "Your post";
  if (!(await onPaidPlan(rule.userId))) return pause(rule, `${FREE_WORDS} This one waits until you upgrade.`, title);
  const picked = parsePlatforms(rule.platforms);
  const why = blockedReason(src, picked);
  if (why) return pause(rule, why, title);
  // Destinations whose account is still connected; none left means the creator has to reconnect first.
  const can = repeatable(src, picked);
  const accountIds = can.flatMap((t) => (t.socialAccountId ? [t.socialAccountId] : []));
  const live = new Set((await db.socialAccount.findMany({ where: { id: { in: accountIds }, userId: rule.userId, status: "connected" }, select: { id: true } })).map((a) => a.id));
  const going = can.filter((t) => t.socialAccountId && live.has(t.socialAccountId));
  if (!going.length) return pause(rule, `Reconnect ${name(can[0]!.platform)} to keep repeating.`, title);
  const off = await firstSwitchedOff(rule.userId, going.map((t) => t.platform));
  if (off) return pause(rule, switchedOffRefusal(off), title);
  if (src.format === "document" && !(await featureOn("linkedinPdf"))) return pause(rule, DOCUMENTS_OFF, title);
  const files = [src.media, ...src.items.map((i) => i.media)].filter(Boolean);
  if ((src.mediaId && !src.media) || files.some((m) => m!.deletedAt || m!.originalGoneAt || m!.status !== "ready")) return pause(rule, "The file for this post is gone, so it can't repeat.", title);

  const runNo = rule.runs + 1;
  const copyTitle = repeatTitle(src.title || src.hook?.split("\n")[0], runNo, rule.maxRuns);
  const slot = await reserve(rule.id, rule.userId, runNo, copyTitle, now);
  if (slot === "busy") return "skipped";
  if (slot === "booked") return advance(rule, runNo, null, now);
  const copy = await copyPost(rule.userId, src, { title: copyTitle, only: going.map((t) => t.id) });
  await db.recycleCopy.update({ where: { id: slot.id }, data: { postId: copy.id, at: new Date() } });
  // Booking can wait on the slot lock; keep the claim (and the run row) fresh so no other sweep takes it over meanwhile.
  await db.recycleRule.updateMany({ where: { id: rule.id }, data: { lockUntil: new Date(Date.now() + RECYCLE_LOCK_MS) } });
  try {
    await schedulePost(owner, copy.id, { mode: "schedule", queue: true, confirmed: true }, "realistic");
  } catch (e) {
    // A refusal can come after the copy was booked after all (a later step failed): then it counts, and nothing is undone.
    const now2 = await db.post.findUnique({ where: { id: copy.id }, select: { status: true } });
    if (now2 && now2.status !== "draft") {
      console.error("[recycle] booked with an error", e);
      return advance(rule, runNo, copy.id, now, slot.id);
    }
    // The copy is ours and has no history: it goes, and so does the run, so Resume tries the same repeat again.
    await db.post.deleteMany({ where: { id: copy.id, userId: rule.userId, status: "draft" } }).catch((err) => console.error("[recycle] remove copy", err));
    await db.recycleCopy.delete({ where: { id: slot.id } }).catch(() => {});
    const words = e instanceof HttpError ? e.message.replace(/ It is a draft now\.$/, "") : "The repeat couldn't be booked.";
    if (!(e instanceof HttpError)) console.error("[recycle] book", e);
    return pause(rule, words, title);
  }
  return advance(rule, runNo, copy.id, now, slot.id);
}

type Rule = NonNullable<Awaited<ReturnType<typeof db.recycleRule.findUnique>>>;

/**
 * The run's row, written before the copy exists. A row left "booking" by a sweep that died part way is taken over
 * once it is older than the lock (a younger one may still be in flight: "busy"): its copy, if one was booked after
 * all, counts; a copy still a draft is removed and the run starts again.
 */
async function reserve(ruleId: string, userId: string, runNo: number, title: string, now: Date): Promise<{ id: string } | "booked" | "busy"> {
  const had = await db.recycleCopy.findUnique({ where: { ruleId_runNo: { ruleId, runNo } }, select: { id: true } });
  if (!had) {
    try {
      return await db.recycleCopy.create({ data: { ruleId, runNo, outcome: "booking" }, select: { id: true } });
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e;
    }
  }
  const row = await db.recycleCopy.findUniqueOrThrow({ where: { ruleId_runNo: { ruleId, runNo } } });
  if (row.outcome === "booked") return "booked";
  if (now.getTime() - row.at.getTime() < RECYCLE_LOCK_MS) return "busy";
  if (!row.postId) {
    // A sweep that died between making the copy and noting it: its draft carries the run's title.
    await db.post.deleteMany({ where: { userId, title, status: "draft", createdAt: { gte: row.at } } });
  } else {
    const post = await db.post.findUnique({ where: { id: row.postId }, select: { status: true } });
    if (post && post.status !== "draft") {
      await db.recycleCopy.update({ where: { id: row.id }, data: { outcome: "booked" } });
      return "booked";
    }
    if (post) await db.post.deleteMany({ where: { id: row.postId, status: "draft" } });
  }
  await db.recycleCopy.update({ where: { id: row.id }, data: { postId: null, at: new Date() } });
  return { id: row.id };
}

/**
 * Counts the run. The status only moves on while the rule is still active: a Pause or Stop pressed during the run
 * stands (the copy it made still counts, and is in the Calendar to cancel).
 */
async function advance(rule: Rule, runNo: number, postId: string | null, now: Date, copyId?: string): Promise<Outcome> {
  const done = runNo >= rule.maxRuns;
  const counted = { runs: runNo, lastRunAt: now, nextAt: nextRepeatAt(now, rule.everyWeeks), ...(postId ? { lastPostId: postId } : {}) };
  // Copy first: a sweep that dies between the two leaves a "booked" row, and the next one counts it without a copy.
  if (copyId) await db.recycleCopy.update({ where: { id: copyId }, data: { outcome: "booked" } });
  const still = await db.recycleRule.updateMany({ where: { id: rule.id, status: "active" }, data: { ...counted, status: done ? "done" : "active", pausedReason: null } });
  if (still.count) return done ? "done" : "booked";
  await db.recycleRule.updateMany({ where: { id: rule.id }, data: counted });
  if (done) await db.recycleRule.updateMany({ where: { id: rule.id, status: "paused" }, data: { status: "done" } });
  return "skipped";
}

async function pause(rule: Rule, reason: string, title?: string): Promise<Outcome> {
  const p = await db.recycleRule.updateMany({ where: { id: rule.id, status: "active" }, data: { status: "paused", pausedReason: reason } });
  // Stopped or paused by the creator while this run looked: their choice stands, and there is nothing to tell them.
  if (!p.count) return "skipped";
  await notify(rule.userId, {
    kind: "recycle",
    tone: "warn",
    title: "A repeat is paused",
    body: title ? `"${title.slice(0, 60)}": ${reason}` : reason,
    href: "/content/repeats",
    action: "Open Repeats",
    key: `recycle:${rule.id}:${rule.runs + 1}`,
  }).catch((e) => console.error("[recycle] notify", e));
  return "paused";
}
