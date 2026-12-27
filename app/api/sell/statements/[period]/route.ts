import { HttpError, route } from "@/lib/http";
import { statementPdf } from "@/lib/marketplace/statements";
import { requireSeller } from "@/lib/marketplace/views";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** R1597 one statement as a PDF download. */
export const GET = route<{ params: { period: string } }>(async (_req, { user, params }) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(params.period)) throw new HttpError(404, "No statement for that month.", "NOT_FOUND");
  const s = await requireSeller(user);
  const { pdf, fileName } = await statementPdf(s.id, params.period);
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${fileName.replace(/[^\w.-]+/g, "_")}"`, "cache-control": "private, no-store" } });
}, { limit: [20, 60_000] });
