import "server-only";
import { httpFailure, PublisherError, type AccountContext } from "../social/types";
import type { Platform } from "../domain";
import {
  fromFacebookPost,
  fromFacebookReel,
  fromInstagram,
  fromThreads,
  fromTikTok,
  fromYoutube,
  safeMediaUrl,
  threadsOwned,
  type FbPost,
  type FbReel,
  type IgMedia,
  type ImportPage,
  type ImportedItem,
  type ThreadsMedia,
  type TikTokVideo,
  type YtVideo,
} from "./core";

/*
 * R1495: the Content Vault's readers, one per platform, each a single page of the account's own posts through the
 * official API and the scopes Outlly already asks for. Nothing is scraped and nothing is guessed: a field the platform
 * leaves out stays empty. Every failure is a PublisherError (RATE_LIMITED, AUTH_EXPIRED, ...) for lib/vault/sync.ts.
 */

const IG = "https://graph.instagram.com/v21.0";
const TH = "https://graph.threads.net/v1.0";
const FB = "https://graph.facebook.com/v21.0";
const YT = "https://www.googleapis.com/youtube/v3";
const TT = "https://open.tiktokapis.com/v2";
const TIMEOUT = 15_000;

async function getJson<T>(url: string, what: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT), cache: "no-store" });
  if (!r.ok) throw await httpFailure(r, what);
  return (await r.json()) as T;
}
const tokenQ = (t: string) => `access_token=${encodeURIComponent(t)}`;
const after = (c: string | null) => (c ? `&after=${encodeURIComponent(c)}` : "");

type Paged<T> = { data?: T[]; paging?: { cursors?: { after?: string }; next?: string } };
const nextOf = (j: Paged<unknown>) => (j.paging?.next && j.paging.cursors?.after ? j.paging.cursors.after : null);

const IG_FIELDS = "id,caption,media_type,media_product_type,timestamp,permalink,thumbnail_url,media_url,like_count,comments_count";
const TH_FIELDS = "id,media_type,text,permalink,timestamp,thumbnail_url,media_url,is_quote_post";
const FB_POST_FIELDS = "id,message,created_time,permalink_url,full_picture,status_type,attachments{media_type,type,target,media,subattachments}";
const FB_REEL_FIELDS = "id,title,description,created_time,permalink_url,length,picture";
const TT_FIELDS = "id,title,video_description,duration,cover_image_url,share_url,create_time,width,height,like_count,comment_count,share_count,view_count";

async function instagram(a: AccountContext, cursor: string | null): Promise<ImportPage> {
  const j = await getJson<Paged<IgMedia>>(`${IG}/me/media?fields=${IG_FIELDS}&limit=50${after(cursor)}&${tokenQ(a.accessToken)}`, "instagram media");
  let total: number | null = null;
  if (!cursor) total = await getJson<{ media_count?: number }>(`${IG}/me?fields=media_count&${tokenQ(a.accessToken)}`, "instagram profile").then((p) => p.media_count ?? null, () => null);
  return { items: (j.data ?? []).filter((m) => m?.id).map(fromInstagram), next: nextOf(j), total };
}

async function threads(a: AccountContext, cursor: string | null): Promise<ImportPage> {
  const j = await getJson<Paged<ThreadsMedia>>(`${TH}/${encodeURIComponent(a.platformUserId)}/threads?fields=${TH_FIELDS}&limit=50${after(cursor)}&${tokenQ(a.accessToken)}`, "threads posts");
  return { items: (j.data ?? []).filter((m) => m?.id && threadsOwned(m)).map(fromThreads), next: nextOf(j) };
}

/**
 * Facebook has two lists: the Page's posts, then its Reels (a Reel is not always in the feed). The cursor says which
 * list and where: "p:<after>" or "r:<after>"; "r:" starts the Reels. A video in both is one row (keyed by video id).
 */
async function facebook(a: AccountContext, cursor: string | null): Promise<ImportPage> {
  const page = encodeURIComponent(a.platformUserId);
  const reels = cursor?.startsWith("r:");
  const at = cursor ? cursor.slice(2) || null : null;
  if (!reels) {
    const j = await getJson<Paged<FbPost>>(`${FB}/${page}/published_posts?fields=${FB_POST_FIELDS}&limit=25${after(at)}&${tokenQ(a.accessToken)}`, "facebook posts");
    const n = nextOf(j);
    return { items: (j.data ?? []).map(fromFacebookPost).filter((x): x is ImportedItem => !!x), next: n ? `p:${n}` : "r:" };
  }
  const j = await getJson<Paged<FbReel>>(`${FB}/${page}/video_reels?fields=${FB_REEL_FIELDS}&limit=25${after(at)}&${tokenQ(a.accessToken)}`, "facebook reels");
  const n = nextOf(j);
  return { items: (j.data ?? []).filter((r) => r?.id).map(fromFacebookReel), next: n ? `r:${n}` : null };
}

/** YouTube: the channel's uploads playlist, 50 at a time. The cursor carries the playlist id so it is looked up once. */
async function youtube(a: AccountContext, cursor: string | null): Promise<ImportPage> {
  const auth = { headers: { authorization: `Bearer ${a.accessToken}` } };
  let playlist = cursor?.split("|")[0] || null;
  const token = cursor?.split("|")[1] || null;
  let total: number | null = null;
  if (!playlist) {
    const who = /^UC[\w-]{22}$/.test(a.platformUserId) ? `id=${encodeURIComponent(a.platformUserId)}` : "mine=true";
    const ch = await getJson<{ items?: { contentDetails?: { relatedPlaylists?: { uploads?: string } }; statistics?: { videoCount?: string } }[] }>(`${YT}/channels?part=contentDetails,statistics&${who}`, "youtube channel", auth);
    playlist = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads ?? null;
    total = Number(ch.items?.[0]?.statistics?.videoCount) || null;
    if (!playlist) return { items: [], next: null, total: 0 };
  }
  const list = await getJson<{ items?: { contentDetails?: { videoId?: string } }[]; nextPageToken?: string }>(
    `${YT}/playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(playlist)}${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`,
    "youtube uploads",
    auth,
  );
  const ids = (list.items ?? []).map((i) => i.contentDetails?.videoId).filter((x): x is string => !!x);
  const vids = ids.length ? await getJson<{ items?: YtVideo[] }>(`${YT}/videos?part=snippet,contentDetails,statistics&id=${ids.map(encodeURIComponent).join(",")}`, "youtube videos", auth) : { items: [] };
  return { items: (vids.items ?? []).filter((v) => v?.id).map(fromYoutube), next: list.nextPageToken ? `${playlist}|${list.nextPageToken}` : null, total };
}

type TikTokAnswer<T> = { data?: T; error?: { code?: string; message?: string; log_id?: string } };
async function tiktokCall<T>(path: string, token: string, body: unknown, what: string): Promise<T> {
  const r = await fetch(`${TT}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT), cache: "no-store" });
  if (!r.ok) throw await httpFailure(r, what);
  const j = (await r.json()) as TikTokAnswer<T>;
  const code = j.error?.code ?? "ok";
  if (code !== "ok") {
    const technical = `${what}: ${code} (log_id ${j.error?.log_id ?? "-"})`;
    if (/access_token|token|unauthori|invalid_grant/i.test(code)) throw new PublisherError("AUTH_EXPIRED", "Authorization expired", technical, false);
    if (/scope|permission/i.test(`${code} ${j.error?.message ?? ""}`)) throw new PublisherError("FORBIDDEN", "TikTok refused this permission", technical, false);
    if (/rate|limit/i.test(code)) throw new PublisherError("RATE_LIMITED", "Rate limited", technical);
    throw new PublisherError("UNKNOWN", "TikTok didn't answer", technical, false);
  }
  return (j.data ?? {}) as T;
}

async function tiktok(a: AccountContext, cursor: string | null): Promise<ImportPage> {
  const d = await tiktokCall<{ videos?: TikTokVideo[]; cursor?: number; has_more?: boolean }>(`/video/list/?fields=${TT_FIELDS}`, a.accessToken, { max_count: 20, ...(cursor ? { cursor: Number(cursor) } : {}) }, "tiktok videos");
  return { items: (d.videos ?? []).filter((v) => v?.id).map(fromTikTok), next: d.has_more && d.cursor ? String(d.cursor) : null };
}

const READERS: Partial<Record<Platform, (a: AccountContext, cursor: string | null) => Promise<ImportPage>>> = { instagram, threads, facebook, youtube, tiktok };

/** One page of the account's posts, newest first. `cursor` null = from the newest. */
export async function readHistoryPage(platform: Platform, a: AccountContext, cursor: string | null): Promise<ImportPage> {
  const read = READERS[platform];
  if (!read) throw new PublisherError("PLATFORM_OFF", "Not supported", `${platform} history is not imported`, false);
  return read(a, cursor);
}

/* ---------------- the original file, read fresh at the moment it is saved ---------------- */

export type FreshFile = { url: string; kind: "video" | "image" };

type IgNode = { id?: string; media_type?: string; media_url?: string; children?: { data?: IgNode[] } };
const metaFiles = (n: IgNode): FreshFile[] => {
  const one = (x: IgNode): FreshFile | null => {
    const url = safeMediaUrl(x.media_url);
    if (!url) return null;
    return { url, kind: x.media_type === "VIDEO" ? "video" : "image" };
  };
  if (n.media_type === "CAROUSEL_ALBUM") return (n.children?.data ?? []).map(one).filter((x): x is FreshFile => !!x);
  const f = one(n);
  return f ? [f] : [];
};

/**
 * The post's original files, as the platform hands them out right now (never a link stored earlier, never the cover).
 * An empty list means the platform did not share them. Throws PublisherError on a failed call.
 */
export async function freshFiles(platform: Platform, a: AccountContext, ext: { platformPostId: string; mediaType: string }): Promise<FreshFile[]> {
  const id = encodeURIComponent(ext.platformPostId);
  if (platform === "instagram" || platform === "threads") {
    const base = platform === "instagram" ? IG : TH;
    const n = await getJson<IgNode>(`${base}/${id}?fields=id,media_type,media_url,children{id,media_type,media_url}&${tokenQ(a.accessToken)}`, `${platform} media`);
    return metaFiles(n);
  }
  if (platform === "facebook") {
    if (ext.mediaType === "video") {
      // `source` is the Page's own video file; Facebook leaves it out where it may not be shared.
      const v = await getJson<{ source?: string }>(`${FB}/${id}?fields=source&${tokenQ(a.accessToken)}`, "facebook video");
      const url = safeMediaUrl(v.source);
      return url ? [{ url, kind: "video" }] : [];
    }
    type Att = { media?: { image?: { src?: string } }; type?: string; subattachments?: { data?: Att[] } };
    const p = await getJson<{ attachments?: { data?: Att[] } }>(`${FB}/${id}?fields=attachments{type,media,subattachments{type,media}}&${tokenQ(a.accessToken)}`, "facebook post");
    const top = p.attachments?.data?.[0];
    const parts = top?.subattachments?.data?.length ? top.subattachments.data : top ? [top] : [];
    // Only photos: a video inside an album has no file link here, and its cover is not the original.
    return parts.filter((x) => !/video/i.test(x.type ?? "")).map((x) => safeMediaUrl(x.media?.image?.src)).filter((u): u is string => !!u).map((url) => ({ url, kind: "image" as const }));
  }
  return [];
}

/** A fresh cover link for a card whose stored one is old. Null = the platform gave none. */
export async function freshThumb(platform: Platform, a: AccountContext, ext: { platformPostId: string; mediaType: string }): Promise<string | null> {
  const id = encodeURIComponent(ext.platformPostId);
  if (platform === "instagram" || platform === "threads") {
    const base = platform === "instagram" ? IG : TH;
    const n = await getJson<{ media_type?: string; thumbnail_url?: string; media_url?: string }>(`${base}/${id}?fields=media_type,thumbnail_url,media_url&${tokenQ(a.accessToken)}`, `${platform} cover`);
    return safeMediaUrl(n.thumbnail_url) ?? (n.media_type !== "VIDEO" ? safeMediaUrl(n.media_url) : null);
  }
  if (platform === "facebook") {
    const field = ext.mediaType === "video" ? "picture" : "full_picture";
    const n = await getJson<Record<string, string | undefined>>(`${FB}/${id}?fields=${field}&${tokenQ(a.accessToken)}`, "facebook cover");
    return safeMediaUrl(n[field]);
  }
  if (platform === "tiktok") {
    const d = await tiktokCall<{ videos?: TikTokVideo[] }>(`/video/query/?fields=id,cover_image_url`, a.accessToken, { filters: { video_ids: [ext.platformPostId] } }, "tiktok cover");
    return safeMediaUrl(d.videos?.[0]?.cover_image_url);
  }
  return null;
}
