import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { ProductInput } from "@/lib/store/core";
import { createProduct, listAdminProducts } from "@/lib/store/products";

export const dynamic = "force-dynamic";

/** R1594 the store's products, every status, for the admin list. */
export const GET = adminRoute("store", async () => json({ products: await listAdminProducts() }, { headers: { "cache-control": "private, no-store" } }));

/** A new draft. Nothing is on sale until it is published. */
export const POST = adminRoute("store", async (req, { admin }) => {
  const p = ProductInput.parse(await req.json());
  return json({ product: await createProduct(p, admin) });
}, [30, 60_000]);
