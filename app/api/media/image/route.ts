import { HttpError, json, route } from "@/lib/http";
import { mediaView } from "@/lib/services";
import { JPEG_MAX_BYTES, photoTooBig, storeJpeg } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 1131: one photo for a photo, carousel or story post. The body is the JPEG itself. It is small, so it is read
 * whole, then checked and stored by lib/media/upload-server.ts storeJpeg.
 */
export const POST = route(
  async (req, { user }) => {
    const filename = (req.nextUrl.searchParams.get("name") ?? "photo.jpg").slice(0, 200);
    const mime = req.headers.get("content-type")?.split(";")[0] ?? "";
    if (mime !== "image/jpeg") throw new HttpError(415, "Photos go up as JPEGs. Pick the photo again and Outlly will convert it.");
    const declared = Number(req.headers.get("content-length") ?? 0);
    if (declared > JPEG_MAX_BYTES) throw photoTooBig();
    const bytes = new Uint8Array(await req.arrayBuffer());
    const media = await storeJpeg(user, { filename, bytes });
    return json({ media: await mediaView(media) }, { status: 201 });
  },
  { limit: [60, 60_000], maxBody: JPEG_MAX_BYTES + 64 * 1024 },
);
