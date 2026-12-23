import { commonMediaChecks, httpFailure, mainMedia, notConfirmed, PublisherError, sameText, textSince, type AccountContext, type CommentTarget, type PlatformComment, type SocialPublisher, type PublishContext, type RemoteState } from "./types";
import { collectPages, COMMENT_PAGES } from "./paging";
import { formPost, newState } from "./oauth";
import { creds } from "./keys";
import { platformCut } from "../domain";
import { readOptions } from "../target-options";

// Threads API: container (media_type=VIDEO, video_url) -> poll status -> threads_publish. Same shape as Instagram Reels.
// R1408: a photo is media_type=IMAGE; a carousel is a child container per slide (is_carousel_item), then one
// CAROUSEL container with children, polled and published like the rest.
const GRAPH = "https://graph.threads.net/v1.0";
/** Upload ref while carousel slides are still processing: "kids:<id>,<id>,...". The parent is made once all are FINISHED. */
const KIDS = "kids:";
/** Checkpoint while slide containers are being created, so a crash resumes instead of making them again. */
const KIDS_SESSION = "session:thkids:";
const isImage = (m: { mimeType: string }) => m.mimeType.startsWith("image/");
const textOf = (ctx: PublishContext) => platformCut("threads", [ctx.content.caption, ctx.content.hashtags].filter(Boolean).join("\n\n"), 500);
/**
 * R1438: the creator's topic goes on the post's own container (text, photo, video, carousel parent), never on a slide
 * or a reply; the link card only on a text post (Threads uses it nowhere else). Nothing set = nothing added.
 */
const postExtras = (ctx: PublishContext, text = false): Record<string, string> => {
  const o = readOptions("threads", ctx.options);
  return { ...(o.topicTag ? { topic_tag: o.topicTag } : {}), ...(text && o.linkAttachment ? { link_attachment: o.linkAttachment } : {}) };
};

export class ThreadsPublisher implements SocialPublisher {
  readonly platform = "threads" as const;

  async connect(redirectUri: string) {
    const state = newState();
    const u = new URL("https://threads.net/oauth/authorize");
    u.search = new URLSearchParams({ client_id: creds("threads").clientId, redirect_uri: redirectUri, scope: "threads_basic,threads_content_publish,threads_delete,threads_manage_insights,threads_read_replies,threads_manage_replies", response_type: "code", state }).toString();
    return { url: u.toString(), state };
  }

  async completeConnect(code: string, redirectUri: string) {
    const { clientId, clientSecret } = creds("threads");
    const short = await formPost("https://graph.threads.net/oauth/access_token", { client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code });
    if (!short.ok) throw await httpFailure(short, "threads token exchange");
    const s = (await short.json()) as { access_token: string; user_id: string | number };
    const long = await fetch(`https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(clientSecret)}&access_token=${s.access_token}`);
    if (!long.ok) throw await httpFailure(long, "threads long-lived exchange");
    const l = (await long.json()) as { access_token: string; expires_in: number };
    const me = await fetch(`${GRAPH}/me?fields=id,username,name,threads_profile_picture_url&access_token=${l.access_token}`);
    if (!me.ok) throw await httpFailure(me, "threads profile");
    const p = (await me.json()) as { id: string; username: string; name?: string; threads_profile_picture_url?: string };
    return { platformUserId: String(p.id ?? s.user_id), username: `@${p.username}`, displayName: p.name, avatar: p.threads_profile_picture_url, accessToken: l.access_token, expiresAt: new Date(Date.now() + l.expires_in * 1000) };
  }

  async refreshToken(account: { accessToken: string }) {
    const r = await fetch(`https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=${account.accessToken}`);
    if (!r.ok) throw await httpFailure(r, "threads refresh");
    const j = (await r.json()) as { access_token: string; expires_in: number };
    return { accessToken: j.access_token, expiresAt: new Date(Date.now() + j.expires_in * 1000) };
  }

  /** R1573: the account's current picture. Its link is signed to expire after a few days (lib/social/avatars.ts). */
  async profile(account: AccountContext) {
    const r = await fetch(`${GRAPH}/me?fields=id,threads_profile_picture_url&access_token=${encodeURIComponent(account.accessToken)}`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!r.ok) throw await httpFailure(r, "threads profile picture");
    const p = (await r.json()) as { threads_profile_picture_url?: string };
    return { avatar: p.threads_profile_picture_url || null };
  }

  validateMedia(m: Parameters<SocialPublisher["validateMedia"]>[0]) {
    return commonMediaChecks(m, { name: "Threads", maxDuration: 300, maxBytes: 1e9 });
  }

  async upload(ctx: PublishContext) {
    const format = ctx.format ?? "video";
    if (format === "carousel") return this.carouselKids(ctx);
    if (ctx.resumeRef && !ctx.resumeRef.startsWith("session:")) return ctx.resumeRef;
    // R1425: a text post is a TEXT container with the words alone, published like the rest.
    if (format === "text") {
      const id = await this.container(ctx, { media_type: "TEXT", text: textOf(ctx), ...postExtras(ctx, true) }, "threads create text container");
      await ctx.checkpoint?.(id);
      return id;
    }
    const media: Record<string, string> = format === "photo" ? { media_type: "IMAGE", image_url: await mainMedia(ctx).publicUrl() } : { media_type: "VIDEO", video_url: await mainMedia(ctx).publicUrl() };
    const id = await this.container(ctx, { ...media, text: textOf(ctx), ...postExtras(ctx) }, format === "photo" ? "threads create image container" : "threads create container");
    await ctx.checkpoint?.(id);
    return id;
  }

  private async container(ctx: PublishContext, f: Record<string, string>, what: string) {
    const r = await formPost(`${GRAPH}/${ctx.account.platformUserId}/threads`, { ...f, access_token: ctx.account.accessToken });
    if (!r.ok) {
      const e = await httpFailure(r, what);
      // R1438: Threads documents no error of its own for a refused topic, so the post is never resent without it;
      // the creator is told the topic is the likely cause, in words, ahead of what Threads said.
      if (f.topic_tag && e.code === "MEDIA_REJECTED") e.technical = `Threads didn't take this post with the topic "${f.topic_tag}". Try another topic, or none.\n\n${e.technical ?? ""}`;
      throw e;
    }
    return ((await r.json()) as { id: string }).id;
  }

  /** R1408: a child container for every slide, in order, each one checkpointed so a crash picks up at the next. */
  private async carouselKids(ctx: PublishContext) {
    const items = ctx.items ?? [mainMedia(ctx)];
    const done = ctx.resumeRef?.startsWith(KIDS_SESSION) ? ctx.resumeRef.slice(KIDS_SESSION.length).split(",").filter(Boolean) : [];
    for (let i = done.length; i < items.length; i++) {
      const s = items[i];
      const f: Record<string, string> = isImage(s) ? { media_type: "IMAGE", image_url: await s.publicUrl() } : { media_type: "VIDEO", video_url: await s.publicUrl() };
      done.push(await this.container(ctx, { ...f, is_carousel_item: "true" }, `threads create carousel slide ${i + 1}`));
      await ctx.checkpoint?.(`${KIDS_SESSION}${done.join(",")}`);
    }
    return `${KIDS}${done.join(",")}`;
  }

  /** R1408: wait for every slide (videos take a while), then make the CAROUSEL container; its id becomes the ref. */
  private async carouselStep(ctx: PublishContext, ref: string): Promise<RemoteState> {
    const kids = ref.slice(KIDS.length).split(",").filter(Boolean);
    for (const [i, id] of kids.entries()) {
      const s = await this.containerStatus(ctx, id);
      if (s.status === "ERROR" || s.status === "EXPIRED") return { state: "failed", code: "MEDIA_REJECTED", message: s.error_message ?? `Threads couldn't use slide ${i + 1} (${s.status}).` };
      if (s.status !== "FINISHED") return { state: "processing", ref };
    }
    const parent = await this.container(ctx, { media_type: "CAROUSEL", children: kids.join(","), text: textOf(ctx), ...postExtras(ctx) }, "threads create carousel container");
    return { state: "processing", ref: parent };
  }

  private async containerStatus(ctx: PublishContext, id: string) {
    const r = await fetch(`${GRAPH}/${id}?fields=status,error_message&access_token=${ctx.account.accessToken}`);
    if (!r.ok) throw await httpFailure(r, "threads container status");
    return (await r.json()) as { status: string; error_message?: string };
  }

  async publish(ctx: PublishContext, containerId: string) {
    return this.getStatus(ctx, containerId);
  }

  async getStatus(ctx: PublishContext, ref: string): Promise<RemoteState> {
    if (ref.startsWith(KIDS)) return this.carouselStep(ctx, ref);
    const j = await this.containerStatus(ctx, ref);
    if (j.status === "ERROR" || j.status === "EXPIRED") return { state: "failed", code: "MEDIA_REJECTED", message: j.error_message ?? `Container ${j.status}` };
    if (j.status === "PUBLISHED") {
      // R1425: a text post can be found by its words; the post is never published a second time from here.
      if (ctx.format === "text") {
        const hit = await this.findExisting(ctx, { since: textSince(ctx), uploadRef: ref });
        return hit ? { state: "published", platformPostId: hit.platformPostId, url: hit.url } : notConfirmed("Threads");
      }
      return { state: "failed", code: "UNKNOWN", message: "Threads says this container was already published. Check your profile before retrying." };
    }
    if (j.status !== "FINISHED") return { state: "processing", ref };
    const p = await formPost(`${GRAPH}/${ctx.account.platformUserId}/threads_publish`, { creation_id: ref, access_token: ctx.account.accessToken });
    if (!p.ok) throw await httpFailure(p, "threads publish");
    const id = ((await p.json()) as { id: string }).id;
    const link = await fetch(`${GRAPH}/${id}?fields=permalink&access_token=${ctx.account.accessToken}`)
      .then((x) => (x.ok ? x.json() : {}))
      .catch(() => ({})); // the post is out; a lost link read must not turn it into a failure (and a second post)
    return { state: "published", platformPostId: id, url: (link as { permalink?: string }).permalink };
  }

  /**
   * R1425: a text post with these words made since `since` (GET /{user-id}/threads, threads_basic), the proof a
   * lost answer went out. Other formats have no lookup (null), as before. `since` is sent a day early because the
   * API takes a date; the exact time is checked here.
   */
  async findExisting(ctx: PublishContext, hint: { since: Date; uploadRef?: string | null }) {
    if (ctx.format !== "text") return null;
    const day = new Date(hint.since.getTime() - 24 * 3600_000).toISOString().slice(0, 10);
    const q = new URLSearchParams({ fields: "id,text,permalink,timestamp", since: day, limit: "25", access_token: ctx.account.accessToken });
    const r = await fetch(`${GRAPH}/${ctx.account.platformUserId}/threads?${q}`);
    if (!r.ok) throw await httpFailure(r, "threads posts lookup");
    const j = (await r.json()) as { data?: { id: string; text?: string; permalink?: string; timestamp?: string }[] };
    const hit = (j.data ?? []).find((p) => sameText(textOf(ctx), p.text) && !!p.timestamp && Date.parse(p.timestamp) >= hint.since.getTime());
    return hit ? { platformPostId: hit.id, url: hit.permalink } : null;
  }

  /** 1252: every reply in the post's conversation (threads_read_replies), nested one level under the reply to the post itself. */
  async listComments(target: CommentTarget, account: AccountContext): Promise<PlatformComment[]> {
    return threadsConversation(target.platformPostId, account.accessToken);
  }

  /** 1252: a reply is a text post with reply_to_id, created then published like any other (threads_manage_replies). */
  async replyToComment(account: AccountContext, commentId: string, text: string): Promise<PlatformComment> {
    // The inbox takes up to 1000 characters for every platform; Threads keeps the first 500 as it counts them (emoji as bytes), cut between whole emoji.
    const id = await this.textReply(account, commentId, platformCut("threads", text, 500), "threads reply");
    return { id, text, authorName: account.username, createdAt: new Date().toISOString(), parentId: commentId };
  }

  /** R1434: the creator's first reply on their own just-published post. Never cut: the editor and server hold it to 500. */
  async postComment(account: AccountContext, postId: string, text: string) {
    return { id: await this.textReply(account, postId, text, "threads first reply") };
  }

  /** R1446: a thread part whose answer was lost may be up already: the creator's own reply with the same words under the part before it. */
  async findReply(account: AccountContext, replyToId: string, text: string) {
    const q = new URLSearchParams({ fields: "id,text,username", access_token: account.accessToken });
    const r = await fetch(`${GRAPH}/${replyToId}/replies?${q}`);
    if (!r.ok) throw await httpFailure(r, "threads replies lookup");
    const j = (await r.json()) as { data?: { id: string; text?: string; username?: string }[] };
    const me = (account.username ?? "").replace(/^@/, "").toLowerCase();
    return (j.data ?? []).find((x) => sameText(text, x.text) && (!me || (x.username ?? "").toLowerCase() === me))?.id ?? null;
  }

  private async textReply(account: AccountContext, replyToId: string, text: string, what: string) {
    const c = await formPost(`${GRAPH}/${account.platformUserId}/threads`, { media_type: "TEXT", text, reply_to_id: replyToId, access_token: account.accessToken });
    if (!c.ok) throw await httpFailure(c, `${what} container`);
    const creation = ((await c.json()) as { id: string }).id;
    // 1258: like any container, a reply is not always ready the moment it is created; publishing too soon is a 400.
    // Threads recommends checking the status first, so wait for FINISHED (a text reply takes a second or two).
    for (let i = 0; i < 10; i++) {
      const s = await fetch(`${GRAPH}/${creation}?fields=status,error_message&access_token=${account.accessToken}`);
      if (!s.ok) throw await httpFailure(s, `${what} status`);
      const j = (await s.json()) as { status?: string; error_message?: string };
      if (j.status === "FINISHED") break;
      if (j.status === "ERROR" || j.status === "EXPIRED") throw new PublisherError("MEDIA_REJECTED", "Media rejected", `${what} container ${j.status}: ${j.error_message ?? ""}`, false);
      await new Promise((r) => setTimeout(r, 1500));
    }
    const p = await formPost(`${GRAPH}/${account.platformUserId}/threads_publish`, { creation_id: creation, access_token: account.accessToken });
    if (!p.ok) throw await httpFailure(p, `${what} publish`);
    return ((await p.json()) as { id: string }).id;
  }

  async delete(account: { accessToken: string }, id: string) {
    const r = await fetch(`${GRAPH}/${id}?access_token=${account.accessToken}`, { method: "DELETE" });
    if (!r.ok) throw await httpFailure(r, "threads delete");
    // Graph can answer 200 {"success":false}: a refusal, never record it as gone.
    if (((await r.json().catch(() => ({}))) as { success?: boolean }).success === false)
      throw new PublisherError("UNKNOWN", "Threads didn't delete it", "threads delete: 200 success=false", false);
  }
}

export type ThreadsReply = { id: string; text?: string; username?: string; timestamp?: string; replied_to?: { id: string }; is_reply?: boolean; hide_status?: string };
export const threadsReplyFields = "id,text,username,timestamp,replied_to,is_reply,hide_status";

/**
 * /conversation lists every reply under a post, nested ones included, each pointing at what it answered.
 * Outlly shows one level: a reply to the post is a comment, anything deeper sits under the comment it descends from.
 */
export function nestThreadsReplies(postId: string, rows: ThreadsReply[]): PlatformComment[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const topOf = (r: ThreadsReply): string | null => {
    let cur = r;
    for (let i = 0; i < 20; i++) {
      const up = cur.replied_to?.id;
      if (!up || up === postId) return cur === r ? null : cur.id;
      const parent = byId.get(up);
      if (!parent) return cur === r ? null : cur.id;
      cur = parent;
    }
    return cur.id;
  };
  const toComment = (r: ThreadsReply, parentId: string | null): PlatformComment => ({ id: r.id, text: r.text ?? "", authorName: r.username ? `@${r.username}` : "Someone on Threads", createdAt: r.timestamp ?? new Date().toISOString(), parentId });
  const top = rows.filter((r) => topOf(r) === null).map((r) => ({ ...toComment(r, null), replies: [] as PlatformComment[] }));
  const topMap = new Map(top.map((t) => [t.id, t]));
  for (const r of rows) {
    const root = topOf(r);
    if (root === null) continue;
    const t = topMap.get(root);
    if (t) t.replies!.push(toComment(r, r.replied_to?.id ?? root));
  }
  return top;
}

export async function threadsConversation(postId: string, token: string, pages = COMMENT_PAGES.threads): Promise<PlatformComment[]> {
  return (await threadsConversationRead(postId, token, pages)).comments;
}

/** R1483: the same read, saying whether it reached the end (false: cut at the page cap or a later page failed). */
export async function threadsConversationRead(postId: string, token: string, pages = COMMENT_PAGES.threads): Promise<{ comments: PlatformComment[]; complete: boolean }> {
  const base = `${GRAPH}/${postId}/conversation?fields=${threadsReplyFields}&reverse=false&limit=50&access_token=${encodeURIComponent(token)}`;
  const { items, complete } = await collectPages<ThreadsReply>(async (after) => {
    const r = await fetch(after ? `${base}&after=${encodeURIComponent(after)}` : base, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!r.ok) throw await httpFailure(r, "threads replies");
    const j = (await r.json()) as { data?: ThreadsReply[]; paging?: { next?: string; cursors?: { after?: string } } };
    return { items: j.data ?? [], next: (j.paging?.next && j.paging.cursors?.after) || null };
  }, pages);
  return { comments: nestThreadsReplies(postId, items), complete };
}

