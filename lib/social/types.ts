import { createHash } from "node:crypto";
import type { ErrorCode, Platform } from "../domain";
import type { PostFormat } from "../formats";
import type { YtVisibility } from "../target-options";

export interface OAuthStart {
  url: string;
  state: string;
  codeVerifier?: string;
}

export interface ConnectedProfile {
  platformUserId: string;
  username: string;
  displayName?: string;
  avatar?: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
  metadata?: Record<string, unknown>;
  /** Set when the person unticked a permission Outlly asked for (1031: Instagram messages). Not stored. */
  declined?: string[];
  /** 1095: other accounts the same sign-in can act for (a Facebook login's other Pages). Never stored or held. */
  alternatives?: ConnectedProfile[];
}

/** 1095: how to start the sign-in. */
export interface ConnectOptions {
  /** "Connect a different account": ask the platform for a fresh sign-in or its account picker where it has one. */
  fresh?: boolean;
  /** Instagram (R1199) and Facebook (R1481, read_insights): also ask for the insights permission, even while the admin switch is off. */
  insights?: boolean;
  /** LinkedIn only (R1401): sign in through the company pages app instead of the member app. */
  kind?: "page";
  /** Facebook only (R1462): also ask for the Page comment permissions, even while the admin switch is off. */
  comments?: boolean;
}

/** Decrypted account handed to a publisher. Exists only inside workers, never serialised to the client. */
export interface AccountContext {
  id: string;
  platformUserId: string;
  username: string;
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt?: Date | null;
}

export interface MediaContext {
  id: string;
  mimeType: string;
  size: number;
  duration?: number | null;
  width?: number | null;
  height?: number | null;
  /** Absolute signed URL a platform can fetch (Instagram pulls by URL). */
  publicUrl: () => Promise<string>;
  /** Stream bytes (Bluesky video). */
  open: () => Promise<{ stream: NodeJS.ReadableStream; size: number }>;
  /** The whole file in memory: small files only (photos, covers). A video goes up through media-io (R1506). */
  readAll: () => Promise<Buffer>;
  /** R1506: bytes [start, end) as a stream straight from storage. Read through media-io (byteSource, StreamedForm). */
  openRange?: (start: number, end: number) => Promise<NodeJS.ReadableStream>;
  /** 1131: image alt text (Instagram feed photos and carousel images), when the creator wrote one. */
  altText?: string | null;
  /** R1445: the file's name as uploaded (a LinkedIn document's title when the creator wrote none). */
  filename?: string | null;
  /** R1445: pages in a PDF. */
  pages?: number | null;
}

export interface TargetContent {
  title?: string | null;
  caption?: string | null;
  description?: string | null;
  hashtags?: string | null;
}

export interface PublishContext {
  account: AccountContext;
  /** The post's main media: the video, or the first slide of a photo, carousel or story post. Null for a text post (R1425). */
  media: MediaContext | null;
  /** 1131: video (default) | photo | carousel | story | text (R1425). */
  format?: PostFormat;
  /** 1131: every slide in order (items[0] is `media`). One item for video posts, none for a text post. */
  items?: MediaContext[];
  content: TargetContent;
  /** R1438: PostTarget.options as stored (compact JSON or null); a publisher reads it with readOptions. */
  options?: string | null;
  /** Mock-only knob to rehearse failure UX. Real publishers ignore it. */
  simulate?: SimulationMode;
  attempt: number;
  /** Persist an intermediate handle (e.g. a resumable upload session) so a crash can resume instead of re-uploading. */
  checkpoint?: (ref: string) => Promise<void>;
  /** Handle saved by a previous checkpoint, if any. */
  resumeRef?: string | null;
  /** R1425: when Outlly first asked the platform to publish this destination, if it has. */
  publishRequestedAt?: Date | null;
  /**
   * R1425: an earlier automatic run asked the platform to publish and never heard back (the request may have gone
   * out). A publisher that can't look the post up must not send it again; it fails with notConfirmed instead.
   */
  publishUnconfirmed?: boolean;
  /**
   * 1083: the creator's own cover image (one JPEG), set only when this platform takes it with the upload
   * (Instagram cover_url, LinkedIn thumbnail). YouTube and Facebook take it after the post is live (setCover).
   */
  cover?: CoverContext | null;
  /** Record what happened to the cover: null = it went on, a string = why it didn't. Never fails the post. */
  noteCover?: (error: string | null) => Promise<void>;
  /** R1426 S2: the destination (PostTarget id), for a publisher that derives an idempotent key from it (Bluesky). */
  targetId?: string;
  /**
   * R1426 re-review 2: true when another destination (PostTarget) already holds this platform post id. A publisher
   * that finds a post by its content asks before taking it, so two destinations never settle on one post.
   */
  heldElsewhere?: (platformPostId: string) => Promise<boolean>;
}

export interface CoverContext {
  /** Absolute signed URL a platform can fetch. */
  url: () => Promise<string>;
  bytes: () => Promise<Buffer>;
}

export type SimulationMode = "realistic" | "smooth" | "instagram-reconnect" | "youtube-flaky" | "x-rejects";

export type RemoteState =
  | { state: "processing"; ref: string }
  | { state: "published"; platformPostId: string; url?: string }
  | { state: "failed"; code: ErrorCode; message: string };

export interface MediaIssue {
  level: "error" | "warning";
  message: string;
}

export class PublisherError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public technical?: string,
    public retryable = code === "NETWORK" || code === "RATE_LIMITED" || code === "PLATFORM_DOWN",
  ) {
    super(message);
  }
  /** How long the platform asked us to wait before trying again (Retry-After and friends), when it said. */
  retryAfterMs?: number;
}

/**
 * The platform's own "come back in N" hint: Retry-After (seconds or an HTTP date), X's x-rate-limit-reset
 * (epoch seconds), or Meta's estimated_time_to_regain_access (minutes) in its usage headers.
 */
export function retryAfterMs(h: Headers, now = Date.now()): number | undefined {
  const ra = h.get("retry-after")?.trim();
  if (ra) {
    if (/^\d+(\.\d+)?$/.test(ra)) return Math.round(Number(ra) * 1000);
    const at = Date.parse(ra);
    if (!Number.isNaN(at)) return Math.max(0, at - now);
  }
  const reset = h.get("x-rate-limit-reset")?.trim();
  // Epoch seconds today; a 13-digit value is milliseconds, so it never turns into a wait of decades.
  if (reset && /^\d{9,}$/.test(reset)) return Math.max(0, (reset.length >= 13 ? Number(reset) : Number(reset) * 1000) - now);
  const usage = `${h.get("x-business-use-case-usage") ?? ""} ${h.get("x-app-usage") ?? ""} ${h.get("x-ad-account-usage") ?? ""}`;
  const mins = [...usage.matchAll(/estimated_time_to_regain_access"?\s*:\s*(\d+)/g)].map((m) => Number(m[1]));
  if (mins.length) return Math.max(...mins) * 60_000;
  return undefined;
}

const withWait = (e: PublisherError, res: Response) => {
  const ms = retryAfterMs(res.headers);
  if (ms !== undefined) e.retryAfterMs = ms;
  return e;
};

/** The published post a comment thread hangs off. */
export interface CommentTarget {
  platformPostId: string;
  /** Platform-specific extra the publisher needs (X needs the conversation id, which is the tweet id). */
  practice?: boolean;
  /** R1423: also read comments held back from public view (YouTube), where a comment hidden from Outlly goes. */
  held?: boolean;
}

export interface PlatformComment {
  id: string;
  text: string;
  authorName: string;
  /** R1483: the author's id on the platform when it sends one (YouTube channel id, Facebook from.id). */
  authorId?: string;
  createdAt: string;
  likeCount?: number;
  /** Set on replies so the UI can nest them under their parent. */
  parentId?: string | null;
  replies?: PlatformComment[];
  /** Rehearsal data from MockPublisher. Never shown as if it came from a real audience. */
  practice?: boolean;
  /** R1423: the platform itself reports it as not public (YouTube held for review). */
  hidden?: boolean;
}

export interface SocialPublisher {
  readonly platform: Platform;
  /** Build the OAuth 2.0 authorize URL. Passwords never touch our servers. */
  connect(redirectUri: string, opts?: ConnectOptions): Promise<OAuthStart>;
  /** Exchange the OAuth code for tokens + profile. */
  completeConnect(code: string, redirectUri: string, codeVerifier?: string, opts?: Pick<ConnectOptions, "kind">): Promise<ConnectedProfile>;
  refreshToken(account: AccountContext): Promise<Pick<ConnectedProfile, "accessToken" | "refreshToken" | "expiresAt">>;
  validateMedia(media: Pick<MediaContext, "mimeType" | "size" | "duration" | "width" | "height">): MediaIssue[];
  /** Move bytes to the platform. Returns an opaque upload handle. */
  upload(ctx: PublishContext): Promise<string>;
  /** Turn an upload handle into a post. May return `processing` → poll getStatus. */
  publish(ctx: PublishContext, uploadRef: string): Promise<RemoteState>;
  getStatus(ctx: PublishContext, ref: string): Promise<RemoteState>;
  delete(account: AccountContext, platformPostId: string): Promise<void>;
  /** Hide without deleting (YouTube: private) or show again. Optional: only platforms whose API allows it. */
  setVisibility?(account: AccountContext, platformPostId: string, visible: boolean, shown?: YtVisibility): Promise<void>;
  /**
   * 1142: is this post still on the platform? Only where the API can't delete (Instagram): the creator deletes it
   * in the app, and Outlly checks it is really gone before it records "deleted". False = gone; throws when unsure.
   */
  exists?(account: AccountContext, platformPostId: string): Promise<boolean>;
  /**
   * Duplicate guard. Called before retrying a step whose outcome is unknown (timeout after we asked the
   * platform to publish). Returns the post if it already went live, so we record it instead of posting twice.
   */
  findExisting?(ctx: PublishContext, hint: { since: Date; uploadRef?: string | null }): Promise<{ platformPostId: string; url?: string } | null>;
  /** Comments on a published post, newest first. Optional: a platform without the permission simply omits it. */
  listComments?(target: CommentTarget, account: AccountContext): Promise<PlatformComment[]>;
  replyToComment?(account: AccountContext, commentId: string, text: string): Promise<PlatformComment>;
  /** The creator's own first comment on their just-published post (a reply to it on X and Threads). */
  postComment?(account: AccountContext, platformPostId: string, text: string): Promise<{ id: string }>;
  /** R1446: the creator's own reply with these words under `replyToId`, when one is there (a thread part whose answer was lost). */
  findReply?(account: AccountContext, replyToId: string, text: string): Promise<string | null>;
  /** 1083: set the creator's cover image on a post that is already up (YouTube thumbnails.set, Facebook thumbnails). */
  setCover?(account: AccountContext, platformPostId: string, jpeg: Buffer): Promise<void>;
  /**
   * R1573: the account's picture as the platform has it now (null = none set). Meta's picture links (Instagram,
   * Facebook, Threads) are signed to stop working after a few days, so lib/social/avatars.ts reads a new one in time.
   */
  profile?(account: AccountContext): Promise<{ avatar: string | null }>;
}

/** R1425: the post's one file, for a step that needs it. A text post has none, and these places can't take one. */
export function mainMedia(ctx: PublishContext): MediaContext {
  if (!ctx.media) throw new PublisherError("MEDIA_REJECTED", "No photo or video", "Instagram, YouTube and TikTok need a photo or a video.", false);
  return ctx.media;
}

/** A post we may have made but can't prove: the creator looks before sending it again. Never a resend. */
export const notConfirmed = (name: string, where = "profile"): Extract<RemoteState, { state: "failed" }> => ({
  state: "failed",
  code: "UNKNOWN",
  message: `${name} didn't confirm the post. Check your ${where} before you send it again.`,
});

/** R1425: a text post's upload ref. Nothing goes up before the post itself, so it is made here, without a call. */
export const textRef = (prefix: string, text: string) => `${prefix}${createHash("sha1").update(text).digest("hex").slice(0, 16)}`;

/** R1425: how far back a text lookup reaches: from just before the first publish request, never earlier posts. */
export const textSince = (ctx: Pick<PublishContext, "publishRequestedAt">, now = Date.now()) => new Date((ctx.publishRequestedAt?.getTime() ?? now) - 120_000);

/**
 * R1425: the same words, as a platform hands them back. X wraps every link in t.co and escapes &, < and >, so links
 * compare as one token and spacing is ignored.
 */
export function sameText(sent: string, found: string | null | undefined) {
  const norm = (s: string) => s.normalize("NFC").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/https?:\/\/\S+/g, "<link>").replace(/\s+/g, " ").trim();
  return !!found && norm(sent) === norm(found);
}

/** fetch() itself failing (DNS, reset, timeout) means we don't know what the platform did. */
export function asPublisherError(e: unknown): PublisherError {
  if (e instanceof PublisherError) return e;
  if (e instanceof Error && (e.name === "TypeError" || e.name === "AbortError" || /fetch failed|ECONN|ETIMEDOUT|socket/i.test(e.message)))
    return new PublisherError("NETWORK", "Connection problem", e.message);
  return new PublisherError("UNKNOWN", "Unexpected", e instanceof Error ? (e.stack ?? e.message) : String(e), false);
}

/** R1619: ms until the next midnight in Los Angeles, when Google resets API quotas (up to an hour out on the two clock-change days). */
export function untilPacificMidnight(now: number) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(now));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0) % 24;
  const passed = (n("hour") * 3600 + Number(parts.find((p) => p.type === "minute")?.value ?? 0) * 60 + Number(parts.find((p) => p.type === "second")?.value ?? 0)) * 1000;
  return Math.max(60_000, 86_400_000 - passed);
}

/** Map an HTTP failure to a human-safe code while keeping the raw detail for the disclosure panel. */
export async function httpFailure(res: Response, what: string): Promise<PublisherError> {
  const body = await res.text().catch(() => "");
  const technical = `${what}: HTTP ${res.status} ${res.statusText}\n${body.slice(0, 2000)}`;
  if (res.status === 403 && /duplicate/i.test(body)) return new PublisherError("DUPLICATE", "Already posted", technical, false);
  const meta = /fbtrace_id|"type"\s*:\s*"(OAuthException|GraphMethodException)"/.test(body); // X reuses small codes (32 = bad auth)
  // R1425: Graph API code 506 "Duplicate Post": the Page's last post has the same words (it answers HTTP 400).
  if (meta && /"code"\s*:\s*506\b/.test(body)) return new PublisherError("DUPLICATE", "Already posted", technical, false);
  // R1425: LinkedIn answers a repeat with 422 "Content is a duplicate of {share or UGC URN}".
  if (res.status === 422 && /content is a duplicate of/i.test(body)) return new PublisherError("DUPLICATE", "Already posted", technical, false);
  // Meta throttles with HTTP 400 (or 403) and an error code, not 429: 4 app, 17 user, 32 page, 613 call-rate,
  // 80001-80014 business use case. Without this they fell through to "Media rejected" and failed for good,
  // and (body type "OAuthException") a 403 one even flagged the account for reconnection. So: before the 401/403 rules.
  if ((res.status === 400 || res.status === 403) && meta && /"code"\s*:\s*(4|17|32|613|8000[1-9]|8001[0-4])\b/.test(body))
    return withWait(new PublisherError("RATE_LIMITED", "Rate limited", technical), res);
  // Meta marks a temporary fault on its side with is_transient (often code 1 or 2 on a 400/500).
  if (meta && /"is_transient"\s*:\s*true/.test(body)) return withWait(new PublisherError("PLATFORM_DOWN", "Platform unavailable", technical), res);
  if (res.status === 401) return new PublisherError("AUTH_EXPIRED", "Authorization expired", technical, false);
  // R1407: 402 Payment Required. X is pay-per-use: with no credit left it refuses every billed call
  // ("credits-depleted"). Not the creator's doing and not a blip, so no automatic retry; they can send it again later.
  if (res.status === 402) return new PublisherError("OUT_OF_CREDITS", "API credits ran out", technical, false);
  // R1619: Google answers a spent quota or a throttle with 403 and a reason, which read as "Not permitted" and failed the
  // post for good. A throttle is retried like a 429; a spent daily quota waits until it resets (midnight Pacific), which is
  // longer than any retry, so the post fails saying when to try again instead of retrying into the same wall.
  if (res.status === 403 && /"reason"\s*:\s*"(rateLimitExceeded|userRateLimitExceeded)"/.test(body)) return withWait(new PublisherError("RATE_LIMITED", "Rate limited", technical), res);
  if (res.status === 403 && /"reason"\s*:\s*"(quotaExceeded|dailyLimitExceeded)"/.test(body)) {
    const e = new PublisherError("RATE_LIMITED", "Daily limit reached", technical);
    e.retryAfterMs = untilPacificMidnight(Date.now());
    return e;
  }
  if (res.status === 403) {
    // 403 is usually a permission/tier problem, not an expired token. Only treat OAuth-ish bodies as reconnect.
    if (/token|oauth|expired|revoked|unauthori[sz]ed/i.test(body)) return new PublisherError("AUTH_EXPIRED", "Authorization expired", technical, false);
    return new PublisherError("FORBIDDEN", "Not permitted", technical, false);
  }
  // Meta's Graph API answers 400 for token and permission problems too; its error code says which.
  if (res.status === 400 && /"code"\s*:\s*(190|102)\b/.test(body)) return new PublisherError("AUTH_EXPIRED", "Authorization expired", technical, false);
  if (res.status === 400 && /"code"\s*:\s*(10|200|294)\b/.test(body)) return new PublisherError("FORBIDDEN", "Not permitted", technical, false);
  if (res.status === 429) return withWait(new PublisherError("RATE_LIMITED", "Rate limited", technical), res);
  if (res.status >= 500) return withWait(new PublisherError("PLATFORM_DOWN", "Platform unavailable", technical), res);
  if (res.status === 400 || res.status === 413 || res.status === 422)
    return new PublisherError("MEDIA_REJECTED", "Media rejected", technical, false);
  return new PublisherError("UNKNOWN", "Unexpected response", technical, false);
}

export function commonMediaChecks(
  m: Pick<MediaContext, "mimeType" | "size" | "duration" | "width" | "height">,
  rules: { maxDuration: number; maxBytes: number; preferVertical?: boolean; name: string },
): MediaIssue[] {
  const out: MediaIssue[] = [];
  if (!["video/mp4", "video/quicktime"].includes(m.mimeType)) out.push({ level: "error", message: `${rules.name} needs an MP4 or MOV.` });
  if (m.size > rules.maxBytes) out.push({ level: "error", message: `${rules.name} caps files at ${Math.round(rules.maxBytes / 1e6)} MB.` });
  if (m.duration && m.duration > rules.maxDuration)
    out.push({ level: "error", message: `${rules.name} allows up to ${Math.round(rules.maxDuration)}s here. Yours is ${Math.round(m.duration)}s.` });
  if (rules.preferVertical && m.width && m.height && m.width >= m.height)
    out.push({ level: "warning", message: `${rules.name} looks best vertical (9:16). This one will get letterboxed.` });
  return out;
}
