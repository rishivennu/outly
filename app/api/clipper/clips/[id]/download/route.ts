import { Readable } from "node:stream";
import { json, route } from "@/lib/http";
import { clipDownload, clipFile } from "@/lib/clipper/jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const attachment = (name: string) => `attachment; filename="${name.replace(/[^\w.\- ]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/**
 * R1321: the rendered file of a clip (its Media view). R1361: `media.url` downloads it as an attachment: `?file=1`
 * streams the owner's file from storage with Content-Disposition (no storage driver signs one into its URLs).
 */
export const GET = route(
  async (req, { user, params }) => {
    if (new URL(req.url).searchParams.get("file") !== "1") return json(await clipDownload(user.id, params.id), { headers: { "cache-control": "private, no-store" } });
    const f = await clipFile(user.id, params.id);
    return new Response(Readable.toWeb(f.stream) as ReadableStream, {
      headers: { "content-type": f.mimeType, ...(f.size ? { "content-length": String(f.size) } : {}), "content-disposition": attachment(f.filename), "cache-control": "private, no-store" },
    });
  },
  { limit: [120, 60_000] },
);
