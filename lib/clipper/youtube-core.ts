import { BROWSER_MAX_BYTES, BROWSER_MAX_SEC } from "./executor-core";
import { MAX_SOURCE_BYTES, MAX_SOURCE_SEC, MIN_SOURCE_SEC, shortSourceLine } from "./settings-core";

/**
 * R1511: the Clipper takes a YouTube link. Pure: reading the link, judging what yt-dlp says about the video, picking
 * the files to fetch inside a byte budget, reading yt-dlp's progress lines and turning its errors into plain words.
 * The fetch itself (lib/clipper/youtube.ts) runs in the clip worker job, never in the web process.
 */

/** Listening still runs in the creator's tab, so a fetched video has the same 40 minute ceiling as an uploaded one. */
export const YT_MAX_SEC = Math.min(BROWSER_MAX_SEC, MAX_SOURCE_SEC);
/** The tab reads the whole file back to decode its sound, so the fetch stays under what the tab takes. */
export const YT_MAX_BYTES = Math.min(BROWSER_MAX_BYTES, MAX_SOURCE_BYTES);
/** 1080p is plenty for a 9:16 crop rendered at 1080x1920; more only costs time, storage and the tab's memory. */
export const YT_MAX_HEIGHT = 1080;
/** Below this the clips would look soft; a video that only fits smaller is refused with the budget line instead. */
export const YT_MIN_HEIGHT = 360;
/** Links one account may fetch in 24 hours (each one is a server download). */
export const YT_DAILY_MAX = 10;
/**
 * R1512: links an account with no clip minutes (Free) may fetch in 30 days. Each fetch goes through a residential
 * proxy billed per GB, so the free taste is small; paid plans keep YT_DAILY_MAX.
 */
export const YT_FREE_LINKS = 2;
export const YT_FREE_DAYS = 30;
/** Fetch runs (first tries and retries) a Free account may start in YT_FREE_DAYS: a retry is another paid download. */
export const YT_FREE_RUNS = 4;
export const freeRunsLine = () =>
  `Free accounts can run ${YT_FREE_RUNS} YouTube fetches every ${YT_FREE_DAYS} days, retries included, and this one has used them. Upgrade to fetch more, or upload the file instead.`;
export const freeLinksLine = () =>
  `Free accounts can fetch ${YT_FREE_LINKS} YouTube links every ${YT_FREE_DAYS} days, and this one has used them. Upgrade to paste more, or upload the file instead.`;
/** R1512: fetch rounds through the proxy, each on a fresh exit address, when YouTube refuses the one we had. */
export const YT_PROXY_ROUNDS = 3;
/** A fetch that has not reported for this long lost its worker (deploy, crash): it goes back in line, this many times. */
export const FETCH_STALL_MS = 3 * 60_000;
export const FETCH_ATTEMPTS_MAX = 3;
/** A fetch nobody has started this long after it was queued fails in plain words (no worker came; the slot is freed). */
export const FETCH_WAIT_MAX_MS = 60 * 60_000;
export const FETCH_NO_WORKER = "The server couldn't start fetching this video. Try again, or download it and upload the file.";
/** Hard limits on the two yt-dlp runs. */
export const INFO_TIMEOUT_MS = 90_000;
export const DOWNLOAD_TIMEOUT_MS = 20 * 60_000;

export const YT_ID = /^[A-Za-z0-9_-]{11}$/;

export const LINK_WORDS = {
  empty: "Paste a YouTube link.",
  bad: "That doesn't look like a link to a YouTube video. Copy it from the Share button under the video.",
  notYoutube: "Only YouTube links work here. For a video from anywhere else, download it and upload the file.",
  playlist: "That's a playlist link. Open one video from it and paste that video's link.",
  channel: "That's a channel link. Open one of its videos and paste that video's link.",
} as const;

export type YtLink = { ok: true; id: string; url: string } | { ok: false; error: string };

const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com", "youtu.be", "www.youtu.be"]);
const ID_PATHS = new Set(["shorts", "live", "embed", "v", "e"]);

/**
 * A pasted link -> the video's id and its canonical watch URL. Takes watch, youtu.be, shorts, live, embed, mobile and
 * music links, with or without https:// and with any tracking or time parameters (dropped). A playlist link that names
 * a video gives the video; a playlist or channel on its own is refused in words that say what to paste instead.
 */
export function parseYouTubeUrl(input: string): YtLink {
  const raw = String(input ?? "").trim();
  if (!raw) return { ok: false, error: LINK_WORDS.empty };
  if (raw.length > 2048 || /\s/.test(raw)) return { ok: false, error: LINK_WORDS.bad };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { ok: false, error: LINK_WORDS.bad };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: LINK_WORDS.bad };
  if (u.username || u.password) return { ok: false, error: LINK_WORDS.bad };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!HOSTS.has(host)) return { ok: false, error: /(^|\.)(youtube|youtu)\./.test(host) || host.includes("youtube") ? LINK_WORDS.bad : LINK_WORDS.notYoutube };
  const parts = u.pathname.split("/").filter(Boolean);
  const head = (parts[0] ?? "").toLowerCase();
  let id: string | null = null;
  if (host === "youtu.be" || host === "www.youtu.be") id = parts[0] ?? null;
  else if (head === "watch" || (!parts.length && u.searchParams.has("v"))) id = u.searchParams.get("v");
  else if (ID_PATHS.has(head)) id = parts[1] ?? null;
  else if (head === "playlist") return { ok: false, error: LINK_WORDS.playlist };
  else if (head.startsWith("@") || head === "channel" || head === "c" || head === "user") return { ok: false, error: LINK_WORDS.channel };
  if (!id && u.searchParams.has("list")) return { ok: false, error: LINK_WORDS.playlist };
  if (!id || !YT_ID.test(id)) return { ok: false, error: LINK_WORDS.bad };
  return { ok: true, id, url: `https://www.youtube.com/watch?v=${id}` };
}

/* ------------------------------------------------------------------ what yt-dlp says about the video */

export interface YtFormat {
  format_id: string;
  ext?: string | null;
  vcodec?: string | null;
  acodec?: string | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  tbr?: number | null;
  vbr?: number | null;
  abr?: number | null;
  protocol?: string | null;
  has_drm?: boolean | null;
  language_preference?: number | null;
  format_note?: string | null;
}

export interface YtInfo {
  _type?: string | null;
  id?: string | null;
  title?: string | null;
  channel?: string | null;
  uploader?: string | null;
  duration?: number | null;
  live_status?: string | null;
  is_live?: boolean | null;
  availability?: string | null;
  age_limit?: number | null;
  _has_drm?: boolean | null;
  formats?: YtFormat[] | null;
}

export const INFO_WORDS = {
  unknown: "YouTube didn't tell us about that video. Try again in a minute.",
  live: "That's a live stream that is still going. Paste the link again once it has ended and YouTube has saved it.",
  upcoming: "That video hasn't started yet (a premiere or a scheduled stream). Paste the link again once it is out.",
  postLive: "That stream just ended and YouTube is still processing it. Try again in an hour or so.",
  private: "That video is private. Make it public or unlisted on YouTube, or upload the file instead.",
  premium: "That video is for YouTube Premium only, so it can't be fetched. Upload the file instead.",
  members: "That video is for channel members only, so it can't be fetched. Upload the file instead.",
  signIn: "YouTube only shows that video to signed-in viewers, so it can't be fetched. Upload the file instead.",
  age: "That video is age-restricted on YouTube, so it can't be fetched. Upload the file instead.",
  drm: "That video is copy-protected, so it can't be fetched.",
  noLength: "YouTube didn't say how long that video is, so it can't be fetched. Upload the file instead.",
  noSound: "That video has no sound track, so there is nothing to clip by speech.",
  noPicture: "That link has sound but no picture, so there is nothing to clip.",
  lowRes: "YouTube only has that video below 360p, too blurry for a Short. Upload a sharper copy if you have one.",
} as const;

export const tooLongLine = (sec: number, maxSec = YT_MAX_SEC) =>
  sec > MAX_SOURCE_SEC
    ? `That video is over ${MAX_SOURCE_SEC / 3600} hours. The Clipper takes up to ${MAX_SOURCE_SEC / 3600} hours.`
    : `That video is ${Math.round(sec / 60)} minutes long. Right now the Clipper takes YouTube videos up to ${Math.round(maxSec / 60)} minutes, because the listening runs in your browser. Trim it and upload the file, or pick a shorter video.`;

/** Why this video cannot be clipped, from yt-dlp's JSON, or null. Formats are judged by pickFormats. */
export function infoProblem(info: YtInfo | null | undefined, maxSec = YT_MAX_SEC): string | null {
  if (!info || typeof info !== "object") return INFO_WORDS.unknown;
  if (info._type && info._type !== "video") return LINK_WORDS.playlist;
  const live = info.live_status ?? (info.is_live ? "is_live" : null);
  if (live === "is_live") return INFO_WORDS.live;
  if (live === "is_upcoming") return INFO_WORDS.upcoming;
  if (live === "post_live") return INFO_WORDS.postLive;
  switch (info.availability) {
    case "private":
      return INFO_WORDS.private;
    case "premium_only":
      return INFO_WORDS.premium;
    case "subscriber_only":
      return INFO_WORDS.members;
    case "needs_auth":
      return INFO_WORDS.signIn;
  }
  if ((info.age_limit ?? 0) >= 18) return INFO_WORDS.age;
  if (info._has_drm) return INFO_WORDS.drm;
  const d = info.duration;
  if (typeof d !== "number" || !Number.isFinite(d) || d <= 0) return INFO_WORDS.noLength;
  if (d < MIN_SOURCE_SEC) return shortSourceLine(d);
  if (d > maxSec) return tooLongLine(d, maxSec);
  return null;
}

/* ------------------------------------------------------------------ which files to fetch */

export type FormatPick = { ok: true; formatSpec: string; ids: string[]; bytes: number; height: number; sizes: Record<string, number> } | { ok: false; error: string; needBytes?: number };

const isNone = (c: string | null | undefined) => !c || c === "none";
const usable = (f: YtFormat) => !!f && typeof f.format_id === "string" && /^[\w-]{1,32}$/.test(f.format_id) && !f.has_drm && (f.protocol === "https" || f.protocol === "http");
/** The format's size: what YouTube says, else its bitrate times the length. Null = cannot tell. */
export function sizeOf(f: YtFormat, durationSec: number): number | null {
  const s = f.filesize ?? f.filesize_approx;
  if (typeof s === "number" && Number.isFinite(s) && s > 0) return Math.ceil(s);
  const kbps = f.tbr ?? (f.vbr ?? 0) + (f.abr ?? 0);
  return typeof kbps === "number" && kbps > 0 && durationSec > 0 ? Math.ceil(kbps * 125 * durationSec) : null;
}
/** H.264 plays everywhere (the editor's preview on an iPhone too); VP9 next; AV1 last. */
const videoRank = (v: string) => (/^avc1|^h264/i.test(v) ? 0 : /^vp0?9/i.test(v) ? 1 : /^av01/i.test(v) ? 2 : 3);
const audioRank = (a: string) => (/^mp4a|^aac/i.test(a) ? 0 : /^opus/i.test(a) ? 1 : 2);
const original = (f: YtFormat) => (/original/i.test(f.format_note ?? "") ? 1 : 0);

/**
 * The best video and sound that together fit `budgetBytes`: the original-language sound (AAC first, near 128 kbps),
 * then the tallest picture up to 1080p that fits, H.264 before VP9 before AV1. Only plain HTTPS files of known size
 * (no live or HLS pieces, no DRM). Falls back to a single file with both when YouTube offers no separate ones.
 */
export function pickFormats(formats: readonly YtFormat[] | null | undefined, durationSec: number, budgetBytes: number): FormatPick {
  const all = (formats ?? []).filter(usable);
  const sized = (f: YtFormat) => sizeOf(f, durationSec);
  // R1511 review: a vertical source is judged by its short side (1080x1920 is "1080p"), so it is never capped at 606x1080.
  const short = (f: YtFormat) => (f.width && f.height ? Math.min(f.width, f.height) : (f.height ?? 0));
  const audios = all
    .filter((f) => !isNone(f.acodec) && isNone(f.vcodec) && sized(f) !== null)
    .sort((a, b) => original(b) - original(a) || (b.language_preference ?? -1) - (a.language_preference ?? -1) || audioRank(a.acodec!) - audioRank(b.acodec!) || Math.abs((a.abr ?? 128) - 128) - Math.abs((b.abr ?? 128) - 128));
  const videos = all
    .filter((f) => !isNone(f.vcodec) && isNone(f.acodec) && short(f) >= 144 && short(f) <= YT_MAX_HEIGHT && sized(f) !== null)
    .sort((a, b) => short(b) - short(a) || videoRank(a.vcodec!) - videoRank(b.vcodec!) || (b.fps ?? 0) - (a.fps ?? 0) || sized(a)! - sized(b)!);
  const both = all
    .filter((f) => !isNone(f.vcodec) && !isNone(f.acodec) && short(f) >= 144 && short(f) <= YT_MAX_HEIGHT && sized(f) !== null)
    .sort((a, b) => short(b) - short(a) || videoRank(a.vcodec!) - videoRank(b.vcodec!));
  const hasSound = audios.length > 0 || both.length > 0;
  const hasPicture = videos.length > 0 || both.length > 0;
  if (!hasSound && hasPicture) return { ok: false, error: INFO_WORDS.noSound };
  if (!hasPicture) return { ok: false, error: hasSound ? INFO_WORDS.noPicture : "YouTube offered no file we can fetch for that video. Try again later, or upload the file." };
  const budget = Math.max(0, Math.min(budgetBytes, YT_MAX_BYTES));
  // Old uploads can top out at 240p: say so, rather than calling the video too big.
  const sharp = (f: YtFormat) => short(f) >= YT_MIN_HEIGHT;
  if (!(audios.length > 0 && videos.some(sharp)) && !both.some(sharp)) return { ok: false, error: INFO_WORDS.lowRes };
  let smallest = Infinity;
  const audio = audios[0];
  if (audio) {
    const a = sized(audio)!;
    // By height, best codec first; the first that fits is the pick. The same height in another codec may fit when the first does not.
    for (const v of videos) {
      if (short(v) < YT_MIN_HEIGHT) continue;
      const total = a + sized(v)!;
      smallest = Math.min(smallest, total);
      if (total <= budget) return { ok: true, formatSpec: `${v.format_id}+${audio.format_id}`, ids: [v.format_id, audio.format_id], bytes: total, height: short(v), sizes: { [v.format_id]: sized(v)!, [audio.format_id]: a } };
    }
  }
  for (const f of both) {
    if (short(f) < YT_MIN_HEIGHT) continue;
    const s = sized(f)!;
    smallest = Math.min(smallest, s);
    if (s <= budget) return { ok: true, formatSpec: f.format_id, ids: [f.format_id], bytes: s, height: short(f), sizes: { [f.format_id]: s } };
  }
  return { ok: false, error: "", needBytes: Number.isFinite(smallest) ? smallest : undefined };
}

const mb = (b: number) => `${Math.max(1, Math.round(b / (1024 * 1024)))} MB`;
/** The words when nothing fits: the smallest good copy against the room the account has (or the tab's ceiling). */
export function budgetLine(needBytes: number | undefined, budget: { bytes: number; why: "storage" | "file" | "tab" }): string {
  const need = needBytes ? ` (about ${mb(needBytes)} even at ${YT_MIN_HEIGHT}p)` : "";
  if (budget.why === "storage") return `That video is too big for the storage you have left${need}. Free some space or upgrade, then paste the link again.`;
  if (budget.why === "file") return `That video is bigger than your plan's ${mb(budget.bytes)} per video${need}. Upgrade, or pick a shorter video.`;
  return `That video is too big to listen to in the browser${need}. Pick a shorter video.`;
}

/* ------------------------------------------------------------------ the download */

/** yt-dlp prints one of these per progress tick (`--newline --progress-template`); see progressArgs. */
export const PROGRESS_TAG = "YTP";
export const PROGRESS_TEMPLATE = `download:${PROGRESS_TAG} %(info.format_id)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s`;

/** One progress line -> the format and its bytes so far, or null for any other line. */
export function progressLine(line: string): { formatId: string; done: number; total: number | null } | null {
  const m = new RegExp(`^${PROGRESS_TAG} (\\S+) (\\S+) (\\S+) (\\S+)\\s*$`).exec(line.trim());
  if (!m) return null;
  const n = (s: string | undefined) => {
    const v = Number(s);
    return Number.isFinite(v) && v >= 0 ? v : null;
  };
  const done = n(m[2]);
  if (done === null) return null;
  return { formatId: m[1]!, done, total: n(m[3]) ?? n(m[4]) };
}

/** Bytes so far per format -> 0..0.99 of the planned download (1 is said only once the file is stored). */
export function fetchProgress(done: Readonly<Record<string, number>>, plan: { bytes: number; sizes: Record<string, number> }): number {
  if (!(plan.bytes > 0)) return 0;
  let got = 0;
  for (const [id, size] of Object.entries(plan.sizes)) got += Math.min(size, Math.max(0, done[id] ?? 0));
  return Math.min(0.99, Math.round((got / plan.bytes) * 1000) / 1000);
}

/* ------------------------------------------------------------------ the proxy (R1512) */

export const PROXY_WORDS = "Fetching from YouTube is paused on our side right now. Download the video and upload the file instead.";
const SESSION = "{session}";

/**
 * YTDLP_PROXY with `{session}` (anywhere, any number of times) replaced by `session`, or null when no proxy is set.
 * Residential gateways pin one exit address to a session name in the username, and YouTube's file links only work
 * from the address that asked for them, so the details and the download of one fetch share a session.
 */
export function proxyUrl(template: string | null | undefined, session: string): string | null {
  const t = (template ?? "").trim();
  return t ? t.split(SESSION).join(session) : null;
}
/** A proxy whose exit address can be changed between rounds (its URL names the session). */
export const proxyRotates = (template: string | null | undefined) => (template ?? "").includes(SESSION);
/** A session name per job, attempt and round: letters and digits only, so any gateway's username syntax takes it. */
export function proxySession(jobId: string, attempt: number, round: number): string {
  const id = jobId.replace(/[^a-z0-9]/gi, "").slice(-12).toLowerCase() || "job";
  return `${id}a${Math.max(0, attempt | 0)}r${Math.max(0, round | 0)}`;
}
/**
 * The proxy's address and login never reach a log line or a job event: `proxy` is YTDLP_PROXY as set, so every fixed
 * piece around `{session}` goes, and the password, the login and the host each go on their own too.
 */
export function hideProxy(text: string, proxy: string | null | undefined): string {
  const t = (proxy ?? "").trim();
  if (!t) return text;
  const parts = new Set<string>(t.split(SESSION));
  const add = (s: string) => {
    parts.add(s);
    try {
      parts.add(decodeURIComponent(s));
    } catch {}
  };
  const MARK = "zzsessionzz";
  try {
    const u = new URL(t.split(SESSION).join(MARK));
    if (u.password) add(u.password);
    for (const piece of u.username.split(MARK)) if (piece) add(piece);
    if (u.host) parts.add(u.host);
    if (u.hostname) parts.add(u.hostname);
  } catch {}
  let out = text;
  // The password always goes, however short; other pieces from 4 characters (a shorter one is too common to cut).
  const secret = (() => {
    try {
      return new URL(t.split(SESSION).join(MARK)).password;
    } catch {
      return "";
    }
  })();
  for (const p of [...parts].filter((p) => p.length >= 4 || (p && (p === secret || safeDecode(p) === safeDecode(secret)))).sort((a, b) => b.length - a.length)) out = out.split(p).join("[proxy]");
  return out;
}
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** yt-dlp's ERROR lines only: its WARNING lines (PO token, a 403 on one format) show up on runs that work. */
export function errorLines(stderr: string): string {
  return stderr
    .split(/\r?\n/)
    .filter((l) => /^ERROR:|^\S*Error:/.test(l.trim()))
    .join("\n");
}
/** The proxy itself said no (its balance ran out, its login is wrong, it is down or stalled): not YouTube's doing. */
const PROXY_RE = /unable to connect to proxy|proxyerror|tunnel connection failed|connect tunnel failed|tunnel failed, response 40\d|http error 407|proxy authentication required/i;
export const REFUSED_WORDS = "YouTube is refusing our server right now. Try again in a few minutes, or download the video and upload the file.";
/**
 * yt-dlp's errors say YouTube refused this address (a bot check, a rate limit, a file link tied to another IP), so a
 * fresh exit address may work. Judged on the ERROR lines only, and never when the proxy itself failed.
 */
export function refusedHere(stderr: string): boolean {
  const errs = errorLines(stderr);
  if (!errs || PROXY_RE.test(errs)) return false;
  return /not a bot|http error 429|too many requests|captcha|po token|http error 403|forbidden/i.test(errs);
}

const RULES: [RegExp, string][] = [
  [/in your country|geo[- ]?restrict|not available from your location/i, "That video isn't available in the country our server is in. Download it and upload the file instead."],
  [PROXY_RE, PROXY_WORDS],
  [/private video|video is private/i, INFO_WORDS.private],
  [/members[- ]only|join this channel/i, INFO_WORDS.members],
  [/confirm your age|age[- ]restricted|inappropriate for some users/i, INFO_WORDS.age],
  [/premium/i, INFO_WORDS.premium],
  [/not a bot|http error 429|too many requests|captcha|po token/i, REFUSED_WORDS],
  [/copyright/i, "That video was taken down on YouTube for copyright, so it can't be fetched."],
  [/terminated|has been removed|no longer available|video unavailable|does not exist|this video is unavailable/i, "That video is unavailable on YouTube: removed, or never there. Check the link."],
  [/premieres in|live event will begin|this live event|is_upcoming/i, INFO_WORDS.upcoming],
  [/requires payment|purchase/i, "That video has to be bought on YouTube, so it can't be fetched."],
  [/drm/i, INFO_WORDS.drm],
  [/requested format is not available|no video formats/i, "YouTube offered no file we can fetch for that video. Try again later, or upload the file."],
  [/unsupported url|not a valid url|incomplete youtube id/i, LINK_WORDS.bad],
  [/no space left|enospc/i, "The server ran out of disk space while fetching. Try again in a few minutes."],
  [/sign in/i, INFO_WORDS.signIn],
];
export const FETCH_FAILED = "We couldn't fetch that video from YouTube. Try again in a few minutes, or download it and upload the file.";

/** yt-dlp's error output -> the sentence the creator sees. Unknown errors get the general line, never the raw text. */
export function fetchProblem(stderr: string): string {
  const errs = errorLines(stderr);
  const text = errs || stderr;
  for (const [re, words] of RULES) if (re.test(text)) return words;
  return FETCH_FAILED;
}

/** A safe file name from the title ("My talk.mp4"), else the id. */
export function ytFileName(title: string | null | undefined, id: string): string {
  const base = String(title ?? "")
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 80)
    .trim();
  return `${base || `youtube-${id}`}.mp4`;
}

/** What the job keeps about where its video came from (ClipJob.sourceMeta, JSON). */
export interface SourceMeta {
  provider: "youtube";
  videoId: string;
  title: string | null;
  channel: string | null;
  /** Filed like an upload by the person who pasted the link (R1373). */
  filed: { uploadedById: string | null; workspaceKey: string | null };
  /** Set once the fetch picked its files. */
  height?: number;
  bytes?: number;
  /** The attempt count when the creator last retried: the counter never goes back, so it keeps fencing old runs. */
  retryBase?: number;
}

export function parseSourceMeta(raw: string | null | undefined): SourceMeta | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<SourceMeta>;
    if (o?.provider !== "youtube" || typeof o.videoId !== "string" || !YT_ID.test(o.videoId)) return null;
    const filed = (o.filed && typeof o.filed === "object" ? o.filed : {}) as SourceMeta["filed"];
    return {
      provider: "youtube",
      videoId: o.videoId,
      title: typeof o.title === "string" ? o.title.slice(0, 200) : null,
      channel: typeof o.channel === "string" ? o.channel.slice(0, 120) : null,
      filed: { uploadedById: typeof filed.uploadedById === "string" ? filed.uploadedById : null, workspaceKey: typeof filed.workspaceKey === "string" ? filed.workspaceKey : null },
      ...(typeof o.height === "number" ? { height: o.height } : {}),
      ...(typeof o.bytes === "number" ? { bytes: o.bytes } : {}),
      ...(typeof o.retryBase === "number" && Number.isInteger(o.retryBase) && o.retryBase >= 0 ? { retryBase: o.retryBase } : {}),
    };
  } catch {
    return null;
  }
}
