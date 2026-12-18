import { HttpError, json, route } from "@/lib/http";
import { getCurrentUser, realUserId } from "@/lib/auth";
import { getAdmin } from "@/lib/admin/auth";
import { freshLinks, photosForTicket, PHOTO_TEXT, storePhoto } from "@/lib/support/attachments";
import { PHOTO_MAX_BYTES } from "@/lib/support/attachments-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "private, no-store" };

/** The body, refused the moment it passes the cap (a missing or false content-length can't get past this). */
async function readCapped(req: Request, max: number) {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) throw new HttpError(413, PHOTO_TEXT.size, "TOO_LARGE");
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, PHOTO_TEXT.size, "TOO_LARGE");
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/**
 * R1365: one photo for the support chat, as the raw bytes (the browser sends the file itself, so the upload has
 * real progress). Signed in only. The type is read from the bytes, the picture is re-encoded without metadata,
 * and it waits privately for the message it goes with. Answers with the photo's id and short-lived links.
 */
export const POST = route(async (req, { user }) => {
  const buf = await readCapped(req, PHOTO_MAX_BYTES);
  return json({ photo: await storePhoto(realUserId(user), buf) }, { status: 201, headers: NO_STORE });
}, { limit: [30, 60_000], maxBody: Infinity });

/**
 * Fresh links. ?ids=a,b,c for photos on screen (the owner of the conversation, or a support admin), or
 * ?ticketId= for the photos from the live chats linked to a ticket (admins with ticket access).
 */
export const GET = route(async (req) => {
  const p = req.nextUrl.searchParams;
  const ticketId = p.get("ticketId");
  if (ticketId) {
    const admin = await getAdmin();
    if (!admin) throw new HttpError(401, "Sign in to the admin console again.", "UNAUTHENTICATED");
    return json({ items: await photosForTicket(admin.role, ticketId.slice(0, 40)) }, { headers: NO_STORE });
  }
  const ids = (p.get("ids") ?? "").split(",").filter(Boolean).slice(0, 40);
  // The console page sends the admin cookie; the widget sends the person's own session. Admin first, so a
  // specialist who is also signed in as a creator still sees the customer's photos.
  const admin = p.get("as") === "admin" ? await getAdmin() : null;
  if (admin) return json({ items: await freshLinks({ adminRole: admin.role }, ids) }, { headers: NO_STORE });
  const me = await getCurrentUser();
  if (!me) throw new HttpError(401, "Please sign in again.", "UNAUTHENTICATED");
  return json({ items: await freshLinks({ userId: realUserId(me) }, ids) }, { headers: NO_STORE });
}, { auth: false, limit: [60, 60_000] });
