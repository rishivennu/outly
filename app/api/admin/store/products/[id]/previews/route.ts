import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { PREVIEW_IMAGE_MAX_BYTES } from "@/lib/store/core";
import { addPreviewImage, getAdminProduct, rebuildPreviewPdf, removePreview } from "@/lib/store/products";
import { readUpload } from "@/lib/store/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * R1594 public samples. A picture upload adds a sample image; `?rebuild=1` rebuilds the free sample PDF from the
 * pages chosen in the editor (only those pages, from the current file, stamped as a sample).
 */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const id = params.id.slice(0, 40);
  if (req.nextUrl.searchParams.get("rebuild") === "1") {
    await rebuildPreviewPdf(id);
    return json({ product: await getAdminProduct(id) });
  }
  const f = await readUpload(req, PREVIEW_IMAGE_MAX_BYTES, "sample image");
  const label = String(f.form.get("label") ?? "").slice(0, 80);
  return json({ product: await addPreviewImage(id, f.bytes, f.type, label, admin) });
}, [20, 60_000]);

export const DELETE = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const previewId = (req.nextUrl.searchParams.get("previewId") ?? "").slice(0, 40);
  return json({ product: await removePreview(params.id.slice(0, 40), previewId, admin) });
}, [30, 60_000]);
