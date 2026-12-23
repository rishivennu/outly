import "server-only";
import { z } from "zod";
import { listRules, updateRule } from "../../auto-replies/store";
import { jobDetail, listJobs } from "../../clipper/jobs";
import { JOB_STATUSES } from "../../clipper/settings-core";
import { db } from "../../db";
import { PLATFORMS } from "../../domain";
import { HttpError } from "../../http";
import { mediaLibrary } from "../../media/library";
import { getBestTimes } from "../../schedule/best-time-server";
import { agentEvent } from "../audit";
import { listInbox } from "../community";
import { diagnoseFor, type DiagnoseOut } from "../diagnose";
import { rankPosts, totalsFor } from "../performance";
import { agentMayUse } from "../policy-core";
import { accountNames, findPosts, getPost, lineOf, queryOf, resolveAccounts, targetsInScope, type Who } from "../posts";
import { INBOX_STATUSES } from "../types";
import { asCreator } from "./common";
import { entitiesOf, Line, Scope, type OpsTool } from "./posts";

/**
 * R1568 Outlly Agent 2.0: what the agent can look up beyond the posts themselves: which posts did best, one post's
 * numbers, the best times to post, the media library, comments in the agent's inbox, comment auto-replies and the
 * Clipper's jobs and clips. Each tool is a typed contract over the service the app's own screen uses, inside the
 * workspace, the member's accounts and the creator's agent settings, so a tool reads nothing its caller couldn't
 * open by hand.
 *
 * Numbers come from what Outlly already holds (TargetMetric, written by the insights sync): no tool here asks a
 * platform, and none sends, publishes or deletes anything. The one tool that changes something switches a comment
 * auto-reply OFF, and only when called with `confirm: true` (the creator's yes); without it, it says what it would do.
 */

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Numbers = z.object({ views: z.number(), likes: z.number(), comments: z.number(), shares: z.number(), saves: z.number() });
const read = { plan: "agent" as const, risk: "read" as const, confirmation: "none" as const, idempotent: true };

/* ---------- analytics ---------- */

const TopIn = Scope.pick({ range: true, allDates: true, platforms: true, accountNames: true, batch: true, query: true, format: true }).extend({ limit: z.number().int().min(1).max(30).nullish() });
const TopOut = z.object({
  posts: z.array(Line.extend({ numbers: Numbers })),
  /** What decided the order. Null when no post had numbers. */
  rankedBy: z.enum(["views", "engagement"]).nullable(),
  /** Published posts that matched, and how many of them had numbers. */
  looked: z.number().int(),
  measured: z.number().int(),
  truncated: z.boolean(),
  notAllowed: z.number().int(),
  unknownAccounts: z.array(z.string()),
});

const topPosts: OpsTool<z.infer<typeof TopIn>, z.infer<typeof TopOut>> = {
  name: "get_top_performing_posts",
  description: "The published posts with the best numbers Outlly holds, best first: by views, or by likes, comments, shares and saves where no views are reported. A post with no numbers yet is left out, never ranked last.",
  input: TopIn,
  output: TopOut,
  permission: "analytics:read",
  ...read,
  errors: [],
  run: async (who, input) => {
    const { query, unknownAccounts } = await queryOf(who, entitiesOf("list", { ...input, limit: null }, { statuses: ["published"] }));
    const found = await findPosts(who, query);
    const { ranked, measured } = await rankPosts(who, found.posts, query, input.limit ?? 5);
    return { posts: ranked.map((r) => ({ ...lineOf(r.post), numbers: r.totals })), rankedBy: ranked[0]?.by ?? null, looked: found.posts.length, measured, truncated: found.truncated, notAllowed: found.notAllowed, unknownAccounts };
  },
};

const PostNumbersOut = z.object({
  post: Line.nullable(),
  /** One line per destination the agent may read. `numbers` is null for a practice destination or one that has not gone out. */
  targets: z.array(z.object({ platform: z.string(), account: z.string().nullable(), status: z.string(), publishedAt: z.string().nullable(), url: z.string().nullable(), numbers: Numbers.nullable() })),
  total: Numbers,
});

const postAnalytics: OpsTool<{ id: string }, z.infer<typeof PostNumbersOut>> = {
  name: "get_post_analytics",
  description: "The numbers Outlly holds for one post, per destination and in total (an id that came from a list, never one a model wrote).",
  input: z.object({ id }),
  output: PostNumbersOut,
  permission: "analytics:read",
  ...read,
  errors: [],
  run: async (who, input) => {
    const zero = { views: 0, likes: 0, comments: 0, shares: 0, saves: 0 };
    const p = await getPost(who, input.id);
    if (!p) return { post: null, targets: [], total: zero };
    const targets = targetsInScope(who, p, {});
    const ids = targets.map((t) => t.id);
    const [totals, names, more] = await Promise.all([
      totalsFor(ids),
      accountNames(who.ownerId, targets.map((t) => t.socialAccountId)),
      db.postTarget.findMany({ where: { id: { in: ids } }, select: { id: true, practice: true, publishedAt: true, platformUrl: true } }),
    ]);
    const extra = new Map(more.map((m) => [m.id, m]));
    const total = { ...zero };
    const lines = targets.map((t) => {
      const x = extra.get(t.id);
      const counted = !!x && !x.practice && t.platformStatus === "published";
      const numbers = counted ? (totals.get(t.id) ?? zero) : null;
      if (numbers) for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += numbers[k];
      return { platform: t.platform, account: (t.socialAccountId && names.get(t.socialAccountId)) || null, status: x?.practice ? "practice" : t.platformStatus, publishedAt: x?.publishedAt?.toISOString() ?? null, url: x?.platformUrl ?? null, numbers };
    });
    return { post: lineOf(p), targets: lines, total };
  },
};

const TimesOut = z.object({
  timezone: z.string(),
  platforms: z.array(
    z.object({
      platform: z.enum(PLATFORMS),
      /** yours: from the creator's own published posts. none: not enough of them yet, so there is no suggestion. */
      source: z.enum(["yours", "none"]),
      peakHours: z.array(z.number().int()),
      slots: z.array(z.object({ at: z.string(), label: z.string() })),
      reason: z.string(),
      samples: z.number().int(),
      needed: z.number().int(),
    }),
  ),
});

const bestTimes: OpsTool<{ platforms?: (typeof PLATFORMS)[number][] | null }, z.infer<typeof TimesOut>> = {
  name: "get_best_posting_times",
  description: "The hours the creator's own published posts did best, per platform, in the creator's timezone. With too few posts there is no suggestion (source none), never an industry guess.",
  input: z.object({ platforms: z.array(z.enum(PLATFORMS)).max(9).nullish() }),
  output: TimesOut,
  permission: "analytics:read",
  ...read,
  errors: [],
  // The hours are the studio's, as /api/best-time gives them to every member; a limited member is only offered the
  // platforms of the accounts they work on.
  run: async (who, input) => {
    const usable = (await resolveAccounts(who, [])).all;
    const mine = PLATFORMS.filter((p) => usable.some((a) => a.platform === p));
    const platforms = input.platforms?.length ? mine.filter((p) => input.platforms!.includes(p)) : mine;
    const out: z.infer<typeof TimesOut>["platforms"] = [];
    for (const platform of platforms) {
      const b = await getBestTimes(who.ownerId, [platform], who.tz);
      out.push({ platform, source: b.source, peakHours: b.peakHours, slots: b.slots, reason: b.reason, samples: b.samples, needed: b.needed });
    }
    return { timezone: who.tz, platforms: out };
  },
};

/* ---------- media ---------- */

const MediaIn = z.object({ kind: z.enum(["video", "image", "document"]).nullish(), cursor: id.nullish() });
const MediaOut = z.object({
  files: z.array(z.object({ id: z.string(), name: z.string(), kind: z.enum(["video", "image", "document"]), duration: z.number().nullable(), width: z.number().nullable(), height: z.number().nullable(), createdAt: z.string(), usedIn: z.number().int() })),
  /** Pass as `cursor` for the next page; null on the last one. */
  next: z.string().nullable(),
});

async function library(who: Who, opts: { q?: string; kind?: "video" | "image" | "document" | null; cursor?: string | null }): Promise<z.infer<typeof MediaOut>> {
  const v = await asCreator(who, (user) => mediaLibrary(user, { q: opts.q, kind: opts.kind ?? undefined, cursor: opts.cursor }));
  return { files: v.files.map((f) => ({ id: f.id, name: f.name, kind: f.kind, duration: f.duration, width: f.width, height: f.height, createdAt: f.createdAt, usedIn: f.uses })), next: v.nextCursor };
}

const listMedia: OpsTool<z.infer<typeof MediaIn>, z.infer<typeof MediaOut>> = {
  name: "list_media_assets",
  description: "The files in the media library this person can see, newest first, a page at a time.",
  input: MediaIn,
  output: MediaOut,
  permission: "media:read",
  ...read,
  errors: ["ROLE"],
  run: (who, input) => library(who, input),
};

const SearchMediaIn = MediaIn.extend({ query: z.string().trim().min(1).max(100) });
const searchMedia: OpsTool<z.infer<typeof SearchMediaIn>, z.infer<typeof MediaOut>> = {
  name: "search_media_assets",
  description: "Files in the media library whose name contains the search words.",
  input: SearchMediaIn,
  output: MediaOut,
  permission: "media:read",
  ...read,
  errors: ["ROLE"],
  run: (who, input) => library(who, { ...input, q: input.query }),
};

/* ---------- engagement ---------- */

const CommentsIn = z.object({ status: z.enum(INBOX_STATUSES).nullish(), cursor: id.nullish(), limit: z.number().int().min(1).max(50).nullish() });
const CommentsOut = z.object({
  items: z.array(z.object({ id: z.string(), platform: z.string(), kind: z.enum(["comment", "dm"]), author: z.string().nullable(), text: z.string().nullable(), category: z.string().nullable(), status: z.string(), practice: z.boolean(), createdAt: z.string() })),
  next: z.string().nullable(),
});

const listComments: OpsTool<z.infer<typeof CommentsIn>, z.infer<typeof CommentsOut>> = {
  name: "list_comments",
  description: "Comments and messages already in the agent's inbox in Outlly, newest first. Reads what Outlly holds; it does not fetch from a platform and never replies.",
  input: CommentsIn,
  output: CommentsOut,
  permission: "engagement:read",
  ...read,
  errors: [],
  run: async (who, input) => {
    const r = await listInbox(who.ownerId, who.scope, { status: input.status ?? null, cursor: input.cursor ?? null, take: input.limit ?? 30 });
    const items = r.items.filter((i) => agentMayUse(who.scope, who.settings.permissions, { id: i.accountId, platform: i.platform }));
    return { items: items.map((i) => ({ id: i.id, platform: i.platform, kind: i.kind, author: i.author, text: i.text, category: i.category, status: i.status, practice: i.practice, createdAt: i.createdAt })), next: r.next };
  },
};

const Rule = z.object({ id: z.string(), name: z.string(), active: z.boolean(), keywords: z.array(z.string()), matched: z.number().int(), sent: z.number().int(), failed: z.number().int(), lastAt: z.string().nullable() });
type RuleLine = z.infer<typeof Rule>;

/** Comment auto-replies on accounts this turn may use (they are Instagram's). */
async function rules(who: Who): Promise<RuleLine[]> {
  const all = await listRules(who.ownerId, who.scope);
  return all
    .filter((r) => agentMayUse(who.scope, who.settings.permissions, { id: r.socialAccountId, platform: "instagram" }))
    .map((r) => ({ id: r.id, name: r.name, active: r.active, keywords: r.keywords, matched: r.stats.matched, sent: r.stats.sent, failed: r.stats.failed, lastAt: r.stats.lastAt }));
}

const listAutoReplies: OpsTool<Record<string, never>, { rules: RuleLine[] }> = {
  name: "list_auto_reply_rules",
  description: "The comment auto-replies: which are on, their keywords, and how often each has matched and sent.",
  input: z.object({}),
  output: z.object({ rules: z.array(Rule) }),
  permission: "engagement:read",
  ...read,
  errors: [],
  run: async (who) => ({ rules: await rules(who) }),
};

const PauseOut = z.object({
  rule: Rule,
  /** True when this call switched it off. */
  paused: z.boolean(),
  /** It was off already: nothing changed. */
  already: z.boolean(),
  /** Called without `confirm`: nothing changed. Ask the creator, then call again with `confirm: true`. */
  needsConfirmation: z.boolean(),
});

const pauseAutoReply: OpsTool<{ id: string; confirm?: boolean | null }, z.infer<typeof PauseOut>> = {
  name: "pause_auto_reply_rule",
  description: "Switches one comment auto-reply off, so it stops answering. Nothing is deleted and replies already sent stay. Changes nothing unless `confirm` is true; switch it back on from Auto-replies.",
  input: z.object({ id, confirm: z.boolean().nullish() }),
  output: PauseOut,
  permission: "engagement:write",
  plan: "agent",
  risk: "reversible",
  confirmation: "ask",
  idempotent: true,
  errors: ["NOT_FOUND"],
  run: async (who, input) => {
    const rule = (await rules(who)).find((r) => r.id === input.id);
    if (!rule) throw new HttpError(404, "That auto-reply wasn't found.", "NOT_FOUND");
    if (!rule.active) return { rule, paused: false, already: true, needsConfirmation: false };
    if (!input.confirm) return { rule, paused: false, already: false, needsConfirmation: true };
    await updateRule(who.ownerId, rule.id, { active: false }, who.scope);
    await agentEvent(who.ownerId, { actorId: who.actorId, actor: "agent", type: "auto_reply.paused", summary: "Switched a comment auto-reply off.", data: { ruleId: rule.id } });
    return { rule: { ...rule, active: false }, paused: true, already: false, needsConfirmation: false };
  },
};

/* ---------- Clipper ---------- */

const Job = z.object({
  id: z.string(),
  status: z.string(),
  stage: z.string(),
  /** The step the Clipper screen shows. */
  phase: z.string(),
  progress: z.number(),
  error: z.string().nullable(),
  source: z.string().nullable(),
  clips: z.object({ candidates: z.number().int(), clips: z.number().int(), rendered: z.number().int(), rendering: z.number().int(), failed: z.number().int(), pending: z.number().int() }),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
type JobLine = z.infer<typeof Job>;
type JobRow = Awaited<ReturnType<typeof listJobs>>[number];
const jobLine = (j: JobRow): JobLine => ({ id: j.id, status: j.status, stage: j.stage, phase: j.phase, progress: j.progress, error: j.error, source: j.source?.filename ?? j.youtube?.title ?? null, clips: j.counts, createdAt: j.createdAt, completedAt: j.completedAt });

const jobStatus: OpsTool<{ jobId?: string | null; status?: (typeof JOB_STATUSES)[number] | null; limit?: number | null }, { jobs: JobLine[] }> = {
  name: "get_clipper_job_status",
  description: "Where the Clipper's jobs are: one job by its id, or the newest ones (optionally only those with one status), each with its step, progress and how many clips are rendered.",
  input: z.object({ jobId: id.nullish(), status: z.enum(JOB_STATUSES).nullish(), limit: z.number().int().min(1).max(20).nullish() }),
  output: z.object({ jobs: z.array(Job) }),
  permission: "clips:read",
  ...read,
  errors: ["NOT_FOUND", "ROLE"],
  // R1569: read as the person asking, the way the Clipper page reads it: every job of the studio is listed, and the
  // name of a source video filed under a workspace a limited member can't enter stays hidden (lib/media/reach.ts).
  run: (who, input) =>
    asCreator(who, async () => {
      if (input.jobId) return { jobs: [jobLine((await jobDetail(who.ownerId, input.jobId)).job)] };
      return { jobs: (await listJobs(who.ownerId, { limit: input.limit ?? 5, status: input.status ?? undefined })).map(jobLine) };
    }),
};

const Clip = z.object({ id: z.string(), jobId: z.string(), title: z.string(), start: z.number(), end: z.number(), aspect: z.string(), renderStatus: z.string(), kept: z.boolean(), auto: z.boolean(), renderError: z.string().nullable(), renderedAt: z.string().nullable() });

const listClips: OpsTool<{ jobId?: string | null }, { jobId: string | null; clips: z.infer<typeof Clip>[] }> = {
  name: "list_generated_clips",
  description: "The clips the Clipper made from one video (a job id from get_clipper_job_status), or from the newest job that has clips. Discarded and deleted clips are left out.",
  input: z.object({ jobId: id.nullish() }),
  output: z.object({ jobId: z.string().nullable(), clips: z.array(Clip) }),
  permission: "clips:read",
  ...read,
  errors: ["NOT_FOUND", "ROLE"],
  run: (who, input) =>
    asCreator(who, async () => {
      const jobId = input.jobId ?? (await listJobs(who.ownerId, { limit: 20 })).find((j) => j.counts.clips > 0)?.id ?? null;
      if (!jobId) return { jobId: null, clips: [] };
      const d = await jobDetail(who.ownerId, jobId);
      return { jobId, clips: d.clips.map((c) => ({ id: c.id, jobId: c.jobId, title: c.title, start: c.start, end: c.end, aspect: c.aspect, renderStatus: c.renderStatus, kept: c.kept, auto: c.auto, renderError: c.renderError, renderedAt: c.renderedAt })) };
    }),
};

/* ---------- R1574: why posts do well or badly ---------- */

const DiagnoseIn = z.object({
  platforms: z.array(z.enum(PLATFORMS)).nullish(),
  format: z.enum(["video"]).nullish(),
  focus: z.enum(["why", "worst", "more"]).nullish(),
  limit: z.number().int().min(1).max(10).nullish(),
});

const diagnosePerformance: OpsTool<z.infer<typeof DiagnoseIn>, DiagnoseOut> = {
  name: "diagnose_content_performance",
  description:
    "Why the creator's published posts do well or badly: each post's numbers at 24 hours, 72 hours and 7 days against the creator's own median on the same platform at the same age, the best and weakest posts, patterns in recorded hooks, captions and timing (with the Intelligence perk), what is missing, and measurable experiments. Only numbers Outlly holds.",
  input: DiagnoseIn,
  output: z.object({ text: z.string(), suggestions: z.array(z.object({ label: z.string(), prompt: z.string() })), lines: z.array(Line), compared: z.number().int(), looked: z.number().int() }),
  permission: "analytics:read",
  ...read,
  errors: [],
  run: (who, input) => diagnoseFor(who, { platforms: input.platforms ?? null, format: input.format ?? null, focus: input.focus ?? "why", limit: input.limit ?? null }),
};

export const insightTools: OpsTool<any, any>[] = [topPosts, postAnalytics, bestTimes, listMedia, searchMedia, listComments, listAutoReplies, pauseAutoReply, jobStatus, listClips, diagnosePerformance];
