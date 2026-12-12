import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { setErrorResolved } from "@/lib/errors/admin";

export const dynamic = "force-dynamic";

const Body = z.object({ resolved: z.boolean(), note: z.string().trim().max(500).default("") });

/** R1460: mark one error fixed (with an optional note) or open again. Audit-logged. */
export const POST = adminRoute<{ params: { id: string } }>(
  "health",
  async (req, { admin, params }) => {
    const b = Body.parse(await req.json());
    const r = await setErrorResolved(admin, params.id.slice(0, 40), b.resolved, b.note);
    return json({ ok: true, ...r });
  },
  [60, 60_000],
);
