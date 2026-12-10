import { json, route } from "@/lib/http";
import { mediaView } from "@/lib/services";
import { storeVideoStream } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Streaming upload: raw body (not multipart) so a 500 MB file never sits in memory. The pipeline is lib/media/upload-server.ts. */
export const POST = route(
  async (req, { user }) => {
    const media = await storeVideoStream(user, {
      filename: (req.nextUrl.searchParams.get("name") ?? "video.mp4").slice(0, 200),
      mime: req.headers.get("content-type")?.split(";")[0] ?? "",
      declared: Number(req.headers.get("content-length") ?? 0),
      body: req.body,
    });
    return json({ media: await mediaView(media) }, { status: 201 });
  },
  { limit: [20, 60_000] },
);
