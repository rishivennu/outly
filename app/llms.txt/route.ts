import { pageOn } from "@/lib/landing";
import { copyPlans } from "@/lib/billing/plans";
import { llmsText } from "@/lib/marketing/llms";
import { clipsOn } from "@/lib/marketing/plan-copy";
import { getConfig } from "@/lib/settings";
import { liveNow } from "@/lib/social/registry";
import { siteUrl } from "@/lib/site-url";
import { CORE_PLATFORMS } from "@/lib/domain";

/**
 * R1358: /llms.txt (lib/marketing/llms.ts). The comparison pages are left out while the admin has them switched off.
 * Rendered per request (the switch is a database read, which must not run during the build); the edge caches it for
 * five minutes through the cache-control header.
 * R1367: the platforms sentence follows the admin's platform switches (liveNow), like the home page.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const [compare, plans, live] = await Promise.all([
    getConfig("landing").then((cfg) => pageOn(cfg, "versus")).catch(() => true),
    copyPlans(),
    liveNow().catch(() => [...CORE_PLATFORMS]),
  ]);
  return new Response(llmsText(siteUrl(), { compare, clips: clipsOn(plans), live }), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } });
}
