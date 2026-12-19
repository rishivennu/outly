import "server-only";
import type { ExternalPost, Media, Post, PostTarget } from "@prisma/client";
import { db } from "../db";
import { isPlatform, type Platform } from "../domain";
import { isPracticeAccount } from "../social/registry";
import { coverPreviewUrl, previewUrl } from "../media/preview";
import { libraryScope } from "../media/library-core";
import { isPdfMime } from "../formats";
import { listWorkspaces } from "../workspaces";
import { baseScopeOf, visibleWorkspaces } from "../workspaces-core";
import type { Scope } from "../profiles-core";
import { syncViews } from "./sync";
import { IMPORT_RULES, importable, readMetrics, sortItems, VAULT_PAGE, VAULT_SCAN_MAX, type AccountState, type SyncView, type VaultAccountRef, type VaultItem, type VaultMediaType, type VaultQuery } from "./core";

/*
 * R1495: the Content Vault list. Three kinds of rows side by side, each read with its own lock:
 *  - Outlly posts (Post), under the member's account scope like the Content library (lib/posts/library.ts);
 *  - posts read from an account's own history (ExternalPost), only for accounts this person may see, and never one
 *    Outlly published itself (that one shows as the Outlly post);
 *  - uploads never used in a post (Media), under the media library's workspace rule, and only when no account is
 *    picked (an upload belongs to no account).
 * Picking accounts narrows every source to exactly those accounts: one account's view never shows another's posts.
 * Each source reads at most VAULT_SCAN_MAX rows; the merged list is sorted and paged here, and only the page's
 * covers are linked.
 */

export type VaultUser = { id: string; scope: Scope; baseScope?: Scope; actor: { id: string } | null; ws?: { key: string } | null };

export type VaultAccount = {
  /** The SocialAccount id; "rm..." for an account removed from Outlly after its posts were imported. */
  id: string;
  platform: Platform;
  username: string;
  displayName: string | null;
  avatar: string | null;
  state: AccountState;
  mock: boolean;
  importable: boolean;
  note: string;
  isDefault: boolean;
  sync: SyncView | null;
};

export type VaultList = { items: VaultItem[]; total: number; truncated: boolean; nextOffset: number | null };

/* ---------------- accounts ---------------- */

const stateOf = (status: string): AccountState => (status === "connected" ? "connected" : status === "disconnected" ? "disconnected" : "needs_reconnect");

/** A stable key for a removed account's imports: the same platform and handle always give the same key. */
export function removedKey(platform: string, label: string) {
  let h = 0x811c9dc5;
  for (const ch of `${platform}:${label}`) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `rm${h.toString(36)}`;
}

/**
 * The switcher's accounts: every account this person may see, oldest first. A disconnected account is listed while it
 * still has posts here (imported, or published through Outlly). Removed accounts with imports are listed for the owner
 * and full-access members only: a limited member's scope names accounts, and a removed one is no longer any of them.
 */
export async function vaultAccounts(user: Pick<VaultUser, "id" | "scope">): Promise<VaultAccount[]> {
  const [rows, gone] = await Promise.all([
    db.socialAccount.findMany({
      where: { userId: user.id, ...(user.scope ? { id: { in: user.scope } } : {}), OR: [{ status: { not: "disconnected" } }, { externalPosts: { some: {} } }, { targets: { some: { platformStatus: "published" } } }] },
      orderBy: { createdAt: "asc" },
      select: { id: true, platform: true, username: true, displayName: true, avatar: true, status: true, platformUserId: true },
    }),
    user.scope === null ? db.externalPost.groupBy({ by: ["platform", "accountLabel"], where: { ownerId: user.id, socialAccountId: null }, _count: { _all: true } }) : Promise.resolve([]),
  ]);
  const live = rows.filter((r) => isPlatform(r.platform)).map((r) => ({ ...r, platform: r.platform as Platform }));
  const syncs = await syncViews(user.id, live);
  const defaults = defaultAccounts(live);
  const out: VaultAccount[] = live.map((r) => {
    const mock = isPracticeAccount(r);
    return {
      id: r.id,
      platform: r.platform,
      username: r.username,
      displayName: r.displayName,
      avatar: r.avatar,
      state: stateOf(r.status),
      mock,
      importable: importable(r.platform) && !mock,
      note: mock ? "A practice account has no posts of its own to import." : IMPORT_RULES[r.platform].note,
      isDefault: defaults.get(r.platform) === r.id,
      sync: syncs.find((s) => s.accountId === r.id) ?? null,
    };
  });
  for (const g of gone) {
    if (!isPlatform(g.platform)) continue;
    out.push({ id: removedKey(g.platform, g.accountLabel), platform: g.platform, username: g.accountLabel, displayName: null, avatar: null, state: "removed", mock: false, importable: false, note: "This account was removed from Outlly. What was imported from it stays here.", isDefault: false, sync: null });
  }
  return out;
}

/** The account each platform's untied destinations went out on: its first connected account, as lib/profiles.ts has it. */
function defaultAccounts(rows: { id: string; platform: string; status: string }[]) {
  const m = new Map<string, string>();
  for (const r of rows) if (r.status === "connected" && !m.has(r.platform)) m.set(r.platform, r.id);
  for (const r of rows) if (r.status !== "disconnected" && !m.has(r.platform)) m.set(r.platform, r.id);
  return m;
}

/* ---------------- rows to cards ---------------- */

export type PostRow = Post & {
  targets: Pick<PostTarget, "id" | "platform" | "socialAccountId" | "caption" | "title" | "description" | "platformStatus" | "platformUrl" | "removeMode" | "practice" | "publishedAt">[];
  media: Media | null;
  items: { media: Media }[];
  _count: { items: number; vaultDownloads: number; republishedTo: number };
};
export const POST_INCLUDE = {
  targets: { select: { id: true, platform: true, socialAccountId: true, caption: true, title: true, description: true, platformStatus: true, platformUrl: true, removeMode: true, practice: true, publishedAt: true } },
  media: true,
  items: { include: { media: true }, orderBy: { position: "asc" as const }, take: 1 },
  _count: { select: { items: true, vaultDownloads: true, republishedTo: true } },
};

const POST_STATUSES = ["published", "partial", "scheduled", "draft", "publishing", "failed"] as const;

export function postMediaType(p: Pick<Post, "format">, file: Pick<Media, "mimeType"> | null): VaultMediaType {
  if (p.format === "carousel") return "carousel";
  if (p.format === "text") return "text";
  if (p.format === "document") return "document";
  if (p.format === "photo") return "image";
  if (p.format === "story") return file?.mimeType.startsWith("image/") ? "image" : "video";
  return "video";
}

type AcctLite = Pick<VaultAccount, "id" | "platform" | "username" | "state">;
const refOf = (id: string | null, platform: Platform, accts: Map<string, AcctLite>, defaults: Map<string, string>): VaultAccountRef => {
  const a = accts.get(id ?? defaults.get(platform) ?? "");
  return a ? { id: id ? a.id : null, platform, label: a.username, state: a.state } : { id, platform, label: "", state: id ? "removed" : "connected" };
};

/** One Outlly post as a card. `shown` = the destinations under the current account pick (all of them when none is). */
export function postCard(p: PostRow, shown: PostRow["targets"], accts: Map<string, AcctLite>, defaults: Map<string, string>): VaultItem {
  const file = p.media ?? p.items[0]?.media ?? null;
  const live = p.targets.filter((t) => t.platformStatus === "published" && !t.practice);
  const removed = live.length > 0 && live.every((t) => t.removeMode === "deleted");
  const words = shown.find((t) => (t.caption ?? t.description ?? "").trim());
  const status = removed ? "removed" : ((POST_STATUSES as readonly string[]).includes(p.status) ? p.status : "draft") as VaultItem["status"];
  const date = p.publishedAt ?? p.scheduledAt ?? p.updatedAt;
  return {
    key: `p_${p.id}`,
    source: "outlly",
    status,
    mediaType: postMediaType(p, file),
    platforms: [...new Set(shown.map((t) => t.platform).filter(isPlatform))],
    accounts: shown.filter((t) => isPlatform(t.platform)).map((t) => refOf(t.socialAccountId, t.platform as Platform, accts, defaults)),
    caption: words ? (words.caption?.trim() || words.description?.trim() || null) : null,
    title: p.title?.trim() || shown.find((t) => t.title?.trim())?.title?.trim() || null,
    date: date.toISOString(),
    dateKind: p.publishedAt ? "published" : p.scheduledAt ? "scheduled" : "edited",
    thumb: null,
    url: shown.find((t) => t.platformStatus === "published" && !t.practice && t.platformUrl && t.removeMode !== "deleted")?.platformUrl ?? null,
    views: null,
    likes: null,
    comments: null,
    exported: p._count.vaultDownloads > 0,
    republished: p._count.republishedTo,
    availability: p.format === "text" || file ? "stored" : "unavailable",
    availabilityReason: p.format === "text" || file ? null : "The file of this post is no longer in Outlly.",
    durationSec: file?.duration ?? null,
    width: file?.width ?? null,
    height: file?.height ?? null,
  };
}
export const postThumb = (p: PostRow) => {
  const file = p.media ?? p.items[0]?.media ?? null;
  if (p.coverKey) return coverPreviewUrl(p.id, p.coverKey);
  return file && !isPdfMime(file.mimeType) ? previewUrl(file, "thumb") : Promise.resolve(null);
};

export type ExternalRow = ExternalPost & { _count: { downloads: number; republishes: number } };
export function externalCard(x: ExternalRow, accts: Map<string, AcctLite>): VaultItem {
  const m = readMetrics(x.metrics);
  const platform = x.platform as Platform;
  const a = x.socialAccountId ? accts.get(x.socialAccountId) : undefined;
  const ref: VaultAccountRef = x.socialAccountId
    ? { id: x.socialAccountId, platform, label: a?.username ?? x.accountLabel, state: a?.state ?? "disconnected" }
    : { id: removedKey(platform, x.accountLabel), platform, label: x.accountLabel, state: "removed" };
  const saved = !!x.savedMediaId;
  return {
    key: `x_${x.id}`,
    source: "external",
    status: "imported",
    mediaType: (["video", "image", "carousel", "text"].includes(x.mediaType) ? x.mediaType : "image") as VaultMediaType,
    platforms: [platform],
    accounts: [ref],
    caption: x.caption,
    title: x.title,
    date: x.publishedAt?.toISOString() ?? null,
    dateKind: "published",
    thumb: x.thumbUrl ? `/api/content-library/x_${x.id}/thumb` : null,
    url: x.permalink,
    views: m.views ?? null,
    likes: m.likes ?? null,
    comments: m.comments ?? null,
    exported: x._count.downloads > 0,
    republished: x._count.republishes,
    availability: saved ? "stored" : (x.availability as VaultItem["availability"]),
    availabilityReason: saved ? null : x.availabilityReason,
    durationSec: x.durationSec,
    width: x.width,
    height: x.height,
  };
}

export type UploadRow = Media & { _exported: boolean; _republished: number };
export function uploadCard(m: UploadRow): VaultItem {
  const image = m.mimeType.startsWith("image/");
  return {
    key: `m_${m.id}`,
    source: "upload",
    status: "unused",
    mediaType: image ? "image" : isPdfMime(m.mimeType) ? "document" : "video",
    platforms: [],
    accounts: [],
    caption: null,
    title: m.originalFilename,
    date: m.createdAt.toISOString(),
    dateKind: "uploaded",
    thumb: null,
    url: null,
    views: null,
    likes: null,
    comments: null,
    exported: m._exported,
    republished: m._republished,
    availability: "stored",
    availabilityReason: null,
    durationSec: m.duration,
    width: m.width,
    height: m.height,
  };
}

/* ---------------- the list ---------------- */

// Case-insensitive search: Postgres needs `mode`, SQLite's LIKE already ignores ASCII case (and rejects `mode`).
const ci = (process.env.DATABASE_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {};
const LISTED = { deletedAt: null, originalGoneAt: null, status: { notIn: ["failed", "uploading"] }, NOT: { storageKey: { startsWith: "sample/" } } };
const range = (q: VaultQuery) => (q.from || q.to ? { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } : null);

/** Sums of stored increases per destination (R1485: a negative row counts as nothing). */
async function sums(targetIds: string[], key: "views" | "likes" | "comments"): Promise<Map<string, number>> {
  if (!targetIds.length) return new Map();
  const targetId = { in: targetIds };
  if (key === "views") return new Map((await db.targetMetric.groupBy({ by: ["targetId"], where: { targetId, views: { gt: 0 } }, _sum: { views: true } })).map((r) => [r.targetId, r._sum.views ?? 0]));
  if (key === "likes") return new Map((await db.targetMetric.groupBy({ by: ["targetId"], where: { targetId, likes: { gt: 0 } }, _sum: { likes: true } })).map((r) => [r.targetId, r._sum.likes ?? 0]));
  return new Map((await db.targetMetric.groupBy({ by: ["targetId"], where: { targetId, comments: { gt: 0 } }, _sum: { comments: true } })).map((r) => [r.targetId, r._sum.comments ?? 0]));
}

export async function vaultList(user: VaultUser, q: VaultQuery, accountList?: VaultAccount[]): Promise<VaultList> {
  const accounts = accountList ?? (await vaultAccounts(user));
  const narrowed = !!q.accounts || !!q.platform;
  let picked = accounts;
  if (q.accounts) {
    const want = new Set(q.accounts);
    picked = picked.filter((a) => want.has(a.id));
  }
  if (q.platform) picked = picked.filter((a) => a.platform === q.platform);
  const empty: VaultList = { items: [], total: 0, truncated: false, nextOffset: null };
  // A pick that names nothing this person may see shows nothing, never everything.
  if (narrowed && !picked.length) return empty;
  const ids = picked.filter((a) => a.state !== "removed").map((a) => a.id);
  const gone = picked.filter((a) => a.state === "removed");
  const accts = new Map<string, AcctLite>(accounts.map((a) => [a.id, a]));
  const defaults = new Map(accounts.filter((a) => a.isDefault).map((a) => [a.platform as string, a.id]));
  const defaultPicked = [...new Set(picked.filter((a) => a.isDefault).map((a) => a.platform))];
  const asc = q.sort === "oldest";
  const when = range(q);
  const s = q.q ? { contains: q.q, ...ci } : null;
  const f = q.filter;
  const wantOutlly = f !== "external" && (!narrowed || ids.length > 0);
  const wantExternal = ["all", "external", "exported", "video", "image", "carousel"].includes(f);
  const wantUploads = !narrowed && ["all", "draft", "exported", "video", "image"].includes(f);

  /* Outlly posts */
  const pickedTargets = narrowed ? { OR: [{ socialAccountId: { in: ids } }, ...defaultPicked.map((p) => ({ socialAccountId: null, platform: p }))] } : null;
  const inPick = (t: { socialAccountId: string | null; platform: string }) => !narrowed || (t.socialAccountId ? ids.includes(t.socialAccountId) : defaultPicked.includes(t.platform as Platform));
  const postAnd: Record<string, unknown>[] = [];
  // A member never sees a post that also goes to an account outside their scope (lib/profiles-core postAccountWhere).
  if (user.scope !== null) postAnd.push({ targets: { some: { socialAccountId: { in: user.scope } }, none: { socialAccountId: { notIn: user.scope } } } });
  if (pickedTargets) postAnd.push({ targets: { some: pickedTargets } });
  if (f === "outlly") postAnd.push({ status: { in: ["published", "partial"] } });
  if (f === "scheduled") postAnd.push({ status: "scheduled" });
  if (f === "draft") postAnd.push({ status: "draft" });
  if (f === "exported") postAnd.push({ vaultDownloads: { some: {} } });
  if (f === "video") postAnd.push({ format: { in: ["video", "story"] } });
  if (f === "image") postAnd.push({ format: { in: ["photo", "story"] } });
  if (f === "carousel") postAnd.push({ format: "carousel" });
  if (s) postAnd.push({ OR: [{ title: s }, { story: s }, { hook: s }, { targets: { some: { OR: [{ title: s }, { caption: s }, { description: s }] } } }] });
  if (when) postAnd.push({ OR: [{ publishedAt: when }, { publishedAt: null, scheduledAt: when }, { publishedAt: null, scheduledAt: null, updatedAt: when }] });
  const postsP = wantOutlly
    ? (db.post.findMany({ where: { userId: user.id, archivedAt: null, AND: postAnd }, include: POST_INCLUDE, orderBy: [{ updatedAt: asc ? "asc" : "desc" }, { id: "asc" }], take: VAULT_SCAN_MAX + 1 }) as Promise<PostRow[]>)
    : Promise.resolve([] as PostRow[]);

  /* imported posts */
  const extAnd: Record<string, unknown>[] = [];
  if (user.scope !== null) extAnd.push({ socialAccountId: { in: user.scope } });
  if (narrowed) extAnd.push({ OR: [...(ids.length ? [{ socialAccountId: { in: ids } }] : []), ...gone.map((g) => ({ socialAccountId: null, platform: g.platform, accountLabel: g.username }))] });
  if (f === "exported") extAnd.push({ downloads: { some: {} } });
  if (f === "video" || f === "image" || f === "carousel") extAnd.push({ mediaType: f });
  if (s) extAnd.push({ OR: [{ caption: s }, { title: s }] });
  if (when) extAnd.push({ publishedAt: when });
  const extP = wantExternal
    ? (db.externalPost.findMany({ where: { ownerId: user.id, outllyTargetId: null, AND: extAnd }, include: { _count: { select: { downloads: true, republishes: true } } }, orderBy: [{ publishedAt: asc ? "asc" : "desc" }, { id: "asc" }], take: VAULT_SCAN_MAX + 1 }) as Promise<ExternalRow[]>)
    : Promise.resolve([] as ExternalRow[]);

  /* unused uploads */
  const uploadsP = wantUploads ? unusedUploads(user, q, s, when, asc) : Promise.resolve([] as UploadRow[]);

  const [posts, exts, uploads] = await Promise.all([postsP, extP, uploadsP]);
  const truncated = posts.length > VAULT_SCAN_MAX || exts.length > VAULT_SCAN_MAX || uploads.length > VAULT_SCAN_MAX;
  const shownOf = new Map(posts.slice(0, VAULT_SCAN_MAX).map((p) => [p.id, p.targets.filter(inPick)]));
  const cards: VaultItem[] = [];
  const thumbs = new Map<string, () => Promise<string | null>>();
  for (const p of posts.slice(0, VAULT_SCAN_MAX)) {
    const c = postCard(p, shownOf.get(p.id)!, accts, defaults);
    if ((f === "video" || f === "image") && c.mediaType !== f) continue;
    cards.push(c);
    thumbs.set(c.key, () => postThumb(p));
  }
  for (const x of exts.slice(0, VAULT_SCAN_MAX)) cards.push(externalCard(x, accts));
  for (const m of uploads.slice(0, VAULT_SCAN_MAX)) {
    const c = uploadCard(m);
    if ((f === "video" || f === "image") && c.mediaType !== f) continue;
    cards.push(c);
    thumbs.set(c.key, () => previewUrl(m, "thumb"));
  }

  // Views of Outlly posts, from the destinations under the pick only (never practice runs).
  const targetOf = new Map<string, string>();
  for (const p of posts.slice(0, VAULT_SCAN_MAX)) for (const t of shownOf.get(p.id)!) if (!t.practice) targetOf.set(t.id, `p_${p.id}`);
  const addUp = (m: Map<string, number>) => {
    const out = new Map<string, number>();
    for (const [tid, n] of m) {
      const k = targetOf.get(tid)!;
      out.set(k, (out.get(k) ?? 0) + n);
    }
    return out;
  };
  const published = (c: VaultItem) => c.source === "outlly" && (c.status === "published" || c.status === "partial" || c.status === "removed");
  if (q.sort === "performance") {
    const v = addUp(await sums([...targetOf.keys()], "views"));
    for (const c of cards) if (published(c)) c.views = v.get(c.key) ?? null;
  }
  const sorted = sortItems(cards, q.sort);
  const page = sorted.slice(q.offset, q.offset + VAULT_PAGE);
  const pageTargets = [...targetOf.entries()].filter(([, k]) => page.some((c) => c.key === k)).map(([t]) => t);
  const [views, likes, comments] = await Promise.all([q.sort === "performance" ? null : sums(pageTargets, "views"), sums(pageTargets, "likes"), sums(pageTargets, "comments")]);
  const vs = views ? addUp(views) : null;
  const ls = addUp(likes);
  const cs = addUp(comments);
  await Promise.all(
    page.map(async (c) => {
      if (published(c)) {
        // A number Outlly has not collected yet is left out, never shown (or sorted) as a real 0.
        if (vs) c.views = vs.get(c.key) ?? null;
        c.likes = ls.get(c.key) ?? null;
        c.comments = cs.get(c.key) ?? null;
      }
      const t = thumbs.get(c.key);
      if (t) c.thumb = await t().catch(() => null);
    }),
  );
  return { items: page, total: sorted.length, truncated, nextOffset: q.offset + VAULT_PAGE < sorted.length ? q.offset + VAULT_PAGE : null };
}

/** Uploads no post uses and no imported post was saved as, under the media library's workspace rule. */
async function unusedUploads(user: VaultUser, q: VaultQuery, s: Record<string, unknown> | null, when: Record<string, Date> | null, asc: boolean): Promise<UploadRow[]> {
  const base = baseScopeOf(user);
  const visible = base === null ? null : visibleWorkspaces(await listWorkspaces(user.id), base).map((w) => w.key);
  const and: Record<string, unknown>[] = [libraryScope({ active: user.ws?.key ?? null, visible, me: user.actor?.id ?? user.id })];
  if (q.filter === "image") and.push({ mimeType: { startsWith: "image/" } });
  if (q.filter === "video") and.push({ NOT: { mimeType: { startsWith: "image/" } } });
  if (s) and.push({ originalFilename: s });
  if (when) and.push({ createdAt: when });
  // Every saved original of an imported post shows on that post's card (a carousel's other slides too), not here.
  const saved = await db.contentDownload.findMany({ where: { ownerId: user.id, kind: "save_original", status: "ok", externalPostId: { not: null }, mediaId: { not: null } }, select: { mediaId: true }, distinct: ["mediaId"] });
  if (saved.length) and.push({ id: { notIn: saved.map((d) => d.mediaId!) } });
  let exported: Set<string> | null = null;
  if (q.filter === "exported") {
    const d = await db.contentDownload.findMany({ where: { ownerId: user.id, postId: null, externalPostId: null, mediaId: { not: null }, status: "ok" }, select: { mediaId: true }, distinct: ["mediaId"], take: VAULT_SCAN_MAX });
    exported = new Set(d.map((x) => x.mediaId!));
    if (!exported.size) return [];
    and.push({ id: { in: [...exported] } });
  }
  const rows = await db.media.findMany({
    where: { userId: user.id, ...LISTED, posts: { none: {} }, postItems: { none: {} }, vaultOriginals: { none: {} }, AND: and },
    orderBy: [{ createdAt: asc ? "asc" : "desc" }, { id: "asc" }],
    take: VAULT_SCAN_MAX + 1,
  });
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [dl, rp] = await Promise.all([
    exported ? Promise.resolve(null) : db.contentDownload.findMany({ where: { ownerId: user.id, mediaId: { in: ids }, postId: null, externalPostId: null, status: "ok" }, select: { mediaId: true }, distinct: ["mediaId"] }),
    db.republishLink.groupBy({ by: ["sourceMediaId"], where: { ownerId: user.id, sourceMediaId: { in: ids } }, _count: { _all: true } }),
  ]);
  const ex = exported ?? new Set((dl ?? []).map((d) => d.mediaId!));
  const rn = new Map(rp.map((r) => [r.sourceMediaId!, r._count._all]));
  return rows.map((r) => ({ ...r, _exported: ex.has(r.id), _republished: rn.get(r.id) ?? 0 }));
}
