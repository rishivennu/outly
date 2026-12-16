import { PLATFORM_META, type Platform } from "../domain";
import { supportsFormat, type PostFormat } from "../formats";
import { checksFor, type Check } from "../client/checks";

/*
 * R1495: Content Vault rules with no server imports, so the routes, the page and the tests share one copy.
 * The vault lists three kinds of things side by side: Outlly posts (Post), posts read from a connected account's own
 * history (ExternalPost) and uploads never used in a post (Media). None of them is ever invented: what a platform
 * does not share is shown as not shared.
 */

export type VaultSource = "outlly" | "external" | "upload";
export type VaultMediaType = "video" | "image" | "carousel" | "text" | "document";
/** Can the original file be had: stored = Outlly holds it; available = the platform hands it over on request. */
export type Availability = "stored" | "available" | "unavailable" | "unknown";

/** What each platform's official API lets the vault read, with the scopes Outlly asks for (lib/social/platform-setup.ts). */
export type ImportRule = { history: boolean; file: "yes" | "some" | "no"; note: string };
export const IMPORT_RULES: Record<Platform, ImportRule> = {
  instagram: { history: true, file: "some", note: "Instagram shares the original file for most posts. Reels with licensed music can come without it." },
  threads: { history: true, file: "yes", note: "Threads shares the original photos and videos." },
  facebook: { history: true, file: "some", note: "Facebook shares a Page's own videos and photos. Some posts come without a file." },
  youtube: { history: true, file: "no", note: "YouTube doesn't let apps download videos. Upload the original file to repost it." },
  tiktok: { history: true, file: "no", note: "TikTok doesn't let apps download videos. Upload the original file to repost it." },
  x: { history: false, file: "no", note: "X charges for every post read, so past X posts aren't imported. Posts made through Outlly are here." },
  linkedin: { history: false, file: "no", note: "LinkedIn doesn't let apps read past posts. Posts made through Outlly are here." },
  bluesky: { history: false, file: "no", note: "Past Bluesky posts aren't imported yet. Posts made through Outlly are here." },
  telegram: { history: false, file: "no", note: "Telegram doesn't let apps read a channel's past posts. Posts made through Outlly are here." },
};
export const importable = (p: string): p is Platform => p in IMPORT_RULES && IMPORT_RULES[p as Platform].history;
export const unavailableReason = (p: Platform) => IMPORT_RULES[p].note;

/* ---------------- filters and sorting ---------------- */

export const VAULT_FILTERS = [
  { id: "all", label: "All" },
  { id: "outlly", label: "Published through Outlly" },
  { id: "external", label: "Published elsewhere" },
  { id: "draft", label: "Unpublished drafts" },
  { id: "scheduled", label: "Scheduled" },
  { id: "exported", label: "Previously exported" },
  { id: "video", label: "Video" },
  { id: "image", label: "Image" },
  { id: "carousel", label: "Carousel" },
] as const;
export type VaultFilter = (typeof VAULT_FILTERS)[number]["id"];
export const isVaultFilter = (v: unknown): v is VaultFilter => typeof v === "string" && VAULT_FILTERS.some((f) => f.id === v);
export const VAULT_SORTS = ["newest", "oldest", "performance"] as const;
export type VaultSort = (typeof VAULT_SORTS)[number];
export const isVaultSort = (v: unknown): v is VaultSort => typeof v === "string" && (VAULT_SORTS as readonly string[]).includes(v);

export const VAULT_PAGE = 36;
/** Rows read per source before sorting; past this the page says so and asks for a narrower view. */
export const VAULT_SCAN_MAX = 2000;
export const VAULT_Q_MAX = 100;
export const VAULT_MAX_PICK = 50;

/** One card. `key` names the source: p_<postId>, x_<externalPostId>, m_<mediaId>. */
export type VaultItem = {
  key: string;
  source: VaultSource;
  /** removed = an Outlly post every live copy of which is gone from its platform (its file is still here). */
  status: "published" | "partial" | "scheduled" | "draft" | "publishing" | "failed" | "removed" | "imported" | "unused";
  mediaType: VaultMediaType;
  platforms: Platform[];
  accounts: VaultAccountRef[];
  caption: string | null;
  title: string | null;
  date: string | null;
  dateKind: "published" | "scheduled" | "edited" | "uploaded";
  thumb: string | null;
  url: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  exported: boolean;
  republished: number;
  availability: Availability;
  availabilityReason: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
};
export type AccountState = "connected" | "needs_reconnect" | "disconnected" | "removed";
export type VaultAccountRef = { id: string | null; platform: Platform; label: string; state: AccountState };

export type VaultQuery = { filter: VaultFilter; sort: VaultSort; q: string | null; accounts: string[] | null; platform: Platform | null; from: Date | null; to: Date | null; offset: number };

const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00.000Z`) : null);

/** Reads the list query. Anything malformed falls back to the default: a bad link never errors the page. */
export function parseVaultQuery(sp: URLSearchParams, isPlatformName: (p: string) => p is Platform): VaultQuery {
  const f = sp.get("filter");
  const s = sp.get("sort");
  const p = sp.get("platform");
  const ids = (sp.get("accounts") ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => /^[A-Za-z0-9]{1,40}$/.test(x))
    .slice(0, VAULT_MAX_PICK);
  const from = day(sp.get("from"));
  const to = day(sp.get("to"));
  const offset = Math.max(0, Math.min(VAULT_SCAN_MAX, Math.floor(Number(sp.get("offset")) || 0)));
  return {
    filter: isVaultFilter(f) ? f : "all",
    sort: isVaultSort(s) ? s : "newest",
    q: sp.get("q")?.trim().slice(0, VAULT_Q_MAX) || null,
    accounts: ids.length ? [...new Set(ids)] : null,
    platform: p && isPlatformName(p) ? p : null,
    from,
    // "to" is the whole day it names.
    to: to ? new Date(to.getTime() + 86_400_000 - 1) : null,
    offset,
  };
}

/** Which kinds of row a filter can show at all, so the list never reads a table it would throw away. */
export function sourcesFor(f: VaultFilter): VaultSource[] {
  if (f === "outlly" || f === "scheduled") return ["outlly"];
  if (f === "external") return ["external"];
  if (f === "draft") return ["outlly", "upload"];
  return ["outlly", "external", "upload"];
}

export function sortItems(items: VaultItem[], sort: VaultSort): VaultItem[] {
  const t = (i: VaultItem) => (i.date ? Date.parse(i.date) : 0);
  const out = [...items];
  if (sort === "oldest") out.sort((a, b) => t(a) - t(b) || a.key.localeCompare(b.key));
  else if (sort === "performance") out.sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || (b.likes ?? -1) - (a.likes ?? -1) || t(b) - t(a) || a.key.localeCompare(b.key));
  else out.sort((a, b) => t(b) - t(a) || a.key.localeCompare(b.key));
  return out;
}

export const matchesQ = (i: Pick<VaultItem, "caption" | "title">, q: string | null) => !q || `${i.title ?? ""}\n${i.caption ?? ""}`.toLowerCase().includes(q.toLowerCase());

export type ItemKey = { kind: "p" | "x" | "m"; id: string };
export function parseItemKey(v: string): ItemKey | null {
  const m = /^([pxm])_([A-Za-z0-9]{1,40})$/.exec(v ?? "");
  return m ? { kind: m[1] as ItemKey["kind"], id: m[2] } : null;
}

/* ---------------- import mapping ---------------- */

/** One post as a platform's history list returned it, before it is stored. */
export type ImportedItem = {
  platformPostId: string;
  mediaType: Exclude<VaultMediaType, "document">;
  caption: string | null;
  title: string | null;
  permalink: string | null;
  thumbUrl: string | null;
  publishedAt: Date | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  metrics: { views?: number; likes?: number; comments?: number; shares?: number };
  availability: "available" | "unavailable" | "unknown";
  availabilityReason: string | null;
};
export type ImportPage = { items: ImportedItem[]; next: string | null; total?: number | null };

const HOSTS: Partial<Record<Platform, RegExp>> = {
  instagram: /^(www\.)?instagram\.com$/,
  threads: /^(www\.)?threads\.(net|com)$/,
  facebook: /^((www|m|web)\.)?facebook\.com$|^fb\.watch$/,
  youtube: /^((www|m)\.)?youtube\.com$|^youtu\.be$/,
  tiktok: /^((www|m|vm)\.)?tiktok\.com$/,
};
const httpsUrl = (raw: string | null | undefined) => {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
};
/** A link out is kept only when it is https on the platform's own site; anything else is dropped, never rewritten. */
export function safePermalink(platform: Platform, raw: string | null | undefined): string | null {
  const u = httpsUrl(raw);
  const host = HOSTS[platform];
  return u && host?.test(u.hostname) ? u.toString() : null;
}

/** The CDNs the platforms serve files and covers from. A file URL elsewhere is refused before anything is fetched. */
const MEDIA_HOSTS = /(^|\.)(cdninstagram\.com|fbcdn\.net|fbsbx\.com|facebook\.com|threads\.net|ytimg\.com|ggpht\.com|googleusercontent\.com|tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|tiktokv\.com|ibyteimg\.com|byteimg\.com)$/;
export function safeMediaUrl(raw: string | null | undefined): string | null {
  const u = httpsUrl(raw);
  return u && MEDIA_HOSTS.test(u.hostname) ? u.toString() : null;
}

/** Cover links from Meta and TikTok expire in hours to days; older than this, the thumb route reads a fresh one. */
export const THUMB_TTL_MS = 6 * 60 * 60_000;
export const thumbStale = (platform: string, at: Date | null, now = Date.now()) => platform !== "youtube" && (!at || now - at.getTime() > THUMB_TTL_MS);

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined);
export function metricsOf(m: Record<string, unknown>): ImportedItem["metrics"] {
  const out: ImportedItem["metrics"] = {};
  for (const k of ["views", "likes", "comments", "shares"] as const) {
    const v = num(m[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
export function readMetrics(raw: string | null): ImportedItem["metrics"] {
  if (!raw) return {};
  try {
    return metricsOf(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return {};
  }
}

const clip = (s: string | null | undefined, n: number) => (s ? s.slice(0, n) : null);
const when = (v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === "") return null;
  const d = typeof v === "number" ? new Date(v * 1000) : new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
};
export const CAPTION_MAX = 5000;

export type IgMedia = { id: string; caption?: string; media_type?: string; media_product_type?: string; timestamp?: string; permalink?: string; thumbnail_url?: string; media_url?: string; like_count?: number; comments_count?: number };
export function fromInstagram(m: IgMedia): ImportedItem {
  const type = m.media_type === "VIDEO" ? "video" : m.media_type === "CAROUSEL_ALBUM" ? "carousel" : "image";
  // A post's media_url is the file itself. Instagram leaves it out for some reels (licensed music): then there is no file to offer.
  const file = !!safeMediaUrl(m.media_url);
  return {
    platformPostId: String(m.id),
    mediaType: type,
    caption: clip(m.caption, CAPTION_MAX),
    title: null,
    permalink: safePermalink("instagram", m.permalink),
    thumbUrl: safeMediaUrl(m.thumbnail_url) ?? (type !== "video" ? safeMediaUrl(m.media_url) : null),
    publishedAt: when(m.timestamp),
    durationSec: null,
    width: null,
    height: null,
    metrics: metricsOf({ likes: m.like_count, comments: m.comments_count }),
    availability: file ? "available" : "unavailable",
    availabilityReason: file ? null : "Instagram didn't share the original file for this post (it often holds back reels with licensed music).",
  };
}

export type ThreadsMedia = { id: string; media_type?: string; text?: string; permalink?: string; timestamp?: string; thumbnail_url?: string; media_url?: string; is_quote_post?: boolean };
/** A repost of someone else's thread is theirs, not the creator's: it is never imported. */
export const threadsOwned = (m: ThreadsMedia) => m.media_type !== "REPOST_FACADE";
export function fromThreads(m: ThreadsMedia): ImportedItem {
  const type = m.media_type === "VIDEO" ? "video" : m.media_type === "IMAGE" ? "image" : m.media_type === "CAROUSEL_ALBUM" ? "carousel" : "text";
  const file = type === "text" || !!safeMediaUrl(m.media_url);
  return {
    platformPostId: String(m.id),
    mediaType: type,
    caption: clip(m.text, CAPTION_MAX),
    title: null,
    permalink: safePermalink("threads", m.permalink),
    thumbUrl: safeMediaUrl(m.thumbnail_url) ?? (type === "image" ? safeMediaUrl(m.media_url) : null),
    publishedAt: when(m.timestamp),
    durationSec: null,
    width: null,
    height: null,
    metrics: {},
    availability: type === "text" ? "available" : file ? "available" : "unavailable",
    availabilityReason: file ? null : "Threads didn't share the original file for this post.",
  };
}

type FbAttachment = { media_type?: string; type?: string; target?: { id?: string }; media?: { image?: { src?: string; width?: number; height?: number }; source?: string }; subattachments?: { data?: unknown[] } };
export type FbPost = { id: string; message?: string; created_time?: string; permalink_url?: string; full_picture?: string; attachments?: { data?: FbAttachment[] }; status_type?: string };
export type FbReel = { id: string; title?: string; description?: string; created_time?: string; permalink_url?: string; length?: number; picture?: string };
const fbAbs = (u?: string) => (u ? (u.startsWith("http") ? u : `https://www.facebook.com${u}`) : null);
/**
 * A Page post. A video post is keyed by its video id, the id Outlly's publisher keeps for a Reel, so the same video
 * read from the Page feed and from the Reels list is one row, and a Reel Outlly published is matched to its post.
 */
export function fromFacebookPost(p: FbPost): ImportedItem | null {
  if (p.status_type && /shared_story|tagged|mobile_status_update_shared/i.test(p.status_type) && !p.message) return null;
  const a = p.attachments?.data?.[0];
  const kind = `${a?.media_type ?? ""} ${a?.type ?? ""}`.toLowerCase();
  const video = kind.includes("video");
  const album = kind.includes("album") || (a?.subattachments?.data?.length ?? 0) > 1;
  const photo = !video && !album && kind.includes("photo");
  const type = video ? "video" : album ? "carousel" : photo ? "image" : a ? null : "text";
  if (!type) return null; // a shared link or event: nothing of the creator's to reuse
  const id = video && a?.target?.id ? String(a.target.id) : String(p.id);
  return {
    platformPostId: id,
    mediaType: type,
    caption: clip(p.message, CAPTION_MAX),
    title: null,
    permalink: safePermalink("facebook", fbAbs(p.permalink_url)),
    thumbUrl: safeMediaUrl(a?.media?.image?.src ?? p.full_picture),
    publishedAt: when(p.created_time),
    durationSec: null,
    width: a?.media?.image?.width ?? null,
    height: a?.media?.image?.height ?? null,
    metrics: {},
    // A video's file is asked for when it is saved (its `source`); photos come as their full image.
    availability: type === "text" ? "available" : "unknown",
    availabilityReason: null,
  };
}
export function fromFacebookReel(r: FbReel): ImportedItem {
  return {
    platformPostId: String(r.id),
    mediaType: "video",
    caption: clip(r.description, CAPTION_MAX),
    title: clip(r.title, 200),
    permalink: safePermalink("facebook", fbAbs(r.permalink_url)),
    thumbUrl: safeMediaUrl(r.picture),
    publishedAt: when(r.created_time),
    durationSec: typeof r.length === "number" ? r.length : null,
    width: null,
    height: null,
    metrics: {},
    availability: "unknown",
    availabilityReason: null,
  };
}

/** ISO 8601 durations as YouTube writes them (PT1M5S). */
export function isoSeconds(v: string | null | undefined): number | null {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(v ?? "");
  if (!m) return null;
  return (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+(m[3] ?? 0)) * 60 + +(m[4] ?? 0);
}
export type YtVideo = { id: string; snippet?: { title?: string; description?: string; publishedAt?: string; thumbnails?: Record<string, { url?: string; width?: number; height?: number }> }; contentDetails?: { duration?: string }; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } };
export function fromYoutube(v: YtVideo): ImportedItem {
  const t = v.snippet?.thumbnails ?? {};
  const best = t.maxres ?? t.standard ?? t.high ?? t.medium ?? t.default;
  return {
    platformPostId: String(v.id),
    mediaType: "video",
    caption: clip(v.snippet?.description, CAPTION_MAX),
    title: clip(v.snippet?.title, 200),
    permalink: `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`,
    thumbUrl: safeMediaUrl(best?.url),
    publishedAt: when(v.snippet?.publishedAt),
    durationSec: isoSeconds(v.contentDetails?.duration),
    width: null,
    height: null,
    metrics: metricsOf({ views: v.statistics?.viewCount, likes: v.statistics?.likeCount, comments: v.statistics?.commentCount }),
    availability: "unavailable",
    availabilityReason: IMPORT_RULES.youtube.note,
  };
}

export type TikTokVideo = { id: string; title?: string; video_description?: string; duration?: number; cover_image_url?: string; share_url?: string; create_time?: number; width?: number; height?: number; like_count?: number; comment_count?: number; share_count?: number; view_count?: number };
export function fromTikTok(v: TikTokVideo): ImportedItem {
  return {
    platformPostId: String(v.id),
    mediaType: "video",
    caption: clip(v.video_description ?? v.title, CAPTION_MAX),
    title: clip(v.title, 200),
    permalink: safePermalink("tiktok", v.share_url),
    thumbUrl: safeMediaUrl(v.cover_image_url),
    publishedAt: when(v.create_time),
    durationSec: typeof v.duration === "number" ? v.duration : null,
    width: v.width ?? null,
    height: v.height ?? null,
    metrics: metricsOf({ views: v.view_count, likes: v.like_count, comments: v.comment_count, shares: v.share_count }),
    availability: "unavailable",
    availabilityReason: IMPORT_RULES.tiktok.note,
  };
}

/* ---------------- sync pacing ---------------- */

/** Pages one job reads before it hands over to the next (so one big account never holds the queue). */
export const SYNC_PAGES_PER_SLICE = 4;
/** A whole run stops here even if the platform keeps paging (about 10,000 posts). */
export const SYNC_MAX_PAGES = 200;
/** A running sync whose heartbeat is older than this was lost (a restart): the sweeper hands it on. */
export const SYNC_STALE_MS = 3 * 60_000;
/** "Sync now" right after a finished run reads nothing new; it waits this long. */
export const SYNC_MIN_GAP_MS = 2 * 60_000;
export const SYNC_RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000] as const;
export const SYNC_COOLDOWN_MS = 15 * 60_000;

export type SyncStatus = "idle" | "queued" | "running" | "cooldown" | "done" | "failed";
export type SyncView = { id: string; accountId: string; status: SyncStatus; phase: string; imported: number; pages: number; total: number | null; lastError: string | null; message: string | null; cooldownUntil: string | null; lastSuccessAt: string | null; backfillDone: boolean };

export function syncMessage(code: string | null, platform: Platform): string | null {
  if (!code) return null;
  const name = PLATFORM_META[platform].name;
  switch (code) {
    case "AUTH_EXPIRED":
      return `${name} signed Outlly out. Reconnect the account in Accounts, then sync again.`;
    case "DISCONNECTED":
      return "This account isn't connected any more. What was imported stays here.";
    case "RATE_LIMITED":
      return `${name} asked Outlly to slow down. The import picks up where it stopped in a few minutes.`;
    case "FORBIDDEN":
      return `${name} didn't allow reading this account's posts. Reconnect it and allow every permission Outlly asks for.`;
    case "NOT_SUPPORTED":
      return IMPORT_RULES[platform].note;
    case "STALLED":
      return "The import stopped a few times before finishing. Sync again and it picks up where it stopped.";
    case "PLATFORM_DOWN":
    case "NETWORK":
      return `${name} didn't answer. Outlly tried a few times; try again later.`;
    default:
      return `The import stopped (${name} answered with an error). What was imported so far stays here.`;
  }
}

/* ---------------- republishing ---------------- */

/**
 * A post holds as many accounts per platform as you pick (R1492), so every pick goes into one draft: each platform
 * becomes one destination naming its accounts, in the order they were ticked and without repeats. Over the per-
 * platform cap the composer's own save says so.
 */
export function republishDestinations<A extends { id: string; platform: Platform }>(accounts: A[]): { platform: Platform; accountIds: string[] }[] {
  const out: { platform: Platform; accountIds: string[] }[] = [];
  const seen = new Set<string>();
  for (const a of accounts) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    const e = out.find((x) => x.platform === a.platform);
    if (e) e.accountIds.push(a.id);
    else out.push({ platform: a.platform, accountIds: [a.id] });
  }
  return out;
}

export type DuplicateReason = "source_account" | "republished_before" | "already_live";
export type DuplicateWarning = { accountId: string; reason: DuplicateReason; text: string };
export const DUPLICATE_TEXT: Record<DuplicateReason, string> = {
  source_account: "This is the account it came from. Posting it there again makes a second copy.",
  republished_before: "You already republished this to this account from the Content Vault.",
  already_live: "This same post or file is already live on this account.",
};

/** The format a republish is saved as. A carousel stays a carousel; a single file follows its type. */
export function republishFormat(mediaType: VaultMediaType, files: number): PostFormat {
  if (mediaType === "text") return "text";
  if (mediaType === "document") return "document";
  if (mediaType === "carousel" && files > 1) return "carousel";
  return mediaType === "video" ? "video" : "photo";
}

/**
 * The words a republished destination starts with: the source's own, placed where that platform reads them. YouTube
 * takes the text as its description and needs a title (the source's, else its first line). Nothing is rewritten here:
 * changing the words is the composer's job, with the creator.
 */
export function adaptCopy(platform: Platform, src: { caption: string | null; title: string | null }) {
  const text = (src.caption ?? "").trim();
  const firstLine = text.split("\n")[0]?.trim() ?? "";
  const lim = PLATFORM_META[platform].titleLimit;
  if (platform === "youtube") return { title: (src.title?.trim() || firstLine).slice(0, lim ?? 100), caption: "", description: text };
  return { title: lim ? (src.title?.trim() ?? "").slice(0, lim) : "", caption: text, description: "" };
}

export type Compat = { platform: Platform; level: "ok" | "warning" | "error"; checks: Check[] };
/**
 * How the source fits each destination, with the composer's own checks (lib/client/checks.ts) plus the format rule.
 * Errors are things the composer will stop at too; the person fixes them there (caption, title, trim).
 */
export function compatibility(platform: Platform, src: { mediaType: VaultMediaType; files: number; caption: string | null; title: string | null; durationSec: number | null; width: number | null; height: number | null }): Compat {
  const format = republishFormat(src.mediaType, src.files);
  const checks: Check[] = [];
  if (!supportsFormat(platform, format)) {
    checks.push({ level: "error", text: format === "text" ? `${PLATFORM_META[platform].name} needs a photo or a video.` : `${PLATFORM_META[platform].name} doesn't take a ${format === "photo" ? "photo" : format} post from Outlly.`, field: "media" });
  } else {
    const draft = { enabled: true, ...adaptCopy(platform, src), hashtags: "", firstComment: "", note: "", reviewed: false };
    for (const c of checksFor(platform, draft, format === "video" ? { duration: src.durationSec, width: src.width, height: src.height } : null)) if (c.level !== "ok") checks.push(c);
    if (format === "video" && src.durationSec === null) checks.push({ level: "warning", text: "Its length is checked once the file is in Outlly.", field: "media" });
  }
  const level = checks.some((c) => c.level === "error") ? "error" : checks.length ? "warning" : "ok";
  if (!checks.length) checks.push({ level: "ok", text: `${PLATFORM_META[platform].format} looks good` });
  return { platform, level, checks };
}
