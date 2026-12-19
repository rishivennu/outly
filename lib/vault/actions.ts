import "server-only";
import type { ExternalPost, Media, SocialAccount } from "@prisma/client";
import { Readable } from "node:stream";
import { db } from "../db";
import { HttpError } from "../http";
import { realUserId, type SessionUser } from "../auth";
import { isPlatform, PLATFORM_META, type Platform } from "../domain";
import { isPdfMime, supportsFormat } from "../formats";
import { storage } from "../storage";
import { ownedMedia, ownedPost } from "../services";
import { inLibraryView } from "../media/reach";
import { composerChoices } from "../profiles";
import { postInScope } from "../profiles-core";
import { isPracticeAccount } from "../social/registry";
import { asPublisherError } from "../social/types";
import { liveAccount } from "../live/account";
import { storeJpeg, storeVideoStream, JPEG_MAX_BYTES } from "../media/upload-server";
import { previewUrl } from "../media/preview";
import { purgeMedia } from "../storage/lifecycle";
import { savePost } from "../posts/compose";
import { freshFiles, freshThumb, type FreshFile } from "./importers";
import { externalCard, POST_INCLUDE, postCard, postThumb, uploadCard, vaultAccounts, type PostRow, type VaultAccount } from "./list";
import {
  adaptCopy,
  compatibility,
  DUPLICATE_TEXT,
  republishDestinations,
  IMPORT_RULES,
  parseItemKey,
  republishFormat,
  safeMediaUrl,
  syncMessage,
  thumbStale,
  type Compat,
  type DuplicateReason,
  type DuplicateWarning,
  type VaultItem,
} from "./core";

/*
 * R1495: what the Content Vault does with one item: show it, hand over its original, and start new drafts from it in
 * the normal composer. Every action reads the item through the same lock as the list (scope, workspace, owner), so an
 * id from somewhere else is a 404. The original is always the file itself: Outlly's stored copy, or the platform's
 * file read fresh at that moment. A cover image is never handed over as the original.
 */

type Source =
  | { kind: "p"; id: string; card: VaultItem; files: Media[]; postId: string; liveOn: string[]; ext: null; media: null }
  | { kind: "x"; id: string; card: VaultItem; files: Media[]; postId: null; liveOn: string[]; ext: ExternalPost & { socialAccount: SocialAccount | null }; media: null }
  | { kind: "m"; id: string; card: VaultItem; files: Media[]; postId: null; liveOn: string[]; ext: null; media: Media };

const notFound = () => new HttpError(404, "We couldn't find that item.", "NOT_FOUND");
const usable = (m: Media | null | undefined): m is Media => !!m && !m.deletedAt && !m.originalGoneAt && m.status !== "failed" && m.status !== "uploading";

/** The saved originals of an imported post, in the post's order, that are still in Outlly. */
async function savedFiles(userId: string, ext: Pick<ExternalPost, "savedMediaId" | "savedFiles">): Promise<Media[]> {
  let ids: string[] = [];
  try {
    const v = ext.savedFiles ? (JSON.parse(ext.savedFiles) as unknown) : null;
    if (Array.isArray(v)) ids = v.filter((x): x is string => typeof x === "string");
  } catch {
    /* an unreadable list falls back to the first file */
  }
  if (!ids.length && ext.savedMediaId) ids = [ext.savedMediaId];
  if (!ids.length) return [];
  const rows = await db.media.findMany({ where: { id: { in: ids }, userId } });
  const files = ids.map((id) => rows.find((r) => r.id === id));
  // A carousel missing one slide is not its original any more.
  return files.every(usable) ? (files as Media[]) : [];
}

async function loadSource(user: SessionUser, key: string, accounts?: VaultAccount[]): Promise<Source> {
  const k = parseItemKey(key);
  if (!k) throw notFound();
  const accts = new Map((accounts ?? (await vaultAccounts(user))).map((a) => [a.id, a]));
  const defaults = new Map([...accts.values()].filter((a) => a.isDefault).map((a) => [a.platform as string, a.id]));
  if (k.kind === "p") {
    await ownedPost(user.id, k.id).catch(() => {
      throw notFound();
    });
    const p = (await db.post.findFirst({ where: { id: k.id, userId: user.id }, include: { ...POST_INCLUDE, items: { include: { media: true }, orderBy: { position: "asc" } } } })) as PostRow | null;
    if (!p) throw notFound();
    // The member's lock from the person passed in, as the list applies it (ownedPost reads it from the request).
    if (!postInScope(p.targets, user.scope)) throw notFound();
    const files = p.format === "text" ? [] : p.format === "video" || !p.items.length ? [p.media].filter(usable) : p.items.map((i) => i.media).filter(usable);
    const liveOn = p.targets.filter((t) => t.platformStatus === "published" && !t.practice && t.removeMode !== "deleted").map((t) => t.socialAccountId ?? defaults.get(t.platform) ?? "").filter(Boolean);
    return { kind: "p", id: k.id, card: postCard(p, p.targets, accts, defaults), files, postId: p.id, liveOn, ext: null, media: null };
  }
  if (k.kind === "x") {
    const x = await db.externalPost.findFirst({ where: { id: k.id, ownerId: user.id }, include: { socialAccount: true, _count: { select: { downloads: true, republishes: true } } } });
    if (!x) throw notFound();
    // A limited member reaches imports of their own accounts only (a removed account is nobody's scope).
    if (user.scope !== null && (!x.socialAccountId || !user.scope.includes(x.socialAccountId))) throw notFound();
    const files = await savedFiles(user.id, x);
    return { kind: "x", id: k.id, card: externalCard(x, accts), files, postId: null, liveOn: x.socialAccountId ? [x.socialAccountId] : [], ext: x, media: null };
  }
  const m = await ownedMedia(user.id, k.id).catch(() => {
    throw notFound();
  });
  // The same rule the list uses (libraryScope): a file the member's own library wouldn't show is not theirs to open.
  if (!usable(m) || !(await inLibraryView(user, m))) throw notFound();
  const [dl, rp] = await Promise.all([
    db.contentDownload.count({ where: { ownerId: user.id, mediaId: m.id, postId: null, externalPostId: null, status: "ok" } }),
    db.republishLink.count({ where: { ownerId: user.id, sourceMediaId: m.id } }),
  ]);
  return { kind: "m", id: k.id, card: uploadCard({ ...m, _exported: dl > 0, _republished: rp }), files: [m], postId: null, liveOn: [], ext: null, media: m };
}

async function withThumb(user: SessionUser, s: Source): Promise<VaultItem> {
  const card = { ...s.card };
  if (s.kind === "p") {
    const p = (await db.post.findFirst({ where: { id: s.postId, userId: user.id }, include: POST_INCLUDE })) as PostRow | null;
    if (p) card.thumb = await postThumb(p).catch(() => null);
  } else if (s.kind === "m") card.thumb = await previewUrl(s.media, "thumb").catch(() => null);
  return card;
}

const fileView = (key: string) => (m: Media) => ({
  id: m.id,
  name: m.originalFilename,
  kind: m.mimeType.startsWith("image/") ? ("image" as const) : isPdfMime(m.mimeType) ? ("document" as const) : ("video" as const),
  bytes: Number(m.sizeBytes ?? m.size),
  duration: m.duration,
  ready: m.status === "ready" || m.status === "uploaded",
  url: `/api/content-library/${key}/download?file=${m.id}`,
});

/* ---------------- duplicate warnings ---------------- */

/**
 * Why posting this item to each account may make a second copy. Warnings never stop anything: the person reads them
 * and goes on (or not). Three reasons: it is the account the item came from, it was republished there from the vault
 * before, or the same file is already live there.
 */
export async function duplicateWarnings(ownerId: string, s: Source, accountIds: string[]): Promise<DuplicateWarning[]> {
  if (!accountIds.length) return [];
  const out: DuplicateWarning[] = [];
  const add = (accountId: string, reason: DuplicateReason) => {
    if (!out.some((w) => w.accountId === accountId && w.reason === reason)) out.push({ accountId, reason, text: DUPLICATE_TEXT[reason] });
  };
  for (const a of accountIds) if (s.liveOn.includes(a)) add(a, "source_account");
  const links = await db.republishLink.findMany({
    where: { ownerId, ...(s.kind === "p" ? { sourcePostId: s.id } : s.kind === "x" ? { sourceExternalId: s.id } : { sourceMediaId: s.id }) },
    select: { accountIds: true, newPost: { select: { status: true } } },
  });
  for (const l of links) {
    let ids: unknown = [];
    try {
      ids = JSON.parse(l.accountIds);
    } catch {
      ids = [];
    }
    if (Array.isArray(ids)) for (const a of accountIds) if (ids.includes(a)) add(a, "republished_before");
  }
  const fileIds = s.files.map((f) => f.id);
  if (fileIds.length) {
    const live = await db.postTarget.findMany({
      where: {
        socialAccountId: { in: accountIds },
        platformStatus: "published",
        practice: false,
        OR: [{ removeMode: null }, { removeMode: { not: "deleted" } }],
        post: { userId: ownerId, OR: [{ mediaId: { in: fileIds } }, { items: { some: { mediaId: { in: fileIds } } } }] },
      },
      select: { socialAccountId: true },
    });
    for (const t of live) if (t.socialAccountId) add(t.socialAccountId, "already_live");
  }
  return out;
}

/* ---------------- detail ---------------- */

type Destination = { id: string; platform: Platform; username: string; displayName: string | null; avatar: string | null; state: string; mock: boolean; compat: Compat; warnings: DuplicateWarning[] };

/** GET /api/content-library/[id]: the item, its files, and how it fits each account this person can post to. */
export async function itemDetail(user: SessionUser, key: string) {
  const accounts = await vaultAccounts(user);
  const s = await loadSource(user, key, accounts);
  const item = await withThumb(user, s);
  const choices = (await composerChoices(user)).filter((a) => isPlatform(a.platform));
  const warnings = await duplicateWarnings(user.id, s, choices.map((a) => a.id));
  const files = s.files.length || item.mediaType === "text" ? s.files.length : item.mediaType === "carousel" ? 2 : 1;
  const src = { mediaType: item.mediaType, files, caption: item.caption, title: item.title, durationSec: item.durationSec, width: item.width, height: item.height };
  const destinations: Destination[] = choices.map((a) => ({
    id: a.id,
    platform: a.platform as Platform,
    username: a.username,
    displayName: a.displayName,
    avatar: a.avatar,
    state: a.status,
    mock: isPracticeAccount(a),
    compat: compatibility(a.platform as Platform, src),
    warnings: warnings.filter((w) => w.accountId === a.id),
  }));
  const platform = s.ext && isPlatform(s.ext.platform) ? s.ext.platform : null;
  return {
    item,
    files: s.files.map(fileView(key)),
    destinations,
    /** Imported posts: what the platform lets Outlly read, and whether the original can be saved now. */
    source: platform
      ? {
          platform,
          rule: IMPORT_RULES[platform],
          saved: s.files.length > 0,
          canSave: s.files.length === 0 && item.availability !== "unavailable" && item.mediaType !== "text" && s.ext!.socialAccount?.status === "connected",
          accountState: s.ext!.socialAccount ? s.ext!.socialAccount.status : "removed",
        }
      : null,
  };
}

/** What the detail sheet reads (the client imports the type only). */
export type ItemDetail = Awaited<ReturnType<typeof itemDetail>>;
export type VaultFile = ItemDetail["files"][number];
export type VaultDestination = ItemDetail["destinations"][number];

/* ---------------- downloads ---------------- */

const FETCH_MS = 80_000;
const fetchFailed = (platform: Platform) => new HttpError(502, `${PLATFORM_META[platform].name} didn't hand over the file just now. Try again in a minute.`, "FETCH_FAILED");

async function readAll(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * Read one original from the platform's file host. Every hop is checked before it is asked for, never after: a
 * redirect may only land on another of the platform's file hosts (MEDIA_HOSTS), so a moved file still arrives but a
 * CDN answer can never send Outlly's server at an address of its choosing.
 */
const MAX_HOPS = 4;
async function fetchOriginal(url: string): Promise<Response | null> {
  let at = safeMediaUrl(url);
  for (let hop = 0; at && hop < MAX_HOPS; hop++) {
    const r: Response | null = await fetch(at, { signal: AbortSignal.timeout(FETCH_MS), cache: "no-store", redirect: "manual" }).catch(() => null);
    if (!r) return null;
    if (r.status >= 300 && r.status < 400) {
      const to = r.headers.get("location");
      await r.body?.cancel().catch(() => {});
      at = to ? safeMediaUrl(new URL(to, at).toString()) : null;
      continue;
    }
    if (r.ok && r.body) return r;
    await r.body?.cancel().catch(() => {});
    return null;
  }
  return null;
}

/** Fetch one original from the platform's file host and store it as the studio's own Media (plan limits apply). */
async function keepFile(user: SessionUser, platform: Platform, f: FreshFile, name: string): Promise<Media> {
  const r = await fetchOriginal(f.url);
  if (!r || !r.body) throw fetchFailed(platform);
  if (f.kind === "video") return storeVideoStream(user, { filename: `${name}.mp4`, mime: "video/mp4", declared: Number(r.headers.get("content-length")) || 0, body: r.body });
  const bytes = await readAll(r.body, JPEG_MAX_BYTES);
  if (!bytes) throw new HttpError(413, "That photo is bigger than Outlly keeps (4 MB).", "FILE_TOO_BIG");
  return storeJpeg(user, { filename: `${name}.jpg`, bytes }).catch((e) => {
    if (e instanceof HttpError && e.status === 415) throw new HttpError(415, `${PLATFORM_META[platform].name} sent this photo in a format Outlly can't keep yet (it keeps JPEG photos).`, "FORMAT");
    throw e;
  });
}

type Saved = { status: "ok"; files: Media[] } | { status: "unavailable"; reason: string };

/** Save an imported post's original into Outlly, read fresh from the platform. Needs the rights confirmation. */
async function saveOriginal(user: SessionUser, s: Extract<Source, { kind: "x" }>): Promise<Saved> {
  if (s.files.length) return { status: "ok", files: s.files };
  const x = s.ext;
  const platform = x.platform as Platform;
  const actorId = realUserId(user);
  const note = (status: "unavailable" | "failed", reason: string) => db.contentDownload.create({ data: { ownerId: user.id, actorId, externalPostId: x.id, kind: "save_original", status, reason, rights: true } });
  if (x.mediaType === "text") return { status: "unavailable", reason: "This post is words only. Copy the caption instead." };
  if (!isPlatform(platform) || IMPORT_RULES[platform].file === "no") {
    const reason = isPlatform(platform) ? IMPORT_RULES[platform].note : "This platform doesn't share original files.";
    await note("unavailable", reason);
    return { status: "unavailable", reason };
  }
  const acct = x.socialAccount;
  if (!acct || acct.status !== "connected") throw new HttpError(409, acct ? `Reconnect ${acct.username} in Accounts first: ${PLATFORM_META[platform].name} hands over the file only to a connected account.` : "The account this came from was removed from Outlly, so the platform won't hand over the file.", "RECONNECT");
  let files: FreshFile[];
  try {
    files = await freshFiles(platform, await liveAccount(acct), { platformPostId: x.platformPostId, mediaType: x.mediaType });
  } catch (e) {
    const pe = asPublisherError(e);
    throw new HttpError(pe.code === "RATE_LIMITED" ? 429 : 502, syncMessage(pe.code, platform) ?? `${PLATFORM_META[platform].name} didn't answer.`, pe.code);
  }
  if (!files.length) {
    const reason = `${PLATFORM_META[platform].name} didn't share the original file of this post (it does that for some posts, for example Reels with licensed music). Upload your own copy to repost it.`;
    await db.externalPost.update({ where: { id: x.id }, data: { availability: "unavailable", availabilityReason: reason } });
    await note("unavailable", reason);
    return { status: "unavailable", reason };
  }
  const kept: Media[] = [];
  try {
    for (const [i, f] of files.entries()) kept.push(await keepFile(user, platform, f, `${platform}-${x.platformPostId}${files.length > 1 ? `-${i + 1}` : ""}`.replace(/[^\w.-]+/g, "_")));
  } catch (e) {
    // All or nothing: a carousel missing a slide is not the original.
    for (const m of kept) await purgeMedia(user.id, m.id).catch(() => {});
    await note("failed", e instanceof HttpError ? e.message : "The file didn't arrive.").catch(() => {});
    throw e;
  }
  // Two saves at once (a double tap) would each keep their own copy. The write only lands while the post still
  // points where it did when this save started; the loser drops its copy and hands over the one that won.
  const data = { savedMediaId: kept[0].id, savedFiles: JSON.stringify(kept.map((m) => m.id)), availability: "available" as const, availabilityReason: null };
  const claim = await db.externalPost.updateMany({ where: { id: x.id, savedMediaId: x.savedMediaId }, data });
  if (!claim.count) {
    const won = await db.externalPost.findUnique({ where: { id: x.id }, select: { savedMediaId: true, savedFiles: true } });
    const theirs = won ? await savedFiles(user.id, won) : [];
    if (theirs.length) {
      for (const m of kept) await purgeMedia(user.id, m.id).catch(() => {});
      return { status: "ok", files: theirs };
    }
    await db.externalPost.update({ where: { id: x.id }, data });
  }
  for (const m of kept) await db.contentDownload.create({ data: { ownerId: user.id, actorId, externalPostId: x.id, mediaId: m.id, kind: "save_original", status: "ok", rights: true, bytes: m.sizeBytes ?? BigInt(m.size) } });
  return { status: "ok", files: kept };
}

export type DownloadKind = "original" | "save_original" | "caption";

/**
 * POST /api/content-library/[id]/download. `original` hands over the file links (an imported post is saved into
 * Outlly first, which needs `rights`); `save_original` only saves it; `caption` gives the words as text. Every
 * attempt is logged, including the ones that found no file.
 */
export async function downloadItem(user: SessionUser, key: string, b: { kind: DownloadKind; rights?: boolean }) {
  const s = await loadSource(user, key);
  const actorId = realUserId(user);
  const where = { postId: s.kind === "p" ? s.id : null, externalPostId: s.kind === "x" ? s.id : null };
  if (b.kind === "caption") {
    const text = [s.card.title && s.card.title !== s.card.caption ? s.card.title : null, s.card.caption].filter(Boolean).join("\n\n");
    if (!text) throw new HttpError(404, "This item has no caption.", "NO_CAPTION");
    await db.contentDownload.create({ data: { ownerId: user.id, actorId, ...where, mediaId: s.kind === "m" ? s.id : null, kind: "caption", status: "ok", rights: !!b.rights } });
    return { status: "ok" as const, kind: "caption" as const, text, filename: `${key}-caption.txt` };
  }
  if (s.kind === "x") {
    if (!b.rights) throw new HttpError(400, "Confirm you own this content or may reuse it first.", "RIGHTS");
    const saved = await saveOriginal(user, s);
    if (saved.status === "unavailable") return { status: "unavailable" as const, kind: b.kind, reason: saved.reason };
    if (b.kind === "save_original") return { status: "ok" as const, kind: b.kind, files: saved.files.map(fileView(key)) };
    for (const m of saved.files) await db.contentDownload.create({ data: { ownerId: user.id, actorId, ...where, mediaId: m.id, kind: "original", status: "ok", rights: true, bytes: m.sizeBytes ?? BigInt(m.size) } });
    return { status: "ok" as const, kind: b.kind, files: saved.files.map(fileView(key)) };
  }
  if (b.kind === "save_original") throw new HttpError(400, "This one is already stored in Outlly.", "ALREADY_STORED");
  if (!s.files.length) {
    const reason = s.card.mediaType === "text" ? "This post is words only. Copy the caption instead." : "The file of this post is no longer in Outlly.";
    await db.contentDownload.create({ data: { ownerId: user.id, actorId, ...where, kind: "original", status: "unavailable", reason, rights: !!b.rights } });
    return { status: "unavailable" as const, kind: b.kind, reason };
  }
  for (const m of s.files) await db.contentDownload.create({ data: { ownerId: user.id, actorId, ...where, mediaId: m.id, kind: "original", status: "ok", rights: !!b.rights, bytes: m.sizeBytes ?? BigInt(m.size) } });
  return { status: "ok" as const, kind: b.kind, files: s.files.map(fileView(key)) };
}

/** GET /api/content-library/[id]/download?file=<mediaId>: one of the item's own files, streamed as an attachment. */
export async function itemFile(user: SessionUser, key: string, mediaId: string) {
  const s = await loadSource(user, key);
  const m = s.files.find((f) => f.id === mediaId);
  if (!m) throw new HttpError(404, "That file isn't part of this item.", "NOT_FOUND");
  const r = await storage.read(m.storageKey).catch(() => null);
  if (!r) throw new HttpError(404, "That file is gone from storage.", "NO_MEDIA");
  return { stream: Readable.toWeb(r.stream) as ReadableStream, size: r.size, filename: m.originalFilename || `${m.id}`, mimeType: m.mimeType };
}

/* ---------------- republish ---------------- */

/**
 * POST /api/content-library/[id]/republish: one new draft in the normal composer, holding every account that was
 * picked (several on the same platform is fine since R1492). Nothing is published here. Imported posts need the
 * rights confirmation and their original in Outlly (saved now if it isn't yet). Duplicate warnings come back as a
 * 409 until `ack` is sent.
 */
export async function republish(user: SessionUser, key: string, b: { accountIds: string[]; rights?: boolean; ack?: boolean }) {
  const s = await loadSource(user, key);
  if (s.kind === "x" && !b.rights) throw new HttpError(400, "Confirm you own this content or may reuse it first.", "RIGHTS");
  const choices = await composerChoices(user);
  const picked = [...new Set(b.accountIds)].map((id) => choices.find((a) => a.id === id));
  if (!picked.length) throw new HttpError(400, "Pick at least one account.", "NO_ACCOUNTS");
  if (picked.some((a) => !a || !isPlatform(a.platform))) throw new HttpError(403, "That account isn't one you can post to here.", "ROLE");
  const accts = picked as SocialAccount[];
  let files = s.files;
  if (s.kind === "x" && s.card.mediaType !== "text" && !files.length) {
    const saved = await saveOriginal(user, s);
    if (saved.status === "unavailable") throw new HttpError(409, saved.reason, "NO_FILE");
    files = saved.files;
  }
  if (s.card.mediaType !== "text" && !files.length) throw new HttpError(409, "The file of this post is no longer in Outlly. Upload it again to repost it.", "NO_FILE");
  const mediaType = s.card.mediaType === "carousel" && files.length < 2 ? (files[0]?.mimeType.startsWith("image/") ? "image" : "video") : s.card.mediaType;
  const format = republishFormat(mediaType, files.length);
  const off = accts.find((a) => !supportsFormat(a.platform as Platform, format));
  if (off) throw new HttpError(400, `${PLATFORM_META[off.platform as Platform].name} can't take this kind of post. Untick it and try again.`, "FORMAT_UNSUPPORTED");
  const warnings = await duplicateWarnings(user.id, { ...s, files }, accts.map((a) => a.id));
  if (warnings.length && !b.ack) throw new HttpError(409, "Some of these accounts may get a second copy. Check the warnings and confirm to go on.", "DUPLICATE", { warnings });
  const copy = { caption: s.card.caption, title: s.card.title };
  const dests = republishDestinations(accts.map((a) => ({ id: a.id, platform: a.platform as Platform })));
  const { post } = await savePost(user, {
    mediaId: files[0]?.id ?? null,
    format,
    ...(format === "video" || format === "text" ? {} : { items: files.map((f) => ({ mediaId: f.id })) }),
    title: s.card.title?.slice(0, 200) ?? null,
    targets: dests.map((d) => ({ platform: d.platform, accountIds: d.accountIds, ...adaptCopy(d.platform, copy) })),
    adaptedFromPostId: s.kind === "p" ? s.id : null,
  });
  const accountIds = dests.flatMap((d) => d.accountIds);
  await db.republishLink.create({
    data: {
      ownerId: user.id,
      actorId: realUserId(user),
      sourcePostId: s.kind === "p" ? s.id : null,
      sourceExternalId: s.kind === "x" ? s.id : null,
      sourceMediaId: s.kind === "m" ? s.id : (files[0]?.id ?? null),
      newPostId: post.id,
      accountIds: JSON.stringify(accountIds),
      duplicateAck: warnings.length > 0,
      rights: !!b.rights,
    },
  });
  return { drafts: [{ postId: post.id, href: `/create?post=${post.id}`, accountIds }], warnings };
}

/* ---------------- history ---------------- */

export type HistoryEvent = { at: string; type: "created" | "published" | "imported" | "saved" | "downloaded" | "caption" | "unavailable" | "republished" | "republished_from"; text: string; href: string | null };

/** GET /api/content-library/[id]/history: what happened to this item, newest first. */
export async function itemHistory(user: SessionUser, key: string): Promise<HistoryEvent[]> {
  const s = await loadSource(user, key);
  const out: HistoryEvent[] = [];
  const by = s.kind === "p" ? { postId: s.id } : s.kind === "x" ? { externalPostId: s.id } : { mediaId: s.id, postId: null, externalPostId: null };
  const [downloads, links] = await Promise.all([
    db.contentDownload.findMany({ where: { ownerId: user.id, ...by }, orderBy: { createdAt: "desc" }, take: 50 }),
    db.republishLink.findMany({ where: { ownerId: user.id, ...(s.kind === "p" ? { sourcePostId: s.id } : s.kind === "x" ? { sourceExternalId: s.id } : { sourceMediaId: s.id }) }, include: { newPost: { select: { id: true, status: true } } }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  for (const d of downloads) {
    const type = d.status !== "ok" ? "unavailable" : d.kind === "caption" ? "caption" : d.kind === "save_original" ? "saved" : "downloaded";
    const text = d.status !== "ok" ? `No file: ${d.reason ?? "the platform didn't share it."}` : d.kind === "caption" ? "Caption copied" : d.kind === "save_original" ? "Original saved to Outlly" : "Original downloaded";
    out.push({ at: d.createdAt.toISOString(), type, text, href: null });
  }
  for (const l of links) out.push({ at: l.createdAt.toISOString(), type: "republished", text: `Draft made for ${countOf(l.accountIds)} (${l.newPost.status})`, href: `/create?post=${l.newPost.id}` });
  if (s.kind === "p") {
    const p = await db.post.findFirst({ where: { id: s.id, userId: user.id }, select: { createdAt: true, publishedAt: true, republishedFrom: { select: { createdAt: true, sourcePostId: true, sourceExternalId: true } } } });
    if (p) {
      out.push({ at: p.createdAt.toISOString(), type: "created", text: "Created in Outlly", href: null });
      if (p.publishedAt) out.push({ at: p.publishedAt.toISOString(), type: "published", text: "Published through Outlly", href: s.card.url });
      const f = p.republishedFrom;
      if (f) out.push({ at: f.createdAt.toISOString(), type: "republished_from", text: "Made from a Content Vault item", href: f.sourcePostId ? `/content/vault?item=p_${f.sourcePostId}` : f.sourceExternalId ? `/content/vault?item=x_${f.sourceExternalId}` : null });
    }
  } else if (s.kind === "x") {
    out.push({ at: s.ext.importedAt.toISOString(), type: "imported", text: `Imported from ${PLATFORM_META[s.ext.platform as Platform]?.name ?? s.ext.platform}`, href: null });
    if (s.ext.publishedAt) out.push({ at: s.ext.publishedAt.toISOString(), type: "published", text: `Posted on ${PLATFORM_META[s.ext.platform as Platform]?.name ?? s.ext.platform}`, href: s.ext.permalink });
  } else out.push({ at: s.media.createdAt.toISOString(), type: "created", text: "Uploaded to Outlly", href: null });
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

function countOf(raw: string) {
  try {
    const v = JSON.parse(raw) as unknown;
    const n = Array.isArray(v) ? v.length : 0;
    return n === 1 ? "1 account" : `${n} accounts`;
  } catch {
    return "its accounts";
  }
}

/* ---------------- covers ---------------- */

/** Meta's file links carry their own expiry (`oe`, hex seconds). A link within an hour of it is read again. */
export function cdnExpired(url: string, now = Date.now()): boolean | null {
  try {
    const oe = new URL(url).searchParams.get("oe");
    if (!oe || !/^[0-9a-f]{6,10}$/i.test(oe)) return null;
    return parseInt(oe, 16) * 1000 - now < 3_600_000;
  } catch {
    return null;
  }
}

/** GET /api/content-library/[id]/thumb: where the imported post's cover is right now, or null (the card shows a placeholder). */
export async function thumbFor(user: SessionUser, key: string): Promise<string | null> {
  const k = parseItemKey(key);
  if (!k || k.kind !== "x") throw notFound();
  const x = await db.externalPost.findFirst({ where: { id: k.id, ownerId: user.id }, include: { socialAccount: true } });
  if (!x || (user.scope !== null && (!x.socialAccountId || !user.scope.includes(x.socialAccountId)))) throw notFound();
  if (!x.thumbUrl) return null;
  const expired = cdnExpired(x.thumbUrl);
  const stale = expired ?? thumbStale(x.platform, x.thumbAt);
  if (!stale) return x.thumbUrl;
  const acct = x.socialAccount;
  if (!acct || acct.status !== "connected" || !isPlatform(x.platform)) return expired ? null : x.thumbUrl;
  const fresh = await liveAccount(acct)
    .then((ctx) => freshThumb(x.platform as Platform, ctx, { platformPostId: x.platformPostId, mediaType: x.mediaType }))
    .catch(() => undefined);
  if (fresh === undefined) return expired ? null : x.thumbUrl; // the platform didn't answer: try again on the next load
  await db.externalPost.update({ where: { id: x.id }, data: { thumbUrl: fresh, thumbAt: new Date() } });
  return fresh;
}

export type DownloadResult = Awaited<ReturnType<typeof downloadItem>>;
export type RepublishResult = Awaited<ReturnType<typeof republish>>;
