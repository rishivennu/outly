/**
 * R1365 photos in the support chat: the rules both sides share (no database, no server-only imports), so the
 * widget, the admin console, the routes and the tests read the same limits. The browser only mirrors them;
 * the upload route enforces every one again.
 */
export const PHOTO_MAX = 4;
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const PHOTO_LONG_SIDE = 2000;
export const PHOTO_THUMB_SIDE = 320;
/** Signed links live this long; the widget and the console ask for fresh ones (once) when an image fails to load. */
export const PHOTO_URL_TTL_S = 15 * 60;
/** An upload never sent with a message is removed after this. */
export const PHOTO_STALE_MS = 60 * 60_000;
/** Per person: uploads in a window. Enough for several messages of four, not enough to fill a bucket. */
export const PHOTO_RATE = { limit: 24, windowMs: 10 * 60_000 } as const;
export const PHOTO_ACCEPT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
/** What the file picker offers. HEIC/HEIF are offered because the browser converts them where it can (Safari). */
export const PHOTO_PICKER = "image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif";

export type SniffedType = "image/jpeg" | "image/png" | "image/webp" | "image/heic";

/** The real type from the first bytes, never from the name or the declared type. */
export function sniffPhoto(b: Uint8Array): SniffedType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (b.length >= 12 && ascii(4, 8) === "ftyp" && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(ascii(8, 12))) return "image/heic";
  return null;
}

export const isAcceptedType = (t: SniffedType | null): t is (typeof PHOTO_ACCEPT_TYPES)[number] => !!t && (PHOTO_ACCEPT_TYPES as readonly string[]).includes(t);

/** The size a picture ends up at: never upscaled, the long side capped. */
export function fitInside(w: number, h: number, max: number) {
  if (!w || !h) return { w: 0, h: 0 };
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

/** One photo on the wire: signed links only, never a storage key. */
export type WirePhoto = { id: string; w: number; h: number; thumb: string; full: string };

/** "photo" for one, "photos" for more, as the admin preview and the queue line read. */
export const photoPreview = (n: number) => (n <= 0 ? "" : n === 1 ? "Photo" : `${n} photos`);

/** Why a picked file can't go, before any upload. The server says the same things on its side. */
export type PhotoProblem = "type" | "size" | "count";
export function precheck(f: { type: string; name: string; size: number }): PhotoProblem | null {
  const t = (f.type || "").toLowerCase();
  const okType = /^image\/(jpeg|jpg|png|webp|heic|heif)$/.test(t) || (!t && /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
  if (!okType) return "type";
  if (f.size > PHOTO_MAX_BYTES && !isHeicFile(f)) return "size";
  return null;
}
/** HEIC/HEIF goes through the browser's converter first (it decodes only where the browser can read it). */
export const isHeicFile = (f: { type: string; name: string }) => /^image\/hei[cf]$/i.test(f.type || "") || /\.hei[cf]$/i.test(f.name);

/** One photo in the composer, from picking it to its server id. */
export type Draft = {
  key: string;
  name: string;
  preview: string;
  status: "uploading" | "done" | "failed";
  progress: number;
  error?: string;
  photo?: WirePhoto;
};

/** How many of `incoming` fit next to what is already in the composer. */
export function roomFor(drafts: Pick<Draft, "key">[], incoming: number) {
  const room = Math.max(0, PHOTO_MAX - drafts.length);
  return { take: Math.min(room, incoming), dropped: Math.max(0, incoming - room) };
}

/** Send waits for uploads; a failed one must be retried or removed first. Photos alone are a message. */
export function canSend(text: string, drafts: Pick<Draft, "status">[]) {
  if (drafts.some((d) => d.status !== "done")) return false;
  return text.trim().length > 0 || drafts.length > 0;
}
export const uploading = (drafts: Pick<Draft, "status">[]) => drafts.some((d) => d.status === "uploading");
export const doneIds = (drafts: Pick<Draft, "status" | "photo">[]) => drafts.filter((d) => d.status === "done" && d.photo).map((d) => d.photo!.id);

/** Fresh links folded into the photos already shown, by id. Photos without a fresh link keep theirs. */
export function refreshPhotos(list: WirePhoto[] | undefined, fresh: WirePhoto[]): WirePhoto[] | undefined {
  if (!list?.length) return list;
  const by = new Map(fresh.map((p) => [p.id, p]));
  return list.map((p) => by.get(p.id) ?? p);
}

/** Ids from a list of strings, deduped, capped, only id-shaped. */
export function cleanIds(v: unknown, max = PHOTO_MAX): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) if (typeof x === "string" && /^[A-Za-z0-9_-]{8,40}$/.test(x) && !out.includes(x)) out.push(x);
  return out.slice(0, max);
}
