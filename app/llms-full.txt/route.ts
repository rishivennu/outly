import { pageOn } from "@/lib/landing";
import { copyPlans } from "@/lib/billing/plans";
import { llmsFullText } from "@/lib/marketing/llms";
import { clipsOn } from "@/lib/marketing/plan-copy";
import { getConfig } from "@/lib/settings";
import { liveNow } from "@/lib/social/registry";
import { siteUrl } from "@/lib/site-url";
import { CORE_PLATFORMS } from "@/lib/domain";

/**
 * R1367: /llms-full.txt, the whole product in one plain-text file for AI assistants (lib/marketing/llms.ts
 * llmsFullText): every feature with its plans and limits, the plans as they are sold right now, the platforms that
 * are open, the questions and what Outlly does not do. Rendered per request, because the plans, the platform
 * switches and the page switches are database reads; the edge caches it for five minutes.
 * The middleware's matcher skips .txt, so the file is served in waitlist mode too.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const [compare, plans, live] = await Promise.all([
    getConfig("landing").then((cfg) => pageOn(cfg, "versus")).catch(() => true),
    copyPlans(),
    liveNow().catch(() => [...CORE_PLATFORMS]),
  ]);
  const text = llmsFullText(siteUrl(), { compare, clips: clipsOn(plans), live, plans, generated: new Date().toISOString().slice(0, 10) });
  return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } });
}
