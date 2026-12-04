import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { checkBase, runCheck } from "@/lib/seo/run-check";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

// Loads up to 80 of the site's own pages one after another, so it is rate-limited hard.
export const POST = adminRoute("seo", async (req) => {
  const snap = await runCheck(checkBase(req.url));
  return json({ ranAt: snap.ranAt, pages: snap.pages.length, problems: snap.pages.reduce((n, p) => n + p.problems.length, 0), stopped: !!snap.stopped });
}, [3, 60_000]);
