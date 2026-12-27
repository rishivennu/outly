import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { listOrders, ordersCsv, type OrderFilter } from "@/lib/store/orders";

export const dynamic = "force-dynamic";

const filterOf = (q: URLSearchParams): OrderFilter => ({
  q: (q.get("q") ?? "").slice(0, 120),
  status: (q.get("status") ?? "").slice(0, 30),
  productId: (q.get("product") ?? "").slice(0, 40),
  mode: (q.get("mode") ?? "").slice(0, 10),
  page: Math.max(1, Math.min(10_000, Number(q.get("page")) || 1)),
});

/** R1594 the orders table (`?format=csv` exports what the filters match). No card data exists here to show. */
export const GET = adminRoute("store", async (req) => {
  const f = filterOf(req.nextUrl.searchParams);
  if (req.nextUrl.searchParams.get("format") === "csv") {
    const csv = await ordersCsv(f);
    const day = new Date().toISOString().slice(0, 10);
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="outlly-store-orders-${day}.csv"`, "cache-control": "private, no-store" } });
  }
  return json(await listOrders(f), { headers: { "cache-control": "private, no-store" } });
});
