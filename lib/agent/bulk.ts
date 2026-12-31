import "server-only";
import { createHash } from "node:crypto";
import type { AgentOperation, AgentOperationChange, Prisma } from "@prisma/client";
import { runAsApiPrincipal } from "../api-principal";
import type { SessionUser } from "../auth";
import { releaseXPost } from "../billing/entitlements";
import { recordEdit } from "../collab";
import { db } from "../db";
import { isPlatform, PLATFORM_META, PLATFORMS, type Platform } from "../domain";
import { supportsFormat, type PostFormat } from "../formats";
import { fmtHandle } from "../handle";
import { HttpError } from "../http";
import { noticeScheduleChange } from "../notify-events";
import { releasePostSlot } from "../posts/delete";
import { ACTIVE_WHERE } from "../posts/library";
import { assertPostSchedulable } from "../posts/guard-server";
import { loadCalendar, postKeys, readSchedulePrefs, withScheduleLock } from "../schedule/calendar-server";
import { intervalConflicts, rulesOf, suggestTimes } from "../schedule/calendar-core";
import { requestScope } from "../profiles";
import { copyLimitIssues } from "../posts/limits";
import { quickFields } from "../posts/quick-edit";
import { rebookPost } from "../schedule/rebook";
import { isApproved } from "../review";
import { ownedPost, retryTarget } from "../services";
import { republish } from "../vault/actions";
import { agentGate } from "./access";
import { agentEvent } from "./audit";
import { alreadyIn, captionLanguage } from "../captions/rewrite-core";
import { rewriteCaptions } from "../captions/rewrite";
import { agentMayDo, mayWrite, OUTSIDE_CONTRACT, permOf, type OnceGrant } from "./operations-core";
import { getAgentSettings } from "./settings";
import { rewriteLabel } from "./captions/rewrite-ask-core";
import { describeOp, planTargetEdit } from "./caption-edit-core";
import { needsCaption } from "../calendar/where";
import { ADAPT_MAX } from "../ai/adapt-core";
import { captionSources, writeCaptions, type CaptionSource } from "./captions";
import { writeVersionCaptions } from "../captions/post-captions";
import { languageName } from "../captions/languages";
import { editedHere, keepSeriesTag, seriesCaption, seriesTagFrom, seriesTagOf, withoutSeries } from "./captions/caption-state-core";
import type { CaptionLanguage } from "./captions/caption-language-core";
import { onAccount, outsidePickText, watchingText } from "./outcome/empty-core";
import { editedTexts } from "./services/scheduled";
import { addDays, atLocal, civilAt, civilKey, dayStart, timeAt, timeLabel } from "./dates-core";
import { avoidOf, type Entities } from "./intent-core";
import { rankPosts, scoreWords } from "./performance";
import { BLOCKING, codeOf, isBlocking, OUTCOME_LABEL, outcomeOf, OUTCOME_TITLE, recoveryOf, type OutcomeCode, type Reason } from "./outcome-core";
import { accountNames, blockedTargets, findPosts, mayDo, queryOf, resolveAccounts, targetsInScope, titleOf, type FoundPost, type FoundTarget, type Who } from "./posts";
import { dayLabel, detectConflicts, effective, frequencyLabel, HORIZON_DAYS, planRedistribution, rangeLabel, validatePlan, violations, type Booking, type Frequency, type HM, type Plan, type PlanInput, type PlanMove } from "./schedule-core";
import { CAPTION_ACTIONS, moveLabel, opOf, PREVIEW_STATUSES, readEntities, riskOf, scopeLabel, spreadLabel } from "./task-core";
import { actingUser } from "./tools/common";
import { holdsAgentRun, releaseAgentRun, reserveAgentRun } from "./usage";
import { coverPreviewBase, isPublicPath, mediaPreviewBase, previewKey, previewPath } from "../media/preview-core";
import type { ChangeLine, OperationCounts, OperationView, RestrictedAccount, ScheduleSummary, ScheduleVerify } from "./views";

/**
 * R1565 Outlly Agent 2.0: the ONE service behind every bulk change to existing posts (words, hashtags, titles,
 * times, back to drafts, retries). A model never loops over posts: it names the change, this service does it.
 *
 *  preview  finds the posts, works out each change with its before and after, and stores them (nothing is written
 *           to a post). What the creator approves is exactly these rows.
 *  run      applies the pending rows a few posts at a time, inside a time budget, and can be called again to go on
 *           (the open tab, or the cron sweep when the tab is closed). Each row is written only if the post still
 *           holds the value the preview saw: a post edited since is a conflict and is left alone, a post that went
 *           out is skipped. A row whose value is already in place counts as done, so running twice changes nothing
 *           twice. After each post its rows are read back and checked.
 *  undo     puts back only the fields this operation changed, and only where they still hold what it wrote.
 *
 * Captions live on PostTarget and the publisher reads them when the post goes out (lib/queue/handlers.ts), so
 * saving here IS the refresh of what will be published: no job is created, moved or duplicated by a caption edit.
 * A move re-queues the post the same way the Calendar does (same job id pattern, the old job bows out on claim).
 */

const EDITABLE_TARGET = new Set(["pending", "failed"]);
const GONE_OUT = new Set(["publishing", "published"]);
const SENDING = new Set(["queued", "uploading", "processing"]);
/**
 * R1595 (spec 5): a post's words are out of reach when it is fully out or a destination is being sent right now.
 * "publishing" alone is not enough: YouTube published + Instagram pending rolls up to it, and Instagram still waits.
 */
const goneOut = (p: { status: string; targets: { platformStatus: string }[] }) =>
  p.status === "published" || p.targets.some((t) => SENDING.has(t.platformStatus)) || (p.status === "publishing" && !p.targets.some((t) => t.platformStatus === "pending"));
const FINISHED = ["completed", "partial", "failed", "cancelled"];
const WAS_APPLIED = ["applied", "undone", "undo_conflict", "undo_skipped"];
const TEXT_FIELDS = ["caption", "description", "hashtags", "title"] as const;
type TextField = (typeof TEXT_FIELDS)[number];
const isTextField = (f: string): f is TextField => (TEXT_FIELDS as readonly string[]).includes(f);
const isCaptionKind = (k: string) => (CAPTION_ACTIONS as readonly string[]).includes(k);
/** R1568: captions the agent wrote are saved and put back exactly like words the creator dictated. */
const isWordKind = (k: string) => isCaptionKind(k) || isGenKind(k) || k === "rewrite_captions";
/** R1595: the changes whose words the writer makes (captions, or hashtags only): written into the preview first. */
const GEN_KINDS = new Set(["generate_captions", "generate_hashtags"]);
const isGenKind = (k: string | null | undefined) => !!k && GEN_KINDS.has(k);
/** The changes Undo can put back: the one list for the card, the chat and the pipeline (REVIEW2 S7). */
export const UNDOABLE: ReadonlySet<string> = new Set<string>([...CAPTION_ACTIONS, "reschedule", "generate_captions", "generate_hashtags", "rewrite_captions", "redistribute"]);
/** R1588: changes that move a post's time; they are applied, checked and undone the same way. */
const isMoveKind = (k: string) => k === "reschedule" || k === "redistribute";

const MSG = {
  goneOut: "This post has already gone out, so it was left as it is.",
  targetOut: "This destination has already gone out, so it was left as it is.",
  edited: "It was edited after the preview, so it was left as it is.",
  deleted: "This post isn't there any more.",
  cancelled: "Cancelled before it was changed.",
  save: "Couldn't save this one. Try again.",
  undoPublished: "This post has already been published. Undo in Outlly can't change the post on the platform.",
  undoEdited: "It was edited after the agent's change, so it was left as it is.",
  offLimits: "This post goes to an account the agent isn't allowed to manage, so it was left as it is.",
  // R1574: said per destination, and per kind of change the settings keep the agent away from.
  targetOffLimits: "The agent isn't allowed to manage this account, so this destination was left as it is.",
  noSchedules: "The agent isn't allowed to change schedules. Allow it in Review permissions.",
  noCaptions: "The agent isn't allowed to edit captions. Allow it in Review permissions.",
  pastTime: "That time has already passed on this post's date. Keep the original time, move it to the next day, or pick another time.",
};

/** R1574: the agent settings switch a kind of change needs, or null when none does. */
const FLAG_OF = (action: string | null): "editCaptions" | "manageSchedules" | null =>
  !action ? null : isWordKind(action) ? "editCaptions" : isMoveKind(action) || action === "unschedule" ? "manageSchedules" : null;
/** Where a block comes from, so Review permissions can say it and fix exactly that. */
type Source = RestrictedAccount["source"];
type Restricted = Map<string, { platform: string; source: Source }>;
function noteRestricted(who: Who, out: Restricted, targets: FoundTarget[]): void {
  const lim = who.settings.permissions;
  for (const t of targets) {
    if (!t.socialAccountId || out.has(t.socialAccountId)) continue;
    const byPlatform = lim.platforms.length > 0 && !(lim.platforms as string[]).includes(t.platform);
    out.set(t.socialAccountId, { platform: t.platform, source: byPlatform ? "platform" : "account" });
  }
}

const rev = (status: string, at: Date | null, value: string | null) => createHash("sha1").update(JSON.stringify([status, at?.getTime() ?? null, value ?? ""])).digest("hex").slice(0, 16);
const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

const listOf = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** R1598: the language this chat asked for, else the creator's saved default; null = their own language, as before. */
export function captionLanguageOf(who: Pick<Who, "settings">, e: Pick<Entities, "language">): CaptionLanguage | null {
  const l = e.language ?? who.settings.preferences.captionLanguage ?? null;
  return l && l !== "video" ? l : null;
}

export function whatOf(e: Entities): string {
  const op = opOf(e);
  if (op) return describeOp(op);
  if (e.action === "reschedule") return moveLabel(e);
  if (e.action === "redistribute") return spreadLabel(e);
  if (e.action === "unschedule") return "Take off the schedule and keep as drafts";
  if (e.action === "retry_failed") return "Send the failed destinations again";
  if (e.action === "rewrite_captions") return rewriteLabel(e);
  if (e.action === "generate_captions" && e.languages && e.languages.length > 1) return `${e.rewrite ? "Rewrite the captions" : "Write captions"} in ${listOf(e.languages.map((l) => (l === "video" ? "the video's language" : languageName(l))))}`;
  if (e.action === "generate_captions") return e.rewrite ? "Rewrite the captions" : "Write captions and hashtags";
  if ((e.action as string) === "generate_hashtags") return "Add hashtags";
  if (e.action === "repurpose_best") return `Make a draft of your best ${e.format === "video" ? "video" : "post"}${e.platforms?.length ? ` for ${listOf(e.platforms.map((p) => PLATFORM_META[p].name))}` : ""}`;
  return "Change";
}

const UNCHANGED: Record<string, string[]> = {
  caption: ["The rest of each caption", "Scheduled times", "Destinations", "Media"],
  reschedule: ["Captions and hashtags", "Destinations", "Media"],
  rewrite: ["Publishing dates", "Accounts", "Media", "Titles and hashtags"],
  rewrite_tags: ["Publishing dates", "Accounts", "Media", "Titles"],
  redistribute: ["Captions and hashtags", "Thumbnails and media", "Platform settings", "Destinations", "Nothing is published, copied or deleted"],
  unschedule: ["Captions and hashtags", "Destinations", "Media"],
  retry_failed: ["Captions and hashtags", "Destinations that already went out"],
  generate_captions: ["Captions, titles and hashtags that are already written", "Scheduled times", "Destinations", "Media"],
  // R1598: a rewrite replaces the captions; titles and hashtags are filled only where empty, unless the creator said what the video is.
  rewrite_captions: ["Titles and hashtags that are already written", "Scheduled times", "Destinations", "Media"],
  rewrite_all: ["Scheduled times", "Destinations", "Media"],
  generate_hashtags: ["Captions and titles", "Hashtags already there (new ones are added after them)", "Scheduled times", "Destinations", "Media"],
  repurpose_best: ["The original post and its numbers", "Nothing is published or scheduled"],
};

/* ------------------------------------------------------------------ preview */

type Row = Omit<Prisma.AgentOperationChangeCreateManyInput, "operationId" | "ownerId" | "idx">;
/** R1628: a caption that is still being written, and one the creator left out on the preview. */
const WRITING = "writing";
const DESELECTED = "deselected";
type TargetScope = Parameters<typeof targetsInScope>[2];

function captionRows(who: Who, posts: FoundPost[], e: Entities, q: TargetScope, restricted: Restricted): Row[] {
  const op = opOf(e)!;
  const rows: Row[] = [];
  for (const p of posts) {
    const targets = targetsInScope(who, p, q);
    // R1574: a destination the agent may not manage is a blocked row with what it would have become, never left out.
    const off = blockedTargets(who, p, q);
    noteRestricted(who, restricted, off);
    for (const t of off) {
      const plan = planTargetEdit({ platform: t.platform as Platform, title: t.title, caption: t.caption, description: t.description, hashtags: t.hashtags, firstComment: t.firstComment, thread: t.thread }, op, p.format as PostFormat);
      const raw = t[plan.field];
      rows.push({ postId: p.id, targetId: t.id, platform: t.platform, accountId: t.socialAccountId, field: plan.field, before: raw, after: plan.status === "change" || plan.status === "flagged" ? plan.after : raw, baseRev: rev(p.status, p.scheduledAt, raw), status: "skipped", code: "blocked_agent_permission", reason: MSG.targetOffLimits });
    }
    if (!targets.length && off.length) continue;
    if (!targets.length) {
      rows.push({ postId: p.id, field: "caption", status: "skipped", reason: "This post has no destinations yet, so there is no caption to change." });
      continue;
    }
    for (const t of targets) {
      const plan = planTargetEdit({ platform: t.platform as Platform, title: t.title, caption: t.caption, description: t.description, hashtags: t.hashtags, firstComment: t.firstComment, thread: t.thread }, op, p.format as PostFormat);
      const raw = t[plan.field];
      const row = { postId: p.id, targetId: t.id, platform: t.platform, accountId: t.socialAccountId, field: plan.field, before: raw, after: plan.after, baseRev: rev(p.status, p.scheduledAt, raw) };
      if (goneOut(p) || !EDITABLE_TARGET.has(t.platformStatus)) rows.push({ ...row, after: raw, status: "skipped", code: "already_publishing", reason: goneOut(p) ? MSG.goneOut : MSG.targetOut });
      else if (plan.status === "already") rows.push({ ...row, after: raw, status: "already" });
      else if (plan.status === "not_found") rows.push({ ...row, after: raw, status: "skipped", code: "validation_failed", reason: "It doesn't contain that text." });
      else if (plan.status === "unsupported") rows.push({ ...row, after: raw, status: "skipped", code: "validation_failed", reason: plan.message });
      else if (plan.status === "flagged") rows.push({ ...row, status: "flagged", code: "validation_failed", reason: plan.message });
      else if (p.format === "text" && (plan.field === "caption" || plan.field === "description") && !plan.after.trim()) rows.push({ ...row, status: "flagged", code: "validation_failed", reason: "A text post can't be left with no words. Edit this one by hand." });
      else rows.push({ ...row, status: "pending" });
    }
  }
  return rows;
}

/** May the agent act on every destination of this post? Moving it or taking it off the schedule touches them all. */
const wholePost = (who: Who, p: FoundPost) => targetsInScope(who, p, {}).length === p.targets.length;

/**
 * The time a post is asked to move to, worked out on its OWN local date in the scheduling timezone (spec section 21):
 * "8 AM" keeps each post's day and replaces only its time, through the timezone's own rules, never a fixed offset.
 */
export function requestedAt(cur: Date | null, e: Pick<Entities, "toDay" | "toTime">, tz: string): Date | null {
  if (!cur && !(e.toDay && e.toTime)) return null;
  return atLocal(e.toDay ?? civilAt(cur!, tz), e.toTime ?? timeAt(cur!, tz), tz);
}

async function moveRows(who: Who, posts: FoundPost[], e: Entities, restricted: Restricted, blocked = false): Promise<Row[]> {
  const rows: Row[] = [];
  for (const p of posts) {
    const cur = p.scheduledAt;
    const want = requestedAt(cur, e, who.tz);
    const base = { postId: p.id, field: "scheduledAt", before: cur?.toISOString() ?? null, baseRev: rev(p.status, cur, null) };
    // A move is for the whole post: one destination the creator kept the agent away from keeps the post where it is.
    // R1574: the row still says what was asked for, and the account goes on the Review permissions list.
    if (blocked || !wholePost(who, p)) {
      noteRestricted(who, restricted, blockedTargets(who, p, {}));
      rows.push({ ...base, after: want?.toISOString() ?? base.before, status: "skipped", code: "blocked_agent_permission", reason: MSG.offLimits });
      continue;
    }
    if (p.status !== "scheduled" && p.status !== "draft") {
      rows.push({ ...base, after: base.before, status: "skipped", code: GONE_OUT.has(p.status) ? "already_publishing" : "validation_failed", reason: "Only scheduled posts and drafts can be moved." });
      continue;
    }
    if (!want) {
      rows.push({ ...base, after: null, status: "skipped", code: "validation_failed", reason: "This post has no time yet. Say a day and a time to give it one." });
      continue;
    }
    const at = want;
    const row = { ...base, after: at.toISOString() };
    if (cur && at.getTime() === cur.getTime()) rows.push({ ...row, status: "already" });
    // R1574 (spec 22): never a silent past schedule. Only this post waits for a decision; the others go on.
    else if (at.getTime() < who.now.getTime() + 60_000) rows.push({ ...row, status: "flagged", code: "past_time", reason: MSG.pastTime });
    else {
      // The same checks the Calendar runs before a move: a clash on the same account, a platform rule.
      // R1589: and the creator's posting limit, through the shared calendar service.
      let clash: string | null = null;
      let problem = await assertPostSchedulable(who.ownerId, p.id, at, undefined, { tz: who.tz }).then(
        () => null,
        (err: unknown) => {
          if (err instanceof HttpError && (err.code === "schedule_conflict" || err.code === "calendar_conflict")) clash = err.code;
          return err instanceof HttpError ? err.message : "This time couldn't be checked. Try again.";
        },
      );
      // R1603 (L4, spec 8 "times"): the gap the creator set in Settings > Scheduling counts for the agent too.
      if (!problem && (problem = await gapProblem(who, p.id, at))) clash = "interval";
      // R1603 (L4): a clash or a full day gets the first free time that same day as a suggestion in the preview,
      // for this post only. Nothing is applied until the creator asks for it; no other booked post moves.
      const hint = problem && clash ? await sameDayHint(who, p.id, at, clash) : null;
      rows.push(problem ? { ...row, status: "flagged", code: "validation_failed", reason: hint ? `${problem} ${hint}` : problem } : { ...row, status: "pending" });
    }
  }
  return rows;
}

/** The first time on the same day the creator's rules (limit, gap, hours) leave free for this post, or null. */
export async function sameDaySlot(who: Pick<Who, "ownerId" | "tz" | "now">, postId: string, at: Date): Promise<Date | null> {
  const [prefs, scope, { keys }, targets] = await Promise.all([
    readSchedulePrefs(who.ownerId),
    requestScope(who.ownerId),
    postKeys(who.ownerId, postId),
    db.postTarget.findMany({ where: { postId }, select: { platform: true } }),
  ]);
  if (!keys.length) return null;
  const cal = await loadCalendar(who.ownerId, { tz: who.tz, now: who.now, scope, excludePosts: [postId] });
  const day = civilAt(at, who.tz);
  const r = suggestTimes({ existing: cal.entries, items: [{ id: postId, day, accounts: keys, platforms: targets.map((t) => t.platform) }], rules: rulesOf(prefs), scope: prefs.scope, tz: who.tz, now: who.now });
  const slot = r.slots.find((s) => s.id === postId)?.at;
  if (!slot || civilKey(civilAt(slot, who.tz)) !== civilKey(day) || slot.getTime() === at.getTime()) return null;
  const free = await assertPostSchedulable(who.ownerId, postId, slot, undefined, { tz: who.tz }).then(() => true, () => false);
  return free ? slot : null;
}

/** A time closer to another post on the same account than the gap the creator set, in words, or null. */
export async function gapProblem(who: Pick<Who, "ownerId" | "tz" | "now">, postId: string, at: Date): Promise<string | null> {
  const prefs = await readSchedulePrefs(who.ownerId);
  const m = prefs.intervalMin;
  if (!m) return null;
  const [scope, { keys }] = await Promise.all([requestScope(who.ownerId), postKeys(who.ownerId, postId)]);
  if (!keys.length) return null;
  const cal = await loadCalendar(who.ownerId, { tz: who.tz, now: who.now, scope, excludePosts: [postId] });
  if (!intervalConflicts(cal.entries, [{ id: postId, at, accounts: keys }], { minutes: m, tz: who.tz }).days.length) return null;
  const gap = m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${m} minutes`;
  return `That is less than your gap of ${gap} from another post on the same account.`;
}

/** sameDaySlot in words for the preview row, saying why (the limit, or the gap) and that nothing changes until asked. */
export async function sameDayHint(who: Pick<Who, "ownerId" | "tz" | "now">, postId: string, at: Date, code: string): Promise<string | null> {
  const slot = await sameDaySlot(who, postId, at);
  if (!slot) return null;
  const why = code === "calendar_conflict" ? "your posting limit" : code === "interval" ? "the gap between posts" : "not clashing with another post on the same account";
  const time = timeLabel(timeAt(slot, who.tz));
  return `Keeping to ${why}, ${time} that day is free. Ask me to move it to ${time} to use it.`;
}

/* ---- R1588: spreading posts over days ---- */

/** The time a spread uses: the one asked for, else the saved posting time, else each post keeps its own time of day. */
export function spreadTime(who: Pick<Who, "settings">, e: Pick<Entities, "toTime" | "keepTime">, scheduleTime: HM | null = null): { time: HM | null; source: ScheduleSummary["timeSource"] } {
  if (e.keepTime) return { time: null, source: "kept" };
  if (e.toTime) return { time: { h: e.toTime.h, min: e.toTime.min }, source: "asked" };
  const saved = who.settings.preferences?.times?.[0]?.match(/^(\d{2}):(\d{2})$/);
  if (saved) return { time: { h: Number(saved[1]), min: Number(saved[2]) }, source: "saved" };
  // R1603 (L4): the posting time saved in Settings > Scheduling.
  if (scheduleTime) return { time: { h: scheduleTime.h, min: scheduleTime.min }, source: "saved" };
  return { time: null, source: "kept" };
}

/** Stored with the operation: what the run is checked against afterwards. Never shown as is. */
type SpreadJson = ScheduleSummary & { freq: Frequency; accountIds: string[]; format: string | null; from: string; to: string | null; items: string[] };

const NO_SLOT = "There is no free day for this one under this rhythm in the next two years, so it stays where it is.";
const STILL_CLASHES = "Moving this one would still break the rhythm, so it stays where it is.";
/** A post due this soon is not moved: its publishing job may already be running. */
const SOON_MS = 10 * 60_000;
const SOON = "It goes out in the next few minutes, so it stays where it is.";
const STALE_SPREAD = "Your calendar changed since this plan was made, so it wasn't applied. Ask again and I'll make a fresh plan from the calendar as it is now.";

/**
 * The key a rhythm is held on for one destination: its connected account, else (a destination not pinned to an
 * account) its platform, so such a post still uses up its day and is never stacked with the rest.
 */
const rhythmKey = (t: { socialAccountId: string | null; platform: string }) => t.socialAccountId ?? `platform:${t.platform}`;
const keysIn = (targets: { socialAccountId: string | null; platform: string }[], keys: Set<string>) => [...new Set(targets.map(rhythmKey).filter((k) => keys.has(k)))];
/** Posts with a destination on any of these keys. */
function onKeys(keys: string[]): Prisma.PostWhereInput {
  const ids = keys.filter((k) => !k.startsWith("platform:"));
  const platforms = keys.filter((k) => k.startsWith("platform:")).map((k) => k.slice("platform:".length));
  const or: Prisma.PostTargetWhereInput[] = [];
  if (ids.length) or.push({ socialAccountId: { in: ids } });
  if (platforms.length) or.push({ socialAccountId: null, platform: { in: platforms } });
  return { targets: { some: { OR: or } } };
}
/**
 * Accounts the rhythm is held on for a post: EVERY destination it goes to. A new date moves all of them together, so
 * "my Instagram reels" never double-books the YouTube account the same video also goes to.
 */
const rhythmAccounts = (p: FoundPost): string[] => [...new Set(p.targets.map(rhythmKey))];

/**
 * R1588: one row per post with its NEW date, worked out by schedule-core around every booking that is not moved
 * (published, publishing and other scheduled posts on the same accounts, of the same format when the creator named
 * one). One post that goes to several accounts is one item that needs every one of them free that day, so a
 * cross-post keeps going out together. Nothing is written here.
 */
async function redistributeRows(who: Who, posts: FoundPost[], blockedPosts: FoundPost[], e: Entities, q: TargetScope, restricted: Restricted): Promise<Built & { schedule: SpreadJson }> {
  const tz = who.tz;
  const rows: Row[] = [];
  const base = (p: FoundPost) => ({ postId: p.id, field: "scheduledAt", before: p.scheduledAt?.toISOString() ?? null, baseRev: rev(p.status, p.scheduledAt, null) });
  const blockedSet = new Set(blockedPosts.map((p) => p.id));
  const movable: FoundPost[] = [];
  const held: Row[] = [];
  // An account that needs reconnecting can't publish: a post going to one keeps its date until it is reconnected.
  const linked = [...new Set([...posts, ...blockedPosts].flatMap((p) => p.targets.flatMap((t) => (t.socialAccountId && t.platformStatus !== "published" ? [t.socialAccountId] : []))))];
  const offline = new Map<string, string>(
    linked.length
      ? (await db.socialAccount.findMany({ where: { userId: who.ownerId, id: { in: linked.slice(0, 2000) }, status: { not: "connected" } }, select: { id: true, username: true, displayName: true, platform: true } })).map((a) => [a.id, fmtHandle(a.username) || a.displayName || (isPlatform(a.platform) ? PLATFORM_META[a.platform].name : a.platform)] as const)
      : [],
  );
  for (const p of [...posts, ...blockedPosts]) {
    const down = p.targets.find((t) => t.socialAccountId && t.platformStatus !== "published" && offline.has(t.socialAccountId));
    if (blockedSet.has(p.id) || !wholePost(who, p)) {
      // A post shared with an account the agent may not manage keeps its date: one time moves every destination.
      noteRestricted(who, restricted, blockedTargets(who, p, {}));
      held.push({ ...base(p), after: base(p).before, status: "skipped", code: "blocked_agent_permission", reason: MSG.offLimits });
    } else if (p.status !== "scheduled" || !p.scheduledAt) {
      held.push({ ...base(p), after: base(p).before, status: "skipped", code: GONE_OUT.has(p.status) ? "already_publishing" : "validation_failed", reason: "Only scheduled posts are spread out." });
    } else if (down) {
      held.push({ ...base(p), after: base(p).before, status: "skipped", code: "blocked_account_auth", reason: `${offline.get(down.socialAccountId!)} needs you to reconnect it first, so this one stays where it is.` });
    } else if (!p.targets.length) {
      held.push({ ...base(p), after: base(p).before, status: "skipped", code: "validation_failed", reason: "It has no account to go to yet, so it stays where it is." });
    } else if (p.scheduledAt.getTime() < who.now.getTime() + SOON_MS) {
      // The worker may already be picking it up: it keeps its time, and its day counts as taken.
      held.push({ ...base(p), after: base(p).before, status: "skipped", code: "already_publishing", reason: SOON });
    } else movable.push(p);
  }
  const inScope = [...posts, ...blockedPosts];
  const accounts = [...new Set(inScope.flatMap((p) => rhythmAccounts(p)))];
  const acctSet = new Set(accounts);
  const todayStart = dayStart(civilAt(who.now, tz), tz);
  const ids = movable.map((p) => p.id);
  // Everything else on these accounts from today on uses up its day: it is never moved, and never double-booked.
  const others = accounts.length
    ? await db.post.findMany({
        where: { userId: who.ownerId, ...ACTIVE_WHERE, ...(ids.length ? { id: { notIn: ids } } : {}), status: { in: ["scheduled", "publishing", "published", "partial"] }, OR: [{ scheduledAt: { gte: todayStart } }, { publishedAt: { gte: todayStart } }], ...onKeys(accounts), ...(e.format ? { format: e.format } : {}) },
        select: { id: true, scheduledAt: true, publishedAt: true, targets: { select: { socialAccountId: true, platform: true } } },
        take: 5000,
      })
    : [];
  const fixed: Booking[] = others.flatMap((o) => {
    const at = o.publishedAt ?? o.scheduledAt;
    const a = keysIn(o.targets, acctSet);
    return at && a.length ? [{ id: o.id, at, accounts: a }] : [];
  });
  const { time, source } = spreadTime(who, e, (await readSchedulePrefs(who.ownerId)).time);
  const start = e.toDay ? { y: e.toDay.y, m: e.toDay.m, d: e.toDay.d } : civilAt(who.now, tz);
  const byId = new Map(movable.map((p) => [p.id, p]));
  const flag = (p: FoundPost, reason: string, code = "validation_failed"): Row => ({ ...base(p), after: base(p).before, status: "flagged", code, reason });
  // A post the plan can't move safely (still clashing, refused by the Calendar's checks, no free day) stays where it
  // is, and its old slot then uses up its day: the plan is made again around it. Without that a later post could be
  // put on that very day, and the plan would clash with itself (and never pass the check at approval).
  const stay = new Map<string, Row>();
  const noSlot = new Set<string>();
  const verdict = new Map<string, string | null>();
  const slotKey = (m: PlanMove) => `${m.id}|${m.to.getTime()}`;
  let input: PlanInput;
  let plan: Plan;
  let check: ReturnType<typeof validatePlan>;
  for (let round = 0; ; round++) {
    const kept = movable.filter((p) => stay.has(p.id));
    input = {
      items: movable.filter((p) => !stay.has(p.id)).map((p) => ({ id: p.id, at: p.scheduledAt!, accounts: rhythmAccounts(p) })),
      fixed: [...fixed, ...kept.map((p) => ({ id: p.id, at: p.scheduledAt!, accounts: rhythmAccounts(p) }))],
      freq: e.frequency,
      time,
      tz,
      now: who.now,
      start,
      onlyConflicts: e.onlyConflicts,
    };
    plan = planRedistribution(input);
    check = validatePlan(input, plan);
    const bad = new Set(check.ok ? [] : [...check.violations.flatMap((v) => v.ids), ...plan.moves.filter((m) => m.changed && m.to.getTime() <= who.now.getTime() + 60_000).map((m) => m.id)]);
    // The checks the Calendar runs before a move: the same file twice on one account, a platform rule, a lost connection.
    await pool(
      plan.moves.filter((m) => m.changed && !bad.has(m.id) && !verdict.has(slotKey(m))),
      CONCURRENCY,
      async (m) => {
        verdict.set(
          slotKey(m),
          // R1589: the rhythm is the one the creator asked for and schedule-core already holds it, so the posting
          // limit is not checked again here (an explicit "two a day" spread is the creator's own call).
          await assertPostSchedulable(who.ownerId, m.id, m.to, undefined, { allowConflicts: true }).then(
            () => null,
            (err: unknown) => (err instanceof HttpError ? err.message : "This time couldn't be checked. Try again."),
          ),
        );
      },
    );
    let added = 0;
    for (const m of plan.moves) {
      if (!m.changed || stay.has(m.id) || !byId.has(m.id)) continue;
      const p = byId.get(m.id)!;
      const problem = bad.has(m.id) ? STILL_CLASHES : verdict.get(slotKey(m));
      if (problem) {
        stay.set(m.id, flag(p, problem, problem !== STILL_CLASHES && /reconnect|connect/i.test(problem) ? "blocked_account_auth" : "validation_failed"));
        added++;
      }
    }
    for (const id of plan.noSlot) {
      if (stay.has(id) || !byId.has(id)) continue;
      stay.set(id, flag(byId.get(id)!, NO_SLOT));
      noSlot.add(id);
      added++;
    }
    if (!added) break;
    if (round >= 24) {
      // Never a plan that breaks the rhythm: whatever still can't settle stays where it is.
      for (const m of plan.moves) if (m.changed && !stay.has(m.id) && byId.has(m.id)) stay.set(m.id, flag(byId.get(m.id)!, STILL_CLASHES));
      break;
    }
  }
  const moves = plan.moves.filter((m) => !stay.has(m.id)).sort((a, b) => a.to.getTime() - b.to.getTime() || a.id.localeCompare(b.id));
  const planned: Row[] = moves.map((m) => {
    const row = { ...base(byId.get(m.id)!), after: m.to.toISOString() };
    return m.changed ? { ...row, status: "pending" } : { ...row, after: row.before, status: "already" };
  });
  rows.push(...planned);
  const stayed = movable.flatMap((p) => (stay.has(p.id) ? [stay.get(p.id)!] : []));
  rows.push(...stayed);
  rows.push(...held);
  // What the calendar looks like now, against the rhythm asked for: only clashes that touch the posts asked about.
  const asked = new Set(inScope.map((p) => p.id));
  const now: Booking[] = [...movable.map((p) => ({ id: p.id, at: p.scheduledAt!, accounts: rhythmAccounts(p) })), ...fixed];
  const before = detectConflicts(now, e.frequency, tz);
  const touching = before.violations.filter((v) => v.ids.some((id) => asked.has(id)));
  const noun = e.format === "video" ? "reel" : "post";
  const accountLabels = await accountNames(who.ownerId, accounts.slice(0, 40));
  const schedule: SpreadJson = {
    accounts: [...new Set([...accountLabels.values()].filter(Boolean))].slice(0, 12),
    total: inScope.length,
    destinations: inScope.reduce((n, p) => n + p.targets.length, 0),
    conflictDays: new Set(touching.filter((v) => v.kind !== "exact").map((v) => civilKey(v.day))).size,
    conflictPosts: new Set(touching.flatMap((v) => v.ids).filter((id) => asked.has(id))).size,
    moving: rows.filter((r) => r.status === "pending").length,
    already: rows.filter((r) => r.status === "already").length,
    blocked: [...held, ...stayed].filter((r) => r.code === "blocked_agent_permission" || r.code === "blocked_account_auth").length,
    noSlot: noSlot.size,
    range: rangeLabel(plan.first, plan.last),
    first: plan.first ? civilKey(plan.first) : null,
    last: plan.last ? civilKey(plan.last) : null,
    frequency: frequencyLabel(e.frequency, noun),
    time: time ? timeLabel(time) : null,
    timeSource: source,
    tz,
    // The first day a post actually lands on: "starting today" only when one does.
    start: ((d) => (civilKey(d) === civilKey(civilAt(who.now, tz)) ? "today" : civilKey(d) === civilKey(addDays(civilAt(who.now, tz), 1)) ? "tomorrow" : dayLabel(d)))(plan.first ?? plan.start),
    order: e.onlyConflicts ? "only_conflicts" : "original",
    fixed: fixed.length,
    freq: effective(e.frequency),
    accountIds: accounts.slice(0, 200),
    format: e.format,
    from: dayStart(plan.start, tz).toISOString(),
    to: plan.last ? dayStart(addDays(plan.last, 1), tz).toISOString() : null,
    items: ids.slice(0, 2000),
  };
  const notes: string[] = [];
  if (source === "saved" && time) notes.push(`No time was given, so your saved posting time (${timeLabel(time)}) is used.`);
  if (source === "kept") notes.push("Each post keeps its time of day on its new date.");
  if (fixed.length) notes.push(`${many(fixed.length, "other post")} on these accounts already ${fixed.length === 1 ? "uses its day" : "use their days"} and ${fixed.length === 1 ? "stays" : "stay"} where ${fixed.length === 1 ? "it is" : "they are"}.`);
  if (!check.ok) console.warn("[agent bulk] spread plan check", check.problems.slice(0, 5));
  return { rows, schedule, what: spreadLabel(e, time), ...(notes.length ? { note: notes.join(" ") } : {}) };
}

/**
 * R1588: after a spread runs, the calendar is read again and held against what was asked. A row whose post does not
 * show the new time is failed (never "done" on the update's word alone), and clashes left in the asked scope make the
 * result partial. Stored on the operation, shown on the card as separate counts.
 */
async function verifySpread(op: AgentOperation, opts: { store?: boolean } = {}): Promise<ScheduleVerify | null> {
  const store = opts.store !== false;
  const scope = parse<ScopeJson>(op.scope, {});
  const s = scope.schedule;
  if (!s) return null;
  const rows = await db.agentOperationChange.findMany({ where: { operationId: op.id, field: "scheduledAt" }, select: { id: true, postId: true, status: true, after: true, code: true } });
  const postIds = [...new Set(rows.map((r) => r.postId))];
  const live = new Map<string, { status: string; scheduledAt: Date | null; mediaId: string | null }>();
  for (let i = 0; i < postIds.length; i += 200) {
    for (const p of await db.post.findMany({ where: { userId: op.ownerId, id: { in: postIds.slice(i, i + 200) }, ...ACTIVE_WHERE }, select: { id: true, status: true, scheduledAt: true, mediaId: true } })) live.set(p.id, p);
  }
  const v: ScheduleVerify = { rescheduled: 0, already: 0, blocked: 0, failed: 0, remainingConflicts: 0, lost: 0, duplicated: 0, queued: 0, checkedAt: new Date().toISOString() };
  const wrong: string[] = [];
  for (const r of rows) {
    const p = live.get(r.postId);
    if (!p) {
      v.lost++;
      continue;
    }
    if (r.status === "applied") {
      if (p.scheduledAt?.toISOString() !== r.after) {
        wrong.push(r.id);
        v.failed++;
      } else {
        v.rescheduled++;
        // Queued = still on the schedule at exactly that time: the job made for it (sched-<post>-<time>) is the one that claims it.
        if (p.status === "scheduled") v.queued++;
      }
    } else if (r.status === "already") v.already++;
    else if (r.code === "blocked_agent_permission" || r.code === "blocked_account_auth") v.blocked++;
    else if (r.status === "failed" || r.status === "conflict" || r.status === "flagged") v.failed++;
  }
  if (wrong.length && store) await db.agentOperationChange.updateMany({ where: { id: { in: wrong }, status: "applied" }, data: { status: "failed", code: "failed", reason: "The calendar doesn't show the new time for this post. Try again." } });
  // Nothing was copied: no new post made since the approval with the same file as one that was moved.
  const media = [...new Set([...live.values()].flatMap((p) => (p.mediaId ? [p.mediaId] : [])))];
  if (media.length) v.duplicated = await db.post.count({ where: { userId: op.ownerId, ...ACTIVE_WHERE, mediaId: { in: media.slice(0, 1000) }, id: { notIn: postIds }, createdAt: { gte: op.approvedAt ?? op.createdAt } } });
  // The rhythm, read back from the calendar over the planned days, on the accounts asked about.
  if (s.accountIds.length) {
    const fromDay = new Date(s.from);
    const toDay = s.to ? new Date(Math.max(new Date(s.to).getTime(), fromDay.getTime())) : new Date(fromDay.getTime() + HORIZON_DAYS * 86_400_000);
    const acct = new Set(s.accountIds);
    const booked = await db.post.findMany({
      where: { userId: op.ownerId, ...ACTIVE_WHERE, status: { in: ["scheduled", "publishing", "published", "partial"] }, OR: [{ scheduledAt: { gte: fromDay, lt: toDay } }, { publishedAt: { gte: fromDay, lt: toDay } }], ...onKeys(s.accountIds), ...(s.format ? { format: s.format } : {}) },
      select: { id: true, scheduledAt: true, publishedAt: true, targets: { select: { socialAccountId: true, platform: true } } },
      take: 10_000,
    });
    const bookings: Booking[] = booked.flatMap((b) => {
      const at = b.publishedAt ?? b.scheduledAt;
      const a = keysIn(b.targets, acct);
      return at && a.length ? [{ id: b.id, at, accounts: a }] : [];
    });
    const moved = new Set(rows.filter((r) => r.status === "applied" || r.status === "already").map((r) => r.postId));
    // Days, not violations: one pile-up seen on three accounts of a cross-post is one day.
    v.remainingConflicts = new Set(violations(bookings, s.freq, s.tz).filter((x) => x.ids.some((id) => moved.has(id))).map((x) => civilKey(x.day))).size;
  }
  if (store) await db.agentOperation.updateMany({ where: { id: op.id }, data: { scope: JSON.stringify({ ...scope, verify: v }) } });
  return v;
}

function unscheduleRows(who: Who, posts: FoundPost[], restricted: Restricted, blocked = false): Row[] {
  return posts.map((p) => {
    const base = { postId: p.id, field: "status", before: p.status, after: "draft", baseRev: rev(p.status, p.scheduledAt, null) };
    if (blocked || !wholePost(who, p)) {
      noteRestricted(who, restricted, blockedTargets(who, p, {}));
      return { ...base, after: p.status, status: "skipped", code: "blocked_agent_permission", reason: MSG.offLimits };
    }
    return p.status === "scheduled" ? { ...base, status: "pending" } : { ...base, after: p.status, status: "skipped", code: "validation_failed", reason: "It isn't on the schedule." };
  });
}

/** R1574: the agent settings switch this kind of change off: every post is a blocked row that says so, and nothing else is worked out. */
function switchedOff(who: Who, posts: FoundPost[], e: Entities, flag: "editCaptions" | "manageSchedules"): Row[] {
  const reason = flag === "editCaptions" ? MSG.noCaptions : MSG.noSchedules;
  return posts.map((p) => {
    const base = { postId: p.id, baseRev: rev(p.status, p.scheduledAt, null), status: "skipped", code: "blocked_agent_permission", reason };
    if (e.action === "reschedule") return { ...base, field: "scheduledAt", before: p.scheduledAt?.toISOString() ?? null, after: requestedAt(p.scheduledAt, e, who.tz)?.toISOString() ?? p.scheduledAt?.toISOString() ?? null };
    if (e.action === "redistribute") return { ...base, field: "scheduledAt", before: p.scheduledAt?.toISOString() ?? null, after: p.scheduledAt?.toISOString() ?? null };
    if (e.action === "unschedule") return { ...base, field: "status", before: p.status, after: p.status };
    const t = p.targets[0];
    return { ...base, field: "caption", targetId: t?.id ?? null, platform: t?.platform ?? null, before: t?.caption ?? null, after: t?.caption ?? null };
  });
}

/** Failed destinations on accounts the agent may not manage: blocked, with the account on the Review permissions list. */
function blockedRetryRows(who: Who, posts: FoundPost[], q: TargetScope, restricted: Restricted): Row[] {
  const rows: Row[] = [];
  for (const p of posts) {
    const off = blockedTargets(who, p, q).filter((t) => t.platformStatus === "failed");
    noteRestricted(who, restricted, off);
    for (const t of off) rows.push({ postId: p.id, targetId: t.id, platform: t.platform, accountId: t.socialAccountId, field: "publish", before: "failed", after: "failed", baseRev: rev(p.status, p.scheduledAt, "failed"), status: "skipped", code: "blocked_agent_permission", reason: MSG.targetOffLimits });
  }
  return rows;
}

function retryRows(who: Who, posts: FoundPost[], q: TargetScope): Row[] {
  const rows: Row[] = [];
  for (const p of posts) {
    const failed = targetsInScope(who, p, q).filter((t) => t.platformStatus === "failed");
    if (!failed.length) rows.push({ postId: p.id, field: "publish", status: "skipped", reason: "Nothing on this post failed." });
    for (const t of failed) rows.push({ postId: p.id, targetId: t.id, platform: t.platform, accountId: t.socialAccountId, field: "publish", before: "failed", after: "queued", baseRev: rev(p.status, p.scheduledAt, "failed"), status: "pending" });
  }
  return rows;
}

/* ---------- R1568: captions the agent writes, and a draft of the best post ---------- */

/** How many posts one preview has captions written for (one AI request each), and how long the writing may take. */
export const GEN_MAX = 12;
const GEN_BUDGET_MS = 28_000;
const GEN_CONCURRENCY = 4;

/** What a preview has to say beyond its counts. `say` replaces the usual preview line, `note` follows it, `ask` is a question to answer first. */
type Said = { say?: string; note?: string; ask?: { question: string; chips: string[] } };
type Built = Said & { rows: Row[]; what?: string; unknownAccounts?: string[]; accounts?: { id: string; platform: string; name: string }[]; schedule?: SpreadJson; watch?: string[] };
const many = (c: number, one: string, more = `${one}s`) => `${c} ${c === 1 ? one : more}`;

/** R1595: hashtags as tokens; a new list keeps every tag already there and adds the new ones once (case-insensitive). */
export function mergeHashtags(existing: string | null | undefined, added: string | null | undefined): string {
  const tok = (s: string | null | undefined) => (s ?? "").split(/[\s,]+/).map((x) => x.trim()).filter(Boolean).map((x) => (x.startsWith("#") ? x : `#${x}`));
  const out = tok(existing);
  const seen = new Set(out.map((x) => x.toLowerCase()));
  for (const t of tok(added)) {
    if (seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out.join(" ");
}

/** R1600: an analysis that only holds the file's spoken language (lib/captions/multilingual) is not a watch yet. */
function hasStory(raw: string | null | undefined): boolean {
  try {
    const v = raw ? JSON.parse(raw) : null;
    return !!v && typeof v === "object" && typeof v.story === "string" && !!v.story.trim();
  } catch {
    return false;
  }
}

/** R1598: the videos of these posts that have no analysis yet (most WATCH_MAX), to be watched before any caption is written. */
const WATCH_MAX = 10;
async function unwatched(ownerId: string, posts: FoundPost[]): Promise<string[]> {
  const ids = [...new Set(posts.map((p) => p.mediaId).filter((x): x is string => !!x))];
  if (!ids.length) return [];
  const rows = await db.media.findMany({ where: { id: { in: ids }, userId: ownerId, deletedAt: null, mimeType: { startsWith: "video/" } }, select: { id: true, analysis: true } });
  return rows.filter((m) => !hasStory(m.analysis)).map((m) => m.id).slice(0, WATCH_MAX);
}

const NOTHING_TO_READ = "There is nothing I can read about this post (no transcript, video analysis or description), so I didn't guess. Add a few words about it in the editor, or analyse the video first.";

/**
 * R1598: what the creator just said about the video comes first. On a rewrite with such a note, it is the source: the
 * old caption, the post's description, its analysis and its title are what the creator is correcting, so none of them
 * is sent; only the words said in the video are kept. A rewrite without a note starts from the caption the creator
 * wrote (a real one, never a placeholder), marked as the old one. Never a title or a file name.
 */
function withNote(found: Map<string, CaptionSource>, posts: FoundPost[], rewrite: boolean, note: string | null): Map<string, CaptionSource> {
  if (!rewrite && !note) return found;
  const avoid = avoidOf(note);
  const out = new Map(found);
  for (const p of posts) {
    const had = out.get(p.id);
    const told = note ? `What this video really is, in the creator's own words. Write the caption from this: ${note}` : "";
    const keepOut = avoid.length ? `The creator asked that these words are not used: ${avoid.join(", ")}.` : "";
    const own = rewrite && !note ? p.targets.map((t) => (t.caption || t.description || "").trim()).find((w) => w && !needsCaption({ platform: "instagram", caption: w, description: null, title: null }, { postTitle: p.title, hook: p.hook })) : undefined;
    const bits = rewrite && note ? [told, keepOut, had?.said ?? ""] : [told, keepOut, had?.text ?? "", !had && own ? `The old caption, to be rewritten in new words: ${own}` : ""];
    const text = bits.filter(Boolean).join("\n\n").slice(0, ADAPT_MAX);
    if (!text) continue;
    out.set(p.id, { text, duration: had?.duration ?? null, longForm: had?.longForm ?? false, seen: rewrite && note ? null : (had?.seen ?? null), kinds: had?.kinds.length ? had.kinds : ["metadata"], said: had?.said ?? null, avoid });
  }
  return out;
}

/**
 * Captions (or, R1595, hashtags only) written now so the preview shows the exact words.
 *  captions  each destination whose caption is not real words (caption-state-core: null, empty, a file name, a bare
 *            "Part N of M", the title again, a stub) gets one; a "Part N of M" tag is kept on its own line. Its title
 *            where the platform has one and its hashtags are filled only when empty. A real caption is never touched.
 *  hashtags  each destination that takes hashtags gets the writer's tags after its own; no tag is ever dropped.
 * Sources are the transcript, the analysis and the creator's description (captions.ts), never a title or file name:
 * a post with none is skipped as cannot_analyze. Destinations the agent may not manage are blocked rows, per
 * destination, so the rest of the same post is still written. Words over a platform limit, or using a word the
 * creator asked the agent to avoid, are flagged and never saved.
 */
async function writtenRows(who: Who, posts: FoundPost[], blockedPosts: FoundPost[], q: TargetScope, restricted: Restricted, mode: "captions" | "hashtags", language: CaptionLanguage | null = null, how: { rewrite?: boolean; note?: string | null; languages?: string[] | null } = {}): Promise<Built> {
  const rewrite = mode === "captions" && !!how.rewrite;
  const sources = withNote(await captionSources(who.ownerId, posts.map((p) => p.id)), posts, rewrite, mode === "captions" ? (how.note ?? null) : null);
  const edited = mode === "captions" ? await editedTexts(who.ownerId, posts.map((p) => p.id)) : new Map<string, string[]>();
  const byPost = new Map<string, Row[]>();
  const jobs: FoundPost[] = [];
  const state = { blocked: null as HttpError | null, left: 0, asked: 0, cannot: 0 };
  const held = (p: FoundPost): Row[] => {
    const off = blockedTargets(who, p, q);
    noteRestricted(who, restricted, off);
    return off.map((t) => {
      const field: TextField = mode === "hashtags" ? "hashtags" : quickFields(t.platform as Platform).body;
      return { postId: p.id, targetId: t.id, platform: t.platform, accountId: t.socialAccountId, field, before: t[field], after: t[field], baseRev: rev(p.status, p.scheduledAt, t[field]), status: "skipped", code: "blocked_agent_permission", reason: MSG.targetOffLimits };
    });
  };
  for (const p of blockedPosts) byPost.set(p.id, held(p));
  /** The destinations of a post that want words in this mode. */
  const wanting = (p: FoundPost) =>
    targetsInScope(who, p, q).filter((t) => {
      if (!EDITABLE_TARGET.has(t.platformStatus)) return false;
      if (mode === "hashtags") return quickFields(t.platform as Platform).hashtags;
      // A rewrite replaces the words there are; otherwise only a destination without real words is written.
      return rewrite || needsCaption(t, { filename: p.media?.originalFilename ?? null, postTitle: p.title, hook: p.hook, userEdited: editedHere(edited.get(p.id), t) });
    });
  for (const p of posts) {
    const targets = targetsInScope(who, p, q);
    const off = held(p);
    // Kept even when the post is written below or left for the next round: a blocked destination is always shown.
    byPost.set(p.id, off);
    const skip = (reason: string, code: OutcomeCode | null = null) => byPost.set(p.id, [...off, { postId: p.id, field: mode === "hashtags" ? "hashtags" : "caption", status: "skipped", reason, ...(code ? { code } : {}) }]);
    if (!targets.length) skip(`This post has no destinations yet, so there ${mode === "hashtags" ? "are no hashtags" : "is no caption"} to write.`);
    else if (goneOut(p)) skip(MSG.goneOut, "already_publishing");
    else if (!targets.some((t) => EDITABLE_TARGET.has(t.platformStatus))) skip(MSG.targetOut, "already_publishing");
    else if (!wanting(p).length)
      byPost.set(p.id, [
        ...off,
        ...targets.map((t) => {
          const f: TextField = mode === "hashtags" ? "hashtags" : quickFields(t.platform as Platform).body;
          const base = { postId: p.id, targetId: t.id, platform: t.platform, accountId: t.socialAccountId, field: f, before: t[f], after: t[f] };
          if (mode !== "hashtags") return { ...base, status: "already" } satisfies Row;
          // Each destination with its own reason (REVIEW2 N9): only X has no hashtag field.
          if (!EDITABLE_TARGET.has(t.platformStatus)) return { ...base, status: "skipped", code: "already_publishing", reason: MSG.targetOut } satisfies Row;
          return { ...base, status: "skipped", code: "validation_failed", reason: "X keeps hashtags inside the post's words, so there is no hashtag field to fill." } satisfies Row;
        }),
      ]);
    else if (!sources.has(p.id)) {
      state.cannot++;
      skip(NOTHING_TO_READ, "cannot_analyze");
    } else if (jobs.length >= GEN_MAX) state.left++;
    else jobs.push(p);
  }
  const deadline = Date.now() + GEN_BUDGET_MS;
  await pool(jobs, GEN_CONCURRENCY, async (p) => {
    if (state.blocked || Date.now() >= deadline) {
      state.left++;
      return;
    }
    const off = byPost.get(p.id) ?? [];
    const targets = wanting(p);
    const platforms = PLATFORMS.filter((x) => targets.some((t) => t.platform === x));
    // R1602: "Telugu and English captions" = one version per language (lib/captions/post-captions), still one AI request per post.
    const bilingual = mode === "captions" && (how.languages?.length ?? 0) > 1;
    const w = bilingual ? await writeVersionCaptions(who, sources.get(p.id)!, platforms, how.languages!, p.mediaId ?? null) : await writeCaptions(who, sources.get(p.id)!, platforms, mode === "captions" ? language : null);
    if (!w.ok) {
      if (w.blocked) {
        state.blocked ??= w.blocked;
        state.left++;
      } else byPost.set(p.id, [...off, { postId: p.id, field: mode === "hashtags" ? "hashtags" : "caption", status: "skipped", code: "failed", reason: `The writer couldn't come up with ${mode === "hashtags" ? "hashtags" : "a caption"} for this one. Ask again in a moment.` }]);
      return;
    }
    state.asked++;
    const out: Row[] = [...off];
    for (const t of targets) {
      const platform = t.platform as Platform;
      const f = quickFields(platform);
      const base = { postId: p.id, targetId: t.id, platform: t.platform, accountId: t.socialAccountId };
      const c = w.items.find((x) => x.platform === platform);
      const set: [TextField, string][] = [];
      if (mode === "hashtags") {
        const next = c?.hashtags?.trim() ? mergeHashtags(t.hashtags, c.hashtags) : (t.hashtags ?? "");
        if (!c?.hashtags?.trim()) {
          out.push({ ...base, field: "hashtags", before: t.hashtags, after: t.hashtags, status: "skipped", reason: "The writer had no hashtags for this platform." });
          continue;
        }
        if (next === (t.hashtags ?? "").trim()) {
          out.push({ ...base, field: "hashtags", before: t.hashtags, after: t.hashtags, status: "already" });
          continue;
        }
        set.push(["hashtags", next]);
      } else {
        const body = ((f.body === "description" ? c?.description || c?.caption : c?.caption) ?? "").trim();
        if (!c || !body) {
          out.push({ ...base, field: f.body, before: t[f.body], after: t[f.body], status: "skipped", reason: "The writer had nothing for this platform." });
          continue;
        }
        set.push([f.body, seriesCaption(body, seriesTagOf(t[f.body]) ?? seriesTagOf(t.caption) ?? seriesTagOf(t.description) ?? seriesTagFrom(p.title, p.batchName), bilingual ? null : language)]);
        // R1598: a rewrite told what the video really is replaces the old title and hashtags too; otherwise only empty ones are filled.
        const all = rewrite && !!how.note;
        if (f.title && c.title?.trim() && (all || !(t.title ?? "").trim()) && c.title.trim() !== (t.title ?? "").trim()) set.push(["title", c.title.trim()]);
        if (f.hashtags && c.hashtags?.trim() && (all || !(t.hashtags ?? "").trim()) && c.hashtags.trim() !== (t.hashtags ?? "").trim()) set.push(["hashtags", c.hashtags.trim()]);
      }
      const next = { title: t.title, caption: t.caption, description: t.description, hashtags: t.hashtags };
      for (const [k, v] of set) next[k] = v;
      const issue = copyLimitIssues({ platform, ...next, firstComment: t.firstComment, thread: t.thread }, p.format as PostFormat)[0];
      const bad = w.banned.find((b) => b.platform === platform);
      const reason = issue ? `${issue.message} Write this one by hand.` : bad ? `The writer used "${bad.word}", a word you asked the agent to avoid. Write this one by hand.` : null;
      for (const [k, v] of set) out.push({ ...base, field: k, before: t[k], after: v, baseRev: rev(p.status, p.scheduledAt, t[k]), status: reason ? "flagged" : "pending", ...(reason ? { code: "validation_failed", reason } : {}) });
    }
    byPost.set(p.id, out);
  });
  const rows = [...posts, ...blockedPosts].flatMap((p) => byPost.get(p.id) ?? []);
  const ready = new Set(rows.filter((r) => r.status === "pending").map((r) => r.postId)).size;
  // R1598: a video nobody has watched yet is watched first (lib/agent/engine.ts watchRun), never captioned from filler.
  const unread = posts.filter((p) => rows.some((r) => r.postId === p.id && r.code === "cannot_analyze"));
  const watch = mode === "captions" ? await unwatched(who.ownerId, unread) : [];
  const notes: string[] = [];
  const thing = mode === "hashtags" ? "hashtags" : "a caption";
  if (state.asked) notes.push(`Writing them used ${many(state.asked, "AI request")}.`);
  if (state.blocked) notes.push(state.blocked.message);
  if (watch.length) notes.push(watchingText(watch.length));
  else if (state.cannot && ready) notes.push(`${many(state.cannot, "post")} had nothing I could read, so I didn't guess ${mode === "hashtags" ? "hashtags" : "captions"} for ${state.cannot === 1 ? "it" : "them"}.`);
  if (state.left) notes.push(`${many(state.left, "more post")} still ${state.left === 1 ? "needs" : "need"} ${thing}${state.blocked ? "." : `: I write ${GEN_MAX} at a time. Approve these, then ask again for the rest.`}`);
  const said: Said & { watch?: string[] } = { ...(notes.length ? { note: notes.join(" ") } : {}), ...(watch.length ? { watch } : {}) };
  // Nothing to approve: say why, in place of "none of them needs this change".
  if (!ready && state.blocked) return { rows, say: state.blocked.message };
  const open = rows.filter((r) => r.status !== "already");
  if (!ready && open.length && open.every((r) => r.status === "skipped") && !rows.some((r) => isBlocking(r.code))) {
    const first = open[0]!.reason ?? "";
    const lead = mode === "hashtags" ? `I found ${many(posts.length, "post")} for hashtags` : `I found ${many(posts.length, "post")} with no caption`;
    if (watch.length && watch.length >= state.cannot) return { rows, watch, say: `${lead}. ${watchingText(watch.length)}` };
    return { rows, ...said, say: `${lead}, but couldn't write ${posts.length === 1 ? "it" : "any of them"}. ${open.every((r) => r.reason === first) ? first : "Open the list to see why for each post."}` };
  }
  return { rows, ...said };
}

/* ---------- R1628: the captions a post already has, in another language or tone ---------- */

/** The most posts one rewrite covers (one AI request each), and how long the first answer may keep writing. */
const REWRITE_MAX = 200;
const WRITE_FIRST_MS = 25_000;
const WRITE_LEASE_MS = 60_000;
const WRITE_CONCURRENCY = 4;
const REWRITE_MORE = `One change covers ${REWRITE_MAX} posts. Approve these, then ask again for the rest.`;
const NOT_WRITTEN = "The writer couldn't come up with a caption for this one. Try writing it again.";

export type CaptionRewriter = typeof rewriteCaptions;
let rewriter: CaptionRewriter = rewriteCaptions;
/** Tests install a deterministic writer; null puts the caption engine back. */
export function setCaptionRewriter(fn: CaptionRewriter | null): void {
  rewriter = fn ?? rewriteCaptions;
}

const goesOutSoon = (p: FoundPost, t: FoundTarget) => goneOut(p) || !EDITABLE_TARGET.has(t.platformStatus);

/**
 * One row per destination whose words will be rewritten ("writing"), plus one for its hashtags when they were asked
 * for. Everything that is left alone is a row too, with the reason: nothing matched is ever dropped in silence. A
 * caption that is only a file name or "Part 05" is no caption: it is written from what was said and seen in the
 * video, and when there is nothing to read it is left alone instead of guessed.
 */
async function rewriteRows(who: Who, posts: FoundPost[], blockedPosts: FoundPost[], e: Entities, q: TargetScope, restricted: Restricted): Promise<Built> {
  const rows: Row[] = [];
  const edited = await editedTexts(who.ownerId, posts.map((p) => p.id));
  const stub = (p: FoundPost, t: FoundTarget) => needsCaption(t, { filename: p.media?.originalFilename ?? null, postTitle: p.title, hook: p.hook, userEdited: editedHere(edited.get(p.id), t) });
  const empty = posts.filter((p) => targetsInScope(who, p, q).some((t) => !goesOutSoon(p, t) && stub(p, t)));
  const sources = empty.length ? await captionSources(who.ownerId, empty.map((p) => p.id)) : new Map<string, CaptionSource>();
  const unread: FoundPost[] = [];
  let taken = 0;
  for (const p of [...posts, ...blockedPosts]) {
    const off = blockedTargets(who, p, q);
    noteRestricted(who, restricted, off);
    const row = (t: FoundTarget, field: TextField, x: Partial<Row>): Row => ({ postId: p.id, targetId: t.id, platform: t.platform, accountId: t.socialAccountId, field, before: t[field], after: t[field], baseRev: rev(p.status, p.scheduledAt, t[field]), status: "skipped", ...x });
    for (const t of off) rows.push(row(t, quickFields(t.platform as Platform).body, { code: "blocked_agent_permission", reason: MSG.targetOffLimits }));
    const targets = targetsInScope(who, p, q);
    if (!targets.length && !off.length) rows.push({ postId: p.id, field: "caption", status: "skipped", reason: "This post has no destinations yet, so there is no caption to change." });
    if (!targets.length) continue;
    const todo: FoundTarget[] = [];
    for (const t of targets) {
      const f = quickFields(t.platform as Platform).body;
      if (goesOutSoon(p, t)) rows.push(row(t, f, { code: "already_publishing", reason: goneOut(p) ? MSG.goneOut : MSG.targetOut }));
      else if (stub(p, t) && !sources.has(p.id)) {
        rows.push(row(t, f, { code: "cannot_analyze", reason: NOTHING_TO_READ }));
        if (!unread.includes(p)) unread.push(p);
      } else if (e.into && !e.style && !e.withTags && !stub(p, t) && alreadyIn(e.into, t[f] ?? "")) rows.push(row(t, f, { status: "already" }));
      else todo.push(t);
    }
    if (!todo.length) continue;
    if (taken >= REWRITE_MAX) {
      for (const t of todo) rows.push(row(t, quickFields(t.platform as Platform).body, { code: "not_written", reason: REWRITE_MORE }));
      continue;
    }
    taken++;
    for (const t of todo) {
      const f = quickFields(t.platform as Platform);
      rows.push(row(t, f.body, { status: WRITING, after: null }));
      if (e.withTags && f.hashtags) rows.push(row(t, "hashtags", { status: WRITING, after: null }));
    }
  }
  // R1598: a video nobody has watched yet can be watched first; until then its caption is left alone.
  const watch = await unwatched(who.ownerId, unread);
  return { rows, ...(watch.length ? { watch } : {}) };
}

type WriteRow = Pick<AgentOperationChange, "id" | "postId" | "targetId" | "platform" | "field" | "before" | "status" | "code">;

/** One post's words: one request to the caption engine, whatever number of destinations it has. */
async function writePost(who: { ownerId: string; now: Date }, e: Entities, postId: string, rows: WriteRow[], src: CaptionSource | undefined): Promise<HttpError | null> {
  const put = (ids: string[], data: Prisma.AgentOperationChangeUpdateManyMutationInput) => (ids.length ? db.agentOperationChange.updateMany({ where: { id: { in: ids }, status: WRITING }, data }) : null);
  const p = await db.post.findFirst({ where: { id: postId, userId: who.ownerId, ...ACTIVE_WHERE }, select: { title: true, hook: true, format: true, mediaId: true, batchName: true, media: { select: { originalFilename: true } }, targets: true } });
  if (!p) {
    await put(rows.map((r) => r.id), { status: "skipped", code: "deleted", reason: MSG.deleted });
    return null;
  }
  const edited = (await editedTexts(who.ownerId, [postId])).get(postId);
  const words = rows.filter((r) => r.field !== "hashtags" && r.targetId);
  const stub = (r: WriteRow) => {
    const t = p.targets.find((x) => x.id === r.targetId);
    return !withoutSeries(r.before ?? "") || (!!t && needsCaption(t, { filename: p.media?.originalFilename ?? null, postTitle: p.title, hook: p.hook, userEdited: editedHere(edited, t) }));
  };
  const fresh = words.filter(stub);
  const kept = words.filter((r) => !fresh.includes(r));
  const note = [e.note, e.style ? `What the creator asked for: ${e.style}` : ""].filter(Boolean).join("\n") || undefined;
  const got = new Map<string, { text: string; tags?: string; bad?: string }>();
  let blocked: HttpError | null = null;
  if (kept.length) {
    const language = e.into ?? captionLanguage(kept.map((r) => r.before ?? "").join("\n"));
    const w = await rewriter(who.ownerId, { language, places: kept.map((r) => ({ id: r.targetId!, platform: r.platform as Platform, text: withoutSeries(r.before ?? "") })), heard: src?.said ?? null, seen: src?.seen ?? null, tags: !!e.withTags, note }, { chargeAs: "agent", payer: who.ownerId, now: who.now, timeoutMs: 24_000 });
    if (w.ok) for (const i of w.items) got.set(i.id, { text: i.text, tags: i.hashtags });
    else blocked = w.blocked;
  }
  if (fresh.length && src && !blocked) {
    const platforms = PLATFORMS.filter((x) => fresh.some((r) => r.platform === x));
    const w = e.into ? await writeVersionCaptions(who, src, platforms, [e.into], p.mediaId ?? null) : await writeCaptions(who, src, platforms);
    if (w.ok)
      for (const r of fresh) {
        const c = w.items.find((x) => x.platform === r.platform);
        const text = ((r.field === "description" ? c?.description || c?.caption : c?.caption) ?? "").trim();
        const bad = w.banned.find((b) => b.platform === r.platform);
        if (text) got.set(r.targetId!, { text, tags: c?.hashtags ?? undefined, ...(bad ? { bad: `The writer used "${bad.word}", a word you asked the agent to avoid. Edit this one by hand.` } : {}) });
      }
    else blocked = w.blocked;
  }
  for (const r of words) {
    const tagRow = rows.find((x) => x.field === "hashtags" && x.targetId === r.targetId);
    const g = got.get(r.targetId!);
    const t = p.targets.find((x) => x.id === r.targetId);
    if (!g || !t) {
      await put([r.id, ...(tagRow ? [tagRow.id] : [])], { status: "skipped", code: "not_written", reason: blocked?.message ?? (fresh.includes(r) && !src ? NOTHING_TO_READ : NOT_WRITTEN), ...(fresh.includes(r) && !src ? { code: "cannot_analyze" } : {}) });
      continue;
    }
    const text = keepSeriesTag(g.text, seriesTagOf(r.before));
    const next = { title: t.title, caption: t.caption, description: t.description, hashtags: tagRow && g.tags ? g.tags : t.hashtags, [r.field]: text };
    const issue = copyLimitIssues({ platform: t.platform as Platform, ...next, firstComment: t.firstComment, thread: t.thread }, p.format as PostFormat)[0];
    const reason = issue?.message ?? g.bad ?? null;
    const done = reason ? { status: "flagged", code: "validation_failed", reason } : { status: "pending", code: null, reason: null };
    await put([r.id], holds(text, r.before) ? { status: "already", after: text } : { ...done, after: text });
    if (tagRow) await put([tagRow.id], g.tags && !holds(g.tags, tagRow.before) ? { ...done, after: g.tags } : { status: "already", after: tagRow.before });
  }
  return blocked;
}

/**
 * R1628: writes the captions a rewrite still waits for, inside a time budget, and can be called again to go on: the
 * first answer, the open tab and the cron sweep all come through here, one at a time (a lease). When the last one is
 * written the change becomes the preview that waits for a yes. Nothing here touches a post.
 */
export async function writeMore(ownerId: string, id: string, opts: { budgetMs: number }): Promise<AgentOperation | null> {
  const deadline = Date.now() + opts.budgetMs;
  const mine = { id, ownerId, status: "preparing" };
  const lease = () => ({ leaseUntil: new Date(Date.now() + WRITE_LEASE_MS) });
  const claim = await db.agentOperation.updateMany({ where: { ...mine, kind: "rewrite_captions", OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] }, data: lease() });
  const op = await db.agentOperation.findFirst({ where: { id, ownerId } });
  if (!op || !claim.count) return op;
  const e = operationEntities(op);
  const who = { ownerId, now: new Date() };
  try {
    const rows: WriteRow[] = await db.agentOperationChange.findMany({ where: { operationId: id, status: WRITING }, orderBy: { idx: "asc" }, select: { id: true, postId: true, targetId: true, platform: true, field: true, before: true, status: true, code: true } });
    const postIds = [...new Set(rows.map((r) => r.postId))];
    const sources = new Map<string, Map<string, CaptionSource>>();
    const sourceOf = async (postId: string) => {
      const chunk = postIds.slice(Math.floor(postIds.indexOf(postId) / 20) * 20).slice(0, 20);
      const key = chunk[0]!;
      if (!sources.has(key)) sources.set(key, await captionSources(ownerId, chunk));
      return sources.get(key)!.get(postId);
    };
    const state = { blocked: null as HttpError | null, gone: false };
    await pool(postIds, WRITE_CONCURRENCY, async (postId) => {
      if (state.blocked || state.gone || Date.now() >= deadline) return;
      // Cancelled or replaced while it was writing: stop spending on it.
      if (!(await db.agentOperation.updateMany({ where: mine, data: lease() })).count) {
        state.gone = true;
        return;
      }
      const own = rows.filter((r) => r.postId === postId);
      try {
        state.blocked ??= await writePost(who, e, postId, own, await sourceOf(postId));
      } catch (err) {
        console.error("[agent rewrite]", err instanceof Error ? err.message : err);
        await db.agentOperationChange.updateMany({ where: { id: { in: own.map((r) => r.id) }, status: WRITING }, data: { status: "skipped", code: "not_written", reason: NOT_WRITTEN } });
      }
    });
    // The allowance is used up (or AI is off on this plan): the rest says so, and what was written still waits for a yes.
    if (state.blocked) await db.agentOperationChange.updateMany({ where: { operationId: id, status: WRITING }, data: { status: "skipped", code: "not_written", reason: state.blocked.message } });
    if (!state.gone && !(await db.agentOperationChange.count({ where: { operationId: id, status: WRITING } }))) await writingDone(op, state.blocked);
  } finally {
    await db.agentOperation.updateMany({ where: mine, data: { leaseUntil: null } }).catch(() => null);
  }
  return db.agentOperation.findFirst({ where: { id, ownerId } });
}

async function writingDone(op: AgentOperation, blocked: HttpError | null): Promise<void> {
  const pending = await db.agentOperationChange.findMany({ where: { operationId: op.id, status: "pending" }, select: { postId: true } });
  const reapprove = await approvedCount(op.ownerId, [...new Set(pending.map((r) => r.postId))]);
  const scope = parse<ScopeJson>(op.scope, {});
  const note = [blocked?.message, againText(reapprove)].filter(Boolean).join(" ");
  const n = await db.agentOperation.updateMany({ where: { id: op.id, status: "preparing" }, data: { status: "preview", total: pending.length, leaseUntil: null, scope: JSON.stringify({ ...scope, reapprove, ...(note ? { note } : {}) }) } });
  if (!n.count) return;
  await recount(op.id);
  await agentEvent(op.ownerId, { actorId: op.actorId, actor: "agent", type: "operation.preview", summary: `Preview ready: ${op.kind}, ${pending.length} changes.`, data: { operationId: op.id, taskId: op.taskId, kind: op.kind } });
}

/** "Try writing again": only the captions that couldn't be written, on a preview that still waits. */
export async function rewriteAgain(ownerId: string, id: string): Promise<number> {
  const rows = await db.agentOperationChange.findMany({ where: { operationId: id, ownerId, status: "skipped", code: "not_written", targetId: { not: null } }, select: { id: true } });
  if (!rows.length) return 0;
  const n = await db.agentOperation.updateMany({ where: { id, ownerId, kind: "rewrite_captions", status: "preview" }, data: { status: "preparing", leaseUntil: null } });
  if (!n.count) return 0;
  await db.agentOperationChange.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: WRITING, code: null, reason: null, after: null } });
  return rows.length;
}

/** The rewrites whose tab was closed: carried on, or closed when nothing finished them for an hour. */
async function sweepRewrites(now: Date, deadline: number): Promise<void> {
  const stale = await db.agentOperation.findMany({ where: { status: "preparing", kind: "rewrite_captions", updatedAt: { lt: new Date(now.getTime() - 20_000) }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] }, orderBy: { updatedAt: "asc" }, take: 3 });
  for (const op of stale) {
    if (op.createdAt.getTime() < now.getTime() - REWRITE_MAX_MS) {
      const n = await db.agentOperation.updateMany({ where: { id: op.id, status: "preparing" }, data: { status: "superseded", idemKey: null } });
      if (n.count) await syncTask(op, "failed", "The new captions took too long to write. Nothing was changed. Ask again.");
      continue;
    }
    if (deadline - Date.now() < 4_000) return;
    const done = await writeMore(op.ownerId, op.id, { budgetMs: Math.min(20_000, deadline - Date.now() - 2_000) });
    if (done?.status === "preview" && done.taskId) await settlePreview(done.ownerId, done.taskId, done.id);
  }
}

/** After the writing or a decision: the task waits on what is left (a yes, access, a decision), or ends when nothing is. */
export async function settlePreview(ownerId: string, taskId: string, operationId: string): Promise<void> {
  const op = await db.agentOperation.findFirst({ where: { id: operationId, ownerId }, select: { kind: true, params: true } });
  const t = await postCounts(operationId);
  const redo = t.reasons.some((r) => r.code === "not_written");
  const status = t.pending || t.deselected || (op?.kind === "rewrite_captions" && (t.flagged || redo)) ? "awaiting_approval" : t.blocked ? "needs_permission" : t.needsInput ? "needs_attention" : null;
  if (status) {
    // spec 9: what the posts look like when the change is shown, so the finished one is checked against it.
    if (op?.kind === "rewrite_captions") await import("./services/bulk-pipeline").then((m) => m.savePrint(ownerId, operationId)).catch((err: unknown) => console.error("[agent rewrite] print", err instanceof Error ? err.message : err));
    await db.agentTask.updateMany({ where: { id: taskId, ownerId, operationId, status: { in: ["planning", ...PREVIEW_STATUSES] } }, data: { status, finishedAt: null } });
    return;
  }
  // Every post kept as it was: a record of why, never a plan to run.
  const cannot = t.reasons.find((r) => r.code === "cannot_analyze")?.posts ?? 0;
  const invalid = await db.agentOperationChange.count({ where: { operationId, code: "validation_failed" } });
  const words = !!op && isWordKind(op.kind);
  const lead = "Nothing was changed";
  const note = invalid || cannot || t.skipped ? `${lead}. Open the card to see why each post was left as it is.` : words ? `${lead}: every caption already is what you asked for.` : `${lead}: every post keeps its original time.`;
  await db.agentOperation.updateMany({ where: { id: operationId, ownerId, status: "preview" }, data: { status: "completed", finishedAt: new Date(), idemKey: null } });
  await db.agentTask.updateMany({ where: { id: taskId, ownerId, operationId }, data: { status: "completed", finishedAt: new Date(), result: JSON.stringify({ note, onCard: true }) } });
}

/* ---------- R1628: the creator's own changes to a caption preview ---------- */

const EDITABLE_ROW = ["pending", "flagged", DESELECTED, "already"];

/**
 * Before the yes only: the creator rewords one caption, or leaves a post out (and takes it back). The words go
 * through the same platform limits as any caption; the preview's totals and version move with it.
 */
export async function editPreview(who: Who, id: string, d: { rowId?: string; postId?: string; after?: string; selected?: boolean }): Promise<void> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  if (!isWordKind(op.kind)) throw new HttpError(409, "Only captions can be edited here.", "NOT_EDITABLE");
  const closed = () => new HttpError(409, op.status === "preparing" ? "The new captions are still being written." : "This change is no longer waiting for your approval.", "NOT_PENDING");
  if (op.status !== "preview") throw closed();
  const rows = await db.agentOperationChange.findMany({ where: { operationId: id, ownerId: who.ownerId, status: { in: EDITABLE_ROW }, targetId: { not: null }, ...(d.rowId ? { id: d.rowId } : { postId: d.postId ?? "" }) } });
  if (!rows.length || (d.after !== undefined && rows.length !== 1)) throw new HttpError(404, "That caption isn't part of this change.", "NOT_FOUND");
  // The yes and an edit can't cross: the preview has to be waiting still, and an approval that read the old version fails.
  const held = await db.agentOperation.updateMany({ where: { id, ownerId: who.ownerId, status: "preview" }, data: { updatedAt: new Date() } });
  if (!held.count) throw closed();
  for (const r of rows) {
    const after = d.after !== undefined ? d.after.replace(/\r\n?/g, "\n").trim() : (r.after ?? "");
    const issue = await rowIssue(who.ownerId, op.id, r, after);
    const off = d.selected === undefined ? r.status === DESELECTED : !d.selected;
    const status = holds(after, r.before) ? (r.status === "already" || d.after !== undefined ? "already" : off ? DESELECTED : "pending") : off ? DESELECTED : issue ? "flagged" : "pending";
    await db.agentOperationChange.updateMany({ where: { id: r.id, status: { in: EDITABLE_ROW } }, data: { after, status, code: status === "flagged" ? "validation_failed" : null, reason: status === "flagged" ? issue : null } });
  }
  const total = await db.agentOperationChange.count({ where: { operationId: id, status: "pending" } });
  await db.agentOperation.updateMany({ where: { id, status: "preview" }, data: { total } });
  await recount(id);
}

async function rowIssue(ownerId: string, operationId: string, r: AgentOperationChange, after: string): Promise<string | null> {
  const t = await db.postTarget.findFirst({ where: { id: r.targetId ?? "", post: { userId: ownerId } }, include: { post: { select: { format: true } } } });
  if (!t || !isTextField(r.field)) return MSG.deleted;
  const next = { title: t.title, caption: t.caption, description: t.description, hashtags: t.hashtags };
  for (const o of await db.agentOperationChange.findMany({ where: { operationId, targetId: t.id, status: { in: ["pending", "flagged"] } } })) if (isTextField(o.field) && o.after != null) next[o.field] = o.after;
  next[r.field] = after;
  if (r.field !== "hashtags" && r.field !== "title" && !after && (t.post.format === "text" || r.before?.trim())) return "Write a caption, or leave this post out.";
  return copyLimitIssues({ platform: t.platform as Platform, ...next, firstComment: t.firstComment, thread: t.thread }, t.post.format as PostFormat)[0]?.message ?? null;
}

/**
 * "Take my best-performing video and prepare it as a draft for another platform." Best is by the numbers Outlly
 * holds (lib/agent/performance.ts), never a model's pick. The draft goes to connected accounts the agent may use
 * that the post is not already on; when several platforms could take it and none was named (or remembered), the
 * creator is asked which. One row per account; approving makes ONE draft and publishes nothing.
 */
async function bestDraftRows(who: Who, posts: FoundPost[], e: Entities): Promise<Built> {
  const kind = e.format === "video" ? "video" : "post";
  const { ranked, measured } = await rankPosts(who, posts, {}, 1);
  const best = ranked[0];
  if (!best) return { rows: [], say: `None of your published ${kind}s has numbers yet, so I can't tell which one did best. Numbers show up a few hours after a post goes out.` };
  const p = best.post;
  const r = await resolveAccounts(who, e.accountNames ?? []);
  const on = new Set(p.targets.map((t) => t.socialAccountId));
  const onPlatforms = new Set(p.targets.map((t) => t.platform));
  let open = r.all.filter((a) => isPlatform(a.platform) && supportsFormat(a.platform, p.format as PostFormat) && !on.has(a.id));
  if (e.accountNames?.length) open = open.filter((a) => r.ids.includes(a.id));
  if (e.platforms?.length) open = open.filter((a) => (e.platforms as string[]).includes(a.platform));
  // "Another platform": one the post has not been to.
  else if (!e.accountNames?.length) open = open.filter((a) => !onPlatforms.has(a.platform));
  const lead = `Your best ${kind} has ${scoreWords(best)}${measured > 1 ? `, the most of ${measured} published ${kind}s with numbers` : ""}.`;
  const more = { unknownAccounts: r.unknown, accounts: r.all };
  const nameOf = (x: string) => (isPlatform(x) ? PLATFORM_META[x].name : x);
  if (!open.length) {
    const why = e.platforms?.length || e.accountNames?.length ? "No connected account you named can take it, or it is already there." : "It is already on every connected platform that can take it.";
    return { rows: [], ...more, say: `${lead} ${why} Connect another account in Accounts, then ask again.` };
  }
  let platforms = PLATFORMS.filter((x) => open.some((a) => a.platform === x));
  // Accounts the creator asked the agent to remember come first, when they settle it.
  const liked = open.filter((a) => who.settings.preferences.accounts.includes(a.id));
  if (liked.length && (e.platforms?.length ? platforms.every((x) => liked.some((a) => a.platform === x)) : true)) {
    const one = PLATFORMS.filter((x) => liked.some((a) => a.platform === x));
    if (e.platforms?.length || one.length === 1) {
      open = liked;
      platforms = one;
    }
  }
  if (platforms.length > 1 && !e.platforms?.length && !e.accountNames?.length) {
    return { rows: [], ...more, ask: { question: `${lead} Which platform should the draft be for?`, chips: platforms.slice(0, 6).map(nameOf) } };
  }
  const names = listOf(platforms.map(nameOf));
  const rows: Row[] = open.map((a) => ({ postId: p.id, platform: a.platform, accountId: a.id, field: "draft", before: null, after: `A new draft for ${nameOf(a.platform)}`, baseRev: rev(p.status, p.scheduledAt, null), status: "pending" }));
  return { rows, ...more, what: `Make a draft of your best ${kind} for ${names}`, say: `${lead} Make a draft of it for ${names}? It stays a draft: nothing is published or scheduled.` };
}

/** `reapprove`: posts in this change that were already approved and will need approval again once their words change. */
/** `blocked` and `needsInput` (R1574): posts the agent may not change yet, and posts waiting for a decision (a time that has passed). */
export type PreviewResult = Said & { operationId: string | null; posts: number; toChange: number; reapprove: number; truncated: boolean; notAllowed: number; unknownAccounts: string[]; accounts: { id: string; platform: string; name: string }[]; blocked?: number; needsInput?: number; schedule?: ScheduleSummary; unlinked?: { posts: number; platforms: string[] }; restrictedNames?: string[]; watch?: string[]; writing?: { left: number; ready: number }; /** R1628: stopped, or replaced by a newer request, while its captions were being written. */ gone?: boolean; cannotAnalyze?: number };

/**
 * New words on a post that was approved send it back for approval (lib/review.ts: an approval only clears the
 * version it saw), and a post waiting for approval does not go out. One post edited by hand does this on purpose;
 * a bulk change has to say how many, so the count is read here for the preview (review M3).
 */
async function approvedCount(ownerId: string, postIds: string[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < postIds.length; i += 200) {
    const gated = await db.post.findMany({ where: { userId: ownerId, id: { in: postIds.slice(i, i + 200) }, requireApproval: true }, select: { id: true, requireApproval: true, editedAt: true, editedById: true } });
    await pool(gated, CONCURRENCY, async (p) => {
      if (await isApproved(p)) n++;
    });
  }
  return n;
}
const againText = (n: number) => (n ? `${n} of these ${n === 1 ? "was" : "were"} already approved and will need approval again.` : "");

const WRITING_STALE_MS = 120_000;
/** R1628: a rewrite nobody finished for this long is closed; until then the open tab and the sweep carry it on. */
const REWRITE_MAX_MS = 60 * 60_000;
/** How long written captions whose preview was replaced can still be shown again instead of written again. */
const REUSE_WRITTEN_MS = 10 * 60_000;
/** A claim this old has no writer left (a writing takes seconds): the sweep closes it. */
const PREPARING_MAX_MS = 10 * 60_000;
const WRITING_NOW = "Those captions are being written right now. Ask again in a moment.";
const WRITTEN_ELSEWHERE = "Captions for these posts are already written and waiting for a yes in another chat. Approve or cancel them there first.";

/**
 * Writing captions spends AI requests, so the operation row is claimed BEFORE anything is written (review L10): the
 * unique key lets one writer through, and a second ask for the same posts at the same moment is told to wait instead
 * of paying again. The claim is a row with status "preparing"; it becomes the preview when the words are ready, and
 * is removed when there is nothing to show. A claim whose writer died is taken over after two minutes.
 */
async function claimWriting(who: Who, input: { taskId: string | null; conversationId: string | null; entities: Entities }, idemKey: string, hash: string, matched: number): Promise<{ op: AgentOperation } | { prior: AgentOperation } | { say: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const prior = await db.agentOperation.findFirst({ where: { ownerId: who.ownerId, idemKey } });
    if (prior?.status === "preview") {
      if (prior.taskId === input.taskId) return { prior };
      const held = await holderOf(who, prior);
      if (held === "waiting") return { say: WRITTEN_ELSEWHERE };
      // Nobody can say yes to it any more: it is replaced. Someone else's, which this person can't open, stays
      // theirs to approve or cancel and only gives the key up (whichever is approved second sees the posts changed).
      await db.agentOperation.updateMany({ where: { id: prior.id, idemKey, status: "preview" }, data: { idemKey: null, ...(held === "gone" ? { status: "superseded" } : {}) } });
    } else {
      if (prior?.status === "preparing" && (prior.kind === "rewrite_captions" ? prior.updatedAt : prior.createdAt).getTime() > Date.now() - WRITING_STALE_MS) return { say: WRITING_NOW };
      // A finished change, or a claim nobody is working on any more, gives the key up.
      if (prior) await db.agentOperation.updateMany({ where: { id: prior.id, idemKey }, data: { idemKey: null, ...(prior.status === "preparing" ? { status: "superseded" } : {}) } });
    }
    const kept = await reuseWritten(who, input, idemKey, hash);
    if (kept) return { prior: kept };
    try {
      return { op: await db.agentOperation.create({ data: { ownerId: who.ownerId, actorId: who.actorId, taskId: input.taskId, conversationId: input.conversationId, kind: input.entities.action ?? "generate_captions", params: JSON.stringify({ entities: input.entities }), scope: "{}", summary: whatOf(input.entities).slice(0, 400), risk: "reversible", status: "preparing", idemKey, matched, total: 0 } }) };
    } catch (err) {
      if ((err as { code?: string })?.code !== "P2002") throw err;
    }
  }
  return { say: WRITING_NOW };
}
const dropClaim = (id: string) => db.agentOperation.deleteMany({ where: { id, status: "preparing" } }).catch(() => ({ count: 0 }));

/**
 * Who holds written captions that wait for a yes under another task. "waiting": a task this person can open still
 * waits on them, so they are told to answer there. "gone": the task is closed or its chat was deleted, so no yes
 * can ever come (a deleted chat used to block these posts for good). "hidden": someone else's task that this
 * person can't open.
 */
async function holderOf(who: Who, prior: AgentOperation): Promise<"waiting" | "gone" | "hidden"> {
  const task = prior.taskId ? await db.agentTask.findFirst({ where: { id: prior.taskId, ownerId: who.ownerId }, select: { status: true, actorId: true, conversationId: true, operationId: true } }) : null;
  if (!task || !task.conversationId) return "gone";
  // The task that just wrote them is a moment away from waiting: its own turn is still saving the preview.
  const saving = ["understanding", "resolving", "retrieving", "planning"].includes(task.status) && prior.updatedAt.getTime() > Date.now() - WRITING_STALE_MS;
  if (!saving && (task.status !== "awaiting_approval" || task.operationId !== prior.id)) return "gone";
  if (!(await db.agentConversation.count({ where: { id: task.conversationId, ownerId: who.ownerId } }))) return "gone";
  return who.reachesAll || task.actorId === who.actorId ? "waiting" : "hidden";
}

/**
 * Captions this person had written a few minutes ago, for the same request and the same unchanged posts, whose
 * preview was replaced since (a lookup that asked "which post?" in between, a deleted chat). They become the
 * preview again under the new task: nothing is written, and nothing is charged, a second time.
 */
async function reuseWritten(who: Who, input: { taskId: string | null; conversationId: string | null; entities?: Entities }, idemKey: string, hash: string): Promise<AgentOperation | null> {
  const recent = await db.agentOperation.findMany({
    where: { ownerId: who.ownerId, actorId: who.actorId, kind: input.entities?.action ?? "generate_captions", status: "superseded", idemKey: null, total: { gt: 0 }, updatedAt: { gt: new Date(Date.now() - REUSE_WRITTEN_MS) } },
    orderBy: { updatedAt: "desc" },
    take: 5,
  });
  const hit = recent.find((o) => parse<ScopeJson>(o.scope, {}).hash === hash);
  if (!hit) return null;
  try {
    const n = await db.agentOperation.updateMany({ where: { id: hit.id, ownerId: who.ownerId, status: "superseded", idemKey: null }, data: { status: "preview", idemKey, taskId: input.taskId, conversationId: input.conversationId } });
    if (!n.count) return null;
  } catch (err) {
    // Someone else took the key in this very moment: the caller's next look finds theirs.
    if ((err as { code?: string })?.code === "P2002") return null;
    throw err;
  }
  // The closed task it was written for no longer shows it as its own.
  if (hit.taskId && hit.taskId !== input.taskId) await db.agentTask.updateMany({ where: { id: hit.taskId, ownerId: who.ownerId, operationId: hit.id, status: { notIn: ["awaiting_approval"] } }, data: { operationId: null } });
  return db.agentOperation.findFirst({ where: { id: hit.id, ownerId: who.ownerId } });
}

/** R1598: blocked posts whose blocked destination has no connected account linked (nothing to grant: an account to pick). */
function unlinkedOf(who: Who, posts: FoundPost[], q: Parameters<typeof blockedTargets>[2]): { posts: number; platforms: string[] } {
  const platforms = new Set<string>();
  let n = 0;
  for (const p of posts) {
    const off = blockedTargets(who, p, q).filter((t) => !t.socialAccountId);
    if (!off.length) continue;
    n++;
    for (const t of off) platforms.add(t.platform);
  }
  return { posts: n, platforms: PLATFORMS.filter((x) => platforms.has(x)) };
}

/** R1598: "@cafetube (YouTube)" for each account a held row is on. */
async function restrictedLabels(ownerId: string, restricted: Restricted): Promise<string[]> {
  const names = await accountNames(ownerId, [...restricted.keys()]);
  return [...restricted].flatMap(([id, r]) => (names.get(id) ? [onAccount({ name: names.get(id)!, platform: r.platform })] : [])).slice(0, 8);
}

/** R1598: the ask matched nothing on the chat's accounts but matches posts elsewhere: which, and why they were left alone. */
async function outsideSay(who: Who, e: Entities, q: Parameters<typeof blockedTargets>[2], out: NonNullable<Awaited<ReturnType<typeof findPosts>>["outside"]>): Promise<string> {
  const all = [...out.posts, ...out.blocked];
  const inAsk = (p: FoundPost) => p.targets.filter((t) => !q.platforms?.length || (q.platforms as string[]).includes(t.platform));
  const unlinkedPosts = all.filter((p) => inAsk(p).some((t) => !t.socialAccountId));
  const platforms = PLATFORMS.filter((x) => unlinkedPosts.some((p) => inAsk(p).some((t) => !t.socialAccountId && t.platform === x)));
  const [picked, there] = await Promise.all([accountNames(who.ownerId, who.pick ?? []), accountNames(who.ownerId, all.flatMap((p) => inAsk(p).map((t) => t.socialAccountId)))]);
  const pickSet = new Set(who.pick ?? []);
  const platformOf = new Map(all.flatMap((p) => p.targets.flatMap((t) => (t.socialAccountId ? [[t.socialAccountId, t.platform] as const] : []))));
  const elsewhere = [...there].filter(([id, name]) => !pickSet.has(id) && !!name).map(([id, name]) => ({ label: onAccount({ name, platform: platformOf.get(id) ?? "" }), allowed: mayDo(who, { id, platform: platformOf.get(id) ?? "" }) }));
  return outsidePickText(scopeLabel(e), { posts: out.posts.length + out.notAllowed, picked: [...picked.values()].filter(Boolean), elsewhere, unlinked: unlinkedPosts.length ? { posts: unlinkedPosts.length, platforms } : undefined });
}

/**
 * Finds the posts and stores the exact changes as an operation waiting for approval. Writes nothing to any post.
 * An earlier preview of the same task is superseded; the same request twice returns the first preview.
 */
export async function buildPreview(asked: Who, input: { taskId: string | null; conversationId: string | null; entities: Entities; /** R1628: how long a rewrite may keep writing inside this request; the rest is carried on. */ writeMs?: number }): Promise<PreviewResult> {
  const e = input.entities;
  // R1628: every account is judged for this kind of change, whoever called.
  const who: Who = { ...asked, op: permOf(e.action), once: asked.once?.op === permOf(e.action) ? asked.once : null };
  // For "a draft of my best video for YouTube" the platform and account say where the draft goes, not which posts to look at.
  const q0 = await queryOf(who, e.action === "repurpose_best" ? { ...e, platforms: null, accountNames: null } : e);
  const query = q0.query;
  const found = await findPosts(who, query);
  // R1574: posts on accounts the agent may not manage are shown as blocked for the changes that can be unblocked from
  // the card. Written captions and a new draft keep leaving them out (they are only counted).
  // R1595: written captions and hashtags show them too (per destination, spec 7): a blocked post is counted, never "none".
  const showBlocked = !!e.action && e.action !== "repurpose_best" && e.action !== "list";
  const blockedPosts = showBlocked ? found.blocked : [];
  const flag = FLAG_OF(e.action);
  const flagOff = !!flag && who.settings.permissions[flag] === false && !who.once?.flag;
  const matched = found.posts.length + blockedPosts.length;
  let none: PreviewResult = { operationId: null, posts: matched, toChange: 0, reapprove: 0, truncated: found.truncated, notAllowed: Math.max(0, found.notAllowed - blockedPosts.length), unknownAccounts: q0.unknownAccounts, accounts: q0.accounts };
  if (!matched && e.action && found.outside) return { ...none, say: await outsideSay(who, e, query, found.outside) };
  if (!matched || !e.action) return none;
  // The agent settings are part of what the preview was made with: access granted since makes a fresh one.
  const perms = who.settings.permissions;
  const hash = createHash("sha1").update(JSON.stringify([e, found.posts.map((p) => [p.id, p.updatedAt.getTime()]), blockedPosts.map((p) => p.id), [perms.accounts, perms.platforms, perms.editCaptions, perms.manageSchedules, perms.grants ?? null, who.once ?? null], e.action === "generate_captions" ? captionLanguageOf(who, e) : null, e.action === "redistribute" ? Math.floor(who.now.getTime() / 600_000) : 0])).digest("hex").slice(0, 24);
  // Written captions cost AI requests, so their key has no task in it: the same ask from two tabs is one writing.
  const writes = isGenKind(e.action) || e.action === "rewrite_captions";
  const idemKey = writes ? `gen:${hash}` : `prev:${input.taskId ?? "-"}:${hash}`;
  let claim: AgentOperation | null = null;
  if (writes && found.posts.length && !flagOff) {
    const taken = await claimWriting(who, input, idemKey, hash, found.posts.length);
    if ("say" in taken) return { ...none, say: taken.say };
    // The same request again is the same preview: the captions are not written (or charged) twice.
    if ("prior" in taken) {
      const t = await postCounts(taken.prior.id);
      return { ...none, operationId: taken.prior.id, toChange: t.pending, blocked: t.blocked, needsInput: t.needsInput, reapprove: parse<ScopeJson>(taken.prior.scope, {}).reapprove ?? 0 };
    }
    claim = taken.op;
  }
  const claimed = claim?.id ?? null;
  const restricted: Restricted = new Map();
  const spread = e.action === "redistribute" && !flagOff ? await redistributeRows(who, found.posts, blockedPosts, e, query, restricted) : null;
  const built: Built = spread
    ? spread
    : flagOff
    ? { rows: switchedOff(who, [...found.posts, ...blockedPosts], e, flag!) }
    : isGenKind(e.action)
      ? await writtenRows(who, found.posts, blockedPosts, query, restricted, e.action === "generate_captions" ? "captions" : "hashtags", captionLanguageOf(who, e), { rewrite: e.rewrite, note: e.note, languages: e.languages ?? null }).catch(async (err: unknown) => {
          if (claimed) await dropClaim(claimed);
          throw err;
        })
      : e.action === "rewrite_captions"
        ? await rewriteRows(who, found.posts, blockedPosts, e, query, restricted).catch(async (err: unknown) => {
            if (claimed) await dropClaim(claimed);
            throw err;
          })
        : e.action === "repurpose_best"
        ? await bestDraftRows(who, found.posts, e)
        : {
            rows: isCaptionKind(e.action)
              ? captionRows(who, [...found.posts, ...blockedPosts], e, query, restricted)
              : e.action === "reschedule"
                ? [...(await moveRows(who, found.posts, e, restricted)), ...(await moveRows(who, blockedPosts, e, restricted, true))]
                : e.action === "unschedule"
                  ? [...unscheduleRows(who, found.posts, restricted), ...unscheduleRows(who, blockedPosts, restricted, true)]
                  : e.action === "retry_failed"
                    ? [...retryRows(who, found.posts, query), ...blockedRetryRows(who, blockedPosts, query, restricted)]
                    : [],
          };
  // R1628: a field outside this kind of change's contract is never offered, whatever built the row.
  const rows = built.rows.map((r): Row => (r.status === "pending" || r.status === "flagged") && !mayWrite(e.action!, r.field, { withTags: e.withTags }) ? { ...r, status: "skipped", code: "contract_violation", reason: OUTSIDE_CONTRACT } : r);
  const writing = rows.filter((r) => r.status === WRITING);
  // A post can have one allowed copy and one unlinked one: every post is checked, not only the fully blocked.
  const unlinked = unlinkedOf(who, [...found.posts, ...blockedPosts], query);
  const restrictedNames = unlinked.posts ? await restrictedLabels(who.ownerId, restricted) : [];
  none = { ...none, ...(built.say ? { say: built.say } : {}), ...(built.note ? { note: built.note } : {}), ...(built.ask ? { ask: built.ask } : {}), ...(built.schedule ? { schedule: summaryOf(built.schedule) } : {}), ...(built.watch?.length ? { watch: built.watch } : {}), ...(unlinked.posts ? { unlinked, restrictedNames } : {}), unknownAccounts: built.unknownAccounts ?? none.unknownAccounts, accounts: built.accounts ?? none.accounts };
  if (!rows.length) {
    if (claimed) await dropClaim(claimed);
    return none;
  }
  const pending = rows.filter((r) => r.status === "pending");
  const toChange = new Set(pending.map((r) => r.postId)).size;
  const pendingPosts = new Set(pending.map((r) => r.postId));
  const blockedCount = new Set(rows.filter((r) => isBlocking(r.code) && !pendingPosts.has(r.postId)).map((r) => r.postId)).size;
  const needsInput = new Set(rows.filter((r) => r.code === "past_time").map((r) => r.postId)).size;
  none = { ...none, blocked: blockedCount, needsInput };
  const allPosts = [...found.posts, ...blockedPosts];
  const destinations = allPosts.reduce((s, x) => s + x.targets.length, 0);
  const restrictedDestinations = flagOff ? destinations : allPosts.reduce((s, x) => s + blockedTargets(who, x, {}).length, 0);
  const reapprove = isWordKind(e.action) ? await approvedCount(who.ownerId, [...new Set(pending.map((r) => r.postId))]) : 0;
  if (reapprove) none = { ...none, reapprove, note: [none.note, againText(reapprove)].filter(Boolean).join(" ") };
  const names = await accountNames(who.ownerId, rows.map((r) => r.accountId ?? null));
  if (input.taskId) await db.agentOperation.updateMany({ where: { ownerId: who.ownerId, taskId: input.taskId, status: "preview", NOT: { idemKey } }, data: { status: "superseded", idemKey: null } });
  const shown = {
    scope: JSON.stringify({
      label: scopeLabel(e),
      ...(e.action === "generate_captions" && e.rewrite ? { rewrite: e.note ? "all" : "captions" } : {}),
      tz: who.tz,
      platforms: PLATFORMS.filter((p) => rows.some((r) => r.platform === p) || (!rows.some((r) => r.platform) && found.posts.some((x) => x.targets.some((t) => t.platform === p)))),
      accounts: [...new Set([...names.values()].filter(Boolean))].slice(0, 30),
      // R1572: the ids too, so the chat can tell a change that reaches past the accounts picked in the composer.
      accountIds: [...new Set(rows.flatMap((r) => (r.accountId && !isBlocking(r.code) ? [r.accountId] : [])))].slice(0, 60),
      truncated: found.truncated,
      notAllowed: none.notAllowed,
      // R1574: what Review permissions lists and grants, and the numbers of the result contract (spec section 35).
      restricted: [...restricted].slice(0, 30).map(([id, r]) => ({ id, platform: r.platform, source: r.source })),
      flag: flagOff ? flag : null,
      ...(who.once ? { once: who.once } : {}),
      ...(e.withTags ? { withTags: true } : {}),
      destinations,
      restrictedDestinations,
      reapprove,
      // Written captions carry what they were written for, so the same ask a little later can show them again.
      ...(claimed ? { hash } : {}),
      // R1588: the spread's summary for the card, and what the run is checked against afterwards.
      ...(built.schedule ? { schedule: built.schedule } : {}),
    }),
    summary: (built.what ?? whatOf(e)).slice(0, 400),
    risk: riskOf(e.action, toChange) === "high" ? "high" : "reversible",
    status: writing.length ? "preparing" : "preview",
    matched,
    total: pending.length,
  };
  let op: AgentOperation;
  if (claimed) {
    // The claim made before the writing becomes the preview. Gone = it was taken over as stale: nothing is shown twice.
    const n = await db.agentOperation.updateMany({ where: { id: claimed, ownerId: who.ownerId, status: "preparing" }, data: shown });
    const row = n.count ? await db.agentOperation.findFirst({ where: { id: claimed, ownerId: who.ownerId } }) : null;
    if (!row) return { ...none, say: WRITING_NOW };
    op = row;
  } else {
    try {
      op = await db.agentOperation.create({ data: { ownerId: who.ownerId, actorId: who.actorId, taskId: input.taskId, conversationId: input.conversationId, kind: e.action, params: JSON.stringify({ entities: e }), ...shown, idemKey } });
    } catch (err) {
      if ((err as { code?: string })?.code !== "P2002") throw err;
      const prior = await db.agentOperation.findFirst({ where: { ownerId: who.ownerId, idemKey }, select: { id: true } });
      if (!prior) throw err;
      return { ...none, operationId: prior.id, toChange };
    }
  }
  for (let i = 0; i < rows.length; i += 500) {
    await db.agentOperationChange.createMany({ data: rows.slice(i, i + 500).map((r, j) => ({ ...r, operationId: op.id, ownerId: who.ownerId, idx: i + j })) });
  }
  await recount(op.id);
  if (writing.length) {
    // R1628: the task points at its change before the writing starts, so a closed tab never loses it.
    if (input.taskId) await db.agentTask.updateMany({ where: { id: input.taskId, ownerId: who.ownerId }, data: { operationId: op.id } });
    const now = await writeMore(who.ownerId, op.id, { budgetMs: input.writeMs ?? WRITE_FIRST_MS });
    const t = await postCounts(op.id);
    if (now?.status === "preparing") return { ...none, operationId: op.id, toChange: 0, writing: { left: t.writing, ready: t.pending } };
    if (now?.status !== "preview") return { ...none, operationId: op.id, toChange: 0, gone: true };
    const ready = parse<ScopeJson>(now?.scope, {});
    return { ...none, ...(ready.note ? { note: [none.note, ready.note].filter(Boolean).join(" ") } : {}), operationId: op.id, toChange: t.pending, blocked: t.blocked, cannotAnalyze: t.reasons.find((r) => r.code === "cannot_analyze")?.posts ?? 0, reapprove: ready.reapprove ?? 0 };
  }
  await agentEvent(who.ownerId, { actorId: who.actorId, actor: "agent", type: "operation.preview", summary: `Preview ready: ${e.action} on ${found.posts.length} posts, ${pending.length} changes.`, data: { operationId: op.id, taskId: input.taskId, kind: e.action } });
  return { ...none, operationId: op.id, toChange };
}

/* ------------------------------------------------------------------ R1588: spread plans, checked and read */

export type SpreadCheck = { ok: boolean; stale: boolean; problems: string[]; pending: number; conflicts: number };

/**
 * A stored spread held against the calendar as it is NOW: every post still at the time the plan saw, every new time
 * still ahead, and the new times plus everything else booked on those accounts still inside the rhythm. Approval runs
 * it first, so a plan made before a hand edit on the Calendar is never applied over it.
 */
export async function checkSpread(who: Pick<Who, "ownerId" | "now">, id: string): Promise<SpreadCheck> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  const s = parse<ScopeJson>(op.scope, {}).schedule;
  if (op.kind !== "redistribute" || !s) throw new HttpError(422, "That change isn't a schedule plan.", "NOT_A_PLAN");
  const rows = await db.agentOperationChange.findMany({ where: { operationId: op.id, field: "scheduledAt" }, select: { postId: true, status: true, before: true, after: true } });
  const pending = rows.filter((r) => r.status === "pending" && r.after);
  const problems: string[] = [];
  const ids = [...new Set(rows.map((r) => r.postId))];
  const live = new Map<string, { status: string; scheduledAt: Date | null; accounts: string[] }>();
  const acct = new Set(s.accountIds);
  for (let i = 0; i < ids.length; i += 200) {
    const page = await db.post.findMany({ where: { userId: who.ownerId, id: { in: ids.slice(i, i + 200) }, ...ACTIVE_WHERE }, select: { id: true, status: true, scheduledAt: true, targets: { select: { socialAccountId: true, platform: true } } } });
    for (const p of page) live.set(p.id, { status: p.status, scheduledAt: p.scheduledAt, accounts: keysIn(p.targets, acct) });
  }
  let moved = 0;
  let passed = 0;
  for (const r of pending) {
    const p = live.get(r.postId);
    if (!p || p.status !== "scheduled" || (p.scheduledAt?.toISOString() ?? null) !== r.before) moved++;
    else if (new Date(r.after!).getTime() < who.now.getTime() + 60_000) passed++;
  }
  if (moved) problems.push(`${many(moved, "post")} in this plan ${moved === 1 ? "was" : "were"} changed on the calendar since.`);
  if (passed) problems.push(`${many(passed, "new time")} in this plan ${passed === 1 ? "has" : "have"} already passed.`);
  // Everything else booked on these accounts from the plan's first day on, as it is now.
  const from = new Date(Math.min(new Date(s.from).getTime(), who.now.getTime()));
  const others = s.accountIds.length
    ? await db.post.findMany({
        where: { userId: who.ownerId, ...ACTIVE_WHERE, id: { notIn: ids.slice(0, 2000) }, status: { in: ["scheduled", "publishing", "published", "partial"] }, OR: [{ scheduledAt: { gte: from } }, { publishedAt: { gte: from } }], ...onKeys(s.accountIds), ...(s.format ? { format: s.format } : {}) },
        select: { id: true, scheduledAt: true, publishedAt: true, targets: { select: { socialAccountId: true, platform: true } } },
        take: 5000,
      })
    : [];
  const pendingBy = new Map(pending.map((r) => [r.postId, r]));
  const bookings: Booking[] = [
    ...others.flatMap((o) => {
      const at = o.publishedAt ?? o.scheduledAt;
      const a = keysIn(o.targets, acct);
      return at && a.length ? [{ id: o.id, at, accounts: a }] : [];
    }),
    ...[...live].flatMap(([pid, p]) => {
      const r = pendingBy.get(pid);
      const at = r?.after ? new Date(r.after) : p.scheduledAt;
      return at && p.accounts.length && at.getTime() >= from.getTime() ? [{ id: pid, at, accounts: p.accounts }] : [];
    }),
  ];
  const clash = new Set(violations(bookings, s.freq, s.tz).filter((v) => v.ids.some((x) => pendingBy.has(x))).map((v) => civilKey(v.day))).size;
  if (clash) problems.push(`${many(clash, "day")} would go over ${s.frequency || "the rhythm"} with what is on the calendar now.`);
  return { ok: !problems.length, stale: moved > 0 || passed > 0 || clash > 0, problems, pending: pending.length, conflicts: clash };
}

export type SpreadDraft = { schedule: ScheduleSummary | null; note: string | null; moves: { title: string; from: string | null; to: string | null; status: string; reason: string | null }[]; total: number };

/** The plan a spread would make, worked out exactly as the preview does but not stored (the plan tool, a dry run). */
export async function planSpread(who: Who, e: Entities): Promise<SpreadDraft> {
  const spread: Entities = { ...e, action: "redistribute" };
  const { query } = await queryOf(who, spread);
  const found = await findPosts(who, query);
  if (!found.posts.length && !found.blocked.length) return { schedule: null, note: null, moves: [], total: 0 };
  const built = await redistributeRows(who, found.posts, found.blocked, spread, query, new Map());
  const titles = new Map([...found.posts, ...found.blocked].map((p) => [p.id, titleOf(p)]));
  const moves = built.rows.slice(0, 200).map((r) => ({ title: titles.get(r.postId) ?? "Untitled post", from: r.before ?? null, to: r.after ?? null, status: r.status ?? "pending", reason: r.reason ?? null }));
  return { schedule: summaryOf(built.schedule), note: built.note ?? null, moves, total: built.rows.length };
}

/** The calendar read back for a finished spread: the stored result, else a fresh read that writes nothing. */
export async function spreadResult(ownerId: string, id: string): Promise<{ status: string; verify: ScheduleVerify | null }> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  if (op.kind !== "redistribute") throw new HttpError(422, "That change isn't a schedule plan.", "NOT_A_PLAN");
  const stored = parse<ScopeJson>(op.scope, {}).verify ?? null;
  if (stored || !FINISHED.includes(op.status)) return { status: op.status, verify: stored };
  return { status: op.status, verify: await verifySpread(op, { store: false }) };
}

/* ------------------------------------------------------------------ counts and views */

/**
 * R1574: `blocked` posts the agent may not change yet (access, an account to reconnect), `needsInput` posts waiting for
 * a decision (a time that has passed), `blockedRows` destinations held back by access, `reasons` posts per code.
 */
type Tally = { pending: number; changed: number; already: number; flagged: number; skipped: number; conflicts: number; failed: number; pendingRows: number; appliedRows: number; failedRows: number; blocked: number; needsInput: number; blockedRows: number; writing: number; deselected: number; reasons: Reason[] };

/**
 * Counts by post, read from the rows (never from a running total). Each post is counted once, by the row that
 * matters most: one that failed, then one still to do, then one that changed, then flagged, skipped, already there.
 */
export async function postCounts(operationId: string): Promise<Tally> {
  const groups = await db.agentOperationChange.groupBy({ by: ["postId", "status", "code", "reason"], where: { operationId }, _count: { _all: true } });
  const byPost = new Map<string, Set<string>>();
  const codes = new Map<string, Set<OutcomeCode>>();
  const t: Tally = { pending: 0, changed: 0, already: 0, flagged: 0, skipped: 0, conflicts: 0, failed: 0, pendingRows: 0, appliedRows: 0, failedRows: 0, blocked: 0, needsInput: 0, blockedRows: 0, writing: 0, deselected: 0, reasons: [] };
  for (const g of groups) {
    const set = byPost.get(g.postId) ?? new Set<string>();
    set.add(g.status);
    byPost.set(g.postId, set);
    if (g.status === "pending") t.pendingRows += g._count._all;
    if (g.status === "applied") t.appliedRows += g._count._all;
    if (g.status === "failed") t.failedRows += g._count._all;
    // Rows from before R1574 have no code: their reason is read back into one.
    const c = ["skipped", "flagged", "conflict", "failed"].includes(g.status) ? codeOf(g.status, g.reason, g.code) : null;
    if (c) {
      const cs = codes.get(g.postId) ?? new Set<OutcomeCode>();
      cs.add(c);
      codes.set(g.postId, cs);
      if (BLOCKING.has(c)) t.blockedRows += g._count._all;
    }
  }
  const byCode = new Map<OutcomeCode, number>();
  for (const [postId, s] of byPost) {
    const cs = codes.get(postId) ?? new Set<OutcomeCode>();
    if (s.has("conflict")) t.conflicts++;
    if (s.has("failed")) t.failed++;
    else if (s.has(WRITING)) t.writing++;
    else if (s.has("pending")) t.pending++;
    else if (WAS_APPLIED.some((x) => s.has(x))) t.changed++;
    else if (cs.has("past_time") && s.has("flagged")) t.needsInput++;
    else if (s.has("flagged") && ![...cs].some((c) => BLOCKING.has(c))) t.flagged++;
    else if ([...cs].some((c) => BLOCKING.has(c))) t.blocked++;
    else if (s.has(DESELECTED)) t.deselected++;
    else if (s.has("skipped") || s.has("conflict") || s.has("flagged")) t.skipped++;
    else t.already++;
    // Each post counted once per reason it carries, for the "why" answer and the card's reasons.
    for (const c of cs) byCode.set(c, (byCode.get(c) ?? 0) + 1);
  }
  t.reasons = [...byCode].map(([code, posts]) => ({ code, posts })).sort((a, b) => b.posts - a.posts);
  return t;
}

async function recount(operationId: string): Promise<Tally> {
  const t = await postCounts(operationId);
  const op = await db.agentOperation.findUnique({ where: { id: operationId }, select: { total: true } });
  // The stored columns keep their meaning from before R1574: blocked posts are skipped ones, posts waiting for a decision flagged ones.
  await db.agentOperation.updateMany({ where: { id: operationId }, data: { changed: t.changed, already: t.already, skipped: t.skipped + t.blocked, failed: t.failed, flagged: t.flagged + t.needsInput, done: Math.max(0, (op?.total ?? 0) - t.pendingRows) } });
  return t;
}

async function titlesOf(ownerId: string, postIds: string[], thumbs?: Map<string, string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(postIds)];
  for (let i = 0; i < ids.length; i += 200) {
    const posts = await db.post.findMany({
      where: { userId: ownerId, id: { in: ids.slice(i, i + 200) } },
      select: { id: true, title: true, hook: true, coverKey: true, media: { select: { id: true, storageKey: true, thumbnailKey: true, mimeType: true, originalFilename: true } }, targets: { select: { title: true, caption: true, description: true }, orderBy: { createdAt: "asc" }, take: 1 } },
    });
    for (const p of posts) {
      // R1588: the picture the Calendar shows: the creator's cover, else the file's thumbnail. A gateway path, never a key.
      const cover = p.coverKey && !p.coverKey.startsWith("sample/") ? (isPublicPath(p.coverKey) ? p.coverKey : previewPath(coverPreviewBase(p.id), "file", p.coverKey)) : null;
      const key = !cover && p.media ? previewKey(p.media, "thumb") : null;
      const thumb = cover ?? (key ? (isPublicPath(key) ? key : previewPath(mediaPreviewBase(p.media!.id), "thumb", key)) : null);
      if (thumbs && thumb) thumbs.set(p.id, thumb);
      const t = p.targets[0];
      const words = (p.title || p.hook || (t?.caption || t?.description || t?.title || "").trim().split(/\n/)[0] || p.media?.originalFilename || "Untitled post").trim().replace(/\s+/g, " ");
      out.set(p.id, words.length > 80 ? `${words.slice(0, 79).trimEnd()}…` : words);
    }
  }
  return out;
}

async function linesOf(ownerId: string, rows: AgentOperationChange[]): Promise<ChangeLine[]> {
  const thumbs = new Map<string, string>();
  const [titles, names] = await Promise.all([titlesOf(ownerId, rows.map((r) => r.postId), thumbs), accountNames(ownerId, rows.map((r) => r.accountId))]);
  return rows.map((r) => ({
    id: r.id,
    postId: r.postId,
    title: titles.get(r.postId) ?? "A post that was deleted",
    thumb: thumbs.get(r.postId) ?? null,
    platform: r.platform,
    account: (r.accountId && names.get(r.accountId)) || null,
    field: r.field,
    before: r.before ?? "",
    after: r.after ?? "",
    status: r.status,
    reason: r.reason,
    at: (r.undoneAt ?? r.appliedAt)?.toISOString() ?? null,
    // R1574: why it was left alone, and what was asked for when it differs from what the post still holds.
    code: codeOf(r.status, r.reason, r.code),
    requested: ["skipped", "flagged", "conflict", "failed"].includes(r.status) && r.after != null && r.after !== r.before ? r.after : null,
  }));
}

type ScopeJson = {
  label?: string;
  /** R1628: this task's one-time access, checked again when the change is written. */
  once?: OnceGrant;
  /** R1628: the creator asked for new hashtags along with the rewrite. */
  withTags?: boolean;
  /** R1628: what to say about a rewrite once its words are ready. */
  note?: string;
  /** R1598: a caption rewrite; "all" = titles and hashtags too (the creator said what the video is). */
  rewrite?: "captions" | "all";
  tz?: string;
  platforms?: string[];
  accounts?: string[];
  accountIds?: string[];
  truncated?: boolean;
  notAllowed?: number;
  reapprove?: number;
  hash?: string;
  restricted?: { id: string; platform: string; source: RestrictedAccount["source"] }[];
  flag?: "editCaptions" | "manageSchedules" | null;
  destinations?: number;
  restrictedDestinations?: number;
  schedule?: SpreadJson;
  verify?: ScheduleVerify;
};

/** R1588: the card's part of the stored spread (no ids). */
function summaryOf(s: SpreadJson | undefined): ScheduleSummary {
  const x = s ?? ({} as Partial<SpreadJson>);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    total: num(x.total),
    destinations: num(x.destinations),
    conflictDays: num(x.conflictDays),
    conflictPosts: num(x.conflictPosts),
    moving: num(x.moving),
    already: num(x.already),
    blocked: num(x.blocked),
    noSlot: num(x.noSlot),
    range: typeof x.range === "string" ? x.range : null,
    first: typeof x.first === "string" ? x.first : null,
    last: typeof x.last === "string" ? x.last : null,
    frequency: typeof x.frequency === "string" ? x.frequency : "",
    time: typeof x.time === "string" ? x.time : null,
    timeSource: x.timeSource === "asked" || x.timeSource === "saved" ? x.timeSource : "kept",
    tz: typeof x.tz === "string" ? x.tz : "",
    start: typeof x.start === "string" ? x.start : "today",
    order: x.order === "only_conflicts" ? "only_conflicts" : "original",
    fixed: num(x.fixed),
    accounts: Array.isArray(x.accounts) ? x.accounts.filter((a): a is string => typeof a === "string").slice(0, 12) : [],
  };
}

/** R1574: the accounts Review permissions lists, with their names and pictures as they are now. */
async function restrictedAccounts(ownerId: string, scope: ScopeJson): Promise<RestrictedAccount[]> {
  const list = Array.isArray(scope.restricted) ? scope.restricted.filter((r) => r && typeof r.id === "string") : [];
  const rows = list.length ? await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: list.map((r) => r.id) } }, select: { id: true, platform: true, username: true, displayName: true, avatar: true, status: true } }) : [];
  const byId = new Map(rows.map((a) => [a.id, a]));
  const out: RestrictedAccount[] = list.flatMap((r) => {
    const a = byId.get(r.id);
    if (!a) return [];
    return [{ id: a.id, name: fmtHandle(a.username) || a.displayName || a.platform, platform: a.platform, avatarUrl: a.avatar ?? null, source: r.source, needsReconnect: a.status === "needs_reconnect" }];
  });
  if (scope.flag) out.unshift({ id: null, name: scope.flag === "editCaptions" ? "Edit captions" : "Manage schedules", platform: "", avatarUrl: null, source: scope.flag === "editCaptions" ? "captions" : "schedules" });
  return out;
}
type UndoJson = { undone: number; conflicts: number; skipped: number; platforms: string[] | null; at: string };

export async function operationView(ownerId: string, id: string): Promise<OperationView | null> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId } });
  if (!op) return null;
  const t = await postCounts(op.id);
  const scope = parse<ScopeJson>(op.scope, {});
  const finished = FINISHED.includes(op.status);
  const pick = (status: string[], take: number) => db.agentOperationChange.findMany({ where: { operationId: op.id, status: { in: status } }, orderBy: { idx: "asc" }, take });
  // A preview shows what will change; a result shows what did, then what needs a look.
  let examples = await pick(["pending", ...(op.status === "preparing" ? [WRITING] : [])], 3);
  if (!examples.length) examples = await pick(WAS_APPLIED, 3);
  if (finished && examples.length < 3) examples = [...examples, ...(await pick(["failed", "conflict", "flagged"], 3 - examples.length))];
  // R1574: a preview shows what needs a decision or access too, so nothing held back is a surprise after the yes.
  if (op.status === "preview" && examples.length < 3) examples = [...examples, ...(await pick(["flagged", "skipped"], 3 - examples.length))];
  const counts: OperationCounts = { posts: op.matched, total: op.total, done: Math.max(0, op.total - t.pendingRows), pending: t.pending, changed: t.changed, already: t.already, flagged: t.flagged, skipped: t.skipped, failed: t.failed, blocked: t.blocked, needsInput: t.needsInput, ...(t.writing ? { writing: t.writing } : {}), ...(t.deselected ? { deselected: t.deselected } : {}) };
  // A post the creator chose to keep as it was is not something left undone.
  const kept = t.reasons.find((r) => r.code === "kept_original")?.posts ?? 0;
  // R1628: captions still being written, or left out by the creator on a preview, are work that waits, not a result.
  const waiting = !finished && (op.status === "preparing" || t.writing > 0 || t.deselected > 0);
  const base = waiting ? "pending" : outcomeOf(op.status, { ...t, skipped: Math.max(0, t.skipped - kept) });
  // R1588: a spread whose calendar still breaks the rhythm (or lost a post) afterwards is never "Completed".
  const v = scope.verify;
  // R1628: nor is a change that left a copy of a post alone (an account the agent may not use): the title says it as the task does.
  const outcome = op.status === "partial" && base === "completed" ? "partial" : v && (v.remainingConflicts > 0 || v.lost > 0 || v.duplicated > 0) && (base === "completed" || base === "no_changes") ? "partial" : base;
  const canUndo = finished && UNDOABLE.has(op.kind) && t.appliedRows > 0;
  const canRetry = finished && t.failedRows > 0;
  const restricted = t.blocked || t.blockedRows ? await restrictedAccounts(ownerId, scope) : [];
  const unverified = finished ? await db.agentOperationChange.count({ where: { operationId: op.id, status: "applied", verifiedAt: null } }) : 0;
  const destinations = scope.destinations ?? 0;
  const restrictedDestinations = scope.restrictedDestinations ?? t.blockedRows;
  return {
    id: op.id,
    kind: op.kind,
    what: op.summary,
    scope: scope.label ?? "",
    risk: op.risk === "high" ? "high" : "reversible",
    status: op.status,
    counts,
    platforms: scope.platforms ?? [],
    accounts: scope.accounts ?? [],
    accountIds: Array.isArray(scope.accountIds) ? scope.accountIds.filter((x): x is string => typeof x === "string") : [],
    unchanged: UNCHANGED[op.kind === "rewrite_captions" ? (scope.withTags ? "rewrite_tags" : "rewrite") : op.kind === "generate_captions" && scope.rewrite ? (scope.rewrite === "all" ? "rewrite_all" : "rewrite_captions") : isCaptionKind(op.kind) ? "caption" : op.kind] ?? [],
    examples: await linesOf(ownerId, examples),
    canUndo,
    canRetry,
    outcome,
    outcomeLabel: OUTCOME_TITLE[outcome],
    result: {
      destinations,
      authorized: Math.max(0, destinations - restrictedDestinations),
      restricted: restrictedDestinations,
      blocked: t.blocked,
      conflicts: t.conflicts,
      needsInput: t.needsInput,
      pendingVerification: unverified,
      timezone: scope.tz ?? null,
      reasons: t.reasons.map((r) => ({ code: r.code, label: OUTCOME_LABEL[r.code], posts: r.posts })),
      restrictedAccounts: restricted,
      recovery: recoveryOf(t.reasons, { canUndo, canRetry }),
    },
    undo: parse<UndoJson | null>(op.undo, null),
    ...(scope.schedule ? { schedule: summaryOf(scope.schedule), verify: scope.verify ?? null } : {}),
    truncated: !!scope.truncated,
    auto: op.autoApproved,
    undoable: UNDOABLE.has(op.kind),
    reapprove: scope.reapprove ?? 0,
    editable: op.status === "preview" && isWordKind(op.kind),
    rev: op.updatedAt.toISOString(),
    createdAt: op.createdAt.toISOString(),
    finishedAt: op.finishedAt?.toISOString() ?? null,
  };
}

export type ChangeFilter = "all" | "changed" | "problems" | "pending";
const FILTER: Record<ChangeFilter, string[] | null> = { all: null, changed: WAS_APPLIED, problems: ["failed", "conflict", "flagged", "skipped", "undo_conflict", "undo_skipped"], pending: ["pending", "writing", "deselected"] };

/** The rows of one operation, a page at a time: the "Review posts" and "View updated posts" lists. */
export async function listChanges(ownerId: string, operationId: string, opts: { filter?: ChangeFilter; platform?: Platform; cursor?: number | null; take?: number } = {}): Promise<{ lines: ChangeLine[]; next: number | null }> {
  const op = await db.agentOperation.findFirst({ where: { id: operationId, ownerId }, select: { id: true } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  const take = Math.min(Math.max(opts.take ?? 30, 1), 100);
  const status = FILTER[opts.filter ?? "all"];
  const rows = await db.agentOperationChange.findMany({
    where: { operationId: op.id, ...(status ? { status: { in: status } } : {}), ...(opts.platform ? { platform: opts.platform } : {}), ...(opts.cursor != null ? { idx: { gt: opts.cursor } } : {}) },
    orderBy: { idx: "asc" },
    take: take + 1,
  });
  const page = rows.slice(0, take);
  return { lines: await linesOf(ownerId, page), next: rows.length > take ? page[page.length - 1].idx : null };
}

export const operationEntities = (op: Pick<AgentOperation, "params">): Entities => readEntities(parse<{ entities?: unknown }>(op.params, {}).entities);

/* ------------------------------------------------------------------ approve, run, cancel */

const LEASE_MS = 45_000;
const BATCH = 40;
const CONCURRENCY = 4;

type OpRef = Pick<AgentOperation, "id" | "ownerId" | "taskId">;

/** The task that owns this operation follows it, so the chat card and the admin counts read one status. */
async function syncTask(op: OpRef, status: string, error: string | null = null): Promise<void> {
  if (!op.taskId) return;
  await db.agentTask.updateMany({ where: { id: op.taskId, ownerId: op.ownerId, operationId: op.id }, data: { status: status === "approved" ? "queued" : status, error, finishedAt: FINISHED.includes(status) ? new Date() : null } });
}

/**
 * The creator said yes to exactly this preview. One monthly agent task is held here (not when the question was
 * asked) and given back if nothing changes. Saying yes twice is the same yes.
 */
export async function approveOperation(who: Who, id: string, opts: { confirmed?: boolean; /** R1628: the version of the preview the person was looking at (OperationView.rev). */ rev?: string | null } = {}): Promise<AgentOperation> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  if (op.status === "superseded") throw new HttpError(409, "This preview was replaced by a newer one. Approve the newest preview instead.", "STALE_PREVIEW");
  if (op.status === "preparing") throw new HttpError(409, "The new captions are still being written. Approve them when they are ready.", "NOT_READY");
  if (op.status !== "preview") return op;
  // R1628: the yes is for what was on the screen. A caption edited or left out since (another tab) is looked at first.
  if (opts.rev && opts.rev !== op.updatedAt.toISOString()) throw new HttpError(409, "These changes were edited after you opened them. Check them again, then approve.", "CHANGED");
  // R1575: the yes applies the rows pending now, not the stored total (a past-time decision may have just moved some).
  const total = await db.agentOperationChange.count({ where: { operationId: op.id, status: "pending" } });
  if (total <= 0) throw new HttpError(409, "There is nothing to change in this preview.", "NOTHING_TO_DO");
  if (op.risk === "high" && !opts.confirmed) throw new HttpError(409, "This change can't be undone from here, so it needs one more yes. Press Approve on the preview card.", "CONFIRM_NEEDED");
  if (op.kind === "redistribute") {
    // R1588: a plan made before a hand edit on the Calendar (or a day ago) is never applied over it.
    const check = await checkSpread(who, op.id);
    if (check.stale) {
      await db.agentOperation.updateMany({ where: { id: op.id, status: "preview" }, data: { status: "superseded", idemKey: null } });
      throw new HttpError(409, `${STALE_SPREAD} (${check.problems.join(" ")})`, "STALE_PREVIEW");
    }
  }
  const held = await reserveAgentRun(who.ownerId, `op:${op.id}`, who.now);
  if (!held.ok) throw new HttpError(402, held.reason ?? "You've used all your agent tasks this month.", "AGENT_RUNS_USED_UP", { feature: "agent", upgrade: "/billing" });
  const n = await db.agentOperation.updateMany({ where: { id: op.id, status: "preview", ...(opts.rev ? { updatedAt: op.updatedAt } : {}) }, data: { status: "approved", approvedAt: new Date(), approvedById: who.actorId, total } });
  if (n.count) {
    await syncTask(op, "approved");
    await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "operation.approved", summary: `Approved: ${op.kind}, ${total} changes.`, data: { operationId: op.id, taskId: op.taskId, kind: op.kind } });
  }
  return (await db.agentOperation.findFirst({ where: { id: op.id, ownerId: who.ownerId } })) ?? op;
}

/** A dropped connection or a busy database is tried again; an answer from our own rules (HttpError) never is. */
async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      last = e;
      await new Promise((r) => setTimeout(r, 120 * (i + 1)));
    }
  }
  throw last;
}

const holds = (now: string | null | undefined, value: string | null | undefined) => (now ?? "") === (value ?? "");

type Mark = { status: string; reason?: string | null; applied?: boolean; code?: OutcomeCode | null };
/** A row gets its result once: only while it is still pending, so a second runner (a lease that ran out) never writes over one. */
async function mark(rows: { id: string }[], m: Mark): Promise<void> {
  if (!rows.length) return;
  const at = new Date();
  await db.agentOperationChange.updateMany({ where: { id: { in: rows.map((r) => r.id) }, status: "pending" }, data: { status: m.status, reason: m.reason ?? null, code: m.applied ? null : (m.code ?? codeOf(m.status, m.reason)), attempts: { increment: 1 }, ...(m.applied ? { appliedAt: at, verifiedAt: at } : {}) } });
}

/** One post's words. Every row leaves "pending" here, whatever happens. */
async function applyWords(user: SessionUser, ownerId: string, postId: string, rows: AgentOperationChange[]): Promise<void> {
  const read = () => db.post.findFirst({ where: { id: postId, userId: ownerId, ...ACTIVE_WHERE }, select: { id: true, status: true, targets: { select: { id: true, platformStatus: true, title: true, caption: true, description: true, hashtags: true } } } });
  const post = await withRetry(read);
  if (!post) return mark(rows, { status: "skipped", reason: MSG.deleted });
  if (goneOut(post)) return mark(rows, { status: "skipped", reason: MSG.goneOut });
  const written: AgentOperationChange[] = [];
  for (const r of rows) {
    const t = post.targets.find((x) => x.id === r.targetId);
    if (!t || !isTextField(r.field)) await mark([r], { status: "skipped", reason: "This destination isn't on the post any more." });
    else if (!EDITABLE_TARGET.has(t.platformStatus)) await mark([r], { status: "skipped", reason: MSG.targetOut });
    else if (holds(t[r.field], r.after)) written.push(r); // already in place (a run that was cut off after saving)
    else if (!holds(t[r.field], r.before)) await mark([r], { status: "conflict", reason: MSG.edited });
    else {
      const field = r.field;
      // Only where the destination still holds what the preview saw: an edit made a moment ago wins.
      const n = await withRetry(() => db.postTarget.updateMany({ where: { id: t.id, postId, platformStatus: { in: [...EDITABLE_TARGET] }, [field]: t[field] }, data: { [field]: r.after ?? "" } }));
      if (n.count) written.push(r);
      else await mark([r], { status: "conflict", reason: MSG.edited });
    }
  }
  if (!written.length) return;
  // The same trail a hand edit leaves: who edited, when, and a fresh updatedAt so an open editor notices.
  await recordEdit(user, { id: postId }).catch((e) => console.error("[agent bulk] recordEdit", e));
  // Verify: read the post back and compare each field with what was approved.
  const after = await withRetry(read);
  const ok: AgentOperationChange[] = [];
  const bad: AgentOperationChange[] = [];
  for (const r of written) {
    const t = after?.targets.find((x) => x.id === r.targetId);
    (t && isTextField(r.field) && holds(t[r.field], r.after) ? ok : bad).push(r);
  }
  await mark(ok, { status: "applied", applied: true });
  await mark(bad, { status: "failed", reason: "Couldn't confirm this one was saved. Try again." });
}

type Moved = { status: "applied" | "skipped" | "conflict" | "failed"; reason?: string };

/**
 * Moves one post from the time the preview saw to a new one, the way the Calendar does: the same clash and
 * platform checks, a conditional write, and one waiting job for the new time (the job for the old time bows out
 * when it wakes up and finds the post is not due).
 */
async function moveTo(user: SessionUser, ownerId: string, postId: string, from: Date | null, to: Date): Promise<Moved> {
  const read = () => db.post.findFirst({ where: { id: postId, userId: ownerId, ...ACTIVE_WHERE }, select: { id: true, userId: true, status: true, scheduledAt: true, title: true, hook: true } });
  const post = await withRetry(read);
  if (!post) return { status: "skipped", reason: MSG.deleted };
  if (post.status !== "scheduled" && post.status !== "draft") return { status: "skipped", reason: MSG.goneOut };
  if (post.scheduledAt?.getTime() === to.getTime()) return { status: "applied" };
  if ((post.scheduledAt?.getTime() ?? null) !== (from?.getTime() ?? null)) return { status: "conflict", reason: "It was moved after the preview, so it was left where it is." };
  if (to.getTime() < Date.now() + 30_000) return { status: "skipped", reason: "That time has already passed." };
  // R1589: the check and the write go under the workspace's scheduling lock, so a batch booking the same day at the
  // same moment can't slip in between. The posting limit was checked on the preview the creator approved.
  const n = await withScheduleLock(ownerId, async () => {
    await assertPostSchedulable(ownerId, postId, to, undefined, { allowConflicts: true });
    return withRetry(() => rebookPost({ ownerId, postId, status: post.status, from, to }));
  });
  if (!n) return { status: "conflict", reason: "It was moved after the preview, so it was left where it is." };
  if (post.status === "scheduled" && user.actor) await noticeScheduleChange(post, user.actor.name, to, user.timezone);
  const now = await withRetry(read);
  return now?.scheduledAt?.getTime() === to.getTime() ? { status: "applied" } : { status: "failed", reason: "Couldn't confirm this one was moved. Try again." };
}

const said = (e: unknown, fallback: string) => (e instanceof HttpError ? e.message : fallback);

/**
 * Takes one booked post off the schedule: the booked half of lib/posts/compose.ts unschedulePost, step for step, and
 * never its other half. unschedulePost falls through to "stop the send" when a worker claims the post first; the
 * creator approved "back to drafts" for posts that had not started, so a post that is going out is skipped here
 * (review L11). ownedPost is the same reach check unschedulePost makes (the person's own accounts).
 */
async function offSchedule(user: SessionUser, ownerId: string, postId: string): Promise<Moved> {
  const post = await ownedPost(ownerId, postId);
  if (post.status !== "scheduled") return { status: "skipped", reason: post.status === "draft" ? "It was already a draft." : MSG.goneOut };
  const live = post.targets.some((t) => t.platformStatus === "published");
  const off = await db.post.updateMany({ where: { id: post.id, userId: ownerId, status: "scheduled" }, data: { status: live ? "partial" : "draft", scheduledAt: null } });
  if (off.count !== 1) return { status: "skipped", reason: MSG.goneOut };
  for (const t of post.targets) if (t.platform === "x" && t.platformStatus !== "published") await releaseXPost(t.id);
  if (!live) await releasePostSlot(ownerId, post.id, new Date(), { booked: true }).catch((e) => console.error("[agent bulk] slot", e));
  if (user.actor) await noticeScheduleChange(post, user.actor.name, null, user.timezone);
  return { status: "applied" };
}

/** What the agent may do right now, for the change being written. */
type MayNow = { withTags: boolean; barred: (postId: string, rows: AgentOperationChange[]) => Promise<AgentOperationChange[]> };

/** R1628: access taken back between the yes and the write stops the write: the row says so and can be granted again. */
async function mayNow(op: AgentOperation): Promise<MayNow> {
  const scope = parse<ScopeJson>(op.scope, {});
  const permissions = (await getAgentSettings(op.ownerId)).permissions;
  const perm = permOf(op.kind);
  const once = scope.once?.op === perm ? scope.once : null;
  const flag = FLAG_OF(op.kind);
  const flagOff = !!flag && permissions[flag] === false && !once?.flag;
  const ok = (a: { id: string | null; platform: string }) => agentMayDo(null, permissions, a, perm, once);
  return {
    withTags: !!scope.withTags,
    barred: async (postId, rows) => {
      if (flagOff) return rows;
      if (rows.every((r) => r.accountId || r.targetId)) return rows.filter((r) => !ok({ id: r.accountId, platform: r.platform ?? "" }));
      // A date or a status belongs to the whole post, so every destination of it has to be allowed.
      const targets = await db.postTarget.findMany({ where: { postId, post: { userId: op.ownerId } }, select: { socialAccountId: true, platform: true } });
      return targets.every((t) => ok({ id: t.socialAccountId, platform: t.platform })) ? [] : rows;
    },
  };
}

/** The draft an approved "best post" operation makes: the Vault's own repost (one new draft, never a publish). */
async function makeDraft(user: SessionUser, op: AgentOperation, postId: string, rows: AgentOperationChange[]): Promise<void> {
  const accountIds = [...new Set(rows.flatMap((r) => (r.accountId ? [r.accountId] : [])))];
  if (!accountIds.length) return mark(rows, { status: "skipped", reason: "No account was picked for this draft." });
  const same = (json: string) => {
    const ids = parse<string[]>(json, []);
    return ids.length === accountIds.length && accountIds.every((id) => ids.includes(id));
  };
  try {
    // A run that was cut off after the draft was made finds it here and does not make a second one.
    const since = await db.republishLink.findMany({ where: { ownerId: op.ownerId, sourcePostId: postId, createdAt: { gte: op.approvedAt ?? op.createdAt } }, select: { newPostId: true, accountIds: true } });
    const made = since.find((l) => same(l.accountIds))?.newPostId ?? (await runAsApiPrincipal(user, () => republish(user, `p_${postId}`, { accountIds, ack: true }))).drafts[0]?.postId;
    if (!made) return mark(rows, { status: "failed", reason: "The draft couldn't be made. Try again." });
    const saved = await db.post.findFirst({ where: { id: made, userId: op.ownerId, status: "draft" }, select: { id: true } });
    if (!saved) return mark(rows, { status: "failed", reason: "Couldn't confirm the draft was saved. Try again." });
    await db.agentOperationChange.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { after: `Draft made. Open it at /create?post=${made}` } });
    await mark(rows, { status: "applied", applied: true });
  } catch (e) {
    // The file is gone, the platform can't take this kind of post, the account was removed: said as it is.
    if (e instanceof HttpError && e.status < 500) return mark(rows, { status: "skipped", reason: e.message });
    console.error("[agent bulk] draft", e);
    await mark(rows, { status: "failed", reason: "The draft couldn't be made. Try again." });
  }
}

async function applyPost(user: SessionUser, op: AgentOperation, postId: string, all: AgentOperationChange[], may: MayNow): Promise<void> {
  // R1628: the contract and the permissions are read again where the write happens, not only where it was shown.
  const inside = all.filter((r) => mayWrite(op.kind, r.field, { withTags: may.withTags }));
  await mark(all.filter((r) => !inside.includes(r)), { status: "skipped", code: "contract_violation", reason: OUTSIDE_CONTRACT });
  const barred = await may.barred(postId, inside);
  await mark(barred, { status: "skipped", code: "blocked_agent_permission", reason: MSG.targetOffLimits });
  const rows = inside.filter((r) => !barred.includes(r));
  if (!rows.length) return;
  if (isWordKind(op.kind)) return applyWords(user, op.ownerId, postId, rows);
  if (op.kind === "repurpose_best") return makeDraft(user, op, postId, rows);
  if (isMoveKind(op.kind)) {
    for (const r of rows) {
      if (!r.after) {
        await mark([r], { status: "skipped", reason: "No new time was worked out for this one." });
        continue;
      }
      const m = await moveTo(user, op.ownerId, postId, r.before ? new Date(r.before) : null, new Date(r.after)).catch((e: unknown): Moved => {
        if (!(e instanceof HttpError)) console.error("[agent bulk] move", e);
        return { status: "failed", reason: said(e, MSG.save) };
      });
      await mark([r], { status: m.status, reason: m.reason, applied: m.status === "applied" });
    }
    return;
  }
  if (op.kind === "unschedule") {
    const post = await db.post.findFirst({ where: { id: postId, userId: op.ownerId, ...ACTIVE_WHERE }, select: { status: true } });
    if (!post) return mark(rows, { status: "skipped", reason: MSG.deleted });
    if (post.status !== "scheduled") return mark(rows, { status: "skipped", reason: post.status === "draft" ? "It was already a draft." : MSG.goneOut });
    const m = await runAsApiPrincipal(user, () => offSchedule(user, op.ownerId, postId)).catch((e: unknown): Moved => {
      if (e instanceof HttpError && e.status === 404) return { status: "skipped", reason: MSG.deleted };
      throw e;
    });
    return mark(rows, { status: m.status, reason: m.reason, applied: m.status === "applied" });
  }
  if (op.kind === "retry_failed") {
    for (const r of rows) {
      if (!r.targetId) {
        await mark([r], { status: "skipped", reason: "Nothing on this post failed." });
        continue;
      }
      try {
        // As the person who asked, whoever's tab (or the cron sweep) is carrying the change on: retryTarget picks
        // the account from the scope of the request it runs in.
        const targetId = r.targetId;
        await runAsApiPrincipal(user, () => retryTarget(op.ownerId, targetId));
        await mark([r], { status: "applied", applied: true });
      } catch (e) {
        if (e instanceof HttpError && (e.status === 409 || e.status === 404)) await mark([r], { status: "skipped", reason: e.message });
        else {
          if (!(e instanceof HttpError)) console.error("[agent bulk] retry", e);
          await mark([r], { status: "failed", reason: said(e, "Couldn't send this one again. Try again.") });
        }
      }
    }
    return;
  }
  await mark(rows, { status: "skipped", reason: "The agent can't make this change yet." });
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

/** Closes the operation with counts read from its rows, and tells the truth about them. */
async function finish(op: AgentOperation, cancelled: boolean): Promise<AgentOperation> {
  if (cancelled) await db.agentOperationChange.updateMany({ where: { operationId: op.id, status: "pending" }, data: { status: "skipped", reason: MSG.cancelled, code: "cancelled" } });
  await db.agentOperation.updateMany({ where: { id: op.id }, data: { status: "verifying" } });
  // R1588: a spread is read back from the calendar before it is reported; clashes left over make it partial.
  const checked = !cancelled && op.kind === "redistribute" ? await verifySpread(op).catch((err: unknown) => (console.error("[agent bulk] verify spread", err), null)) : null;
  const t = await recount(op.id);
  const leftOver = !!checked && (checked.remainingConflicts > 0 || checked.lost > 0 || checked.duplicated > 0);
  // R1574: posts held back by access or waiting for a decision make the result partial, never "completed".
  const status = cancelled ? "cancelled" : t.failed > 0 ? (t.appliedRows > 0 ? "partial" : "failed") : t.conflicts > 0 || t.blockedRows > 0 || t.needsInput > 0 || leftOver || (op.kind === "rewrite_captions" && t.skipped > 0) ? "partial" : "completed";
  await db.agentOperation.updateMany({ where: { id: op.id }, data: { status, finishedAt: new Date(), leaseUntil: null } });
  // Nothing was ever changed: the monthly task this held goes back. A change that was applied and then undone, or a
  // retry that failed again after other posts were changed, did real work and keeps it.
  if (!t.appliedRows && !(await db.agentOperationChange.count({ where: { operationId: op.id, appliedAt: { not: null } } }))) await releaseAgentRun(op.ownerId, `op:${op.id}`).catch(() => {});
  await syncTask(op, status, status === "failed" ? "None of the changes could be saved. Try again." : null);
  await agentEvent(op.ownerId, {
    actorId: op.actorId,
    actor: "agent",
    type: `operation.${status}`,
    level: status === "failed" ? "error" : status === "partial" ? "warn" : "info",
    summary: `${op.kind}: ${t.changed} changed, ${t.already} already there, ${t.skipped} skipped, ${t.failed} failed.`,
    data: { operationId: op.id, taskId: op.taskId, kind: op.kind, matched: op.matched, changed: t.changed, already: t.already, skipped: t.skipped, failed: t.failed, flagged: t.flagged, conflicts: t.conflicts },
  });
  return (await db.agentOperation.findUnique({ where: { id: op.id } })) ?? op;
}

/**
 * Applies an approved operation a few posts at a time until it is done or `budgetMs` runs out, then returns so the
 * caller can call again. One runner at a time (a lease), so the open tab and the cron sweep never double up; a
 * runner that died is replaced when its lease runs out. Stopping the agent pauses it between batches.
 */
export async function runOperation(ownerId: string, id: string, opts: { budgetMs?: number } = {}): Promise<AgentOperation | null> {
  const deadline = Date.now() + (opts.budgetMs ?? 8_000);
  const now = new Date();
  const claim = await db.agentOperation.updateMany({
    // "verifying" too: a runner that stopped between the two writes of finish() is picked up and finished again.
    where: { id, ownerId, status: { in: ["approved", "executing", "verifying"] }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
    data: { status: "executing", leaseUntil: new Date(now.getTime() + LEASE_MS) },
  });
  const op = await db.agentOperation.findFirst({ where: { id, ownerId } });
  if (!claim.count || !op) return op;
  const release = () => db.agentOperation.updateMany({ where: { id, status: "executing" }, data: { leaseUntil: null } });
  try {
    if (op.cancelRequested) return await finish(op, true);
    const gate = await agentGate(ownerId);
    if (!gate.ok) {
      await release();
      await syncTask(op, "paused", gate.reason);
      return op;
    }
    if (!op.startedAt) await db.agentOperation.updateMany({ where: { id, startedAt: null }, data: { startedAt: now } });
    await syncTask(op, "executing");
    const user = await actingUser({ ownerId, actorId: op.actorId ?? ownerId });
    if (!user) {
      await db.agentOperationChange.updateMany({ where: { operationId: id, status: "pending" }, data: { status: "skipped", reason: "The person who started this no longer has access to this workspace." } });
      return await finish(op, false);
    }
    const may = await mayNow(op);
    for (;;) {
      const first = await db.agentOperationChange.findMany({ where: { operationId: id, status: "pending" }, orderBy: { idx: "asc" }, take: BATCH, select: { postId: true } });
      if (!first.length) return await finish(op, false);
      const postIds = [...new Set(first.map((r) => r.postId))];
      // Whole posts, never half of one: all of a post's pending rows go together.
      const rows = await db.agentOperationChange.findMany({ where: { operationId: id, status: "pending", postId: { in: postIds } }, orderBy: { idx: "asc" } });
      const groups = postIds.map((postId) => ({ postId, rows: rows.filter((r) => r.postId === postId) }));
      await pool(groups, CONCURRENCY, async (g) => {
        try {
          await applyPost(user, op, g.postId, g.rows, may);
        } catch (e) {
          console.error("[agent bulk] post", e);
          // Whatever is still pending for this post failed; rows already marked keep their result.
          await db.agentOperationChange.updateMany({ where: { id: { in: g.rows.map((r) => r.id) }, status: "pending" }, data: { status: "failed", reason: said(e, MSG.save), attempts: { increment: 1 } } }).catch(() => {});
        }
      });
      await recount(id);
      const fresh = await db.agentOperation.findUnique({ where: { id }, select: { cancelRequested: true } });
      if (fresh?.cancelRequested) return await finish(op, true);
      if (Date.now() >= deadline) break;
      if (!(await agentGate(ownerId)).ok) break;
      await db.agentOperation.updateMany({ where: { id, status: "executing" }, data: { leaseUntil: new Date(Date.now() + LEASE_MS) } });
    }
    await release();
    return await db.agentOperation.findFirst({ where: { id, ownerId } });
  } catch (e) {
    await release().catch(() => {});
    throw e;
  }
}

/** Before approval: drops the preview. After: stops between batches; what was already changed stays and can be undone. */
export async function cancelOperation(who: Pick<Who, "ownerId" | "actorId">, id: string): Promise<AgentOperation> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  if (op.status === "preview" || op.status === "preparing") {
    const n = await db.agentOperation.updateMany({ where: { id, status: { in: ["preview", "preparing"] } }, data: { status: "cancelled", finishedAt: new Date(), idemKey: null, leaseUntil: null } });
    if (n.count) {
      await db.agentOperationChange.updateMany({ where: { operationId: id, status: WRITING }, data: { status: "skipped", code: "cancelled", reason: MSG.cancelled } });
      await syncTask(op, "cancelled");
      await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "operation.cancelled", summary: `Cancelled before approval: ${op.kind}.`, data: { operationId: op.id, taskId: op.taskId, kind: op.kind } });
    }
  } else if (op.status === "approved" || op.status === "executing") {
    await db.agentOperation.updateMany({ where: { id, status: { in: ["approved", "executing"] } }, data: { cancelRequested: true } });
    // No runner holds it right now: close it here. A live runner sees the flag after its current batch.
    await runOperation(who.ownerId, id, { budgetMs: 1_000 });
  }
  return (await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } })) ?? op;
}

export type PastChoice = "keep" | "next_day" | "at";
const KEPT = "You kept its original time.";

/**
 * R1574 (spec 22): the creator's decision about posts whose requested time has already passed on their date, on a
 * preview only. keep: the post stays where it is. next_day: the requested time one day later on the post's own clock
 * (8 AM today, already gone, becomes 8 AM tomorrow, through the timezone's rules). at: a time the creator picked,
 * which must be ahead. A new time goes through the same checks as any move; the other posts are not touched, and the
 * preview still waits for its yes. Returns how many posts now have a change to make.
 */
export async function decidePastTime(who: Who, id: string, d: { choice: PastChoice; postId?: string | null; at?: Date | null }): Promise<number> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  if (op.status !== "preview") throw new HttpError(409, "This change is no longer waiting for a decision.", "NOT_PENDING");
  if (d.choice === "at" && (!d.at || Number.isNaN(d.at.getTime()) || d.at.getTime() < who.now.getTime() + 60_000)) throw new HttpError(422, "Pick a time that is still ahead.", "PAST_TIME");
  const rows = await db.agentOperationChange.findMany({ where: { operationId: id, ownerId: who.ownerId, code: "past_time", status: "flagged", ...(d.postId ? { postId: d.postId } : {}) }, orderBy: { idx: "asc" }, take: 500 });
  if (!rows.length) throw new HttpError(409, "No post in this change is waiting for a time.", "NOTHING_TO_DO");
  const posts = new Set<string>();
  for (const r of rows) {
    if (d.choice === "keep") {
      await db.agentOperationChange.updateMany({ where: { id: r.id, status: "flagged" }, data: { status: "skipped", code: "kept_original", reason: KEPT, after: r.before } });
      continue;
    }
    let at: Date | null = d.choice === "at" ? d.at! : null;
    if (d.choice === "next_day" && r.after) {
      const asked = new Date(r.after);
      const time = timeAt(asked, who.tz);
      let day = addDays(civilAt(asked, who.tz), 1);
      at = atLocal(day, time, who.tz);
      // A date further back than yesterday still lands on the first day ahead, at the same wall-clock time.
      for (let i = 0; i < 7 && at.getTime() < who.now.getTime() + 60_000; i++) at = atLocal((day = addDays(day, 1)), time, who.tz);
    }
    if (!at) continue;
    const when = at;
    const problem = await assertPostSchedulable(who.ownerId, r.postId, when, undefined, { tz: who.tz }).then(
      () => null,
      (err: unknown) => (err instanceof HttpError ? err.message : "This time couldn't be checked. Try again."),
    );
    await db.agentOperationChange.updateMany({ where: { id: r.id, status: "flagged" }, data: problem ? { status: "flagged", code: "validation_failed", reason: problem, after: when.toISOString() } : { status: "pending", code: null, reason: null, after: when.toISOString() } });
    if (!problem) posts.add(r.postId);
  }
  // What the yes applies is the pending rows as they are now.
  const total = await db.agentOperationChange.count({ where: { operationId: id, status: "pending" } });
  await db.agentOperation.updateMany({ where: { id, status: "preview" }, data: { total } });
  await recount(id);
  await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "operation.time_decided", summary: `Decided ${rows.length} past ${rows.length === 1 ? "time" : "times"}: ${d.choice}.`, data: { operationId: id, taskId: op.taskId, choice: d.choice, rows: rows.length } });
  return posts.size;
}

/** "Retry failed": only the rows that failed go again; everything that worked stays as it is. */
export async function retryFailed(who: Who, id: string): Promise<AgentOperation> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  if (!FINISHED.includes(op.status)) throw new HttpError(409, "This change is still running. Wait for it to finish.", "STILL_RUNNING");
  const failed = await db.agentOperationChange.count({ where: { operationId: id, status: "failed" } });
  if (!failed) throw new HttpError(409, "Nothing failed in this change, so there is nothing to retry.", "NOTHING_TO_RETRY");
  // The yes already paid for this change, in whatever month that was: a retry is the same task, never a second one.
  if (!(await holdsAgentRun(who.ownerId, `op:${op.id}`))) {
    const held = await reserveAgentRun(who.ownerId, `op:${op.id}`, who.now);
    if (!held.ok) throw new HttpError(402, held.reason ?? "You've used all your agent tasks this month.", "AGENT_RUNS_USED_UP", { feature: "agent", upgrade: "/billing" });
  }
  const n = await db.agentOperation.updateMany({ where: { id, status: op.status }, data: { status: "approved", finishedAt: null, cancelRequested: false, leaseUntil: null } });
  if (n.count) {
    await db.agentOperationChange.updateMany({ where: { operationId: id, status: "failed" }, data: { status: "pending", reason: null } });
    await recount(id);
    await syncTask(op, "approved");
    await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "operation.retry", summary: `Retrying ${failed} failed changes.`, data: { operationId: op.id, taskId: op.taskId, kind: op.kind, failed } });
  }
  return (await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } })) ?? op;
}

/* ------------------------------------------------------------------ undo */

export type UndoResult = { undone: number; conflicts: number; skipped: number; posts: number };

async function markUndo(rows: { id: string }[], status: "undone" | "undo_conflict" | "undo_skipped", reason: string | null = null): Promise<void> {
  if (!rows.length) return;
  await db.agentOperationChange.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status, reason, ...(status === "undone" ? { undoneAt: new Date() } : {}) } });
}

async function undoWords(user: SessionUser, ownerId: string, postId: string, rows: AgentOperationChange[]): Promise<void> {
  const post = await db.post.findFirst({ where: { id: postId, userId: ownerId, ...ACTIVE_WHERE }, select: { id: true, status: true, targets: { select: { id: true, platformStatus: true, title: true, caption: true, description: true, hashtags: true } } } });
  if (!post) return markUndo(rows, "undo_skipped", MSG.deleted);
  if (goneOut(post)) return markUndo(rows, "undo_skipped", MSG.undoPublished);
  const restored: AgentOperationChange[] = [];
  for (const r of rows) {
    const t = post.targets.find((x) => x.id === r.targetId);
    if (!t || !isTextField(r.field)) await markUndo([r], "undo_skipped", "This destination isn't on the post any more.");
    else if (!EDITABLE_TARGET.has(t.platformStatus)) await markUndo([r], "undo_skipped", MSG.undoPublished);
    else if (holds(t[r.field], r.before)) restored.push(r);
    else if (!holds(t[r.field], r.after)) await markUndo([r], "undo_conflict", MSG.undoEdited);
    else {
      const field = r.field;
      // Only this field, and only where it still holds what the agent wrote.
      const n = await withRetry(() => db.postTarget.updateMany({ where: { id: t.id, postId, platformStatus: { in: [...EDITABLE_TARGET] }, [field]: t[field] }, data: { [field]: r.before } }));
      if (n.count) restored.push(r);
      else await markUndo([r], "undo_conflict", MSG.undoEdited);
    }
  }
  if (!restored.length) return;
  await recordEdit(user, { id: postId }).catch((e) => console.error("[agent bulk] recordEdit", e));
  await markUndo(restored, "undone");
}

async function undoMove(user: SessionUser, ownerId: string, postId: string, rows: AgentOperationChange[]): Promise<void> {
  for (const r of rows) {
    if (!r.after) {
      await markUndo([r], "undo_skipped", "There was no move to put back.");
      continue;
    }
    const wrote = new Date(r.after);
    if (!r.before) {
      // A draft that had no time: take the time off again, only if it still has the one the agent gave it.
      const n = await db.post.updateMany({ where: { id: postId, userId: ownerId, status: "draft", scheduledAt: wrote }, data: { scheduledAt: null } });
      await markUndo([r], n.count ? "undone" : "undo_conflict", n.count ? null : "It was moved after the agent's change, so it was left where it is.");
      continue;
    }
    const old = new Date(r.before);
    if (old.getTime() < Date.now() + 60_000) {
      await markUndo([r], "undo_skipped", "Its old time has already passed, so it stays at the new time.");
      continue;
    }
    const m = await moveTo(user, ownerId, postId, wrote, old).catch((e: unknown): Moved => {
      if (!(e instanceof HttpError)) console.error("[agent bulk] undo move", e);
      return { status: "skipped", reason: said(e, "Couldn't move this one back. Try again.") };
    });
    if (m.status === "applied") await markUndo([r], "undone");
    else if (m.status === "conflict") await markUndo([r], "undo_conflict", "It was moved after the agent's change, so it was left where it is.");
    else await markUndo([r], "undo_skipped", m.reason === MSG.goneOut ? MSG.undoPublished : (m.reason ?? "Couldn't move this one back."));
  }
}

/**
 * Puts back only what this operation changed, optionally only on some platforms ("undo only Instagram"). A field
 * edited since is a conflict and stays; a post that has gone out is skipped with the reason. Nothing else on the
 * post is touched, and nothing on a platform is.
 */
export async function undoOperation(who: Who, id: string, opts: { platforms?: Platform[] | null } = {}): Promise<UndoResult> {
  const op = await db.agentOperation.findFirst({ where: { id, ownerId: who.ownerId } });
  if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
  if (!FINISHED.includes(op.status)) throw new HttpError(409, "This change is still running. Cancel it first, then undo.", "STILL_RUNNING");
  if (!UNDOABLE.has(op.kind)) {
    const why =
      op.kind === "unschedule"
        ? "Taking posts off the schedule can't be undone from here. Schedule them again from the Calendar."
        : op.kind === "repurpose_best"
          ? "The draft is in Content under Drafts. Delete it there if you don't want it."
          : "A retry can't be undone: those destinations were already sent again.";
    throw new HttpError(409, why, "NOT_UNDOABLE");
  }
  const platforms = opts.platforms?.length ? opts.platforms : null;
  let rows = await db.agentOperationChange.findMany({ where: { operationId: id, status: "applied" }, orderBy: { idx: "asc" } });
  if (platforms) {
    const wanted = platforms as string[];
    // A move belongs to the whole post: it counts for a platform when the post goes to that platform.
    const postLevel = [...new Set(rows.filter((r) => !r.platform).map((r) => r.postId))];
    const onPlatform = new Set<string>();
    for (let i = 0; i < postLevel.length; i += 200) {
      for (const t of await db.postTarget.findMany({ where: { postId: { in: postLevel.slice(i, i + 200) }, platform: { in: wanted } }, select: { postId: true } })) onPlatform.add(t.postId);
    }
    rows = rows.filter((r) => (r.platform ? wanted.includes(r.platform) : onPlatform.has(r.postId)));
  }
  if (!rows.length) throw new HttpError(409, platforms ? "Nothing from this change is left to undo on that platform." : "Nothing from this change is left to undo.", "NOTHING_TO_UNDO");
  const user = await actingUser({ ownerId: who.ownerId, actorId: who.actorId });
  if (!user) throw new HttpError(403, "You no longer have access to this workspace.", "ROLE");
  const postIds = [...new Set(rows.map((r) => r.postId))];
  const groups = postIds.map((postId) => ({ postId, rows: rows.filter((r) => r.postId === postId) }));
  await pool(groups, CONCURRENCY, async (g) => {
    try {
      if (isMoveKind(op.kind)) await undoMove(user, who.ownerId, g.postId, g.rows);
      else await undoWords(user, who.ownerId, g.postId, g.rows);
    } catch (e) {
      // Left as "applied": it can be undone again.
      console.error("[agent bulk] undo", e);
    }
  });
  const after = await db.agentOperationChange.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { postId: true, status: true } });
  const posts = (status: string) => new Set(after.filter((r) => r.status === status).map((r) => r.postId)).size;
  const result: UndoResult = { undone: posts("undone"), conflicts: posts("undo_conflict"), skipped: posts("undo_skipped"), posts: postIds.length };
  await db.agentOperation.updateMany({ where: { id }, data: { undoneAt: new Date(), undo: JSON.stringify({ undone: result.undone, conflicts: result.conflicts, skipped: result.skipped, platforms, at: new Date().toISOString() }) } });
  await recount(id);
  await agentEvent(who.ownerId, {
    actorId: who.actorId,
    actor: "creator",
    type: "operation.undone",
    level: result.conflicts || result.skipped ? "warn" : "info",
    summary: `Undo of ${op.kind}: ${result.undone} put back, ${result.conflicts} edited since, ${result.skipped} skipped.`,
    data: { operationId: op.id, taskId: op.taskId, kind: op.kind, ...result, platforms },
  });
  return result;
}

/* ------------------------------------------------------------------ background */

/**
 * Approved work whose tab was closed: the cron sweep carries it on. Oldest first, a few per tick.
 * A caption writing that died leaves its claim behind ("preparing"); after ten minutes the sweep closes it.
 */
export async function sweepOperations(now: Date, deadline: number): Promise<number> {
  await db.agentOperation
    .updateMany({ where: { status: "preparing", kind: { not: "rewrite_captions" }, createdAt: { lt: new Date(now.getTime() - PREPARING_MAX_MS) } }, data: { status: "superseded", idemKey: null } })
    .catch((e) => console.error("[agent bulk] sweep claims", e instanceof Error ? e.message : e));
  await sweepRewrites(now, deadline).catch((e) => console.error("[agent bulk] sweep rewrites", e instanceof Error ? e.message : e));
  const due = await db.agentOperation.findMany({
    where: { status: { in: ["approved", "executing", "verifying"] }, updatedAt: { lt: new Date(now.getTime() - 20_000) }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
    orderBy: { updatedAt: "asc" },
    take: 5,
    select: { id: true, ownerId: true },
  });
  let ran = 0;
  for (const op of due) {
    const left = deadline - Date.now();
    if (left < 2_000) break;
    await runOperation(op.ownerId, op.id, { budgetMs: Math.min(20_000, left - 1_000) }).catch((e) => console.error("[agent bulk] sweep", e));
    ran++;
  }
  return ran;
}
