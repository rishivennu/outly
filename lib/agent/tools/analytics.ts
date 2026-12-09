import "server-only";
import { z } from "zod";
import { postInsights } from "../../insights/post";
import { runTool, type PipCtx } from "../../pip/tools";
import type { PipResult, PipTool } from "../../pip/types";
import { listRecommendations } from "../../intelligence/reco";
import { requireIntelligence } from "../../intelligence/entitlements";
import { logLearning } from "../../intelligence/learning";
import { HttpError } from "../../http";
import { db } from "../../db";
import { isPracticeAccount } from "../../social/registry";
import { PLATFORMS, PLATFORM_META, isPlatform } from "../../domain";
import type { AgentTool, ToolCtx, ToolResult } from "../types";
import { always, asCreator, depPostId, fromError, idInput } from "./common";

/** R1410: the analytics tools. Read-only over Pip and post insights; numbers come from the platforms, never a model. */

const pipCtx = (ctx: ToolCtx, message: string): PipCtx => ({ ownerId: ctx.ownerId, actorId: ctx.actorId && ctx.actorId !== ctx.ownerId ? ctx.actorId : null, scope: ctx.scope, tz: ctx.tz, now: ctx.now, message });

const PERIODS = ["last 7 days", "last 30 days", "last 90 days", "this month", "last month", "this year"] as const;

const PRACTICE_ONLY = "Your connected accounts are practice accounts, so there are no real numbers to compare yet. Connect a real account to see how posts do.";

/** Pip says "Connect an account first" when there are no real numbers; with only practice accounts connected that is untrue. */
async function onlyPractice(ownerId: string) {
  const accts = await db.socialAccount.findMany({ where: { userId: ownerId }, select: { platformUserId: true, status: true } });
  return accts.some((a) => a.status === "connected") && accts.every(isPracticeAccount);
}

async function pipResult(ctx: ToolCtx, r: PipResult): Promise<ToolResult> {
  const warn = r.notes.filter((n) => n.level === "warn").map((n) => n.text);
  const facts = r.facts.slice(0, 12);
  const output = { title: r.title, range: r.range?.label ?? null, facts, cards: r.cards ?? [], notes: r.notes.map((n) => n.text), complete: r.complete, found: r.found };
  if (!facts.length && !r.rows.length) {
    const message = r.empty?.startsWith("Connect an account first") && (await onlyPractice(ctx.ownerId)) ? PRACTICE_ONLY : r.empty || "There is nothing to measure yet.";
    return { outcome: "ok", output, message };
  }
  const message = [r.lead ?? "", facts.slice(0, 4).join(" "), r.complete ? "" : "Some numbers could not be fetched, so this is not complete.", warn[0] ?? ""].filter(Boolean).join(" ");
  return { outcome: "ok", output, message };
}

const postAnalytics: AgentTool<{ postId?: string }> = {
  name: "retrieve_post_analytics",
  category: "analytics",
  title: "Read the post's numbers",
  description: "Reads views, likes, comments and shares per platform for one post, straight from the platforms. Practice posts have no numbers.",
  input: z.object({ postId: idInput.optional() }),
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 30_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    try {
      const postId = input.postId ?? depPostId(ctx);
      if (!postId) return { outcome: "needs_info", message: "I need to know which post to measure.", question: "Which post should I read the numbers for?" };
      const r = await asCreator(ctx, (u) => postInsights(u.id, postId));
      const targets = r.targets.map((t) => ({ platform: t.platform, status: t.status, practice: t.status === "practice", metrics: t.metrics, unavailable: t.unavailable, url: t.url, message: t.message }));
      const label = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);
      const lines = targets.map((t) => {
        if (t.status === "live") {
          const m = Object.entries(t.metrics).map(([k, v]) => `${v} ${k}`).join(", ");
          return `${label(t.platform)}: ${m || "no numbers yet"}.`;
        }
        if (t.status === "practice") return `${label(t.platform)}: practice run, no real numbers.`;
        return `${label(t.platform)}: ${t.message ?? "no numbers available."}`;
      });
      const live = targets.some((t) => t.status === "live");
      return { outcome: live ? "ok" : targets.length ? "ok" : "failed", output: { postId, fetchedAt: r.fetchedAt, targets }, message: lines.join(" ") || "This post has no destinations to measure." };
    } catch (e) {
      return fromError(e, "The post's numbers could not be read.");
    }
  },
};

const compareInput = z.object({ period: z.enum(PERIODS).optional(), platform: z.enum(PLATFORMS).optional() });

const comparePerformance: AgentTool<z.infer<typeof compareInput>> = {
  name: "compare_content_performance",
  category: "analytics",
  title: "Compare platforms",
  description: "Compares how the creator's posts did on each platform over a period (default last 30 days).",
  input: compareInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 30_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    try {
      const period = input.period ?? "last 30 days";
      return pipResult(ctx, await runTool("compare_platforms", pipCtx(ctx, period), { period, platform: input.platform ?? null }));
    } catch (e) {
      return fromError(e, "The comparison could not be made.");
    }
  },
};

const FOCUS = { overview: "overview", best_times: "best_times", formats: "formats", top_posts: "top_posts", trend: "trend" } as const satisfies Record<string, PipTool>;
const insightsInput = z.object({ focus: z.enum(Object.keys(FOCUS) as [keyof typeof FOCUS, ...(keyof typeof FOCUS)[]]).optional(), period: z.enum(PERIODS).optional(), platform: z.enum(PLATFORMS).optional() });

const creatorInsights: AgentTool<z.infer<typeof insightsInput>> = {
  name: "retrieve_creator_insights",
  category: "analytics",
  title: "Read your insights",
  description: "Reads the creator's own numbers: overview, best times to post, formats, top posts or trend.",
  input: insightsInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 30_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    try {
      const period = input.period ?? "last 30 days";
      return pipResult(ctx, await runTool(FOCUS[input.focus ?? "overview"], pipCtx(ctx, period), { period, platform: input.platform ?? null }));
    } catch (e) {
      return fromError(e, "The insights could not be read.");
    }
  },
};

const growth: AgentTool<Record<string, never>> = {
  name: "generate_growth_recommendation",
  category: "analytics",
  title: "Suggest what to post next",
  description: "Gives the creator's current growth recommendations from Outlly Intelligence, built from their own results.",
  input: z.object({}) as unknown as z.ZodType<Record<string, never>>,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 15_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx) {
    try {
      await requireIntelligence(ctx.ownerId, "personalized_recommendations_enabled");
    } catch (e) {
      if (e instanceof HttpError && e.status === 402) return { outcome: "permission_required", output: { notOnPlan: true, upgrade: "/billing" }, message: e.message };
      return fromError(e, "The recommendations could not be read.");
    }
    try {
      const recs = await listRecommendations(ctx.ownerId, "", { status: "open", limit: 5 });
      const items = recs.map((r) => ({ id: r.id, title: r.title, why: r.why, platform: r.platform, format: r.format, confidence: r.confidence, postsAnalyzed: r.postsAnalyzed }));
      if (!items.length) return { outcome: "ok", output: { items }, message: "There are no open recommendations yet. They appear once enough of your posts have numbers." };
      return { outcome: "ok", output: { items }, message: items.slice(0, 3).map((i) => `${i.title}.`).join(" ") };
    } catch (e) {
      return fromError(e, "The recommendations could not be read.");
    }
  },
};

/** Counts and flags only: never caption text, comments or anything another person wrote. */
export function learningData(deps: Record<string, unknown>) {
  let platforms = 0;
  let live = 0;
  let failed = 0;
  let practice = false;
  let drafted = false;
  for (const v of Object.values(deps ?? {})) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (typeof o.live === "number") live = Math.max(live, o.live);
    if (typeof o.failed === "number") failed = Math.max(failed, o.failed);
    if (o.practice === true || (Array.isArray(o.practice) && o.practice.length > 0)) practice = true;
    if (Array.isArray(o.platforms)) platforms = Math.max(platforms, o.platforms.length);
    if (typeof o.postId === "string") drafted = true;
  }
  return { platforms, live, failed, practice, drafted };
}

const learning: AgentTool<Record<string, never>> = {
  name: "update_creator_learning_profile",
  category: "analytics",
  title: "Remember how this went",
  description: "Records counts from this run (platforms, posts live or failed) for Outlly Intelligence. Never stores caption or message text.",
  input: z.object({}) as unknown as z.ZodType<Record<string, never>>,
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 10_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx) {
    try {
      const data = learningData(ctx.deps);
      const postId = Object.values(ctx.deps ?? {}).map((v) => (v && typeof v === "object" ? (v as { postId?: unknown }).postId : null)).find((x): x is string => typeof x === "string");
      const added = await logLearning(ctx.ownerId, "agent_run", { subjectType: postId ? "post" : "agent_run", subjectId: postId ?? ctx.runId, dedupeKey: `agent:${ctx.runId}:${ctx.stepId}`, data, at: ctx.now });
      return { outcome: "ok", output: { ...data, recorded: added }, message: added ? "Noted how this run went, for your future recommendations." : "Already noted." };
    } catch (e) {
      return fromError(e, "This run could not be noted.");
    }
  },
};

export const analyticsTools: AgentTool<any, any>[] = [postAnalytics, comparePerformance, creatorInsights, growth, learning];
