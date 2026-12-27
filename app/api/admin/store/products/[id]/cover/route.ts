import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { COVER_MAX_BYTES } from "@/lib/store/core";
import { uploadCover } from "@/lib/store/products";
import { readUpload } from "@/lib/store/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** R1594 the cover (PNG, JPG or WebP), re-encoded as WebP without metadata before it is stored. */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const f = await readUpload(req, COVER_MAX_BYTES, "cover image");
  return json({ product: await uploadCover(params.id.slice(0, 40), f.bytes, f.type, admin) });
}, [20, 60_000]);
