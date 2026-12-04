import type { Metadata } from "next";

/*
 * R1367: one way to write a public page's metadata, so no page can forget a part.
 *
 * Before this, a page that set its own `openGraph` object lost the share image: Next merges metadata shallowly, so
 * the child's openGraph replaced the home page's whole object, picture included. On 12-04 only the home page and
 * /help had an og:image; a link to a guide or a comparison shared on WhatsApp, X or LinkedIn had no picture.
 * pageMeta() always writes the canonical, the Open Graph block with a 1200x630 picture, and a large Twitter card.
 * The picture is /og/<key>.png (app/og/[name]/route.tsx): the page's own title on the brand card.
 */

/** "/features/ai-shorts-clipper" -> "features-ai-shorts-clipper"; "/" -> "home". */
export const ogKey = (path: string) => path.split(/[?#]/)[0].replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "home";

/** The share picture of a public page, as a site-relative URL (metadataBase makes it absolute). */
export const ogImagePath = (path: string) => `/og/${ogKey(path)}.png`;

export const OG_SIZE = { width: 1200, height: 630 } as const;

/** The share picture as an Open Graph image entry, for a page that writes its own metadata object. */
export const ogImage = (path: string) => ({ url: ogImagePath(path), ...OG_SIZE });

/** A blog article's share picture (app/og/blog/[slug]/route.tsx): the article's own title on the brand card. */
export const blogOgImagePath = (slug: string) => `/og/blog/${slug}.png`;

export type PageMetaInput = {
  /** The page title without the brand; the root layout's template appends " · Outlly". */
  title: string;
  description: string;
  /** Site-relative canonical path, e.g. "/features/ai-shorts-clipper". */
  path: string;
  /** Use the title exactly as written (no " · Outlly" appended). */
  absoluteTitle?: boolean;
  type?: "website" | "article";
  keywords?: readonly string[];
  /** ISO date for articles (og:modified_time). */
  modified?: string;
  /** Article section, e.g. "Guides". */
  section?: string;
  /** A picture of the page's own (an article cover), instead of the generated card. */
  image?: string;
  /** false only for pages that must stay out of search. */
  index?: boolean;
};

export function pageMeta(i: PageMetaInput): Metadata {
  const social = i.absoluteTitle || /outlly/i.test(i.title) ? i.title : `${i.title} · Outlly`;
  const image = { url: i.image ?? ogImagePath(i.path), ...(i.image ? {} : OG_SIZE), alt: social };
  const shared = { siteName: "Outlly", locale: "en_US", title: social, description: i.description, url: i.path, images: [image] };
  return {
    title: i.absoluteTitle ? { absolute: i.title } : i.title,
    description: i.description,
    ...(i.keywords?.length ? { keywords: [...i.keywords] } : {}),
    alternates: { canonical: i.path },
    openGraph:
      i.type === "article"
        ? { type: "article", ...shared, ...(i.modified ? { modifiedTime: new Date(i.modified).toISOString() } : {}), ...(i.section ? { section: i.section } : {}) }
        : { type: "website", ...shared },
    twitter: { card: "summary_large_image", title: social, description: i.description, images: [image.url] },
    robots: { index: i.index !== false, follow: true },
  };
}
