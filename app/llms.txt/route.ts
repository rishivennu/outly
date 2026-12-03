import { pageOn } from "@/lib/landing";
import { copyPlans } from "@/lib/billing/plans";
import { llmsText } from "@/lib/marketing/llms";
import { clipsOn } from "@/lib/marketing/plan-copy";
import { getConfig } from "@/lib/settings";
import { siteUrl } from "@/lib/site-url";

/**
 * R1358: /llms.txt (lib/marketing/llms.ts). The comparison pages are left out while the admin has them switched off.
 * Rendered per request (the switch is a database read, which must not run during the build); the edge caches it for
 * five minutes through the cache-control header.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const [compare, plans] = await Promise.all([getConfig("landing").then((cfg) => pageOn(cfg, "versus")).catch(() => true), copyPlans()]);
  return new Response(llmsText(siteUrl(), { compare, clips: clipsOn(plans) }), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } });
}
