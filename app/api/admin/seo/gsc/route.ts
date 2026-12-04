import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { gscReport } from "@/lib/seo/gsc-cache";

export const dynamic = "force-dynamic";

export const POST = adminRoute("seo", async () => {
  const r = await gscReport(true);
  return json({ connected: r.connected, error: "error" in r ? r.error ?? null : null });
}, [4, 60_000]);
