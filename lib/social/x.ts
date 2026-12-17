import { collectPages, COMMENT_PAGES } from "./paging";
import { creds } from "./keys";
import { commonMediaChecks, httpFailure, mainMedia, notConfirmed, PublisherError, sameText, textRef, textSince, type AccountContext, type CommentTarget, type MediaContext, type PlatformComment, type SocialPublisher, type PublishContext, type RemoteState } from "./types";
import { formPost, newState, pkce } from "./oauth";
import { byteSource, sendDeadline } from "./media-io";
import { platformCut } from "../domain";

// X API v2: OAuth 2.0 PKCE, chunked media upload (initialize → append → finalize → status), then POST /2/tweets.
const API = "https://api.x.com/2";
const CHUNK = 4 * 1024 * 1024;
// R1408: a photo post or one with up to 4 photos: each image goes up the same chunked way (media_category
// tweet_image), with its alt text when the creator wrote one, then one POST /2/tweets carries them all.
const PHOTOS = "ximg:";
/** Checkpoint while the photos are going up, so a crash resumes at the next one. */
const PHOTOS_SESSION = "session:ximg:";
// R1425: a text post has nothing to upload; its ref is made without a call and the post is POST /2/tweets with text alone.
const TEXT = "xtext:";
/** The media ids behind an upload ref: "ximg:<id>,<id>" for photos, the bare id for a video. */
export const xMediaIds = (ref: string) => (ref.startsWith(PHOTOS) ? ref.slice(PHOTOS.length).split(",").filter(Boolean) : [ref]);

/** The text cut to X's 280 as X counts it. A text with words in it that cuts to nothing is never sent as an empty post. */
export function xText(text: string, what: string) {
  const cut = platformCut("x", text, 280);
  if (text.trim() && !cut.trim()) throw new PublisherError("TOO_LONG", "Too long for X", `${what}: no start of the text fits 280 as X counts it`, false);
  return cut;
}

function basic() {
  return "Basic " + Buffer.from(`${creds("x").clientId}:${creds("x").clientSecret}`).toString("base64");
}

export class XPublisher implements SocialPublisher {
  readonly platform = "x" as const;

  async connect(redirectUri: string) {
    const state = newState();
    const { verifier, challenge } = pkce();
    const u = new URL("https://x.com/i/oauth2/authorize");
    u.search = new URLSearchParams({
      response_type: "code",
      client_id: creds("x").clientId,
      redirect_uri: redirectUri,
      scope: "tweet.read tweet.write users.read media.write offline.access",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    return { url: u.toString(), state, codeVerifier: verifier };
  }

  async completeConnect(code: string, redirectUri: string, codeVerifier?: string) {
    const t = await formPost(
      `${API}/oauth2/token`,
      { code, grant_type: "authorization_code", redirect_uri: redirectUri, code_verifier: codeVerifier ?? "" },
      { authorization: basic() },
    );
    if (!t.ok) throw await httpFailure(t, "x token exchange");
    const tok = (await t.json()) as { access_token: string; refresh_token?: string; expires_in: number };
    const me = await fetch(`${API}/users/me?user.fields=profile_image_url`, { headers: { authorization: `Bearer ${tok.access_token}` } });
    if (!me.ok) throw await httpFailure(me, "x profile");
    const u = ((await me.json()) as { data: { id: string; username: string; name: string; profile_image_url?: string } }).data;
    return {
      platformUserId: u.id,
      username: `@${u.username}`,
      displayName: u.name,
      avatar: u.profile_image_url,
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token,
      expiresAt: new Date(Date.now() + tok.expires_in * 1000),
    };
  }

  async refreshToken(account: { refreshToken?: string | null }) {
    const r = await formPost(
      `${API}/oauth2/token`,
      { grant_type: "refresh_token", refresh_token: account.refreshToken ?? "" },
      { authorization: basic() },
    );
    if (!r.ok) throw await httpFailure(r, "x refresh");
    const j = (await r.json()) as { access_token: string; refresh_token?: string; expires_in: number };
    return { accessToken: j.access_token, refreshToken: j.refresh_token, expiresAt: new Date(Date.now() + j.expires_in * 1000) };
  }

  validateMedia(m: Parameters<SocialPublisher["validateMedia"]>[0]) {
    return commonMediaChecks(m, { name: "X", maxDuration: 140, maxBytes: 512e6 });
  }

  async upload(ctx: PublishContext) {
    // Checked before any media goes up, so a post that can only fail doesn't spend the upload.
    xText(ctx.content.caption ?? "", "x create post");
    const format = ctx.format ?? "video";
    if (format === "text") return textRef(TEXT, ctx.content.caption ?? "");
    if (format === "photo" || format === "carousel") return this.photos(ctx);
    return this.send(ctx, mainMedia(ctx), "tweet_video");
  }

  /** R1408: every photo up in order, alt text set on each (never fails the post), checkpointed as it goes. */
  private async photos(ctx: PublishContext) {
    const items = ctx.format === "photo" ? [mainMedia(ctx)] : (ctx.items ?? [mainMedia(ctx)]);
    const done = ctx.resumeRef?.startsWith(PHOTOS_SESSION) ? ctx.resumeRef.slice(PHOTOS_SESSION.length).split(",").filter(Boolean) : [];
    for (let i = done.length; i < items.length; i++) {
      const id = await this.send(ctx, items[i], "tweet_image");
      const alt = items[i].altText?.trim();
      if (alt)
        await fetch(`${API}/media/metadata`, {
          method: "POST",
          headers: { authorization: `Bearer ${ctx.account.accessToken}`, "content-type": "application/json" },
          body: JSON.stringify({ id, metadata: { alt_text: { text: alt.slice(0, 1000) } } }),
        }).catch(() => null);
      done.push(id);
      await ctx.checkpoint?.(`${PHOTOS_SESSION}${done.join(",")}`);
    }
    return `${PHOTOS}${done.join(",")}`;
  }

  private async send(ctx: PublishContext, media: MediaContext, category: "tweet_video" | "tweet_image") {
    const auth = { authorization: `Bearer ${ctx.account.accessToken}` };
    const init = await fetch(`${API}/media/upload/initialize`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ media_type: media.mimeType, total_bytes: media.size, media_category: category }),
    });
    if (!init.ok) throw await httpFailure(init, "x media initialize");
    const id = ((await init.json()) as { data: { id: string } }).data.id;
    // R1506: each segment read from storage as it goes, never the whole file in memory.
    const src = await byteSource(media);
    for (let i = 0, seg = 0; i < src.size; i += CHUNK, seg++) {
      const fd = new FormData();
      fd.append("segment_index", String(seg));
      const seg4 = await src.read(i, Math.min(i + CHUNK, src.size));
      fd.append("media", new Blob([seg4 as unknown as BlobPart]));
      const a = await fetch(`${API}/media/upload/${id}/append`, { method: "POST", headers: auth, body: fd, signal: sendDeadline(seg4.length) });
      if (!a.ok) throw await httpFailure(a, `x media append #${seg}`);
    }
    const fin = await fetch(`${API}/media/upload/${id}/finalize`, { method: "POST", headers: auth });
    if (!fin.ok) throw await httpFailure(fin, "x media finalize");
    return id;
  }

  async publish(ctx: PublishContext, mediaId: string): Promise<RemoteState> {
    if (mediaId.startsWith(TEXT)) return this.tweet(ctx, []);
    // Photos need no processing on X: they are ready once finalized, so they skip the status check.
    if (mediaId.startsWith(PHOTOS)) return this.tweet(ctx, xMediaIds(mediaId));
    const s = await this.mediaState(ctx, mediaId);
    if (s === "failed") return { state: "failed", code: "MEDIA_REJECTED", message: "X could not process the video" };
    if (s !== "succeeded") return { state: "processing", ref: mediaId };
    return this.tweet(ctx, [mediaId]);
  }

  async getStatus(ctx: PublishContext, ref: string): Promise<RemoteState> {
    // R1408: photos never wait on X, so a status check on them only follows a publish whose answer was lost.
    // Look for the post; never send it a second time from here.
    if (ref.startsWith(PHOTOS)) {
      const hit = await this.findExisting(ctx, { since: new Date(Date.now() - 24 * 3600_000), uploadRef: ref });
      return hit ? { state: "published", platformPostId: hit.platformPostId, url: hit.url } : notConfirmed("X");
    }
    // R1425: the same for text, looking only from the first publish request on, so older posts with the same words never count.
    if (ref.startsWith(TEXT)) {
      const hit = await this.findExisting(ctx, { since: textSince(ctx), uploadRef: ref });
      return hit ? { state: "published", platformPostId: hit.platformPostId, url: hit.url } : notConfirmed("X");
    }
    return this.publish(ctx, ref);
  }

  private async mediaState(ctx: PublishContext, id: string) {
    const r = await fetch(`${API}/media/upload?command=STATUS&media_id=${id}`, {
      headers: { authorization: `Bearer ${ctx.account.accessToken}` },
    });
    if (!r.ok) throw await httpFailure(r, "x media status");
    const j = (await r.json()) as { data?: { processing_info?: { state: string } } };
    return j.data?.processing_info?.state ?? "succeeded";
  }

  private async tweet(ctx: PublishContext, mediaIds: string[]): Promise<RemoteState> {
    const r = await fetch(`${API}/tweets`, {
      method: "POST",
      headers: { authorization: `Bearer ${ctx.account.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ text: xText(ctx.content.caption ?? "", "x create post"), ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}) }),
    });
    if (!r.ok) throw await httpFailure(r, "x create post");
    const id = ((await r.json()) as { data: { id: string } }).data.id;
    return { state: "published", platformPostId: id, url: `https://x.com/${ctx.account.username.replace("@", "")}/status/${id}` };
  }

  /** A post carrying our media id already exists on the timeline -> that's ours. Media keys look like "7_<media id>". */
  async findExisting(ctx: PublishContext, hint: { since: Date; uploadRef?: string | null }) {
    if (!hint.uploadRef || hint.uploadRef.startsWith("session:")) return null;
    if (hint.uploadRef.startsWith(TEXT)) return this.findText(ctx, hint.since);
    const ids = xMediaIds(hint.uploadRef);
    const q = new URLSearchParams({ max_results: "10", "tweet.fields": "attachments,created_at", expansions: "attachments.media_keys", start_time: hint.since.toISOString() });
    const r = await fetch(`${API}/users/${ctx.account.platformUserId}/tweets?${q}`, { headers: { authorization: `Bearer ${ctx.account.accessToken}` } });
    if (!r.ok) throw await httpFailure(r, "x timeline lookup");
    const j = (await r.json()) as { data?: { id: string; attachments?: { media_keys?: string[] } }[] };
    const hit = j.data?.find((t) => t.attachments?.media_keys?.some((k) => ids.some((id) => k.endsWith(`_${id}`))));
    return hit ? { platformPostId: hit.id, url: `https://x.com/${ctx.account.username.replace("@", "")}/status/${hit.id}` } : null;
  }

  /**
   * R1425: a post with these words made since `since` (GET /2/users/:id/tweets, tweet.read). Every read costs X API
   * credit, so it only runs after a lost answer. Out of credit (402) it can't tell either way: the error says to look.
   */
  private async findText(ctx: PublishContext, since: Date) {
    const q = new URLSearchParams({ max_results: "10", "tweet.fields": "created_at", start_time: since.toISOString() });
    const r = await fetch(`${API}/users/${ctx.account.platformUserId}/tweets?${q}`, { headers: { authorization: `Bearer ${ctx.account.accessToken}` } });
    if (!r.ok) {
      const e = await httpFailure(r, "x timeline lookup");
      if (e.code === "OUT_OF_CREDITS") throw new PublisherError("OUT_OF_CREDITS", e.message, `${notConfirmed("X").message}\n\n${e.technical ?? ""}`, false);
      throw e;
    }
    const j = (await r.json()) as { data?: { id: string; text?: string; created_at?: string }[] };
    // R1436: compared with what was sent (cut to 280 as X counts it, R1435), so a post that was cut is still found.
    const sent = platformCut("x", ctx.content.caption ?? "", 280);
    const hit = j.data?.find((t) => sameText(sent, t.text) && (!t.created_at || Date.parse(t.created_at) >= since.getTime()));
    return hit ? { platformPostId: hit.id, url: `https://x.com/${ctx.account.username.replace("@", "")}/status/${hit.id}` } : null;
  }

  /**
   * Replies are tweets sharing the original tweet's conversation_id. Recent search needs a paid
   * (Basic+) tier, so a 403 here means "your X plan doesn't include this", not "reconnect".
   */
  async listComments(target: CommentTarget, account: AccountContext): Promise<PlatformComment[]> {
    type Tweet = { id: string; text: string; created_at?: string; author_id?: string; public_metrics?: { like_count?: number } };
    const names = new Map<string, string>();
    // P2: 100 a page (X's max) and follow meta.next_token, capped low because paid tiers bill every tweet read.
    const { items } = await collectPages<Tweet>(async (nextToken) => {
      const q = new URLSearchParams({
        query: `conversation_id:${target.platformPostId}`,
        max_results: "100",
        "tweet.fields": "created_at,author_id,in_reply_to_user_id,conversation_id,public_metrics",
        expansions: "author_id",
        ...(nextToken ? { next_token: nextToken } : {}),
      });
      const r = await fetch(`${API}/tweets/search/recent?${q}`, { headers: { authorization: `Bearer ${account.accessToken}` }, signal: AbortSignal.timeout(12_000), cache: "no-store" });
      if (!r.ok) throw await httpFailure(r, "x conversation search");
      const j = (await r.json()) as { data?: Tweet[]; includes?: { users?: { id: string; username: string; name?: string }[] }; meta?: { next_token?: string } };
      for (const u of j.includes?.users ?? []) names.set(u.id, `@${u.username}`);
      return { items: j.data ?? [], next: j.meta?.next_token || null };
    }, COMMENT_PAGES.x);
    return items
      .filter((t) => t.id !== target.platformPostId)
      .map((t) => ({
        id: t.id,
        text: t.text,
        authorName: (t.author_id && names.get(t.author_id)) || "Someone on X",
        createdAt: t.created_at ?? new Date().toISOString(),
        likeCount: t.public_metrics?.like_count,
        parentId: target.platformPostId,
      }));
  }

  async replyToComment(account: AccountContext, commentId: string, text: string): Promise<PlatformComment> {
    // The inbox takes up to 1000 characters for every platform; X keeps the first 280 as it counts them (R1435), cut between whole emoji and never inside a link.
    const r = await fetch(`${API}/tweets`, {
      method: "POST",
      headers: { authorization: `Bearer ${account.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ text: xText(text, "x reply"), reply: { in_reply_to_tweet_id: commentId } }),
    });
    if (!r.ok) throw await httpFailure(r, "x reply");
    const id = ((await r.json()) as { data: { id: string } }).data.id;
    return { id, text, authorName: account.username, createdAt: new Date().toISOString(), parentId: commentId };
  }

  /** R1434: the creator's first reply on their own just-published post. Never cut: the editor and server hold it to 280 as X counts it. */
  async postComment(account: AccountContext, tweetId: string, text: string) {
    const r = await fetch(`${API}/tweets`, {
      method: "POST",
      headers: { authorization: `Bearer ${account.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ text, reply: { in_reply_to_tweet_id: tweetId } }),
    });
    if (!r.ok) throw await httpFailure(r, "x first reply");
    return { id: ((await r.json()) as { data: { id: string } }).data.id };
  }

  async delete(account: { accessToken: string }, id: string) {
    const r = await fetch(`${API}/tweets/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${account.accessToken}` } });
    if (!r.ok && r.status !== 404) throw await httpFailure(r, "x delete");
    // X can answer 200 {"data":{"deleted":false}}: that is a refusal, never record it as gone.
    if (r.ok && (((await r.json().catch(() => ({}))) as { data?: { deleted?: boolean } }).data?.deleted === false))
      throw new PublisherError("UNKNOWN", "X didn't delete it", "x delete: 200 deleted=false", false);
  }
}
