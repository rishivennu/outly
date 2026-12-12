import "server-only";
import { z } from "zod";
import { PLATFORM_META, type Platform } from "./domain";
import { HttpError } from "./http";
import { httpFailure, PublisherError, type AccountContext } from "./social/types";

/**
 * R1423: hide, unhide and delete a comment on the platform itself, with the connected account's own token.
 * Only what each API allows with the scopes connect() asks for today:
 *  - Instagram (instagram_business_manage_comments): POST /<comment>?hide=, DELETE /<comment>. Any comment on the account's media.
 *  - Threads (threads_manage_replies): POST /<reply>/manage_reply hide=. Top-level replies only (nested ones follow their parent).
 *    No delete: threads_delete only removes the account's own posts.
 *  - YouTube (youtube.force-ssl): comments.setModerationStatus. Hide = heldForReview (reversible), delete = rejected, which
 *    YouTube never lets back to published. comments.delete only works for the comment's author, so it is not used.
 *  - X: nothing. Hiding replies needs tweet.moderate.write and liking needs like.write; connect() asks for neither, and
 *    nobody can delete someone else's post.
 *  - Facebook (R1462, pages_manage_engagement): POST /<comment> is_hidden=, DELETE /<comment>. Any comment on the Page's
 *    own posts. Only reached while Facebook comments are open (lib/inbox.ts fbOpen).
 * Like is offered nowhere: Instagram, Threads and YouTube have no API call to like a comment.
 */
export const MOD_ACTIONS = ["hide", "unhide", "delete"] as const;
export type ModAction = (typeof MOD_ACTIONS)[number];

const MODERATION: Partial<Record<Platform, { hide: "any" | "top"; delete: boolean }>> = {
  instagram: { hide: "any", delete: true },
  threads: { hide: "top", delete: false },
  youtube: { hide: "any", delete: true },
  facebook: { hide: "any", delete: true },
};

export function canModerate(platform: Platform, action: ModAction) {
  const m = MODERATION[platform];
  return !!m && (action === "delete" ? m.delete : true);
}

/** What the inbox offers on one comment. */
export function moderationFor(platform: Platform, isReply: boolean) {
  const m = MODERATION[platform];
  return { canHide: !!m && (m.hide === "any" || !isReply), canDelete: !!m?.delete };
}

export const inboxModerateSchema = z.object({
  targetId: z.string().refine((v) => /^c[a-z0-9]{20,}$/.test(v) || /^a:c[a-z0-9]{20,}:[\w.-]{1,120}$/.test(v), "Unknown post"),
  commentId: z.string().regex(/^[\w.-]{1,200}$/, "Unknown comment"),
  action: z.enum(MOD_ACTIONS),
});

const IG = "https://graph.instagram.com/v21.0";
const TH = "https://graph.threads.net/v1.0";
const YT = "https://www.googleapis.com/youtube/v3";
const FB = "https://graph.facebook.com/v21.0";

/** The comment is not there any more (or the token can no longer see it). Kept apart so the creator is told so. */
export class CommentGoneError extends PublisherError {
  constructor(technical: string) {
    super("MEDIA_REJECTED", "Comment not found", technical, false);
  }
}

async function check(res: Response, what: string) {
  if (res.ok) {
    // Graph can answer 200 {"success":false}: a refusal, never a done.
    const body = (await res.json().catch(() => ({}))) as { success?: boolean };
    if (body.success === false) throw new PublisherError("UNKNOWN", "Refused", `${what}: 200 success=false`, false);
    return;
  }
  const body = await res.clone().text().catch(() => "");
  // Meta: code 100 / subcode 33 is "object does not exist". YouTube: 404 commentNotFound.
  if (res.status === 404 || (res.status === 400 && /"code"\s*:\s*100\b/.test(body) && /"error_subcode"\s*:\s*33\b/.test(body)))
    throw new CommentGoneError(`${what}: HTTP ${res.status}\n${body.slice(0, 2000)}`);
  throw await httpFailure(res, what);
}

/** No answer (timeout, dropped connection): the platform may have acted, so this is never "nothing changed". */
async function send(url: string, init: RequestInit) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
  } catch (e) {
    throw new PublisherError("NETWORK", "No answer", `${url.split("?")[0]}: ${e instanceof Error ? `${e.name} ${e.message}` : String(e)}`);
  }
}

const form = (body: Record<string, string>): RequestInit => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });

const YT_STATUS: Record<ModAction, string> = { hide: "heldForReview", unhide: "published", delete: "rejected" };

export async function moderateOnPlatform(platform: Platform, account: AccountContext, commentId: string, action: ModAction): Promise<void> {
  if (!canModerate(platform, action)) throw new PublisherError("FORBIDDEN", "Not offered", `${platform} ${action} is not offered`, false);
  const id = encodeURIComponent(commentId);
  const token = account.accessToken;
  if (platform === "instagram") {
    if (action === "delete") return check(await send(`${IG}/${id}?access_token=${encodeURIComponent(token)}`, { method: "DELETE" }), "instagram comment delete");
    return check(await send(`${IG}/${id}`, form({ hide: String(action === "hide"), access_token: token })), `instagram comment ${action}`);
  }
  if (platform === "facebook") {
    if (action === "delete") return check(await send(`${FB}/${id}?access_token=${encodeURIComponent(token)}`, { method: "DELETE" }), "facebook comment delete");
    return check(await send(`${FB}/${id}`, form({ is_hidden: String(action === "hide"), access_token: token })), `facebook comment ${action}`);
  }
  if (platform === "threads") return check(await send(`${TH}/${id}/manage_reply`, form({ hide: String(action === "hide"), access_token: token })), `threads reply ${action}`);
  const q = new URLSearchParams({ id: commentId, moderationStatus: YT_STATUS[action] });
  return check(
    await send(`${YT}/comments/setModerationStatus?${q}`, { method: "POST", headers: { authorization: `Bearer ${token}` } }),
    `youtube comments.setModerationStatus ${YT_STATUS[action]}`,
  );
}

const VERB: Record<ModAction, string> = { hide: "hide", unhide: "show", delete: "delete" };

/** What the platform said, in plain words. Only UNCONFIRMED (no answer) may have changed something on the platform. */
export function moderationFailure(e: PublisherError, platform: Platform, action: ModAction): HttpError {
  const n = PLATFORM_META[platform].name;
  const wait = e.retryAfterMs && e.retryAfterMs > 0 ? Math.ceil(e.retryAfterMs / 1000) : null;
  if (e instanceof CommentGoneError) return new HttpError(404, `That comment is no longer on ${n}, or Outlly can't see it any more. Refresh the inbox to check.`, "GONE");
  switch (e.code) {
    case "RATE_LIMITED":
      return new HttpError(429, wait ? `${n} asked us to slow down. Try again in ${wait < 90 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.` : `${n} asked us to slow down. Try again in a minute.`, "RATE_LIMITED", wait ? { retryAfter: wait } : undefined);
    case "AUTH_EXPIRED":
    case "NOT_CONNECTED":
      return new HttpError(409, `${n} signed Outlly out. Reconnect the account, then try again.`, "NOT_CONNECTED");
    case "FORBIDDEN":
      return new HttpError(403, `${n} isn't letting Outlly ${VERB[action]} this comment. Reconnect ${n} and allow every permission it asks for.`, "FORBIDDEN");
    case "MEDIA_REJECTED":
      return new HttpError(422, `${n} turned this down. The comment may have been removed already. Refresh the inbox to check.`, "REJECTED");
    case "OUT_OF_CREDITS":
      return new HttpError(503, `${n} paused Outlly: the ${n} app behind your connection ran out of API credit. Nothing changed; try again later.`, "OUT_OF_CREDITS");
    case "NETWORK":
      return new HttpError(504, `${n} didn't answer in time, so we can't tell if it worked. It may have gone through: check the comment on ${n}, then refresh the inbox.`, "UNCONFIRMED");
    case "PLATFORM_DOWN":
      return new HttpError(502, `We couldn't reach ${n}. Nothing changed. Try again in a minute.`, "PLATFORM_DOWN");
    default:
      return new HttpError(502, `${n} didn't accept that. Nothing changed. Try again.`, "PLATFORM_ERROR");
  }
}

/** Why an action is not on offer for a platform, for a request that asks anyway. */
export function moderationUnavailable(platform: Platform, action: ModAction) {
  const n = PLATFORM_META[platform].name;
  if (action === "delete" && MODERATION[platform]) return `${n}'s API doesn't let Outlly delete other people's comments. You can hide it instead.`;
  return `${n}'s API doesn't let Outlly ${VERB[action]} comments. Open it on ${n} to do that.`;
}
