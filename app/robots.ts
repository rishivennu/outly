import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";
import { getConfig } from "@/lib/settings";
import { blockedBots, robotsRules } from "@/lib/seo/crawlers";

// R1355: answered per request, not baked at build. The Render build has no APP_URL, so the static file said
// "Host: http://localhost:3040" and pointed Google at a sitemap on localhost (Search Console: "Couldn't fetch").
export const dynamic = "force-dynamic";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const base = siteUrl();
  // R1370: crawlers the admin blocked (Admin > SEO and AI search) get their own Disallow group. A config that can't
  // be read must never block anyone, so it falls back to the site-wide rule alone.
  const blocked = await getConfig("seo").then(blockedBots).catch(() => [] as string[]);
  return {
    // 1143: only the API is blocked for everyone. The app pages used to be listed here too, but a blocked page can
    // still be indexed from a link, and Google can't read a noindex it may not fetch. Those pages now answer with
    // X-Robots-Tag: noindex (middleware.ts, NOINDEX), which removes them from the index for good.
    rules: robotsRules(blocked),
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
