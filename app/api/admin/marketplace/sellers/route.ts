import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { listSellers } from "@/lib/marketplace/sellers";

export const dynamic = "force-dynamic";

export const GET = adminRoute("store", async (req) => {
  const q = req.nextUrl.searchParams;
  return json(await listSellers({ status: q.get("status")?.slice(0, 20) || undefined, q: q.get("q")?.slice(0, 100) || undefined, cursor: q.get("cursor")?.slice(0, 60) || undefined, take: 50 }), { headers: { "cache-control": "private, no-store" } });
});
