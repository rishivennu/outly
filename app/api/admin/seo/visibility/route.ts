import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { db } from "@/lib/db";
import { RunBody, runsCsv, toView } from "@/lib/seo/visibility";
import { seoAudit } from "@/lib/seo/audit";

export const dynamic = "force-dynamic";

// ?format=csv downloads the whole log; otherwise the newest 500 rows as JSON.
export const GET = adminRoute("seo", async (req) => {
  const rows = (await db.aiVisibilityRun.findMany({ orderBy: [{ testedAt: "desc" }, { createdAt: "desc" }], take: 5000 })).map(toView);
  if (req.nextUrl.searchParams.get("format") === "csv") {
    return new Response(runsCsv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="outlly-ai-visibility-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" } });
  }
  return json({ runs: rows.slice(0, 500) });
});

export const POST = adminRoute("seo", async (req, { admin }) => {
  const b = RunBody.parse(await req.json());
  const row = await db.aiVisibilityRun.create({
    data: { ...b, testedAt: new Date(`${b.testedAt}T12:00:00Z`), features: JSON.stringify(b.features), sources: JSON.stringify(b.sources), recordedBy: admin.login.slice(0, 120) },
  });
  await seoAudit(admin, "seo.visibility.create", { targetId: row.id, after: b });
  return json({ run: toView(row) }, { status: 201 });
}, [60, 60_000]);
