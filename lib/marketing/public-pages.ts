import { getConfig } from "../settings";
import { pagesFor, type PublicPageEntry } from "./page-registry";

/*
 * R1367: the public page list for server code (the sitemap, /llms.txt, Admin > SEO and GEO, IndexNow).
 * The list itself is pure data in page-registry.ts; this file adds the one thing that needs the database: the
 * admin's page switches. A database hiccup lists every page, the same choice the sitemap has always made.
 */
export { GROUP_LABEL, PUBLIC_PAGES, pageByOgKey, pageByPath, pagesFor, pagesIn, type PageGroup, type PublicPageEntry } from "./page-registry";

/** The static public pages that are up right now. */
export async function livePages(): Promise<PublicPageEntry[]> {
  const cfg = await getConfig("landing").catch(() => null);
  return pagesFor(cfg);
}

/** Their paths, for a crawl or a submit. */
export async function publicPaths(): Promise<string[]> {
  return (await livePages()).map((p) => p.path);
}
