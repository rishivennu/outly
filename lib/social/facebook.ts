import { commonMediaChecks, httpFailure, mainMedia, notConfirmed, PublisherError, sameText, textRef, textSince, type AccountContext, type CommentTarget, type ConnectOptions, type PlatformComment, type SocialPublisher, type PublishContext, type RemoteState } from "./types";
import { formPost, newState } from "./oauth";
import { creds, dmsOn, fbCommentsOn, fbInsightsOn } from "./keys";
import { collectPages, COMMENT_PAGES, type PageCaps } from "./paging";

// Facebook Page Reels: video_reels start -> rupload with a hosted file_url -> video_reels finish (PUBLISHED) -> poll status.
// We connect the creator's first Page; its token is derived from a long-lived user token, so it doesn't expire.
const V = "v21.0";
const GRAPH = `https://graph.facebook.com/${V}`;
/** R1481: publish_video is gone (Meta: Page Reels need only these three) and read_insights is asked separately, below. */
const FB_BASE_SCOPES = "pages_show_list,pages_read_engagement,pages_manage_posts";
/** pages_messaging + pages_manage_metadata (1031): read and answer the Page's Messenger conversations, and subscribe the Page to our webhook. */
export const FB_DM_SCOPES = "pages_messaging,pages_manage_metadata";

/**
 * R1462: read the comments people leave on the Page's posts (pages_read_user_content) and answer, hide or delete them
 * (pages_manage_engagement). Asked for only while the admin switch is on, or for a super admin (see fbCommentsOn).
 */
export const FB_COMMENT_SCOPES = "pages_read_user_content,pages_manage_engagement";

/**
 * R1481: Page insights (reach, impressions, Reel plays). Meta turned read_insights down on 12-13, so it is asked only
 * while the admin switch is on (fbInsightsOn), or for a super admin, whose login the review recording needs.
 */
export const FB_INSIGHTS_SCOPE = "read_insights";

export const FACEBOOK_SCOPES = `${FB_BASE_SCOPES},${FB_DM_SCOPES}`;
/** Left without the messaging pair when the admin switches DMs off (1031f); the comment pair (R1462) and insights (R1481) only when asked. */
export const facebookScopes = (dms: boolean, comments = false, insights = false) =>
  [FB_BASE_SCOPES, ...(dms ? [FB_DM_SCOPES] : []), ...(comments ? [FB_COMMENT_SCOPES] : []), ...(insights ? [FB_INSIGHTS_SCOPE] : [])].join(",");

/** R1462: one Page comment as Graph returns it (comments edge, with its own replies one level down). */
export type FbComment = { id: string; message?: string; from?: { id?: string; name?: string }; created_time?: string; like_count?: number; is_hidden?: boolean; comments?: { data?: FbComment[] } };
export const FB_COMMENT_FIELDS = "id,message,from{id,name},created_time,like_count,is_hidden,comments.limit(25){id,message,from{id,name},created_time,like_count,is_hidden}";
export const fbComment = (c: FbComment, parentId: string | null = null): PlatformComment => ({
  id: c.id,
  text: c.message ?? "",
  // Without pages_read_user_content Graph leaves `from` out for people; never invent a name.
  authorName: c.from?.name?.trim() || "Someone on Facebook",
  ...(c.from?.id ? { authorId: c.from.id } : {}),
  createdAt: c.created_time ?? new Date().toISOString(),
  likeCount: c.like_count,
  parentId,
  ...(c.is_hidden ? { hidden: true } : {}),
});

/** R1462: the top-level comment a reply sits under (the comment itself when it is top-level, or when Graph won't say). */
export async function facebookTopComment(commentId: string, token: string): Promise<string> {
  try {
    const r = await fetch(`${GRAPH}/${encodeURIComponent(commentId)}?fields=parent{id}&access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(8_000), cache: "no-store" });
    if (!r.ok) return commentId;
    return ((await r.json()) as { parent?: { id?: string } }).parent?.id || commentId;
  } catch {
    return commentId;
  }
}

/** R1462: every top-level comment on one Page post (newest first), each with its replies. Follows Graph's cursor. */
export async function facebookComments(postId: string, token: string, caps: PageCaps = COMMENT_PAGES.facebook): Promise<PlatformComment[]> {
  const q = new URLSearchParams({ fields: FB_COMMENT_FIELDS, filter: "toplevel", order: "reverse_chronological", limit: "50", access_token: token });
  const base = `${GRAPH}/${encodeURIComponent(postId)}/comments?${q}`;
  const { items } = await collectPages<FbComment>(async (after) => {
    const r = await fetch(after ? `${base}&after=${encodeURIComponent(after)}` : base, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!r.ok) throw await httpFailure(r, "facebook comments");
    const j = (await r.json()) as { data?: FbComment[]; paging?: { next?: string; cursors?: { after?: string } } };
    return { items: j.data ?? [], next: (j.paging?.next && j.paging.cursors?.after) || null };
  }, caps);
  return items.map((c) => ({ ...fbComment(c), replies: (c.comments?.data ?? []).map((x) => fbComment(x, c.id)) }));
}

type FbPage = { id: string; name: string; access_token: string; picture?: { data?: { url?: string } } };

// R1408: photo posts and multi-photo posts. Each photo goes up unpublished (POST /{page}/photos published=false),
// then one POST /{page}/feed with attached_media makes the post. Upload ref "fbphotos:<id>,<id>".
const PHOTOS = "fbphotos:";
/** Checkpoint while the photos are going up, so a crash resumes at the next one instead of uploading them again. */
const PHOTOS_SESSION = "session:fbphotos:";
// R1425: a text post is one POST /{page}/feed with the message alone. Nothing goes up first, so its ref is made here.
const TEXT = "fbtext:";
const permalink = (u?: string) => (u ? (u.startsWith("http") ? u : `https://www.facebook.com${u}`) : undefined);
const messageOf = (ctx: PublishContext) => [ctx.content.caption || ctx.content.description, ctx.content.hashtags].filter(Boolean).join("\n\n");

/**
 * R1201: the Pages this login granted, read from the token's granular scopes (debug_token with the app token).
 * Pages the person can post to come first; each Page is then read directly, which also returns its own token.
 */
export async function grantedPages(userToken: string, clientId: string, clientSecret: string): Promise<FbPage[]> {
  type Debug = { data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] } };
  const app = encodeURIComponent(`${clientId}|${clientSecret}`);
  const d: Debug = await fetch(`${GRAPH}/debug_token?input_token=${encodeURIComponent(userToken)}&access_token=${app}`)
    .then((r) => (r.ok ? (r.json() as Promise<Debug>) : {}))
    .catch(() => ({}));
  const scopes = d.data?.granular_scopes ?? [];
  const idsFor = (name: string) => scopes.filter((g) => g.scope === name).flatMap((g) => g.target_ids ?? []);
  const ids = [...new Set([...idsFor("pages_manage_posts"), ...idsFor("pages_show_list")])].slice(0, 25);
  const pages = await Promise.all(
    ids.map((id) =>
      fetch(`${GRAPH}/${id}?fields=id,name,access_token,picture{url}&access_token=${userToken}`)
        .then((r) => (r.ok ? (r.json() as Promise<Partial<FbPage>>) : null))
        .catch(() => null),
    ),
  );
  return pages.filter((pg): pg is FbPage => !!pg?.id && !!pg.name && !!pg.access_token);
}

export class FacebookPublisher implements SocialPublisher {
  readonly platform = "facebook" as const;

  async connect(redirectUri: string, opts: ConnectOptions = {}) {
    const state = newState();
    const u = new URL(`https://www.facebook.com/${V}/dialog/oauth`);
    // 1095: reauthenticate makes Facebook ask for the login again instead of continuing as whoever is signed in.
    u.search = new URLSearchParams({ client_id: creds("facebook").clientId, redirect_uri: redirectUri, state, response_type: "code", scope: facebookScopes(dmsOn("facebook"), fbCommentsOn() || !!opts.comments, fbInsightsOn() || !!opts.insights), ...(opts.fresh ? { auth_type: "reauthenticate" } : {}) }).toString();
    return { url: u.toString(), state };
  }

  async completeConnect(code: string, redirectUri: string) {
    const { clientId, clientSecret } = creds("facebook");
    const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
    const t = await fetch(`${GRAPH}/oauth/access_token?${q({ client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code })}`);
    if (!t.ok) throw await httpFailure(t, "facebook token exchange");
    const short = ((await t.json()) as { access_token: string }).access_token;
    const l = await fetch(`${GRAPH}/oauth/access_token?${q({ grant_type: "fb_exchange_token", client_id: clientId, client_secret: clientSecret, fb_exchange_token: short })}`);
    if (!l.ok) throw await httpFailure(l, "facebook long-lived exchange");
    const userToken = ((await l.json()) as { access_token: string }).access_token;
    const pages = await fetch(`${GRAPH}/me/accounts?fields=id,name,access_token,picture{url}&access_token=${userToken}`);
    if (!pages.ok) throw await httpFailure(pages, "facebook pages");
    let list = ((await pages.json()) as { data?: FbPage[] }).data ?? [];
    // R1201: a Page granted through Facebook Login for Business (business access) is left out of /me/accounts even
    // though the token holds every Page permission for it. The token's granular scopes still name it.
    if (!list.length) list = await grantedPages(userToken, clientId, clientSecret);
    const page = list[0];
    if (!page) throw Object.assign(new Error("This Facebook account doesn't manage a Page yet. Reels publish to a Page."), { code: "NO_PAGE" });
    // The person's app-scoped id: Meta's data deletion callback names the user, not the Page (1031).
    const me: { id?: string } = await fetch(`${GRAPH}/me?fields=id&access_token=${userToken}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ id?: string }>) : {}))
      .catch(() => ({}));
    const metadata = { pages: list.map((p) => ({ id: p.id, name: p.name })), ...(me.id ? { metaUserId: me.id } : {}) };
    const asProfile = (pg: (typeof list)[number]) => ({ platformUserId: pg.id, username: pg.name, displayName: pg.name, avatar: pg.picture?.data?.url, accessToken: pg.access_token, metadata });
    // 1095: the other Pages ride along (never stored), so "Connect a different account" can take a Page that isn't here yet.
    return { ...asProfile(page), ...(list.length > 1 ? { alternatives: list.slice(1).map(asProfile) } : {}) };
  }

  /** Page tokens from a long-lived user token don't expire; nothing to refresh. */
  async refreshToken(account: { accessToken: string }) {
    return { accessToken: account.accessToken };
  }

  /** R1573: the Page's current picture, read with the Page's own token. Its link is signed to expire after a few days. */
  async profile(account: AccountContext) {
    const r = await fetch(`${GRAPH}/${encodeURIComponent(account.platformUserId)}?fields=id,picture{url}&access_token=${encodeURIComponent(account.accessToken)}`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!r.ok) throw await httpFailure(r, "facebook page picture");
    const p = (await r.json()) as Partial<FbPage>;
    return { avatar: p.picture?.data?.url || null };
  }

  validateMedia(m: Parameters<SocialPublisher["validateMedia"]>[0]) {
    return commonMediaChecks(m, { name: "Facebook Reels", maxDuration: 90, maxBytes: 1e9, preferVertical: true });
  }

  async upload(ctx: PublishContext) {
    const format = ctx.format ?? "video";
    if (format === "text") return textRef(TEXT, messageOf(ctx));
    if (format === "photo" || format === "carousel") return this.photos(ctx);
    if (ctx.resumeRef && !ctx.resumeRef.startsWith("session:")) return ctx.resumeRef;
    const page = ctx.account.platformUserId;
    const tok = ctx.account.accessToken;
    const start = await fetch(`${GRAPH}/${page}/video_reels`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ upload_phase: "start", access_token: tok }) });
    if (!start.ok) throw await httpFailure(start, "facebook reels start");
    const { video_id } = (await start.json()) as { video_id: string };
    const up = await fetch(`https://rupload.facebook.com/video-upload/${V}/${video_id}`, { method: "POST", headers: { authorization: `OAuth ${tok}`, file_url: await mainMedia(ctx).publicUrl() } });
    if (!up.ok) throw await httpFailure(up, "facebook reels upload");
    await ctx.checkpoint?.(video_id);
    return video_id;
  }

  /** R1408: every photo up as an unpublished Page photo, in order. Alt text goes with it when the creator wrote one. */
  private async photos(ctx: PublishContext) {
    const items = ctx.format === "photo" ? [mainMedia(ctx)] : (ctx.items ?? [mainMedia(ctx)]);
    const done = ctx.resumeRef?.startsWith(PHOTOS_SESSION) ? ctx.resumeRef.slice(PHOTOS_SESSION.length).split(",").filter(Boolean) : [];
    for (let i = done.length; i < items.length; i++) {
      const s = items[i];
      const base = { url: await s.publicUrl(), published: false, access_token: ctx.account.accessToken };
      const alt = s.altText?.trim();
      const send = (body: Record<string, unknown>) => fetch(`${GRAPH}/${ctx.account.platformUserId}/photos`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      let r = await send(alt ? { ...base, alt_text_custom: alt.slice(0, 1000) } : base);
      // The photo matters more than its description: if Facebook refuses it with alt text, try once without.
      if (!r.ok && alt) r = await send(base);
      if (!r.ok) throw await httpFailure(r, `facebook upload photo ${i + 1}`);
      done.push(((await r.json()) as { id: string }).id);
      await ctx.checkpoint?.(`${PHOTOS_SESSION}${done.join(",")}`);
    }
    return `${PHOTOS}${done.join(",")}`;
  }

  /** R1408: one Page post with every uploaded photo attached. */
  private async photoPost(ctx: PublishContext, ref: string): Promise<RemoteState> {
    const ids = ref.slice(PHOTOS.length).split(",").filter(Boolean);
    const message = messageOf(ctx);
    const r = await fetch(`${GRAPH}/${ctx.account.platformUserId}/feed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(message ? { message } : {}), attached_media: ids.map((media_fbid) => ({ media_fbid })), published: true, access_token: ctx.account.accessToken }),
    });
    if (!r.ok) throw await httpFailure(r, "facebook create photo post");
    const id = ((await r.json()) as { id: string }).id;
    const link: { permalink_url?: string } = await fetch(`${GRAPH}/${id}?fields=permalink_url&access_token=${ctx.account.accessToken}`)
      .then((x) => (x.ok ? (x.json() as Promise<{ permalink_url?: string }>) : {}))
      .catch(() => ({}));
    return { state: "published", platformPostId: id, url: permalink(link.permalink_url) ?? `https://www.facebook.com/${id}` };
  }

  /** R1425: the Page post with the words alone. */
  private async textPost(ctx: PublishContext): Promise<RemoteState> {
    const r = await fetch(`${GRAPH}/${ctx.account.platformUserId}/feed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: messageOf(ctx), access_token: ctx.account.accessToken }),
    });
    if (!r.ok) {
      const e = await httpFailure(r, "facebook create text post");
      // R1425: code 506, Graph API error table: "Duplicate posts cannot be published consecutively". The worker looks
      // for the post first; these words are for when it finds none of this post's own.
      if (e.code === "DUPLICATE") throw new PublisherError("DUPLICATE", e.message, `Facebook turned this down because the Page's last post has the same words, and it won't take the same words twice in a row. Change the text, then send it again.\n\n${e.technical ?? ""}`, false);
      throw e;
    }
    const id = ((await r.json()) as { id: string }).id;
    const link: { permalink_url?: string } = await fetch(`${GRAPH}/${id}?fields=permalink_url&access_token=${ctx.account.accessToken}`)
      .then((x) => (x.ok ? (x.json() as Promise<{ permalink_url?: string }>) : {}))
      .catch(() => ({}));
    return { state: "published", platformPostId: id, url: permalink(link.permalink_url) ?? `https://www.facebook.com/${id}` };
  }

  /** R1425: a Page post with these words made since `since` (published_posts, pages_read_engagement). */
  private async findText(ctx: PublishContext, since: Date) {
    const q = new URLSearchParams({ fields: "id,permalink_url,message,created_time", since: String(Math.floor(since.getTime() / 1000)), limit: "25", access_token: ctx.account.accessToken });
    const r = await fetch(`${GRAPH}/${ctx.account.platformUserId}/published_posts?${q}`);
    if (!r.ok) {
      const e = await httpFailure(r, "facebook posts lookup");
      // A Page connected without pages_read_engagement (code 283, or 200 for a missing permission) can't be read:
      // that says nothing about the post, so the creator is told to check the Page, not to reconnect.
      if ((r.status === 400 || r.status === 403) && /"code"\s*:\s*(283|200)\b/.test(e.technical ?? "")) return null;
      throw e;
    }
    const j = (await r.json()) as { data?: { id: string; permalink_url?: string; message?: string; created_time?: string }[] };
    const hit = (j.data ?? []).find((p) => sameText(messageOf(ctx), p.message) && !!p.created_time && Date.parse(p.created_time) >= since.getTime());
    return hit ? { platformPostId: hit.id, url: permalink(hit.permalink_url) } : null;
  }

  /**
   * R1408: a photo post made from these photos since we asked, the proof a lost answer went out. Video posts have no
   * lookup (null), as before.
   */
  async findExisting(ctx: PublishContext, hint: { since: Date; uploadRef?: string | null }) {
    if (hint.uploadRef?.startsWith(TEXT)) return this.findText(ctx, hint.since);
    if (!hint.uploadRef?.startsWith(PHOTOS)) return null;
    const ids = new Set(hint.uploadRef.slice(PHOTOS.length).split(",").filter(Boolean));
    type Att = { target?: { id?: string }; subattachments?: { data?: { target?: { id?: string } }[] } };
    const since = Math.floor(hint.since.getTime() / 1000);
    const r = await fetch(`${GRAPH}/${ctx.account.platformUserId}/published_posts?fields=id,permalink_url,attachments{target,subattachments}&since=${since}&limit=25&access_token=${ctx.account.accessToken}`);
    if (!r.ok) throw await httpFailure(r, "facebook posts lookup");
    const j = (await r.json()) as { data?: { id: string; permalink_url?: string; attachments?: { data?: Att[] } }[] };
    const hit = (j.data ?? []).find((p) => (p.attachments?.data ?? []).some((a) => ids.has(a.target?.id ?? "") || (a.subattachments?.data ?? []).some((x) => ids.has(x.target?.id ?? ""))));
    return hit ? { platformPostId: hit.id, url: permalink(hit.permalink_url) } : null;
  }

  async publish(ctx: PublishContext, videoId: string): Promise<RemoteState> {
    // R1425: after a lost answer the worker's lookup is the last word. Facebook refuses the same words only twice in a
    // row (code 506), not a repeat of an older post, so sending again could post twice.
    if (videoId.startsWith(TEXT)) return ctx.publishUnconfirmed ? notConfirmed("Facebook", "Page") : this.textPost(ctx);
    if (videoId.startsWith(PHOTOS)) return this.photoPost(ctx, videoId);
    const description = messageOf(ctx);
    const r = await fetch(`${GRAPH}/${ctx.account.platformUserId}/video_reels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ upload_phase: "finish", video_id: videoId, video_state: "PUBLISHED", description, title: ctx.content.title ?? undefined, access_token: ctx.account.accessToken }),
    });
    if (!r.ok) throw await httpFailure(r, "facebook reels finish");
    return this.getStatus(ctx, videoId);
  }

  async getStatus(ctx: PublishContext, videoId: string): Promise<RemoteState> {
    if (videoId.startsWith(PHOTOS)) {
      // Only reached when a publish lost its answer: look for the post, and never make it a second time from here.
      const hit = await this.findExisting(ctx, { since: new Date(Date.now() - 24 * 3600_000), uploadRef: videoId });
      return hit ? { state: "published", platformPostId: hit.platformPostId, url: hit.url } : notConfirmed("Facebook", "Page");
    }
    if (videoId.startsWith(TEXT)) {
      // R1425: the same for text, looking only from the first publish request on, so older posts with the same words never count.
      const hit = await this.findText(ctx, textSince(ctx));
      return hit ? { state: "published", platformPostId: hit.platformPostId, url: hit.url } : notConfirmed("Facebook", "Page");
    }
    const r = await fetch(`${GRAPH}/${videoId}?fields=status,permalink_url&access_token=${ctx.account.accessToken}`);
    if (!r.ok) throw await httpFailure(r, "facebook video status");
    const j = (await r.json()) as { status?: { video_status?: string; publishing_phase?: { status?: string }; processing_phase?: { status?: string; error?: { message?: string } } }; permalink_url?: string };
    if (j.status?.video_status === "error" || j.status?.processing_phase?.status === "error") return { state: "failed", code: "MEDIA_REJECTED", message: j.status?.processing_phase?.error?.message ?? "Facebook couldn't process the video" };
    if (j.status?.publishing_phase?.status === "complete" || j.status?.video_status === "published") {
      const url = j.permalink_url ? (j.permalink_url.startsWith("http") ? j.permalink_url : `https://www.facebook.com${j.permalink_url}`) : undefined;
      return { state: "published", platformPostId: videoId, url };
    }
    return { state: "processing", ref: videoId };
  }

  /** R1462: the comments on a Page post or Reel. The inbox only asks while fbCommentsUsable says so. */
  async listComments(target: CommentTarget, account: AccountContext): Promise<PlatformComment[]> {
    return facebookComments(target.platformPostId, account.accessToken);
  }

  /**
   * R1462: the Page answers a comment (POST /{comment}/comments, pages_manage_engagement). Page comments nest one
   * level only, so an answer to a reply is posted under that reply's top-level comment, as Facebook itself does.
   */
  async replyToComment(account: AccountContext, commentId: string, text: string): Promise<PlatformComment> {
    const top = await facebookTopComment(commentId, account.accessToken);
    const r = await formPost(`${GRAPH}/${encodeURIComponent(top)}/comments`, { message: text, access_token: account.accessToken });
    if (!r.ok) throw await httpFailure(r, "facebook comment reply");
    const { id } = (await r.json()) as { id: string };
    return { id, text, authorName: account.username, createdAt: new Date().toISOString(), parentId: top };
  }

  /** 1083: the creator's cover on a live Reel: POST /{video-id}/thumbnails with the image and is_preferred. */
  async setCover(account: AccountContext, videoId: string, jpeg: Buffer) {
    const form = new FormData();
    form.set("source", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "cover.jpg");
    form.set("is_preferred", "true");
    form.set("access_token", account.accessToken);
    const r = await fetch(`${GRAPH}/${videoId}/thumbnails`, { method: "POST", body: form });
    if (!r.ok) throw await httpFailure(r, "facebook video thumbnails");
  }

  async delete(account: { accessToken: string }, id: string) {
    const r = await fetch(`${GRAPH}/${id}?access_token=${account.accessToken}`, { method: "DELETE" });
    if (!r.ok) throw await httpFailure(r, "facebook delete");
    // Graph can answer 200 {"success":false}: a refusal, never record it as gone.
    if (((await r.json().catch(() => ({}))) as { success?: boolean }).success === false)
      throw new PublisherError("UNKNOWN", "Facebook didn't delete it", "facebook delete: 200 success=false", false);
  }
}

