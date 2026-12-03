import "server-only";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { storage } from "../storage";
import { limitShared } from "../rate-limit";
import { can, type AdminRole } from "../admin/perms";
import {
  PHOTO_LONG_SIDE,
  PHOTO_MAX,
  PHOTO_MAX_BYTES,
  PHOTO_RATE,
  PHOTO_STALE_MS,
  PHOTO_THUMB_SIDE,
  PHOTO_URL_TTL_S,
  cleanIds,
  isAcceptedType,
  sniffPhoto,
  type WirePhoto,
} from "./attachments-core";

type Tx = Prisma.TransactionClient;
type Row = { id: string; storageKey: string; thumbKey: string; width: number; height: number };
const ROW = { id: true, storageKey: true, thumbKey: true, width: true, height: true } as const;

// The server is a 512 MB box that idles near 400 MB, and sharp decodes outside the JS heap: an 8 MB JPEG near
// 25 MP already needs about 100 MB native while it is open. So: a 25 MP cap read from the header before any
// decode, one libvips thread, no libvips cache, and one re-encode at a time per process (others wait their turn).
const MAX_PIXELS = 25_000_000;
sharp.concurrency(1);
sharp.cache(false);

let gate: Promise<unknown> = Promise.resolve();
let active = 0;
/** For tests: how many re-encodes are decoding right now (never more than 1). */
export const reencodesInFlight = () => active;
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = async () => {
    active++;
    try {
      return await fn();
    } finally {
      active--;
    }
  };
  const next = gate.then(run, run);
  gate = next.catch(() => {});
  return next;
}

export const PHOTO_TEXT = {
  signedOut: "Sign in to send photos.",
  type: "That file isn't a photo we can take. Send a JPEG, PNG or WebP.",
  heic: "This photo is in HEIC format, which we can't open here. Save it as a JPEG or PNG and try again.",
  size: "That photo is over 8 MB. Pick a smaller one.",
  broken: "That photo couldn't be opened. It may be damaged. Try another one.",
  rate: "That's a lot of photos in a few minutes. Give it a little while, then try again.",
  gone: "One of those photos is no longer available. Remove it and add it again.",
  count: `You can send up to ${PHOTO_MAX} photos in one message.`,
  pixels: "That photo is too large to open here (over 25 megapixels). Pick a smaller one or send a screenshot of it.",
} as const;

/**
 * Re-encodes the picture: orientation applied, then every bit of metadata dropped (EXIF, GPS, camera, ICC
 * comments), long side capped, transparency flattened on white, plus a small thumbnail. sharp writes no
 * metadata unless asked (withMetadata), so the output carries none.
 */
export async function reencode(input: Buffer) {
  await checkPixels(input);
  return oneAtATime(() => encode(input));
}

/** Reads only the header (no pixels are decoded) and refuses a picture over 25 MP with a plain reason. */
export async function checkPixels(input: Buffer) {
  const meta = await sharp(input, { limitInputPixels: false }).metadata().catch(() => null);
  if (!meta?.width || !meta.height) throw new HttpError(422, PHOTO_TEXT.broken, "BROKEN");
  if (meta.width * meta.height * (meta.pages ?? 1) > MAX_PIXELS) throw new HttpError(413, PHOTO_TEXT.pixels, "TOO_MANY_PIXELS");
}

async function encode(input: Buffer) {
  const base = () => sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" }).rotate();
  const full = await base()
    .resize({ width: PHOTO_LONG_SIDE, height: PHOTO_LONG_SIDE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  const thumb = await base()
    .resize({ width: PHOTO_THUMB_SIDE, height: PHOTO_THUMB_SIDE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 76, mozjpeg: true })
    .toBuffer();
  return { full: full.data, width: full.info.width, height: full.info.height, thumb };
}

/** Checks a raw upload: type by its bytes, size, and that it decodes at all. Throws the person's reason. */
export function checkUpload(buf: Buffer) {
  if (!buf.length) throw new HttpError(400, PHOTO_TEXT.type, "TYPE");
  if (buf.length > PHOTO_MAX_BYTES) throw new HttpError(413, PHOTO_TEXT.size, "TOO_LARGE");
  const t = sniffPhoto(buf);
  if (t === "image/heic") throw new HttpError(415, PHOTO_TEXT.heic, "HEIC");
  if (!isAcceptedType(t)) throw new HttpError(415, PHOTO_TEXT.type, "TYPE");
  return t;
}

/** One photo from a signed-in person, stored privately and waiting for its message. */
export async function storePhoto(userId: string, buf: Buffer): Promise<WirePhoto> {
  if (!(await limitShared(`support-photo:${userId}`, PHOTO_RATE.limit, PHOTO_RATE.windowMs)).ok) throw new HttpError(429, PHOTO_TEXT.rate, "RATE_LIMITED");
  checkUpload(buf);
  const out = await reencode(buf).catch((e) => {
    if (e instanceof HttpError) throw e;
    throw new HttpError(422, PHOTO_TEXT.broken, "BROKEN");
  });
  const name = randomBytes(12).toString("hex");
  const key = `support/${userId}/${name}.jpg`;
  const thumbKey = `support/${userId}/${name}_t.jpg`;
  // The row is written before the files, so no file ever exists without a row the sweeps can find.
  const row = await db.supportAttachment.create({
    data: { userId, storageKey: key, thumbKey, width: out.width, height: out.height, bytes: out.full.length },
    select: ROW,
  });
  const mine = { id: row.id, userId, storageKey: key, thumbKey };
  try {
    await storage.put(key, out.full, "image/jpeg", PHOTO_MAX_BYTES);
    await storage.put(thumbKey, out.thumb, "image/jpeg", PHOTO_MAX_BYTES);
  } catch (e) {
    await dropRows([mine]).catch(() => {});
    await Promise.all([storage.remove(key), storage.remove(thumbKey)]).catch(() => {});
    throw e;
  }
  // The account may have been deleted while this upload was running (its cleanup could even have run before
  // the files landed). Then the files go now, the durable way, and the upload is refused.
  const [still, user] = await Promise.all([
    db.supportAttachment.count({ where: { id: row.id } }),
    db.user.count({ where: { id: userId } }),
  ]);
  if (!still || !user) {
    await (still ? dropRows([mine]) : queueRemoval([mine]));
    await Promise.all([storage.remove(key), storage.remove(thumbKey)]).catch(() => {});
    throw new HttpError(401, PHOTO_TEXT.signedOut, "SIGNED_OUT");
  }
  // Leftovers from earlier sessions go a few at a time, so no single upload pays for a big clean.
  sweepSupportPhotos({ limit: 5 }).catch((e) => console.error("[support-photo] sweep", e));
  return (await sign([row]))[0]!;
}

async function sign(rows: Row[]): Promise<WirePhoto[]> {
  return Promise.all(
    rows.map(async (r) => {
      const [full, thumb] = await Promise.all([storage.signedUrl(r.storageKey, PHOTO_URL_TTL_S), storage.signedUrl(r.thumbKey, PHOTO_URL_TTL_S)]);
      return { id: r.id, w: r.width, h: r.height, full, thumb };
    }),
  );
}

/**
 * The ids a message may carry: every one this person's own upload, not yet on a message. Checked before any
 * answer is written (so a bad id never costs a model call) and again inside the write (attachPhotos).
 */
export async function claimable(userId: string, raw: unknown): Promise<string[]> {
  if (raw == null) return [];
  if (Array.isArray(raw) && raw.length > PHOTO_MAX) throw new HttpError(400, PHOTO_TEXT.count, "TOO_MANY");
  const ids = cleanIds(raw);
  if (Array.isArray(raw) && ids.length !== raw.length) throw new HttpError(400, PHOTO_TEXT.gone, "PHOTO_GONE");
  if (!ids.length) return [];
  const n = await db.supportAttachment.count({ where: { id: { in: ids }, userId, status: "uploaded" } });
  if (n !== ids.length) throw new HttpError(409, PHOTO_TEXT.gone, "PHOTO_GONE");
  return ids;
}

/** Puts the photos on the message, in the order sent, inside the message's own transaction. All or nothing. */
export async function attachPhotos(tx: Tx, userId: string, ids: string[], conversationId: string, messageId: string) {
  if (!ids.length) return;
  const now = new Date();
  for (const [i, id] of ids.entries()) {
    const r = await tx.supportAttachment.updateMany({
      where: { id, userId, status: "uploaded" },
      data: { status: "attached", conversationId, messageId, position: i, attachedAt: now, checkedAt: now },
    });
    if (r.count !== 1) throw new HttpError(409, PHOTO_TEXT.gone, "PHOTO_GONE");
  }
}

/** Photos per message, with fresh signed links. Only ever called after the caller checked who may read them. */
export async function photosFor(messageIds: string[]): Promise<Map<string, WirePhoto[]>> {
  const out = new Map<string, WirePhoto[]>();
  if (!messageIds.length) return out;
  const rows = await db.supportAttachment.findMany({
    where: { messageId: { in: messageIds }, status: "attached" },
    orderBy: [{ messageId: "asc" }, { position: "asc" }],
    select: { ...ROW, messageId: true },
  });
  const signed = await sign(rows);
  rows.forEach((r, i) => out.set(r.messageId!, [...(out.get(r.messageId!) ?? []), signed[i]!]));
  return out;
}

/** The same messages, each with its photos when it has any. */
export async function withPhotos<T extends { id: string }>(msgs: T[]): Promise<(T & { photos?: WirePhoto[] })[]> {
  const map = await photosFor(msgs.map((m) => m.id));
  if (!map.size) return msgs;
  return msgs.map((m) => (map.has(m.id) ? { ...m, photos: map.get(m.id) } : m));
}

export type PhotoViewer = { userId: string } | { adminRole: AdminRole };
const adminMayRead = (role: AdminRole) => can(role, "live") || can(role, "tickets");

/**
 * Fresh links for photos already on screen (an image failed to load, or the chat came back after a while).
 * The owner: their own uploads, and photos in conversations that are still theirs. A support admin: photos
 * on messages. An id alone opens nothing: a stranger's ids come back as nothing.
 */
export async function freshLinks(viewer: PhotoViewer, raw: unknown): Promise<WirePhoto[]> {
  const ids = cleanIds(raw, 40);
  if (!ids.length) return [];
  if ("adminRole" in viewer) {
    if (!adminMayRead(viewer.adminRole)) return [];
    return sign(await db.supportAttachment.findMany({ where: { id: { in: ids }, status: "attached" }, select: ROW }));
  }
  const rows = await db.supportAttachment.findMany({ where: { id: { in: ids }, userId: viewer.userId }, select: { ...ROW, conversationId: true, status: true } });
  const convs = [...new Set(rows.map((r) => r.conversationId).filter((c): c is string => !!c))];
  const mine = new Set(
    convs.length ? (await db.pipConversation.findMany({ where: { id: { in: convs }, userId: viewer.userId }, select: { id: true } })).map((c) => c.id) : [],
  );
  return sign(rows.filter((r) => (r.status === "uploaded" && !r.conversationId) || (!!r.conversationId && mine.has(r.conversationId))));
}

/** A ticket's photos: from the live chats linked to it (SupportSession.ticketId), oldest first. Admins only. */
export async function photosForTicket(adminRole: AdminRole, ticketId: string) {
  if (!can(adminRole, "tickets")) throw new HttpError(403, "Your role can't open tickets.", "FORBIDDEN");
  const sessions = await db.supportSession.findMany({ where: { ticketId }, select: { conversationId: true } });
  const convs = [...new Set(sessions.map((s) => s.conversationId))];
  if (!convs.length) return [];
  const rows = await db.supportAttachment.findMany({
    where: { conversationId: { in: convs }, status: "attached" },
    orderBy: [{ attachedAt: "asc" }, { position: "asc" }],
    take: 60,
    select: { ...ROW, attachedAt: true },
  });
  const signed = await sign(rows);
  return signed.map((p, i) => ({ ...p, at: rows[i]!.attachedAt?.toISOString() ?? null }));
}

/** Removed from the composer before sending: the upload goes now, not an hour later. */
export async function removeUnsent(userId: string, id: string) {
  const rows = await db.supportAttachment.findMany({ where: { id, userId, status: "uploaded" }, select: { id: true, userId: true, storageKey: true, thumbKey: true } });
  if (rows.length) await dropRows(rows);
  return { ok: true as const, removed: rows.length };
}

/**
 * Files first get durable StorageCleanup rows (the account-deletion sweeper, runCleanups, removes them with
 * retries), in the same transaction that drops the attachment rows, so a crash never leaves a file nobody tracks.
 */
type Dropped = { id: string; userId: string; storageKey: string; thumbKey: string };
const cleanupRows = (rows: Dropped[]) =>
  db.storageCleanup.createMany({ data: rows.flatMap((r) => [r.storageKey, r.thumbKey].map((key) => ({ key, userId: r.userId, purpose: "support" }))) });
const queueRemoval = async (rows: Dropped[]) => void (rows.length && (await cleanupRows(rows)));
async function dropRows(rows: Dropped[]) {
  if (!rows.length) return;
  await db.$transaction([cleanupRows(rows), db.supportAttachment.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } })]);
}

/**
 * Housekeeping, bounded and safe on every tick:
 * 1. uploads never sent with a message, older than PHOTO_STALE_MS;
 * 2. photos whose conversation is gone (kept 90 days, or removed with the account): rows have no relation on
 *    purpose, so they outlive the cascade and their files are found here. Checked oldest-check first, so every row
 *    comes round in turn.
 */
export async function sweepSupportPhotos(o: { now?: Date; limit?: number } = {}) {
  const now = o.now ?? new Date();
  const limit = Math.min(Math.max(o.limit ?? 50, 1), 200);
  const SEL = { id: true, userId: true, storageKey: true, thumbKey: true, conversationId: true } as const;
  const stale = await db.supportAttachment.findMany({ where: { status: "uploaded", createdAt: { lt: new Date(now.getTime() - PHOTO_STALE_MS) } }, take: limit, select: SEL });
  await dropRows(stale);
  const check = await db.supportAttachment.findMany({ where: { status: "attached" }, orderBy: { checkedAt: "asc" }, take: limit, select: SEL });
  const convIds = [...new Set(check.map((r) => r.conversationId).filter((c): c is string => !!c))];
  const alive = new Set(convIds.length ? (await db.pipConversation.findMany({ where: { id: { in: convIds } }, select: { id: true } })).map((c) => c.id) : []);
  const orphans = check.filter((r) => !r.conversationId || !alive.has(r.conversationId));
  await dropRows(orphans);
  const kept = check.filter((r) => !orphans.includes(r)).map((r) => r.id);
  if (kept.length) await db.supportAttachment.updateMany({ where: { id: { in: kept } }, data: { checkedAt: now } });
  return { stale: stale.length, orphaned: orphans.length };
}

/**
 * For account deletion: every photo this person sent, in the shape cleanupKeys() takes. The deletion transaction
 * removes only these rows (by storageKey), so a photo uploaded after this read keeps its row and is dropped by
 * dropUserPhotos right after the transaction (or by storePhoto's own check, or the stale sweep).
 */
export async function supportPhotoKeys(userId: string) {
  const rows = await db.supportAttachment.findMany({ where: { userId }, select: { storageKey: true, thumbKey: true } });
  return rows.map((r) => ({ storageKey: r.storageKey, thumbnailKey: r.thumbKey }));
}

/** After an account is deleted: whatever photo rows are still there, their files queued for removal. */
export async function dropUserPhotos(userId: string) {
  let dropped = 0;
  for (;;) {
    const rows = await db.supportAttachment.findMany({ where: { userId }, take: 200, select: { id: true, userId: true, storageKey: true, thumbKey: true } });
    if (!rows.length) return dropped;
    await dropRows(rows);
    dropped += rows.length;
  }
}
