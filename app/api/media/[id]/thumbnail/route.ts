import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { storage } from "@/lib/storage";
import { mediaView, ownedMedia } from "@/lib/services";
import { nextThumbKey, ownThumbKey } from "@/lib/media/thumb-core";

export const runtime = "nodejs";

/** Poster frame captured in the browser (canvas → JPEG): at upload, or later by useThumbRecovery for a card with no picture. */
export const PUT = route(async (req, { user, params }) => {
  const m = await ownedMedia(user.id, params.id);
  if (req.headers.get("content-type") !== "image/jpeg") throw new HttpError(415, "Thumbnail must be a JPEG.");
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > 3 * 1024 * 1024) throw new HttpError(413, "Thumbnail too large.");
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new HttpError(415, "Thumbnail must be a JPEG.");
  // R1558: a replaced picture gets a new key, so its preview URL (v= tag) changes and cached cards refresh.
  const key = nextThumbKey(user.id, m.id, m.thumbnailKey);
  await storage.put(key, buf, "image/jpeg");
  const updated = await db.media.update({ where: { id: m.id }, data: { thumbnailKey: key } });
  if (m.thumbnailKey && m.thumbnailKey !== key && ownThumbKey(user.id, m.id, m.thumbnailKey)) await storage.remove(m.thumbnailKey).catch(() => {});
  return json({ media: await mediaView(updated) });
}, { maxBody: 3 * 1024 * 1024 + 64 * 1024 });
