import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { decideReport } from "@/lib/marketplace/moderation";

export const dynamic = "force-dynamic";

/** R1597 action (optionally taking the product down, or restoring it for an appeal) or dismiss a report. */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  await decideReport(admin, params.id, await req.json());
  return json({ ok: true, message: "Report decided." });
}, [60, 60_000]);
