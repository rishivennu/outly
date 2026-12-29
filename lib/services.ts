import "server-only";
import { parseThread } from "./thread-parts";
import type { Media, Post, PostMedia, PostTarget, ReviewRequest, SocialAccount } from "@prisma/client";
import { db } from "./db";
import { HttpError } from "./http";
import { isPlatform, PLATFORMS, REMOVAL, STOPPABLE, type Platform, type RemoveMode } from "./domain";
import { enqueue } from "./queue";
import { wakePost } from "./schedule/rebook";
import { spendPost, spendXPosts } from "./billing/entitlements";
import { recordVoice } from "./ai/voice";
import { recordLaunch } from "./ai/signals";
import { syncPost } from "./queue/handlers";
import type { SimulationMode } from "./social/types";
import { isPracticeAccount } from "./social/registry";
import { assertApproved, reviewView } from "./review";
import { assertPostScope, requestScope } from "./profiles";
import { canReachMedia } from "./media/reach";
import { inScope, pickAccount, type Scope } from "./profiles-core";
import { sameAccountTwice } from "./posts/destinations-core";
import { fmtHandle } from "./handle";
import { approvalCurrent } from "./collab-core";
import { lifecycleOf, type VerifyState } from "./posts/lifecycle";
import { coverPreviewUrl, fromApp, previewUrl, type PreviewOpts } from "./media/preview";
import { assertPlatformsOpen } from "./social/switch";
import { assertDocumentsOpen } from "./release3";
import { viewOptions } from "./target-options";
import { isPdfMime } from "./formats";

/* ---------- client-safe shapes (no tokens, no storage keys) ---------- */

export type MediaView = Awaited<ReturnType<typeof mediaView>>;

/** R1387: `url` and `thumbnailUrl` are preview paths on the web (lib/media/preview.ts); `opts.signed` gives direct links. */
export async function mediaView(m: Media, opts: PreviewOpts = {}) {
  // 1131: a photo is its own thumbnail (no second file to keep or clean up).
  const image = m.mimeType.startsWith("image/");
  // R1445: a PDF for a LinkedIn document post. The Android app knows photos and videos only, so it gets a "video"
  // with no link (it shows the name and never plays it); the app can't make document posts.
  const doc = isPdfMime(m.mimeType);
  const app = doc && (opts.app ?? (await fromApp()));
  // both in parallel (and, for direct links, batched with every other view on the page)
  // R1536: a posted video whose original was removed keeps its thumbnail and has no file to play.
  const gone = !!m.originalGoneAt;
  const [url, thumbnailUrl] = await Promise.all([app || gone ? "" : previewUrl(m, "file", opts), m.thumbnailKey ? previewUrl(m, "thumb", opts) : null]);
  return {
    id: m.id,
    filename: m.originalFilename,
    mimeType: m.mimeType,
    size: m.size,
    duration: m.duration,
    width: m.width,
    height: m.height,
    status: m.status,
    createdAt: m.createdAt.toISOString(),
    url,
    thumbnailUrl: thumbnailUrl ?? (image ? url : null),
    kind: image ? ("image" as const) : doc && !app ? ("document" as const) : ("video" as const),
    /** R1445: pages in a PDF; null for a photo or a video. */
    pages: m.pages,
    /** R1536: the original was removed after the post went live (url is empty, the thumbnail stays). */
    originalGone: gone,
  };
}

/**
 * R1425: released Android builds read `post.media` as always there, so for a text post (no file) the app gets this
 * stand-in instead of null. The web and the public API get null.
 */
export function appTextMedia(p: Pick<Post, "title" | "createdAt"> & { targets: Pick<PostTarget, "caption">[] }) {
  const words = (p.targets.find((t) => t.caption?.trim())?.caption ?? p.title ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 6).join(" ");
  return {
    id: "",
    filename: words.slice(0, 60) || "Text post",
    mimeType: "",
    size: 0,
    duration: 0,
    width: null,
    height: null,
    status: "ready",
    createdAt: p.createdAt.toISOString(),
    url: "",
    thumbnailUrl: null,
    kind: "none" as const,
    pages: null,
  };
}

export function targetView(t: PostTarget) {
  return {
    id: t.id,
    platform: t.platform as Platform,
    /** R1492: the account this destination goes out on (null = not tied yet: the platform default at launch). */
    accountId: t.socialAccountId,
    title: t.title,
    caption: t.caption,
    description: t.description,
    hashtags: t.hashtags,
    firstComment: t.firstComment,
    /** R1438: the platform choices that differ from the defaults ({} when none); null where the platform has none. */
    options: viewOptions(t.platform, t.options),
    /** posted | failed | waiting (set, not yet live) | null (none). */
    firstCommentState: !t.firstComment?.trim() ? null : t.firstCommentId ? ("posted" as const) : t.firstCommentError ? ("failed" as const) : ("waiting" as const),
    firstCommentError: t.firstCommentError,
    /** R1446: Threads: the thread's parts after the first reply ([] for none), how many of its replies are live, and why it stopped. */
    thread: parseThread(t.thread),
    threadLive: t.threadLive,
    threadError: t.threadError,
    /** 1083: the post's cover image went on here (coverSet), or why it didn't (the post is unaffected). */
    coverSet: !!t.coverSetAt,
    coverError: t.coverError,
    status: t.platformStatus,
    platformPostId: t.platformPostId,
    url: t.platformUrl,
    practice: t.practice,
    errorCode: t.errorCode,
    errorDetail: t.errorMessage,
    attempts: t.attempts,
    /** R1619: when a destination that ran out of quick retries is tried again (null = not waiting on one). */
    retryAt: t.retryAt?.toISOString() ?? null,
    /** R1619: the platform was asked to publish it ("processing" after this = the platform is processing it). */
    publishRequested: !!t.publishRequestedAt,
    publishedAt: t.publishedAt?.toISOString() ?? null,
    /** Taken down on the platform through Outlly: deleted, or hidden (YouTube private). */
    removeMode: (t.removeMode as RemoveMode | null) ?? null,
    removedAt: t.removedAt?.toISOString() ?? null,
    /** R1219: outlly (taken down from here) | platform (found gone on the platform itself) | null. */
    removedVia: (t.removedVia as "outlly" | "platform" | null) ?? null,
    /** R1219: the public URL it had before it went away (url is cleared then). */
    lastUrl: t.lastUrl ?? t.platformUrl,
    /** R1219: needs_verification (one "not found", not yet believed) | unavailable (account can't be asked) | null. */
    verifyState: (t.verifyState as VerifyState | null) ?? null,
    lastVerifiedAt: t.lastVerifiedAt?.toISOString() ?? null,
    lastSyncedAt: t.metricsCheckedAt?.toISOString() ?? null,
    lastSyncError: t.lastSyncError ?? null,
    /** What the creator can do to the live post from here (Instagram and TikTok: neither, open the app). */
    canDelete: t.platformStatus === "published" && !!t.platformPostId && t.removeMode !== "deleted" && isPlatform(t.platform) && REMOVAL[t.platform].delete,
    canHide: t.platformStatus === "published" && !!t.platformPostId && t.removeMode !== "deleted" && isPlatform(t.platform) && REMOVAL[t.platform].hide,
  };
}
export type TargetView = ReturnType<typeof targetView>;

export async function postView(p: Post & { targets: PostTarget[]; media: Media | null; reviews?: ReviewRequest[]; items?: (PostMedia & { media: Media })[] }) {
  // reviews are only included by loaders that need them; undefined means "not loaded", not "none".
  const reviews = p.reviews ? [...p.reviews].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()) : null;
  return {
    id: p.id,
    title: p.title,
    story: p.story,
    /** R1209 A1: Your Story's modes and boxes (components/create/story-meta), as saved. */
    storyMeta: p.storyMeta ?? null,
    hook: p.hook,
    status: p.status,
    /** R1219: lifecycle, apart from status (lib/posts/lifecycle): archived, deleted, needs_verification, ... */
    lifecycle: lifecycleOf({ status: p.status, archivedAt: p.archivedAt, targets: p.targets.map((t) => ({ status: t.platformStatus, removeMode: t.removeMode, verifyState: t.verifyState, platformPostId: t.platformPostId })) }),
    archivedAt: p.archivedAt?.toISOString() ?? null,
    /** R1558: the batch it was booked in (Create > Batch), null for a post made on its own. */
    batchId: p.batchId ?? null,
    batchName: p.batchName ?? null,
    /** R1601: set on the parts one batch item was split into (separate times per platform): they are one post. */
    splitGroup: p.splitGroup ?? null,
    scheduledAt: p.scheduledAt?.toISOString() ?? null,
    publishedAt: p.publishedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    requireApproval: p.requireApproval,
    review: reviews ? (reviews[0] ? reviewView(reviews[0]) : null) : null,
    approved: reviews ? approvalCurrent(reviews, p.editedAt) : false,
    /** 1037: who last changed the copy, so a teammate knows whose version they're approving. */
    editedBy: p.editedBy,
    editedAt: p.editedAt?.toISOString() ?? null,
    /** R1425: null for a text post (the Android app gets appTextMedia). */
    media: p.media ? await mediaView(p.media) : (await fromApp()) ? appTextMedia(p) : null,
    /** 1131: video | photo | carousel | story | text. */
    format: (p.format ?? "video") as import("./formats").PostFormat,
    /** 1131: the slides in order (empty for a video post, or when the loader didn't include them). */
    items: p.items ? await Promise.all([...p.items].sort((a, b) => a.position - b.position).map(async (i) => ({ ...(await mediaView(i.media)), altText: i.altText }))) : [],
    /** 1083: the creator's own cover image, if they added one. */
    coverUrl: await coverPreviewUrl(p.id, p.coverKey),
    targets: [...p.targets].sort((a, b) => PLATFORMS.indexOf(a.platform as Platform) - PLATFORMS.indexOf(b.platform as Platform)).map(targetView),
  };
}
export type PostView = Awaited<ReturnType<typeof postView>>;

export function accountView(a: SocialAccount) {
  return {
    id: a.id,
    platform: a.platform as Platform,
    username: a.username,
    displayName: a.displayName,
    avatar: a.avatar,
    status: a.status,
    /** Practice (rehearsal) account: publishing to it never touches the real platform. */
    mock: isPracticeAccount(a),
    /** R1401: a LinkedIn company page, not the member's own profile. */
    companyPage: a.platform === "linkedin" && a.platformUserId.startsWith("urn:li:organization:"),
    connectedAt: a.createdAt.toISOString(),
  };
}
export type AccountView = ReturnType<typeof accountView>;

/**
 * R1294: token health for the accounts list. `needsReauth`: the platform turned the token down, or it has run out
 * with nothing to refresh it. `scopes`: what the connector recorded at connect time (metadata.scopes), else [].
 */
export function accountAuth(a: Pick<SocialAccount, "status" | "tokenExpiresAt" | "refreshToken" | "metadata">, now = new Date()) {
  const expired = !!a.tokenExpiresAt && a.tokenExpiresAt.getTime() <= now.getTime() && !a.refreshToken;
  let scopes: string[] = [];
  try {
    const m = a.metadata ? (JSON.parse(a.metadata) as { scopes?: unknown; scope?: unknown }) : null;
    const s = m?.scopes ?? m?.scope;
    scopes = Array.isArray(s) ? s.filter((x): x is string => typeof x === "string") : typeof s === "string" ? s.split(/[\s,]+/).filter(Boolean) : [];
  } catch {
    /* metadata that isn't JSON records no scopes */
  }
  return { expiresAt: a.tokenExpiresAt?.toISOString() ?? null, needsReauth: a.status === "needs_reconnect" || expired, scopes };
}

/* ---------- ownership-scoped loaders: every lookup filters by userId ---------- */

export async function ownedMedia(userId: string, id: string) {
  const m = await db.media.findFirst({ where: { id, userId } });
  // R1373: a file filed under a workspace is out of reach of a team member who may not enter that workspace.
  if (!m || !(await canReachMedia(userId, m))) throw new HttpError(404, "We couldn't find that video.");
  return m;
}

export async function ownedPost(userId: string, id: string) {
  const p = await db.post.findFirst({ where: { id, userId }, include: { targets: true, media: true, reviews: { orderBy: { createdAt: "desc" } }, items: { include: { media: true }, orderBy: { position: "asc" } } } });
  if (!p) throw new HttpError(404, "We couldn't find that post.");
  await assertPostScope(userId, p.targets); // 1037: a member limited to some accounts sees only their posts
  return p;
}

export async function ownedTarget(userId: string, id: string) {
  const t = await db.postTarget.findFirst({ where: { id, post: { userId } }, include: { post: true } });
  if (!t) throw new HttpError(404, "We couldn't find that destination.");
  await assertPostScope(userId, [t]).catch(() => {
    throw new HttpError(404, "We couldn't find that destination.");
  });
  return t;
}

/* ---------- launch / retry ---------- */

/**
 * The default account per platform: the first one connected that is still connected. With one account per
 * platform (every plan before 1037) that is simply the account. A destination tied to a specific account
 * (multi-account plans) goes out there instead; see accountForTarget.
 */
export async function connectedAccounts(userId: string) {
  const accts = await db.socialAccount.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  const map = new Map<Platform, SocialAccount>();
  for (const a of accts) {
    if (!isPlatform(a.platform)) continue;
    const cur = map.get(a.platform);
    if (!cur || (cur.status !== "connected" && a.status === "connected")) map.set(a.platform, a);
  }
  return Object.assign(map, { all: accts });
}

/**
 * The account one destination goes out on: its own account, else the platform default the person may use.
 * R1492: when the post goes to several accounts on that platform (`siblings` = the post's other destinations), a
 * destination tied to an account that is gone never falls back: the default is likely one of the others already,
 * and the creator picked that account, not "any". It is null, and launch says which account needs reconnecting.
 */
export function accountForTarget(t: Pick<PostTarget, "platform" | "socialAccountId"> & { id?: string }, all: SocialAccount[], scope: Scope, siblings: readonly Pick<PostTarget, "id" | "platform">[] = []) {
  const shared = !!t.socialAccountId && siblings.some((s) => s.id !== t.id && s.platform === t.platform);
  if (shared) {
    const a = all.find((x) => x.id === t.socialAccountId && x.platform === t.platform && x.status !== "disconnected");
    return a && inScope(scope, a.id) ? a : null;
  }
  return pickAccount(t.platform, t.socialAccountId, all, scope);
}

/** R1492: "Instagram (@outlly)" for a launch message, or the platform alone when the account isn't known. */
export function destinationName(platform: string, accountId: string | null | undefined, all: readonly Pick<SocialAccount, "id" | "username">[]) {
  const p = isPlatform(platform) ? (platform === "x" ? "X" : platform[0].toUpperCase() + platform.slice(1)) : platform;
  const a = accountId ? all.find((x) => x.id === accountId) : undefined;
  return a ? `${p} (${fmtHandle(a.username)})` : p;
}

/**
 * R1619: the post's files must be whole before it goes. Sending now needs every file ready; booking for later lets a
 * file that is still processing through (it is done long before the time, and the sweep finishes one a lost job left) but never
 * one still uploading or one that failed.
 */
export function assertLaunchMedia(files: (Pick<Media, "id" | "status"> | null | undefined)[], mode: "now" | "schedule") {
  for (const m of files) {
    if (!m) continue;
    if (m.status === "failed") throw new HttpError(409, "This file didn't finish uploading or couldn't be read, so it can't be posted. Upload it again.", "MEDIA_FAILED", { mediaId: m.id, status: m.status });
    if (m.status === "uploading" || (mode === "now" && m.status === "processing"))
      throw new HttpError(409, m.status === "uploading" ? "This file is still uploading. Send it once the upload finishes." : "This file is still being processed. Send it in a moment.", "MEDIA_NOT_READY", { mediaId: m.id, status: m.status });
  }
}

export async function launchPost(userId: string, postId: string, mode: "now" | "schedule", scheduledAt: Date | null, simulate: SimulationMode) {
  const post = await ownedPost(userId, postId);
  if (post.targets.length === 0) throw new HttpError(400, "Pick at least one place to send it.");
  if (["publishing", "published"].includes(post.status)) throw new HttpError(409, "This one is already on its way.");
  // Approval is checked for "schedule" too: a scheduled post that nobody approved would only fail later.
  await assertApproved(post);
  // A partial post sent again (Fix it) must only send what isn't live yet: resetting a live destination to
  // "queued" uploaded and published it a second time, a duplicate on the creator's own account (1028 review).
  const toSend = post.targets.filter((t) => t.platformStatus !== "published");
  if (toSend.length === 0) throw new HttpError(409, "It's already live everywhere you picked.");
  // R1619: the studio launched posts on files still uploading, still processing or failed (only the public API checked),
  // and they failed later on the platform. Now one gate, here, for every surface that launches.
  assertLaunchMedia([post.media, ...(post.items ?? []).map((i) => i.media)], mode);
  await assertPlatformsOpen(userId, toSend.map((t) => t.platform));
  const accounts = await connectedAccounts(userId);
  const scope = await requestScope(userId);
  const acctOf = new Map(toSend.map((t) => [t.id, accountForTarget(t, accounts.all, scope, post.targets)]));
  if (scope && toSend.some((t) => !acctOf.get(t.id) && !(t.socialAccountId && post.targets.some((s) => s.id !== t.id && s.platform === t.platform))))
    throw new HttpError(403, "One of these destinations goes to an account you don't have access to. Ask the owner to share it with you.", "ROLE");
  const missing = toSend.filter((t) => acctOf.get(t.id)?.status !== "connected");
  if (missing.length) {
    // R1492: named by account where it is tied to one, so "Instagram (@outlly.creators)" says which of several it is.
    throw new HttpError(409, `${destinationName(missing[0].platform, missing[0].socialAccountId, accounts.all)} needs you to reconnect first.`, "NOT_CONNECTED");
  }
  // R1492: never two destinations onto one account (a row whose account was removed falls back to the default,
  // which another row may already go to). A live one counts too, so a resend never posts it there twice.
  const twice = sameAccountTwice([
    ...post.targets.filter((t) => t.platformStatus === "published").map((t) => ({ target: t, accountId: t.socialAccountId })),
    ...toSend.map((t) => ({ target: t, accountId: acctOf.get(t.id)?.id })),
  ]);
  if (twice) throw new HttpError(409, `${destinationName(twice.second.platform, twice.accountId, accounts.all)} is in this post twice. Take one out in Launch, then send it.`, "DUPLICATE_DESTINATION");
  // R1492: each destination is tied to its account before the claim. The unique (postId, socialAccountId) refuses a
  // save that raced in the same account here, while no slot is spent and the post isn't "publishing" yet.
  const repin = toSend.filter((t) => t.socialAccountId !== acctOf.get(t.id)!.id);
  if (repin.length) {
    try {
      await db.$transaction(repin.map((t) => db.postTarget.update({ where: { id: t.id }, data: { socialAccountId: acctOf.get(t.id)!.id } })));
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") throw new HttpError(409, "Two destinations in this post go to one account. Take one out in Launch, then send it.", "DUPLICATE_DESTINATION");
      throw e;
    }
  }

  if (mode === "schedule") {
    if (!scheduledAt || scheduledAt.getTime() < Date.now() + 60_000) throw new HttpError(400, "Pick a time at least a minute from now.");
    // Atomic claim (same pattern as scheduledPost()): whoever flips the status wins, so two
    // simultaneous requests can never both schedule — and never both enqueue — the same post.
    if (!(await claimWithSlot(userId, post, toSend, { status: "scheduled", scheduledAt }))) throw new HttpError(409, "This one is already on its way.");
    await markLaunched(post.id);
    void recordVoice(userId, toSend.map((t) => ({ platform: t.platform, caption: t.caption, description: t.description })));
    void recordLaunch(userId, post); // R1544
    await db.$transaction([
      ...toSend.map((t) =>
        // R1425: a new run starts clean, so a lookup by words never reaches back to an earlier run's request time.
        // R1619: restarts and a pending long retry start over too; what happened before stays in PostTargetAttempt.
        db.postTarget.update({ where: { id: t.id }, data: { platformStatus: "pending", socialAccountId: acctOf.get(t.id)!.id, errorCode: null, errorMessage: null, attempts: 0, restarts: 0, retryAt: null, uploadRef: null, publishRequestedAt: null } }),
      ),
    ]);
    await wakePost(post.id, scheduledAt); // R1619 W10: never throws; the sweep sends it if the queue was down
    await import("./webhooks").then((m) => m.emitPostEvent("post.scheduled", post.id)).catch(() => {}); // R1424, never throws
    return;
  }

  // Send now: claim first, create records, return immediately, workers do the rest.
  // The claim is what stops a double-click (or a retried fetch) from publishing twice: the status check
  // above is a read, and two requests can both pass it before either write lands.
  const stamp = await claimWithSlot(userId, post, toSend, { status: "publishing", scheduledAt: null });
  if (!stamp) throw new HttpError(409, "This one is already on its way.");
  await markLaunched(post.id);
  void recordVoice(userId, toSend.map((t) => ({ platform: t.platform, caption: t.caption, description: t.description })));
  void recordLaunch(userId, post); // R1544
  await db.$transaction(
    toSend.map((t) =>
      db.postTarget.update({ where: { id: t.id }, data: { platformStatus: "queued", socialAccountId: acctOf.get(t.id)!.id, errorCode: null, errorMessage: null, attempts: 0, restarts: 0, retryAt: null, uploadRef: null, publishRequestedAt: null } }),
    ),
  );
  // jobId comes from the claim, not the clock: a duplicate request never gets this far, and a later
  // relaunch of the same post gets a fresh claim (so a new id) instead of being swallowed as a dupe.
  // R1478: every destination is already "queued", and the sweeper re-sends a queued one whose job never ran
  // (QUEUED_STALE_MS). A queue hiccup here is not the creator's error: answering 500 made them retry into a 409.
  for (const t of toSend) {
    try {
      await enqueue("SOCIAL_UPLOAD", { targetId: t.id, platform: t.platform as Platform, simulate }, { jobId: `up-${t.id}-${stamp}` });
    } catch (e) {
      console.error(`[launch] post ${post.id}: couldn't queue ${t.id}, the sweeper will pick it up.`, e);
    }
  }
}

/**
 * Takes the plan's post slot before the claim (insert-then-count, so parallel launches can't overshoot).
 * Moving an already-booked post to a new time is free; a draft, or a failed post sent again, costs a slot
 * in the period it goes out (once per post per period).
 */
const holdPostSlot = (userId: string, post: Post) =>
  post.status === "scheduled" && post.launchedAt ? Promise.resolve({ fresh: false, release: async () => {} }) : spendPost(userId, post.id);

/**
 * 1096: plans with an X allowance also hold one X post per X destination, every launch. Unlike the post slot
 * there's no shortcut for booked posts: X can be added to one after booking (a new target id). A destination
 * already counted in that month costs nothing again, so a retry stays free. The month is the one it goes out in.
 */
const holdXPosts = (userId: string, _post: Post, toSend: Pick<PostTarget, "id" | "platform">[], at: Date | null) =>
  spendXPosts(userId, toSend.filter((t) => t.platform === "x").map((t) => t.id), at ?? new Date());

/** Slots first, then the claim. If the claim is lost or throws (DB hiccup), the slots go back. */
async function claimWithSlot(userId: string, post: Post, toSend: Pick<PostTarget, "id" | "platform">[], data: { status: string; scheduledAt: Date | null }) {
  const slot = await holdPostSlot(userId, post);
  let x: Awaited<ReturnType<typeof holdXPosts>>;
  try {
    x = await holdXPosts(userId, post, toSend, data.scheduledAt);
  } catch (err) {
    if (slot.fresh) await slot.release();
    throw err;
  }
  const giveBack = async () => {
    if (slot.fresh) await slot.release();
    if (x.fresh) await x.release();
  };
  let stamp: Awaited<ReturnType<typeof claim>>;
  try {
    stamp = await claim(post.id, ["draft", "failed", "partial", "scheduled"], data);
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (!stamp) await giveBack();
  else await x.settle();
  return stamp;
}

/** Stamps the first launch only, so a retry or reschedule never counts against the plan twice. */
const markLaunched = (postId: string) => db.post.updateMany({ where: { id: postId, launchedAt: null }, data: { launchedAt: new Date() } });

/**
 * Flip a post's status only if it is still in one of `from`, and return a token identifying this claim
 * (the row's new updatedAt). Null means somebody else got there first.
 */
async function claim(postId: string, from: string[], data: { status: string; scheduledAt?: Date | null }) {
  const claimed = await db.post.updateMany({ where: { id: postId, status: { in: from } }, data });
  if (claimed.count !== 1) return null;
  const row = await db.post.findUnique({ where: { id: postId }, select: { updatedAt: true } });
  return String(row?.updatedAt.getTime() ?? Date.now());
}

/**
 * Stop sending: one destination, or every one still moving. Only targets that haven't asked the platform to
 * go public can stop (pending, queued, uploading); the update is conditional, so a worker that got there first
 * wins and the creator sees the real state. Jobs already in the queue check for CANCELED and bow out.
 */
export async function cancelTargets(userId: string, postId: string, targetIds?: string[]) {
  const post = await db.post.findFirst({ where: { id: postId, userId }, select: { id: true, status: true } });
  if (!post) throw new HttpError(404, "We couldn't find that post.");
  // Only a send in progress. A booked post is called off with Unschedule, so one Stop can't strand the rest of it.
  if (post.status !== "publishing") throw new HttpError(409, post.status === "scheduled" ? "This one is booked for later. Unschedule it instead." : "Nothing is on its way right now.");
  const r = await db.postTarget.updateMany({
    where: { postId, platformStatus: { in: [...STOPPABLE] }, ...(targetIds ? { id: { in: targetIds } } : {}) },
    data: { platformStatus: "failed", errorCode: "CANCELED", errorMessage: "Stopped by the creator before it was sent.", retryAt: null },
  });
  await syncPost(postId);
  return r.count;
}

export async function retryTarget(userId: string, targetId: string) {
  const t = await ownedTarget(userId, targetId);
  if (t.platformStatus !== "failed") throw new HttpError(409, "Nothing to retry here.");
  await assertPlatformsOpen(userId, [t.platform]);
  // R1445: a document goes again only while LinkedIn document posts are open.
  if (t.post.format === "document") await assertDocumentsOpen();
  // The destination's own account first (multi-account plans, 1037), else the platform default.
  const all = await db.socialAccount.findMany({ where: { userId, platform: t.platform }, orderBy: { createdAt: "asc" } });
  // R1492: the post's other destinations on this platform, so a retry never lands on an account one of them uses.
  const siblings = await db.postTarget.findMany({ where: { postId: t.postId, platform: t.platform, id: { not: t.id } }, select: { id: true, platform: true, socialAccountId: true } });
  const acct = accountForTarget(t, all, await requestScope(userId), siblings);
  if (!acct || acct.status !== "connected") throw new HttpError(409, "Reconnect the account first.", "NOT_CONNECTED");
  if (siblings.some((s) => s.socialAccountId === acct.id)) throw new HttpError(409, `${destinationName(t.platform, acct.id, all)} is in this post twice. Take one out in Launch, then send it.`, "DUPLICATE_DESTINATION");
  // Keep the platform-side upload (and the publish marker) unless the media itself was the problem, so a retry
  // resumes/reconciles instead of creating a second copy.
  const restart = t.errorCode === "MEDIA_REJECTED" || t.socialAccountId !== acct.id;
  // R1471: claim failed -> queued atomically. Two Retry presses that land together both read "failed"; only one
  // may queue it, else two jobs publish at once on a concurrent worker and the platform gets two posts.
  const stamp = new Date();
  const won = await db.postTarget.updateMany({
    where: { id: t.id, platformStatus: "failed" },
    data: { platformStatus: "queued", socialAccountId: acct.id, errorCode: null, errorMessage: null, attempts: 0, restarts: 0, retryAt: null, updatedAt: stamp, ...(restart ? { uploadRef: null, publishRequestedAt: null } : {}) },
  });
  if (won.count !== 1) throw new HttpError(409, "Nothing to retry here.");
  try {
    // Retries run without simulated faults so the recovery path can be rehearsed end to end.
    await enqueue("SOCIAL_UPLOAD", { targetId: t.id, platform: t.platform as Platform, simulate: "smooth" }, { jobId: `retry-${t.id}-${stamp.getTime()}` });
  } catch (err) {
    // Not queued: put the destination back as it was, so it shows failed and Retry works again. Only while it is
    // still this claim's untouched "queued"; if this write fails too, the sweeper requeues the stale "queued" one.
    await db.postTarget.updateMany({
      where: { id: t.id, platformStatus: "queued", updatedAt: stamp },
      data: { platformStatus: "failed", socialAccountId: t.socialAccountId, errorCode: t.errorCode, errorMessage: t.errorMessage, attempts: t.attempts, restarts: t.restarts, uploadRef: t.uploadRef, publishRequestedAt: t.publishRequestedAt },
    });
    throw err;
  }
  // After the enqueue, so a failed enqueue never moved the post; the worker syncs it again as it goes.
  await syncPost(t.postId);
}
