import { HttpError, json, route } from "@/lib/http";
import { marketplaceState } from "@/lib/marketplace/sellers";
import { createReport } from "@/lib/marketplace/moderation";

export const dynamic = "force-dynamic";

/** R1597 public report on a seller product (abuse or copyright). No sign-in; nothing changes until an admin acts. */
export const POST = route(async (req) => {
  if (!(await marketplaceState()).gate.storefront) throw new HttpError(404, "Not found.", "NOT_FOUND");
  await createReport(await req.json());
  return json({ ok: true, message: "Thanks. We review every report and reply by email." });
}, { auth: false, limit: [5, 600_000] });
