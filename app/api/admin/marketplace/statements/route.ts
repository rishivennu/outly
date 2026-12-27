import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { adminStatements, generateStatements } from "@/lib/marketplace/statements";
import { mpAudit, needPerm } from "@/lib/marketplace/moderation";

export const dynamic = "force-dynamic";

export const GET = adminRoute("store", async (req) => {
  const period = req.nextUrl.searchParams.get("period") ?? "";
  return json({ statements: await adminStatements(/^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? period : undefined) }, { headers: { "cache-control": "private, no-store" } });
});

const Body = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });

/** R1597 build statements for a closed month (existing ones are never rewritten). Super and finance. */
export const POST = adminRoute("store", async (req, { admin }) => {
  needPerm(admin.role, "money");
  const b = Body.parse(await req.json());
  const r = await generateStatements(b.period);
  await mpAudit(admin, "marketplace.statements.generate", "marketplace_settings", null, { period: b.period ?? "last", ...r });
  return json({ ...r, message: `${r.created} statements created, ${r.skipped} already existed.` });
}, [10, 60_000]);
