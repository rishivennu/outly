import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { storeMetrics } from "@/lib/store/orders";

export const dynamic = "force-dynamic";

/** R1594 the sales dashboard numbers for 7, 30, 90 or 365 days, in one store mode. */
export const GET = adminRoute("store", async (req) => {
  const q = req.nextUrl.searchParams;
  const days = [7, 30, 90, 365].includes(Number(q.get("days"))) ? Number(q.get("days")) : 30;
  const m = q.get("mode");
  return json(await storeMetrics(days, m === "live" || m === "test" ? m : undefined), { headers: { "cache-control": "private, no-store" } });
});
