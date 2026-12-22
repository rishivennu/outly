import { Readable } from "node:stream";
import { route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { exportFile } from "@/lib/editor/export";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const attachment = (name: string) => `attachment; filename="${name.replace(/[^\w.\- ]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/** R1564: the finished video as a download (streamed: no storage driver signs a file name). */
export const GET = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    const f = await exportFile(user.id, params.id);
    const body = Readable.toWeb(f.stream) as ReadableStream<Uint8Array>; // static import: a bundled dynamic import has no .Readable
    return new Response(body, { headers: { "content-type": f.mimeType, ...(f.size ? { "content-length": String(f.size) } : {}), "content-disposition": attachment(f.filename), "cache-control": "private, no-store" } });
  },
  { limit: [60, 60_000] },
);
