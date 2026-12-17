import { commonMediaChecks, httpFailure, mainMedia, notConfirmed, PublisherError, textRef, type ConnectOptions, type ConnectedProfile, type SocialPublisher, type PublishContext, type RemoteState } from "./types";
import { formPost, newState } from "./oauth";
import { creds, linkedinNumbersOn } from "./keys";
import { littleText } from "./linkedin-text";
import { byteSource } from "./media-io";
import { PLATFORM_META } from "../domain";

// LinkedIn Posts API (versioned REST): videos?action=initializeUpload -> PUT parts (collect ETags) ->
// finalizeUpload -> wait until AVAILABLE -> POST /rest/posts. Posts as the member (w_member_social), or as a company
// page (w_organization_social) when the account came through the second, Community Management API app.
const REST = "https://api.linkedin.com/rest";
// R1401: LinkedIn retires each version about a year after release; 202501 was sunset and every call failed.
const VERSION = "202611";
const MEMBER_SCOPES = "openid profile email w_member_social";
export const PAGE_SCOPES = "w_organization_social rw_organization_admin r_basicprofile";
/** R1463: a member's own post numbers (memberCreatorPostAnalytics). Asked only while the LinkedIn numbers switch is on. */
export const MEMBER_NUMBERS_SCOPE = "r_member_postAnalytics";
const ORG = "urn:li:organization:";

const h = (token: string, json = true) => ({
  authorization: `Bearer ${token}`,
  "linkedin-version": VERSION,
  "x-restli-protocol-version": "2.0.0",
  ...(json ? { "content-type": "application/json" } : {}),
});

/** LinkedIn "little text": these characters must be escaped or the post is rejected. */
export { escapeLittleText } from "./linkedin-text";

/** R1401: a company page account keeps the full organization urn as its id; a member OpenID sub never looks like one. */
export const isOrgAccount = (platformUserId: string) => platformUserId.startsWith(ORG);
export const ownerUrn = (platformUserId: string) => (isOrgAccount(platformUserId) ? platformUserId : `urn:li:person:${platformUserId}`);

/**
 * R1463: the member app's scopes. LinkedIn grants r_member_postAnalytics only to apps it approved for it, and asking
 * for a scope the app does not have fails the whole sign-in for everyone (LinkedIn has no app roles, so not even a
 * super admin is spared). It is asked only while the admin switch is on (Admin > Social platforms > LinkedIn).
 */
export function memberScopes(): string {
  return linkedinNumbersOn() ? `${MEMBER_SCOPES} ${MEMBER_NUMBERS_SCOPE}` : MEMBER_SCOPES;
}

/** R1463: one LinkedIn post's numbers. null = LinkedIn did not report that one. */
export type LinkedInPostNumbers = { impressions: number | null; reach: number | null; likes: number | null; comments: number | null; shares: number | null; clicks: number | null };

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const MEMBER_QUERIES = { impressions: "IMPRESSION", reach: "MEMBERS_REACHED", likes: "REACTION", comments: "COMMENT", shares: "RESHARE" } as const;

/**
 * R1463: the numbers LinkedIn keeps for a post, read with the account that posted it. A company page asks
 * organizationalEntityShareStatistics (rw_organization_admin, already part of the pages sign-in); a member asks
 * memberCreatorPostAnalytics once per number (r_member_postAnalytics). Only urn:li:share and urn:li:ugcPost ids
 * have numbers; anything else is refused before a call is made.
 */
export async function linkedinPostNumbers(token: string, platformUserId: string, urn: string): Promise<LinkedInPostNumbers> {
  const share = urn.startsWith("urn:li:share:");
  if (!share && !urn.startsWith("urn:li:ugcPost:")) throw new PublisherError("MEDIA_REJECTED", "LinkedIn has no numbers for this kind of post", `linkedin numbers: unsupported id ${urn.split(":").slice(0, 3).join(":")}`, false);
  const signal = () => AbortSignal.timeout(10_000);
  if (isOrgAccount(platformUserId)) {
    const q = `q=organizationalEntity&organizationalEntity=${encodeURIComponent(platformUserId)}&${share ? "shares" : "ugcPosts"}=List(${encodeURIComponent(urn)})`;
    const r = await fetch(`${REST}/organizationalEntityShareStatistics?${q}`, { headers: h(token, false), signal: signal(), cache: "no-store" });
    if (!r.ok) throw await httpFailure(r, "linkedin page post statistics");
    const j = (await r.json()) as { elements?: { totalShareStatistics?: Record<string, unknown> }[] };
    const s = j.elements?.[0]?.totalShareStatistics;
    // No row is not proof the post is gone (a very new post has none yet): a plain refusal, never a delete.
    if (!s) throw new PublisherError("UNKNOWN", "LinkedIn returned no numbers for this post yet", "linkedin page post statistics: no row", true);
    return { impressions: count(s.impressionCount), reach: count(s.uniqueImpressionsCount), likes: count(s.likeCount), comments: count(s.commentCount), shares: count(s.shareCount), clicks: count(s.clickCount) };
  }
  const entity = `(${share ? "share" : "ugc"}:${encodeURIComponent(urn)})`;
  const one = async (type: string) => {
    const r = await fetch(`${REST}/memberCreatorPostAnalytics?q=entity&entity=${entity}&queryType=${type}&aggregation=TOTAL`, { headers: h(token, false), signal: signal(), cache: "no-store" });
    if (!r.ok) throw await httpFailure(r, "linkedin member post analytics");
    const j = (await r.json()) as { elements?: { count?: unknown }[] };
    return count(j.elements?.[0]?.count);
  };
  // Impressions first and alone: a member who has not granted the scope (or a refused post) costs one call, not five.
  const out: LinkedInPostNumbers = { impressions: await one(MEMBER_QUERIES.impressions), reach: null, likes: null, comments: null, shares: null, clicks: null };
  const rest = (Object.keys(MEMBER_QUERIES) as (keyof typeof MEMBER_QUERIES)[]).filter((k) => k !== "impressions");
  const got = await Promise.all(rest.map((k) => one(MEMBER_QUERIES[k])));
  rest.forEach((k, i) => (out[k] = got[i] ?? null));
  return out;
}

/** R1401: the organizations a login administers, from GET /rest/organizationAcls. At most 10. */
export function adminOrgs(body: unknown): string[] {
  const els = (body as { elements?: { organization?: unknown }[] } | null)?.elements ?? [];
  const urns = els.map((x) => x?.organization).filter((u): u is string => typeof u === "string" && /^urn:li:organization:\d+$/.test(u));
  return [...new Set(urns)].slice(0, 10);
}

const app = (page: boolean) => creds(page ? "linkedin_pages" : "linkedin");

// R1408: photo posts and multi-photo posts. images?action=initializeUpload -> PUT the bytes -> wait until AVAILABLE
// -> POST /rest/posts with content.media (one) or content.multiImage (2 to 20). Upload ref "liimg:<urn>,<urn>".
const IMAGES = "liimg:";
/** Checkpoint while the images are going up, so a crash resumes at the next one. */
const IMAGES_SESSION = "session:liimg:";
/**
 * R1425: a text post is POST /rest/posts with commentary and no content. Nothing goes up first, so its ref is made
 * here. Reading posts back needs r_member_social or r_organization_social, which Outlly doesn't ask for: after a lost
 * answer it can't look, so it never sends again and asks the creator to check instead.
 */
const TEXT = "litext:";
/**
 * R1445: a document post (one PDF LinkedIn shows as pages). documents?action=initializeUpload -> PUT the bytes ->
 * wait until AVAILABLE -> POST /rest/posts with content.media { title, id }. Upload ref "lidoc:<urn>", checkpointed.
 */
const DOC = "lidoc:";
/** R1445: saved right before POST /rest/posts, so a lost answer is never sent twice and a failed status read is not "unconfirmed". */
const DOC_SENT = "lidocsent:";
export const DOC_REJECTED = "LinkedIn couldn't use the PDF. Check that it opens, then send it again.";
/** The title LinkedIn shows on the document: the creator's, else the file's name, else "Document". */
export function documentTitle(ctx: Pick<PublishContext, "content" | "media">) {
  const name = (ctx.media?.filename ?? "").replace(/\.pdf$/i, "").trim();
  return ((ctx.content.title ?? "").trim() || name || "Document").slice(0, 200);
}
// The limit checks count the escaped words (lib/client/checks.ts platformLength), so the cut here never bites a checked post.
const textOf = (ctx: PublishContext) => [ctx.content.caption || ctx.content.description, ctx.content.hashtags].filter(Boolean).join("\n\n");

export class LinkedInPublisher implements SocialPublisher {
  readonly platform = "linkedin" as const;

  async connect(redirectUri: string, opts: ConnectOptions = {}) {
    const state = newState();
    const page = opts.kind === "page";
    const u = new URL("https://www.linkedin.com/oauth/v2/authorization");
    u.search = new URLSearchParams({ response_type: "code", client_id: app(page).clientId, redirect_uri: redirectUri, state, scope: page ? PAGE_SCOPES : memberScopes() }).toString();
    return { url: u.toString(), state };
  }

  async completeConnect(code: string, redirectUri: string, _verifier?: string, opts: Pick<ConnectOptions, "kind"> = {}) {
    const page = opts.kind === "page";
    const { clientId, clientSecret } = app(page);
    const t = await formPost("https://www.linkedin.com/oauth/v2/accessToken", { grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret });
    if (!t.ok) throw await httpFailure(t, "linkedin token exchange");
    const tok = (await t.json()) as { access_token: string; expires_in: number; refresh_token?: string };
    if (page) return this.pages(tok);
    const me = await fetch("https://api.linkedin.com/v2/userinfo", { headers: { authorization: `Bearer ${tok.access_token}` } });
    if (!me.ok) throw await httpFailure(me, "linkedin profile");
    const p = (await me.json()) as { sub: string; name?: string; picture?: string; email?: string };
    return { platformUserId: p.sub, username: p.name ?? p.email ?? "LinkedIn member", displayName: p.name, avatar: p.picture, accessToken: tok.access_token, refreshToken: tok.refresh_token, expiresAt: new Date(Date.now() + tok.expires_in * 1000) };
  }

  /** R1401: every company page this login administers. The first is the profile, the rest ride along like Facebook Pages. */
  private async pages(tok: { access_token: string; expires_in: number; refresh_token?: string }): Promise<ConnectedProfile> {
    const acl = await fetch(`${REST}/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED`, { headers: h(tok.access_token, false) });
    if (!acl.ok) throw await httpFailure(acl, "linkedin organization roles");
    const urns = adminOrgs(await acl.json());
    if (!urns.length) throw Object.assign(new Error("This LinkedIn login isn't an admin of any company page."), { code: "NO_ORG" });
    const orgs = await Promise.all(
      urns.map(async (urn) => {
        const r = await fetch(`${REST}/organizations/${urn.slice(ORG.length)}`, { headers: h(tok.access_token, false) }).catch(() => null);
        if (!r?.ok) return null;
        const o = (await r.json().catch(() => ({}))) as { localizedName?: string; vanityName?: string };
        return o.localizedName ? { urn, name: o.localizedName, vanityName: o.vanityName } : null;
      }),
    );
    const found = orgs.filter((o): o is NonNullable<typeof o> => !!o);
    if (!found.length) throw new PublisherError("UNKNOWN", "LinkedIn didn't share the company page details", "linkedin organizations: none readable", false);
    const expiresAt = new Date(Date.now() + tok.expires_in * 1000);
    const [first, ...rest] = found.map((o) => ({ platformUserId: o.urn, username: o.name, displayName: o.name, accessToken: tok.access_token, refreshToken: tok.refresh_token, expiresAt, metadata: { kind: "page", ...(o.vanityName ? { vanityName: o.vanityName } : {}) } }));
    return { ...first, ...(rest.length ? { alternatives: rest } : {}) };
  }

  /** Only LinkedIn partner apps get refresh tokens; everyone else reconnects every 60 days. */
  async refreshToken(account: { platformUserId?: string; refreshToken?: string | null }) {
    if (!account.refreshToken) throw new PublisherError("AUTH_EXPIRED", "LinkedIn sign-in expired", "No refresh token (LinkedIn issues them to partner apps only).", false);
    const { clientId, clientSecret } = app(isOrgAccount(account.platformUserId ?? ""));
    const r = await formPost("https://www.linkedin.com/oauth/v2/accessToken", { grant_type: "refresh_token", refresh_token: account.refreshToken, client_id: clientId, client_secret: clientSecret });
    if (!r.ok) throw await httpFailure(r, "linkedin refresh");
    const j = (await r.json()) as { access_token: string; expires_in: number; refresh_token?: string };
    return { accessToken: j.access_token, refreshToken: j.refresh_token ?? account.refreshToken, expiresAt: new Date(Date.now() + j.expires_in * 1000) };
  }

  validateMedia(m: Parameters<SocialPublisher["validateMedia"]>[0]) {
    return commonMediaChecks(m, { name: "LinkedIn", maxDuration: 600, maxBytes: 5e9 });
  }

  private owner(ctx: PublishContext) {
    return ownerUrn(ctx.account.platformUserId);
  }

  async upload(ctx: PublishContext) {
    const format = ctx.format ?? "video";
    if (format === "text") return textRef(TEXT, textOf(ctx));
    if (format === "document") return this.document(ctx);
    if (format === "photo" || format === "carousel") return this.images(ctx);
    if (ctx.resumeRef && !ctx.resumeRef.startsWith("session:")) return ctx.resumeRef;
    const tok = ctx.account.accessToken;
    const media = mainMedia(ctx);
    const init = await fetch(`${REST}/videos?action=initializeUpload`, {
      method: "POST",
      headers: h(tok),
      body: JSON.stringify({ initializeUploadRequest: { owner: this.owner(ctx), fileSizeBytes: media.size, uploadCaptions: false, uploadThumbnail: !!ctx.cover } }),
    });
    if (!init.ok) throw await httpFailure(init, "linkedin initializeUpload");
    const v = ((await init.json()) as { value: { video: string; uploadToken?: string; thumbnailUploadUrl?: string; uploadInstructions: { uploadUrl: string; firstByte: number; lastByte: number }[] } }).value;
    // R1506: each part (LinkedIn cuts them at about 4 MB) streamed from storage into its PUT, never the whole file in memory.
    const src = await byteSource(media);
    const etags: string[] = [];
    for (const part of v.uploadInstructions) {
      const len = part.lastByte + 1 - part.firstByte;
      const put = await fetch(part.uploadUrl, { method: "PUT", headers: { "content-type": "application/octet-stream", "content-length": String(len) }, ...(await src.body(part.firstByte, part.lastByte + 1)) } as RequestInit);
      if (!put.ok) throw await httpFailure(put, "linkedin upload part");
      etags.push(put.headers.get("etag") ?? "");
    }
    // 1083: the creator's cover. A feed video still posts if the thumbnail fails, so a refusal is only noted.
    if (ctx.cover && v.thumbnailUploadUrl) {
      const ok = await ctx.cover
        .bytes()
        .then((jpeg) => fetch(v.thumbnailUploadUrl!, { method: "PUT", headers: { "media-type-family": "STILLIMAGE", "content-type": "application/octet-stream" }, body: new Uint8Array(jpeg) }))
        .then((res) => res.ok, () => false);
      await ctx.noteCover?.(ok ? null : "LinkedIn didn't take the cover image, so it picked a frame from the video.");
    }
    const fin = await fetch(`${REST}/videos?action=finalizeUpload`, { method: "POST", headers: h(tok), body: JSON.stringify({ finalizeUploadRequest: { video: v.video, uploadToken: v.uploadToken ?? "", uploadedPartIds: etags } }) });
    if (!fin.ok) throw await httpFailure(fin, "linkedin finalizeUpload");
    await ctx.checkpoint?.(v.video);
    return v.video;
  }

  /** R1408: every image up, in order, owned by the member or the company page the post goes out as. */
  private async images(ctx: PublishContext) {
    const tok = ctx.account.accessToken;
    const items = ctx.format === "photo" ? [mainMedia(ctx)] : (ctx.items ?? [mainMedia(ctx)]);
    const done = ctx.resumeRef?.startsWith(IMAGES_SESSION) ? ctx.resumeRef.slice(IMAGES_SESSION.length).split(",").filter(Boolean) : [];
    for (let i = done.length; i < items.length; i++) {
      const init = await fetch(`${REST}/images?action=initializeUpload`, { method: "POST", headers: h(tok), body: JSON.stringify({ initializeUploadRequest: { owner: this.owner(ctx) } }) });
      if (!init.ok) throw await httpFailure(init, `linkedin image ${i + 1} initializeUpload`);
      const v = ((await init.json()) as { value: { uploadUrl: string; image: string } }).value;
      const put = await fetch(v.uploadUrl, { method: "PUT", headers: { authorization: `Bearer ${tok}`, "content-type": "application/octet-stream" }, body: new Uint8Array(await items[i].readAll()) });
      if (!put.ok) throw await httpFailure(put, `linkedin image ${i + 1} upload`);
      done.push(v.image);
      await ctx.checkpoint?.(`${IMAGES_SESSION}${done.join(",")}`);
    }
    return `${IMAGES}${done.join(",")}`;
  }

  /** R1445: the PDF up, owned by the member or the company page the post goes out as. A re-run goes on from the ref. */
  private async document(ctx: PublishContext) {
    if (ctx.resumeRef?.startsWith(DOC) || ctx.resumeRef?.startsWith(DOC_SENT)) return ctx.resumeRef;
    const tok = ctx.account.accessToken;
    const init = await fetch(`${REST}/documents?action=initializeUpload`, { method: "POST", headers: h(tok), body: JSON.stringify({ initializeUploadRequest: { owner: this.owner(ctx) } }) });
    if (!init.ok) throw await httpFailure(init, "linkedin document initializeUpload");
    const v = ((await init.json()) as { value: { uploadUrl: string; document: string } }).value;
    // R1506: a PDF can be 100 MB; it streams from storage into the PUT, never whole in memory.
    const src = await byteSource(mainMedia(ctx));
    const put = await fetch(v.uploadUrl, { method: "PUT", headers: { authorization: `Bearer ${tok}`, "content-type": "application/octet-stream", "content-length": String(src.size) }, ...(await src.body(0, src.size)) } as RequestInit);
    if (!put.ok) throw await httpFailure(put, "linkedin document upload");
    const ref = `${DOC}${v.document}`;
    await ctx.checkpoint?.(ref);
    return ref;
  }

  /** R1445: once LinkedIn has made the pages, the post with the document. */
  private async documentPost(ctx: PublishContext, ref: string): Promise<RemoteState> {
    const urn = ref.slice(DOC.length);
    const s = await fetch(`${REST}/documents/${encodeURIComponent(urn)}`, { headers: h(ctx.account.accessToken, false) });
    if (s.status >= 500) return { state: "processing", ref };
    if (s.ok) {
      const status = ((await s.json().catch(() => ({}))) as { status?: string }).status;
      if (status === "PROCESSING_FAILED") return { state: "failed", code: "MEDIA_REJECTED", message: DOC_REJECTED };
      if (status !== "AVAILABLE") return { state: "processing", ref };
    } else if (s.status !== 401 && s.status !== 403 && s.status !== 404) throw await httpFailure(s, "linkedin document status");
    // As with images: a token that may not read the document back goes on to the post, where LinkedIn decides.
    // The checkpoint first: from here on a lost answer means "maybe live", never a second post.
    await ctx.checkpoint?.(`${DOC_SENT}${urn}`);
    return this.createPost(ctx, { media: { title: documentTitle(ctx), id: urn } }, ref);
  }

  /** R1408: once LinkedIn has every image ready, the post with them (alt text from the slides, in order). */
  private async imagePost(ctx: PublishContext, ref: string): Promise<RemoteState> {
    const tok = ctx.account.accessToken;
    const urns = ref.slice(IMAGES.length).split(",").filter(Boolean);
    for (const [i, urn] of urns.entries()) {
      const s = await fetch(`${REST}/images/${encodeURIComponent(urn)}`, { headers: h(tok, false) });
      // A personal profile's token (w_member_social alone) may not read an image back: LinkedIn answers 401, 403
      // or 404 there although the upload went through. Not a reason to stop: go on to the post, where LinkedIn
      // itself refuses an image it can't use (and an expired token gets its own answer).
      if (s.status === 401 || s.status === 403 || s.status === 404) continue;
      if (!s.ok) throw await httpFailure(s, "linkedin image status");
      const status = ((await s.json()) as { status?: string }).status;
      if (status === "PROCESSING_FAILED") return { state: "failed", code: "MEDIA_REJECTED", message: urns.length > 1 ? `LinkedIn couldn't use photo ${i + 1}.` : "LinkedIn couldn't use the photo." };
      if (status !== "AVAILABLE") return { state: "processing", ref };
    }
    const items = ctx.format === "photo" ? [mainMedia(ctx)] : (ctx.items ?? [mainMedia(ctx)]);
    const image = (id: string, i: number) => ({ id, ...(items[i]?.altText?.trim() ? { altText: items[i].altText!.trim().slice(0, 4086) } : {}) });
    const content = urns.length > 1 ? { multiImage: { images: urns.map(image) } } : { media: image(urns[0], 0) };
    return this.createPost(ctx, content, ref);
  }

  private async createPost(ctx: PublishContext, content: Record<string, unknown> | null, ref: string): Promise<RemoteState> {
    const post = await fetch(`${REST}/posts`, {
      method: "POST",
      headers: h(ctx.account.accessToken),
      body: JSON.stringify({
        author: this.owner(ctx),
        commentary: littleText(textOf(ctx), PLATFORM_META.linkedin.captionLimit),
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        ...(content ? { content } : {}),
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      }),
    });
    if (!post.ok) {
      const e = await httpFailure(post, "linkedin create post");
      // R1425: 422 "Content is a duplicate of {urn}" (UGC Post API error table). LinkedIn can't be read back here, so say what to do.
      if (e.code === "DUPLICATE") throw new PublisherError("DUPLICATE", e.message, `LinkedIn turned this down because a post with the same words went out in the last few minutes. Check your ${isOrgAccount(ctx.account.platformUserId) ? "page" : "profile"}. To post it anyway, change the words or wait 10 minutes, then send it again.\n\n${e.technical ?? ""}`, false);
      throw e;
    }
    const urn = post.headers.get("x-restli-id") ?? post.headers.get("x-linkedin-id") ?? "";
    return { state: "published", platformPostId: urn || ref, url: urn ? `https://www.linkedin.com/feed/update/${urn}` : undefined };
  }

  async publish(ctx: PublishContext, videoUrn: string) {
    if (videoUrn.startsWith(TEXT)) return ctx.publishUnconfirmed ? this.unconfirmed(ctx) : this.createPost(ctx, null, videoUrn);
    // R1445: the post was asked for and the answer lost: LinkedIn can't be read back here, so the creator is asked to check.
    if (videoUrn.startsWith(DOC_SENT)) return this.unconfirmed(ctx);
    return this.getStatus(ctx, videoUrn);
  }

  private unconfirmed(ctx: PublishContext) {
    return notConfirmed("LinkedIn", isOrgAccount(ctx.account.platformUserId) ? "page" : "profile");
  }

  async getStatus(ctx: PublishContext, ref: string): Promise<RemoteState> {
    // R1425: only reached when a text post's answer was lost. It can't be looked up, and is never sent from here.
    if (ref.startsWith(TEXT)) return this.unconfirmed(ctx);
    if (ref.startsWith("urn:li:share:") || ref.startsWith("urn:li:ugcPost:")) return { state: "published", platformPostId: ref, url: `https://www.linkedin.com/feed/update/${ref}` };
    if (ref.startsWith(IMAGES)) return this.imagePost(ctx, ref);
    if (ref.startsWith(DOC_SENT)) return this.unconfirmed(ctx);
    if (ref.startsWith(DOC)) return this.documentPost(ctx, ref);
    const tok = ctx.account.accessToken;
    const s = await fetch(`${REST}/videos/${encodeURIComponent(ref)}`, { headers: h(tok, false) });
    if (!s.ok) throw await httpFailure(s, "linkedin video status");
    const status = ((await s.json()) as { status?: string }).status;
    if (status === "PROCESSING_FAILED") return { state: "failed", code: "MEDIA_REJECTED", message: "LinkedIn couldn't process the video" };
    if (status !== "AVAILABLE") return { state: "processing", ref };
    return this.createPost(ctx, { media: { title: (ctx.content.title ?? "").slice(0, 200) || undefined, id: ref } }, ref);
  }

  async delete(account: { accessToken: string }, id: string) {
    const r = await fetch(`${REST}/posts/${encodeURIComponent(id)}`, { method: "DELETE", headers: h(account.accessToken, false) });
    if (!r.ok && r.status !== 404) throw await httpFailure(r, "linkedin delete");
  }
}
