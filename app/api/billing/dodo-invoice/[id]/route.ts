import { type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getAdmin } from "@/lib/admin/auth";
import { can } from "@/lib/admin/perms";
import { getConfig } from "@/lib/settings";
import { dodo } from "@/lib/billing/providers";
import { rateLimit } from "@/lib/rate-limit";

/**
 * R1482: Dodo Payments is the merchant of record for its payments, so the tax invoice is Dodo's. This hands the
 * payment's owner (or an admin with payments) Dodo's PDF, read with the server key. Anyone else gets a 404.
 */
export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const p = await db.payment.findFirst({ where: { id: id.slice(0, 64), provider: "dodo" }, select: { userId: true, status: true, gatewayPaymentId: true } });
  const [user, admin] = await Promise.all([getCurrentUser(), getAdmin()]);
  // Billing belongs to the workspace owner (1048): a teammate (actor set) must not pass the owner check.
  const owner = !!user && !user.actor && user.id === p?.userId;
  if (!p || !(owner || can(admin?.role, "payments"))) return new Response("Not found", { status: 404 });
  if (!p.gatewayPaymentId || (p.status !== "succeeded" && p.status !== "refunded")) return new Response("Not found", { status: 404 });
  const rl = rateLimit(`dodo-invoice:${admin?.id ?? user?.id}`, 20, 60_000);
  if (!rl.ok) return new Response("Too many downloads. Try again in a minute.", { status: 429, headers: { "retry-after": String(rl.retryAfter ?? 60) } });
  const pdf = await dodo.invoicePdf(await getConfig("payments"), p.gatewayPaymentId).catch((e) => (console.error("[dodo invoice]", (e as Error).message), undefined));
  // R1537: 503, not 502: Cloudflare replaces a 502 with its own page and this sentence would never show.
  if (pdf === undefined) return new Response("Dodo Payments didn't answer. Try again in a minute, or use the invoice Dodo emailed you.", { status: 503, headers: { "retry-after": "60" } });
  if (!pdf) return new Response("Dodo Payments hasn't made the invoice yet. Try again in a few minutes.", { status: 404 });
  return new Response(new Uint8Array(pdf), {
    headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="dodo-invoice-${p.gatewayPaymentId}.pdf"`, "cache-control": "private, no-store" },
  });
}
