import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";

// R1355: answered per request, not baked at build. The Render build has no APP_URL, so the static file said
// "Host: http://localhost:3040" and pointed Google at a sitemap on localhost (Search Console: "Couldn't fetch").
export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // 1143: only the API is blocked. The app pages used to be listed here too, but a blocked page can still be
        // indexed from a link, and Google can't read a noindex it may not fetch. Those pages now answer with
        // X-Robots-Tag: noindex (middleware.ts, NOINDEX), which removes them from the index for good.
        disallow: ["/api/"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
