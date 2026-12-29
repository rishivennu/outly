import { collectPages, COMMENT_PAGES } from "./paging";
import { creds } from "./keys";
import { commonMediaChecks, httpFailure, mainMedia, PublisherError, type AccountContext, type CommentTarget, type PlatformComment, type SocialPublisher, type PublishContext, type RemoteState, type MediaContext } from "./types";
import { formPost, newState } from "./oauth";
import { readOptions, type YtVisibility } from "../target-options";
import { youtubeDescription, youtubeTitle } from "./youtube-text";
import { byteSource, PIECE } from "./media-io";

/** R1619: a piece that fails on the wire is sent again from the session's offset this many times in a row at most. */
export const PIECE_TRIES = 3;

export interface GoogleTokens { access_token: string; refresh_token?: string; expires_in: number; id_token?: string; scope?: string }

const YT_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  // force-ssl is what lets us read and post comments; upload/readonly alone cannot.
  "https://www.googleapis.com/auth/youtube.force-ssl",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
].join(" ");

/** Who signed in with Google. Only verified addresses are trusted to sign in to Outlly. */
export async function googleIdentity(accessToken: string) {
  const r = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${accessToken}` }, cache: "no-store" });
  if (!r.ok) throw await httpFailure(r, "google userinfo");
  return (await r.json()) as { sub: string; email?: string; email_verified?: boolean; name?: string; picture?: string };
}

/** R1401: Google lists every granted scope in the token answer; an answer without the list is not judged. */
export const uploadGranted = (scope: string | undefined) => scope === undefined || scope.split(/\s+/).includes("https://www.googleapis.com/auth/youtube.upload");

// YouTube Data API v3. A Short is a vertical video ≤ 3 min; "#Shorts" in title/description helps classification.
export class YouTubePublisher implements SocialPublisher {
  readonly platform = "youtube" as const;

  /** `identity` adds openid/email so the same consent can also sign the creator in to Outlly. */
  async connect(redirectUri: string, opts: { identity?: boolean; fresh?: boolean } = {}) {
    const state = newState();
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search = new URLSearchParams({
      client_id: creds("youtube").clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: `${opts.identity ? "openid email profile " : ""}${YT_SCOPES}`,
      access_type: "offline",
      prompt: "select_account consent", // 1094/1095: Google's account picker every time, so a different channel is one click away
      include_granted_scopes: "true",
      state,
    }).toString();
    return { url: u.toString(), state };
  }

  async completeConnect(code: string, redirectUri: string) {
    const tok = await this.exchange(code, redirectUri);
    // R1401: Google shows the YouTube permissions as checkboxes. Without upload the channel would connect and every post fail.
    if (!uploadGranted(tok.scope)) throw Object.assign(new Error("The YouTube permissions were left unticked on Google's screen."), { code: "YT_SCOPES" });
    const prof = await this.channelProfile(tok);
    if (!prof) throw Object.assign(new Error("This Google account has no YouTube channel yet."), { code: "NO_CHANNEL" });
    return prof;
  }

  /** Swap the one-time code for tokens. Split out so Google sign-in can read identity first. */
  async exchange(code: string, redirectUri: string): Promise<GoogleTokens> {
    const t = await formPost("https://oauth2.googleapis.com/token", {
      code,
      client_id: creds("youtube").clientId,
      client_secret: creds("youtube").clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    });
    if (!t.ok) throw await httpFailure(t, "google token exchange");
    return (await t.json()) as GoogleTokens;
  }

  /** The channel behind these tokens, or null when the Google account has never made one. */
  async channelProfile(tok: GoogleTokens) {
    const ch = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      headers: { authorization: `Bearer ${tok.access_token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000), // R1619: every YouTube call has a deadline now
    });
    if (!ch.ok) throw await httpFailure(ch, "youtube channel");
    const c = ((await ch.json()) as { items?: { id: string; snippet: { title: string; customUrl?: string; thumbnails?: { default?: { url: string } } } }[] }).items?.[0];
    if (!c) return null;
    return {
      platformUserId: c.id,
      username: c.snippet.customUrl ?? c.snippet.title,
      displayName: c.snippet.title,
      avatar: c.snippet.thumbnails?.default?.url,
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token,
      expiresAt: new Date(Date.now() + tok.expires_in * 1000),
    };
  }

  async refreshToken(account: { refreshToken?: string | null }) {
    const r = await formPost("https://oauth2.googleapis.com/token", {
      client_id: creds("youtube").clientId,
      client_secret: creds("youtube").clientSecret,
      refresh_token: account.refreshToken ?? "",
      grant_type: "refresh_token",
    });
    if (!r.ok) throw await httpFailure(r, "google refresh");
    const j = (await r.json()) as { access_token: string; expires_in: number };
    return { accessToken: j.access_token, refreshToken: account.refreshToken ?? undefined, expiresAt: new Date(Date.now() + j.expires_in * 1000) };
  }

  validateMedia(m: Parameters<SocialPublisher["validateMedia"]>[0]) {
    return commonMediaChecks(m, { name: "YouTube Shorts", maxDuration: 180, maxBytes: 2e9, preferVertical: true });
  }

  async upload(ctx: PublishContext) {
    // Resume a session saved by a previous attempt instead of creating a second video.
    if (ctx.resumeRef?.startsWith("session:")) {
      const done = await this.resume(ctx, ctx.resumeRef.slice(8));
      if (done) return done;
    }
    const media = mainMedia(ctx);
    // R1496: YouTube refuses "<" and ">" (a pasted "> quote" failed a real Short), so they go as ‹ ›.
    const title = youtubeTitle(ctx.content.title);
    const description = youtubeDescription(ctx.content.description, ctx.content.hashtags);
    // R1438: the creator's choices for this destination. With none stored the request is the one it always was.
    const o = readOptions("youtube", ctx.options);
    const init = await fetch(`https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status${o.notifySubscribers ? "" : "&notifySubscribers=false"}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.account.accessToken}`,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": media.mimeType,
        "x-upload-content-length": String(media.size),
      },
      body: JSON.stringify({
        snippet: { title, description, categoryId: "22" },
        status: { privacyStatus: o.visibility, selfDeclaredMadeForKids: o.madeForKids },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!init.ok) throw await httpFailure(init, "youtube resumable init");
    const location = init.headers.get("location");
    if (!location) throw await httpFailure(init, "youtube missing upload location");
    await ctx.checkpoint?.(`session:${location}`);
    return this.sendFrom(location, media, 0, "youtube upload bytes");
  }

  /** Ask the resumable session how far it got; finish it if needed. null = session gone, start again. */
  private async resume(ctx: PublishContext, location: string): Promise<string | null> {
    const media = mainMedia(ctx);
    const at = await this.where(location, media.size);
    if (at === "gone") return null;
    if (typeof at === "string") return at;
    return this.sendFrom(location, media, at, "youtube resume upload");
  }

  /**
   * R1619: ask the session how much it holds. A number = keep sending from there; a video id = it already finished;
   * "gone" = the session expired or was refused (start a new one). A network error throws (retryable, session kept).
   * R1592's redirect "manual" applies here too: the 308 is the answer, not a redirect.
   */
  private async where(location: string, size: number): Promise<number | string> {
    const q = await fetch(location, { method: "PUT", headers: { "content-range": `bytes */${size}`, "content-length": "0" }, signal: AbortSignal.timeout(20_000), redirect: "manual" } as RequestInit);
    if (q.status === 200 || q.status === 201) {
      const id = ((await q.json().catch(() => null)) as { id?: string } | null)?.id;
      // Finished, but the answer could not be read: the video exists. Never "gone" (a new session would upload a second
      // video); the retry asks the session again.
      if (!id) throw new PublisherError("NETWORK", "Connection problem", "youtube session check: finished without a readable video id");
      return id;
    }
    await q.body?.cancel().catch(() => {});
    if (q.status === 308) return kept(q);
    // 5xx: YouTube's side, the session may still be fine; let the retry ask again rather than start a second video.
    if (q.status >= 500) throw new PublisherError("PLATFORM_DOWN", "Platform unavailable", `youtube session check: HTTP ${q.status}`);
    return "gone";
  }

  /**
   * R1506: the bytes from `from` on, PIECE at a time, each piece streamed from storage into its PUT. One PUT of the
   * whole file held it in memory several times over, and a 40 MB Short got the server killed (12-17). YouTube
   * answers 308 with how much it has kept (it can keep less than it was sent) and 200/201 with the video.
   */
  private async sendFrom(location: string, media: MediaContext, from: number, what: string): Promise<string> {
    const src = await byteSource(media);
    const size = src.size;
    let at = from;
    // R1619: a piece that fails on the wire (reset, timeout) is asked about and sent again from where the session stands,
    // up to PIECE_TRIES in a row, instead of throwing the whole upload into a retry that starts by asking anyway.
    let wire = 0;
    for (let stalls = 0; ; ) {
      const end = Math.min(at + PIECE, size);
      // Nothing left to send: an empty PUT asks the session to finish (or say what it is missing).
      let put: Response;
      try {
        put = await this.piece(location, src, at, end, size);
      } catch (e) {
        if (++wire >= PIECE_TRIES || e instanceof PublisherError) throw e;
        await new Promise((r) => setTimeout(r, 1500 * wire));
        const now = await this.where(location, size);
        if (now === "gone") throw new PublisherError("NETWORK", "Connection problem", `${what}: the upload session ended after a dropped piece`);
        if (typeof now === "string") return now;
        at = now;
        continue;
      }
      wire = 0;
      if (put.status === 200 || put.status === 201) return ((await put.json()) as { id: string }).id;
      if (put.status !== 308) throw await httpFailure(put, what);
      await put.body?.cancel().catch(() => {}); // a 308 has no body worth reading; free the connection for the next piece
      const next = kept(put);
      // No progress three times running: stop here; the retry asks the session where it stands.
      stalls = next > at ? 0 : stalls + 1;
      if (stalls >= 3 || next >= size) throw new PublisherError("NETWORK", "Connection problem", `${what}: YouTube kept ${next} of ${size} bytes and asked for more`);
      at = next;
    }
  }

  /** One PUT of bytes [at, end), or an empty one asking the session to finish when at === end. */
  private piece(location: string, src: Awaited<ReturnType<typeof byteSource>>, at: number, end: number, size: number): Promise<Response> {
    return (async () => {
      return fetch(location, {
        method: "PUT",
        headers: { "content-length": String(end - at), "content-range": end > at ? `bytes ${at}-${end - 1}/${size}` : `bytes */${size}` },
        ...(end > at ? await src.body(at, end) : { signal: AbortSignal.timeout(20_000) }),
        // R1592: YouTube answers every piece but the last with 308 "Resume Incomplete", and Node's fetch reads a 308 as
        // a redirect: with R1506's redirect "error" each piece after the first threw "fetch failed", so one 8 MiB piece
        // went up per attempt and a video over about 40 MB ran out of retries (12-26, 12-27). "manual" hands the 308
        // back as it is. Its copy of the body holds one piece at most (measured on Node 22: a 199 MB file at 79 MB RSS).
        redirect: "manual",
      } as RequestInit);
    })();
  }

  async publish(ctx: PublishContext, videoId: string) {
    return this.getStatus(ctx, videoId);
  }

  async getStatus(ctx: PublishContext, videoId: string): Promise<RemoteState> {
    if (videoId.startsWith("session:")) return { state: "processing", ref: videoId };
    const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=${videoId}`, {
      headers: { authorization: `Bearer ${ctx.account.accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw await httpFailure(r, "youtube status");
    const v = ((await r.json()) as { items: { status: { uploadStatus: string; rejectionReason?: string; privacyStatus?: string } }[] }).items[0];
    if (!v) return { state: "processing", ref: videoId };
    const s = v.status.uploadStatus;
    if (s === "processed") {
      // Unaudited Google API projects get every upload locked to Private. Say so instead of implying it's public.
      // R1438: unless Private is what the creator asked for; then it is simply done.
      if (v.status.privacyStatus === "private" && readOptions("youtube", ctx.options).visibility !== "private")
        return { state: "failed", code: "FORBIDDEN", message: `Uploaded as video ${videoId}, but YouTube locked it to Private. Unverified API projects can only post private videos until Google's API audit is approved.` };
      return { state: "published", platformPostId: videoId, url: `https://youtube.com/shorts/${videoId}` };
    }
    if (s === "rejected" || s === "failed" || s === "deleted")
      return { state: "failed", code: "MEDIA_REJECTED", message: v.status.rejectionReason ?? s };
    return { state: "processing", ref: videoId };
  }

  async listComments(target: CommentTarget, account: AccountContext): Promise<PlatformComment[]> {
    // P2: 100 is the most commentThreads gives per call; nextPageToken carries on (1 quota unit a page).
    const { items } = await collectPages<YtThread>(async (pageToken) => {
      const q = new URLSearchParams({ part: "snippet,replies", videoId: target.platformPostId, maxResults: "100", order: "time", ...(pageToken ? { pageToken } : {}) });
      const r = await fetch(`https://www.googleapis.com/youtube/v3/commentThreads?${q}`, {
        headers: { authorization: `Bearer ${account.accessToken}` },
        signal: AbortSignal.timeout(12_000),
        cache: "no-store",
      });
      if (!r.ok) throw await httpFailure(r, "youtube commentThreads");
      const j = (await r.json()) as { items?: YtThread[]; nextPageToken?: string };
      return { items: j.items ?? [], next: j.nextPageToken || null };
    }, COMMENT_PAGES.youtube);
    const held = target.held ? (await youtubeHeld<YtThread>(account.accessToken, account.platformUserId)).filter((t) => t.snippet.videoId === target.platformPostId) : [];
    const all = held.length ? foldHeld(items, held) : items;
    return all.map((t) => ({
      ...ytComment(t.snippet.topLevelComment),
      replies: (t.replies?.comments ?? []).map(ytComment),
    }));
  }

  async replyToComment(account: AccountContext, commentId: string, text: string): Promise<PlatformComment> {
    const r = await fetch("https://www.googleapis.com/youtube/v3/comments?part=snippet", {
      method: "POST",
      headers: { authorization: `Bearer ${account.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ snippet: { parentId: commentId, textOriginal: text } }),
    });
    if (!r.ok) throw await httpFailure(r, "youtube comments.insert");
    return ytComment((await r.json()) as YtComment);
  }

  async postComment(account: AccountContext, videoId: string, text: string) {
    const r = await fetch("https://www.googleapis.com/youtube/v3/commentThreads?part=snippet", {
      method: "POST",
      headers: { authorization: `Bearer ${account.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } } }),
    });
    if (!r.ok) throw await httpFailure(r, "youtube first comment");
    return { id: ((await r.json()) as { id: string }).id };
  }

  /** 1083: thumbnails.set (about 50 quota units). YouTube answers 403 until the channel is verified. */
  async setCover(account: AccountContext, videoId: string, jpeg: Buffer) {
    const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, {
      method: "POST",
      headers: { authorization: `Bearer ${account.accessToken}`, "content-type": "image/jpeg" },
      body: new Uint8Array(jpeg),
    });
    if (r.status === 403) throw new PublisherError("FORBIDDEN", "Custom thumbnails need a verified channel", `youtube thumbnails.set: HTTP 403\n${(await r.text().catch(() => "")).slice(0, 2000)}`, false);
    if (!r.ok) throw await httpFailure(r, "youtube thumbnails.set");
  }

  async delete(account: { accessToken: string }, id: string) {
    const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?id=${id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${account.accessToken}` },
    });
    if (!r.ok && r.status !== 404) throw await httpFailure(r, "youtube delete");
  }

  /**
   * Private = only the channel owner sees it; comments, views and the link survive, so it can come back.
   * `shown` is what it goes back to (R1438: an unlisted video comes back unlisted).
   * videos.update replaces the whole status part, so read it first and change only privacyStatus.
   */
  async setVisibility(account: { accessToken: string }, id: string, visible: boolean, shown: YtVisibility = "public") {
    const auth = { authorization: `Bearer ${account.accessToken}` };
    const g = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(id)}`, { headers: auth });
    if (!g.ok) throw await httpFailure(g, "youtube read status");
    const cur = ((await g.json()) as { items?: { status?: Record<string, unknown> }[] }).items?.[0]?.status;
    if (!cur) throw new PublisherError("UNKNOWN", "YouTube can't find this video any more. It may already be deleted.", `youtube video ${id} not found`, false);
    const { privacyStatus: _old, publishAt: _sched, uploadStatus: _u, failureReason: _f, rejectionReason: _r, madeForKids: _k, ...keep } = cur;
    const r = await fetch("https://www.googleapis.com/youtube/v3/videos?part=status", {
      method: "PUT",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ id, status: { ...keep, privacyStatus: visible ? shown : "private" } }),
    });
    if (!r.ok) throw await httpFailure(r, "youtube visibility");
  }
}

interface YtComment {
  id: string;
  snippet: { textDisplay?: string; textOriginal?: string; authorDisplayName?: string; authorChannelId?: { value?: string }; publishedAt?: string; likeCount?: number; parentId?: string; moderationStatus?: string };
}
interface YtThread {
  snippet: { videoId?: string; topLevelComment: YtComment };
  replies?: { comments?: YtComment[] };
}

function ytComment(c: YtComment): PlatformComment {
  return {
    id: c.id,
    text: c.snippet.textOriginal ?? c.snippet.textDisplay ?? "",
    authorName: c.snippet.authorDisplayName ?? "Someone on YouTube",
    ...(c.snippet.authorChannelId?.value ? { authorId: c.snippet.authorChannelId.value } : {}),
    createdAt: c.snippet.publishedAt ?? new Date().toISOString(),
    likeCount: c.snippet.likeCount,
    parentId: c.snippet.parentId ?? null,
    ...heldBack(c.snippet.moderationStatus),
  };
}

/** R1423: moderationStatus is only sent to the channel owner; anything but published is not public. */
export const heldBack = (status: string | undefined) => (status && status !== "published" ? { hidden: true as const } : {});

type ThreadIds = { snippet: { videoId?: string; topLevelComment: { id: string } }; replies?: { comments?: { id: string }[] } };

export const HELD_CACHE_MS = 5 * 60_000;
const gh = globalThis as unknown as { __ytHeld?: Map<string, { at: number; items: unknown[] }> };
const heldCache = (gh.__ytHeld ??= new Map());

/** After a hide or unhide on the channel, so the next read sees it. */
export const forgetHeld = (channelId: string) => void heldCache.delete(channelId);

/**
 * R1423: a comment hidden from Outlly is held for review, and commentThreads lists only published ones unless asked.
 * One page of held threads for the whole channel, read only once something on the account was hidden, and kept per
 * channel for a few minutes so every video and every inbox load share one call (1 quota unit). Best effort: a
 * refusal here never takes the published comments down with it.
 */
export async function youtubeHeld<T extends ThreadIds>(token: string, channelId: string, now = Date.now()): Promise<T[]> {
  const hit = heldCache.get(channelId);
  if (hit && now - hit.at < HELD_CACHE_MS) return hit.items as T[];
  const q = new URLSearchParams({ part: "snippet,replies", allThreadsRelatedToChannelId: channelId, moderationStatus: "heldForReview", maxResults: "100" });
  let items: T[] = [];
  try {
    const r = await fetch(`https://www.googleapis.com/youtube/v3/commentThreads?${q}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (r.ok) items = ((await r.json()) as { items?: T[] }).items ?? [];
    else console.warn("[youtube] held comments", r.status, (await r.text().catch(() => "")).slice(0, 300));
  } catch (e) {
    console.warn("[youtube] held comments", e);
  }
  // A refusal is kept too, so a channel that can't list held comments isn't asked again on every load.
  heldCache.set(channelId, { at: now, items });
  return items;
}

/** Held threads folded into the published ones: a published comment can carry a held reply, so nothing shows twice. */
export function foldHeld<T extends ThreadIds>(published: T[], held: T[]): T[] {
  const byId = new Map(published.map((t) => [t.snippet.topLevelComment.id, t]));
  const out = [...published];
  for (const h of held) {
    const cur = byId.get(h.snippet.topLevelComment.id);
    if (!cur) {
      byId.set(h.snippet.topLevelComment.id, h);
      out.push(h);
      continue;
    }
    const have = new Set((cur.replies?.comments ?? []).map((c) => c.id));
    const extra = (h.replies?.comments ?? []).filter((c) => !have.has(c.id));
    if (extra.length) cur.replies = { comments: [...(cur.replies?.comments ?? []), ...extra] };
  }
  return out;
}

/** How many bytes a resumable session holds, from its 308 answer's Range ("bytes=0-12345"); none sent, none kept. */
function kept(r: Response) {
  const n = Number(r.headers.get("range")?.split("-")[1]) + 1;
  return Number.isFinite(n) && n > 0 ? n : 0;
}
