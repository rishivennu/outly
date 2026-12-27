import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { ProductInput } from "@/lib/store/core";
import { getAdminProduct, updateProduct } from "@/lib/store/products";

export const dynamic = "force-dynamic";

export const GET = adminRoute<{ params: { id: string } }>("store", async (_req, { params }) =>
  json({ product: await getAdminProduct(params.id.slice(0, 40)) }, { headers: { "cache-control": "private, no-store" } }),
);

/** Save the editor. The editor always sends the whole product, so this is a full replace, not a patch. */
export const PUT = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const p = ProductInput.parse(await req.json());
  return json({ product: await updateProduct(params.id.slice(0, 40), p, admin) });
}, [60, 60_000]);
