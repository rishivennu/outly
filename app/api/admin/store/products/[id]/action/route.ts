import { z } from "zod";
import { json } from "@/lib/http";
import { env } from "@/lib/env";
import { adminRoute } from "@/lib/admin/route";
import { previewToken } from "@/lib/store/rules";
import { duplicateProduct, getAdminProduct, setStatus, syncDodo } from "@/lib/store/products";

export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(["publish", "unpublish", "archive", "duplicate", "sync", "preview_link"]) });
const PREVIEW_DAYS = 7;

/** R1594 the product's lifecycle: publish (checks it is ready and gets its Dodo product first), unpublish, archive, duplicate. */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const id = params.id.slice(0, 40);
  const { action } = Body.parse(await req.json());
  if (action === "publish") return json({ product: await setStatus(id, "published", admin), message: "Published. It's on sale now." });
  if (action === "unpublish") return json({ product: await setStatus(id, "unpublished", admin), message: "Unpublished. Buyers keep their downloads." });
  if (action === "archive") return json({ product: await setStatus(id, "archived", admin), message: "Archived." });
  if (action === "duplicate") return json({ product: await duplicateProduct(id, admin), message: "Duplicated as a draft." });
  if (action === "sync") {
    const r = await syncDodo(id);
    return json({ product: await getAdminProduct(id), message: `Dodo product ready (${r.mode} mode).` });
  }
  const p = await getAdminProduct(id);
  const tok = previewToken(env.AUTH_SECRET, id, Date.now() + PREVIEW_DAYS * 86_400_000);
  return json({ url: `${p.url}?preview=${encodeURIComponent(tok)}`, days: PREVIEW_DAYS });
}, [40, 60_000]);
