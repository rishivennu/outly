import { json, route } from "@/lib/http";
import { mediaView } from "@/lib/services";
import { storeDocument, storeVideoStream } from "@/lib/media/upload-server";
import { DOC_MIME } from "@/lib/formats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streaming upload: raw body (not multipart) so a 500 MB file never sits in memory. The pipeline is
 * lib/media/upload-server.ts. R1445: a body sent as application/pdf is a LinkedIn document (storeDocument).
 */
export const POST = route(
  async (req, { user }) => {
    const mime = (req.headers.get("content-type")?.split(";")[0] ?? "").trim().toLowerCase();
    const declared = Number(req.headers.get("content-length") ?? 0);
    const name = req.nextUrl.searchParams.get("name");
    const media =
      mime === DOC_MIME
        ? await storeDocument(user, { filename: (name ?? "document.pdf").slice(0, 200), declared, body: req.body, signal: req.signal })
        : await storeVideoStream(user, { filename: (name ?? "video.mp4").slice(0, 200), mime, declared, body: req.body });
    return json({ media: await mediaView(media) }, { status: 201 });
  },
  { limit: [20, 60_000], maxBody: Infinity },
);
