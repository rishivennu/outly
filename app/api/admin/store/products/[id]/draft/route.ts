import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { draftFromPdf } from "@/lib/store/ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * R1594 "Generate with AI": a page draft written only from the uploaded PDF. Nothing is saved; the editor shows it
 * next to the form and the admin picks what to keep. Lines with claims the store never makes are dropped and listed.
 */
export const POST = adminRoute<{ params: { id: string } }>("store", async (_req, { params }) => json({ draft: await draftFromPdf(params.id.slice(0, 40)) }), [6, 10 * 60_000]);
