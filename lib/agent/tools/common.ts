import "server-only";
import { z } from "zod";
import { apiKeyUser, type SessionUser } from "../../auth";
import { runAsApiPrincipal } from "../../api-principal";
import { chargeAi, refundAi } from "../../ai-quota";
import { db } from "../../db";
import { HttpError } from "../../http";
import { isCredentialPlatform, PLATFORMS, type Platform } from "../../domain";
import type { Availability, Outcome, ToolCtx, ToolResult } from "../types";

/** R1410: what every agent tool shares: inputs, the creator's session for existing services, honest error mapping. */

/** R1436: Bluesky and Telegram came after the agent (lib/agent/capabilities-core.ts), so it never posts there. */
const AGENT_PLATFORMS = PLATFORMS.filter((p) => !isCredentialPlatform(p)) as unknown as readonly [Platform, ...Platform[]];
export const platformsInput = z.array(z.enum(AGENT_PLATFORMS)).min(1).max(AGENT_PLATFORMS.length);
export const idInput = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const always = async (): Promise<Availability> => ({ ok: true });

/**
 * The person the run acts for, as the existing services expect it (the same shape an /api/v1 key gets): the owner
 * themselves, or the teammate with exactly their seat's role and accounts. Null when that seat has ended.
 */
export async function actingUser(ctx: Pick<ToolCtx, "ownerId" | "actorId">): Promise<SessionUser | null> {
  return apiKeyUser(ctx.actorId || ctx.ownerId, ctx.ownerId).catch(() => null);
}

/** Runs `fn` as that person, so scope and profile checks inside existing code see them and never read a cookie. */
export async function asCreator<T>(ctx: Pick<ToolCtx, "ownerId" | "actorId">, fn: (user: SessionUser) => Promise<T>): Promise<T> {
  const user = await actingUser(ctx);
  if (!user) throw new HttpError(403, "The person who started this no longer has access to this workspace.", "ROLE");
  return runAsApiPrincipal(user, () => fn(user));
}

const fail = (outcome: Outcome, message: string, retryAfterMs?: number): ToolResult => ({ outcome, message, ...(retryAfterMs ? { retryAfterMs } : {}) });

/** An existing service's HttpError, as an outcome. Anything else is "unknown": the engine checks before trying again. */
export function fromError(e: unknown, what: string): ToolResult {
  if (e instanceof HttpError) {
    const msg = e.message || what;
    if (e.status === 429) return fail("rate_limited", msg, 60_000);
    if (e.status === 401 || e.status === 403) return fail("permission_required", msg);
    if (e.status === 402) return fail(e.code === "x" || /credit/i.test(msg) ? "out_of_credits" : "permission_required", msg);
    if (e.status === 409 && e.code === "NOT_CONNECTED") return fail("permission_required", msg);
    if (e.status === 404) return fail("failed", msg);
    if (e.status >= 500) return fail("unknown", `${what} The service did not answer, so it will be checked and tried again.`);
    return fail("failed", msg);
  }
  if (e instanceof z.ZodError) return fail("failed", `${what} Some details were not valid.`);
  console.error("[agent] tool error", e instanceof Error ? e.message : e);
  return fail("unknown", `${what} Something went wrong, so it will be checked and tried again.`);
}

/** Outputs of the steps this one depends on, newest first. */
const depValues = (ctx: Pick<ToolCtx, "deps">) => Object.values(ctx.deps ?? {}).filter((v): v is Record<string, unknown> => !!v && typeof v === "object").reverse();

export function depPostId(ctx: Pick<ToolCtx, "deps">): string | null {
  for (const v of depValues(ctx)) if (typeof v.postId === "string") return v.postId;
  return null;
}

export type CopyItem = { platform: Platform; title?: string | null; caption?: string | null; description?: string | null; hashtags?: string | null };

export function depCaptions(ctx: Pick<ToolCtx, "deps">): { core: string | null; items: CopyItem[] } | null {
  for (const v of depValues(ctx)) {
    if (!Array.isArray(v.items)) continue;
    const items = (v.items as unknown[]).filter((i): i is CopyItem => !!i && typeof i === "object" && (PLATFORMS as readonly string[]).includes((i as CopyItem).platform));
    if (items.length) return { core: typeof v.core === "string" ? v.core : null, items };
  }
  return null;
}

export function depStory(ctx: Pick<ToolCtx, "deps">): { story: string; seen: string | null; hook: string | null; duration: number | null } | null {
  let story: string | null = null;
  let seen: string | null = null;
  let hook: string | null = null;
  let duration: number | null = null;
  for (const v of depValues(ctx)) {
    if (!story && typeof v.story === "string" && v.story.trim()) story = v.story;
    if (!seen && typeof v.seen === "string" && v.seen.trim()) seen = v.seen;
    if (!hook && typeof v.chosen === "string" && v.chosen.trim()) hook = v.chosen;
    if (duration === null && typeof v.duration === "number") duration = v.duration;
  }
  return story || hook ? { story: story ?? hook ?? "", seen, hook, duration } : null;
}

export function depHashtags(ctx: Pick<ToolCtx, "deps">): Partial<Record<Platform, string>> {
  for (const v of depValues(ctx)) {
    if (v.byPlatform && typeof v.byPlatform === "object") return v.byPlatform as Partial<Record<Platform, string>>;
  }
  return {};
}

/**
 * One AI call made by an existing writer (adaptCaptions, generateHooks, ...): charged to the owner first under
 * feature "agent", refunded when the writer had nothing usable, and counted on the run. blocked = the plan or the
 * allowance said no (the caller then says so, or uses Outlly's offline writer and says that).
 */
export async function chargedAi<T>(ctx: Pick<ToolCtx, "ownerId" | "runId" | "now">, call: () => Promise<T | null>, usable: (v: T) => boolean): Promise<{ value: T | null; blocked: HttpError | null }> {
  let charged: { used: number };
  try {
    charged = await chargeAi(ctx.ownerId, "ai", ctx.now, undefined, "agent");
  } catch (e) {
    if (e instanceof HttpError) return { value: null, blocked: e };
    throw e;
  }
  const value = await call().catch(() => null);
  if (value === null || !usable(value)) await refundAi(ctx.ownerId, charged, "ai", ctx.now);
  if (ctx.runId) await db.agentRun.updateMany({ where: { id: ctx.runId, ownerId: ctx.ownerId }, data: { aiCalls: { increment: 1 } } }).catch(() => {});
  return { value, blocked: null };
}

/** Accounts the agent may act on for this run: in the actor's scope and in the creator's agent settings. */
export function allowedAccount(ctx: Pick<ToolCtx, "scope" | "settings">, a: { id: string; platform: string }) {
  if (ctx.scope && !ctx.scope.includes(a.id)) return false;
  const p = ctx.settings.permissions;
  if (p.accounts.length && !p.accounts.includes(a.id)) return false;
  if (p.platforms.length && !(p.platforms as string[]).includes(a.platform)) return false;
  return true;
}
