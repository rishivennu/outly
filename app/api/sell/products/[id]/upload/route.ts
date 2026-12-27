import { HttpError, json, route } from "@/lib/http";
import { COVER_MAX_BYTES, FILE_MAX_BYTES, PREVIEW_IMAGE_MAX_BYTES } from "@/lib/store/core";
import { readUpload } from "@/lib/store/upload";
import { sellerRemovePreview, sellerUpload, type SellerFileKind } from "@/lib/marketplace/moderation";
import { requireSeller, sellerProduct } from "@/lib/marketplace/views";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX: Record<SellerFileKind, [number, string]> = { file: [FILE_MAX_BYTES, "PDF"], cover: [COVER_MAX_BYTES, "cover image"], image: [PREVIEW_IMAGE_MAX_BYTES, "sample picture"] };

/** R1597 ?kind=file|cover|image. Part 1's checks run on the bytes; a new file sends an approved product back to review. */
export const POST = route<{ params: { id: string } }>(async (req, { user, params }) => {
  const kind = req.nextUrl.searchParams.get("kind") as SellerFileKind;
  if (!MAX[kind]) throw new HttpError(400, "Unknown upload.", "VALIDATION");
  const s = await requireSeller(user);
  const f = await readUpload(req, MAX[kind][0], MAX[kind][1]);
  const label = String(f.form.get("label") ?? "").slice(0, 80);
  await sellerUpload(s, params.id, kind, { bytes: f.bytes, name: f.name, type: f.type, label });
  return json({ product: await sellerProduct(s, params.id) });
}, { limit: [12, 60_000], maxBody: FILE_MAX_BYTES + 256 * 1024 });

export const DELETE = route<{ params: { id: string } }>(async (req, { user, params }) => {
  const s = await requireSeller(user);
  await sellerRemovePreview(s, params.id, req.nextUrl.searchParams.get("previewId") ?? "");
  return json({ product: await sellerProduct(s, params.id) });
}, { limit: [30, 60_000] });
