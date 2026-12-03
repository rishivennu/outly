/*
 * R1355: the public origin for every absolute URL the site writes about itself (robots.txt, sitemap, metadataBase,
 * JSON-LD). APP_URL wins when it is set. Without it, a production build means the real site, never localhost: the
 * Render Docker build has no APP_URL (it is a runtime variable), so the statically built robots.txt said
 * "Host: http://localhost:3040" and Search Console read a sitemap address that does not exist. Pure, no imports,
 * so robots.ts and the root layout can use it without pulling in the server env schema.
 */
export const PRODUCTION_URL = "https://www.outlly.com";
export const LOCAL_URL = "http://localhost:3040";

/** APP_URL without a trailing slash; the real site in production, localhost everywhere else. */
export function siteUrl(): string {
  const raw = process.env.APP_URL?.trim().replace(/\/+$/, "");
  if (raw) return raw;
  return process.env.NODE_ENV === "production" ? PRODUCTION_URL : LOCAL_URL;
}
