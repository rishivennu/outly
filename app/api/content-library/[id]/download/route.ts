import { z } from "zod";
import { json, route } from "@/lib/http";
import { downloadItem, itemFile } from "@/lib/vault/actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Saving an imported original reads the whole file from the platform first.
export const maxDuration = 120;

const attachment = (name: string) => `attachment; filename="${name.replace(/[^\w.\- ]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

const body = z.object({ kind: z.enum(["original", "save_original", "caption"]), rights: z.boolean().optional() });

/** R1495: the original (saved into Outlly first for an imported post), or its caption. Every attempt is logged. */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => json(await downloadItem(user, params.id, body.parse(await req.json()))),
  { limit: [20, 60_000] },
);

/** R1495: ?file=<mediaId> streams one of the item's own files as an attachment. */
export const GET = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    const file = req.nextUrl.searchParams.get("file") ?? "";
    const f = await itemFile(user, params.id, file);
    return new Response(f.stream, {
      headers: { "content-type": f.mimeType, ...(f.size ? { "content-length": String(f.size) } : {}), "content-disposition": attachment(f.filename), "cache-control": "private, no-store" },
    });
  },
  { limit: [60, 60_000] },
);
