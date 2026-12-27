import "server-only";
import type { ResolveContext } from "../contract";
import { diagnoseFor } from "../diagnose";
import type { FollowUp } from "../diagnose-core";
import type { PostLine } from "../views";
import type { AnalyticsAsk } from "./analytics-core";
import { whoOfCtx } from "./bulk-pipeline";

export type AnalyticsAnswer = { text: string; suggestions: FollowUp[]; lines: PostLine[]; compared: number; looked: number; empty: "no_posts" | "no_numbers" | null };

/**
 * R1595 (REVIEW2 S2): the answer to "which of my posts are underperforming?" from the stored numbers (TargetMetric,
 * read by lib/agent/diagnose.ts: rules, no model). Only the owner's published posts, inside the member's scope and the
 * chat's picked accounts. Lines are the ranked posts only; with no numbers the text names what is missing.
 */
export async function analyticsAnswer(ctx: ResolveContext, ask: AnalyticsAsk, opts: { now?: Date } = {}): Promise<AnalyticsAnswer> {
  const who = await whoOfCtx(ctx, opts.now);
  const out = await diagnoseFor(who, ask);
  return { ...out, empty: !out.looked ? "no_posts" : !out.compared ? "no_numbers" : null };
}
