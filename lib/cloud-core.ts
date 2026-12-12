/**
 * R1461: bring a file in from Google Drive or Dropbox. The pieces both sides share: which picker shows which files,
 * what a picked file is, and the plain words. No server or browser imports, so the composer and the tests read it.
 *
 * The browser fetches the picked file and hands it to the same upload a file from this device takes (lib/client/
 * cloud-pick.ts), so every check, the photo resize, the PDF read and the resumable video upload stay one path.
 */

/** The public keys the pickers need. Null pieces stay hidden. */
export type CloudKeys = { dropbox: string | null; drive: { apiKey: string; clientId: string; appId: string } | null };
export const NO_CLOUD: CloudKeys = { dropbox: null, drive: null };

export type CloudKind = "video" | "image" | "pdf";
export type CloudSource = "drive" | "dropbox";
export const SOURCE_NAME: Record<CloudSource, string> = { drive: "Google Drive", dropbox: "Dropbox" };

const MIMES: Record<CloudKind, readonly string[]> = {
  video: ["video/mp4", "video/quicktime"],
  image: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"],
  pdf: ["application/pdf"],
};
const EXTS: Record<CloudKind, readonly string[]> = {
  video: [".mp4", ".mov"],
  image: [".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"],
  pdf: [".pdf"],
};
const BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".pdf": "application/pdf",
};

/** Drive's picker filter (a comma list of MIME types). */
export const driveMimes = (kinds: readonly CloudKind[]) => kinds.flatMap((k) => MIMES[k]).join(",");
/** Dropbox Chooser's filter (extensions with the dot). */
export const dropboxExtensions = (kinds: readonly CloudKind[]) => kinds.flatMap((k) => EXTS[k]);

const ext = (name: string) => {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i).toLowerCase();
};

/** The type to give the File: what Drive said when it is one we take, else read from the name (Dropbox says nothing). */
export function mimeFor(name: string, said?: string | null): string {
  const s = (said ?? "").toLowerCase();
  if (Object.values(MIMES).some((l) => l.includes(s))) return s;
  return BY_EXT[ext(name)] ?? "";
}

/** Which of `kinds` a picked file is, or null when it is none of them (a Google Doc, a ZIP...). */
export function kindOf(name: string, said: string | null | undefined, kinds: readonly CloudKind[]): CloudKind | null {
  const m = mimeFor(name, said);
  return kinds.find((k) => MIMES[k].includes(m)) ?? null;
}

/** A name safe to give the File: no folders, no control characters, never empty, at most 120 characters. */
export function cleanName(name: string, fallback = "file") {
  // eslint-disable-next-line no-control-regex
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!base) return fallback;
  if (base.length <= 120) return base;
  const e = ext(base);
  return base.slice(0, 120 - e.length) + e;
}

/** Only these hosts are fetched for a picked file: Dropbox's direct links and Drive's file API. */
export function allowedFileUrl(url: string, source: CloudSource): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  if (source === "dropbox") return u.hostname === "dl.dropboxusercontent.com";
  return u.hostname === "www.googleapis.com" && u.pathname.startsWith("/drive/v3/files/");
}

/**
 * The most one picked file may be, whatever the plan allows. A picked file is read into this tab's memory before it
 * goes up (a file from this device is read from disk as it goes), so a very big one could crash the tab.
 */
export const CLOUD_MAX_BYTES = 1024 * 1024 * 1024;

/** The size cap for one file of `kind`: the post's own cap when it has one, never above CLOUD_MAX_BYTES. */
export function capFor(kind: CloudKind, caps: Partial<Record<CloudKind, number | null>> = {}): number {
  const c = caps[kind];
  return c && c > 0 ? Math.min(c, CLOUD_MAX_BYTES) : CLOUD_MAX_BYTES;
}

/** Drive can hold a file with no extension; the upload checks read the name too, so give it the one its type has. */
export function withExt(name: string, mime: string): string {
  if (ext(name)) return name;
  const e = Object.entries(BY_EXT).find(([, m]) => m === mime)?.[0];
  return e ? name + e : name;
}

export const driveFileUrl = (id: string) => `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;

export const WORDS = {
  notThatKind: (name: string) => `"${name}" isn't a file this post takes.`,
  tooBig: (name: string, mb: number) => `"${name}" is over ${mb} MB, the most this upload takes.`,
  onlyRoom: (n: number) => `Only ${n} more fit here, so the first ${n} are coming in.`,
  /** Over CLOUD_MAX_BYTES but maybe not over the plan: the way that still works. */
  tooBigHere: (name: string, source: CloudSource) => `"${name}" is too big to bring in from ${SOURCE_NAME[source]} (over 1 GB). Download it, then upload it from this device.`,
  failed: (source: CloudSource) => `Couldn't get that file from ${SOURCE_NAME[source]}. Check your connection and try again, or download it and upload it from this device.`,
  blocked: (source: CloudSource) => `${SOURCE_NAME[source]} didn't open. Allow pop-ups for Outlly and try again.`,
} as const;
