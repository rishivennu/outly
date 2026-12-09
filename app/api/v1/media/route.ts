import { z } from "zod";
import { apiJson, apiRoute } from "@/lib/api-v1";
import { mediaLibrary } from "@/lib/media/library";

export const dynamic = "force-dynamic";

const query = z.object({
  kind: z.enum(["image", "video"]).optional(),
  q: z.string().max(200).optional(),
  cursor: z.string().regex(/^[A-Za-z0-9]{1,40}$/, "Bad cursor.").optional(),
});

/** The media library, newest first, as far as this key's person can see it (lib/media/reach.ts). */
export const GET = apiRoute(
  async (req, { user }) => {
    const p = query.parse(Object.fromEntries(req.nextUrl.searchParams));
    const lib = await mediaLibrary(user, { kind: p.kind, q: p.q, cursor: p.cursor });
    return apiJson({
      data: lib.files.map((f) => ({ id: f.id, name: f.name, kind: f.kind, bytes: f.bytes, duration: f.duration, width: f.width, height: f.height, createdAt: f.createdAt, thumbnailUrl: f.thumbnailUrl, uses: f.uses })),
      nextCursor: lib.nextCursor,
    });
  },
  { name: "media", as: () => ({ method: "GET", path: "/api/library" }) },
);
