import { COMPARE_PAGES, compareUpdated } from "./compare";
import { GUIDES } from "./guides";
import { CHANGELOG } from "../changelog";
import { pageOn, type LandingConfig, type PublicPage as PageSwitch } from "../landing";
import { AGENT_PAGE } from "./agent-page";
import { ogKey } from "./meta";
import { FEATURES_HUB, FEATURE_PAGES, SOLUTION_PAGES, productPagePath, productPagesUpdated, type ProductPage } from "./product-pages";

/*
 * R1367: every public page that should be found, listed once.
 *
 * Before this the same list was typed four times (the sitemap, /llms.txt, the footer, the middleware's open list)
 * and they had drifted: /llms.txt named pages the sitemap did not, and the sitemap stamped every static page with
 * "now", so a crawler could not tell a page that changed from one that had not. The sitemap, /llms.txt,
 * /llms-full.txt, the share pictures (/og/<key>.png) and Admin > SEO and GEO all read this list now.
 *
 * Rules:
 * - A page is here only if it exists, is open without a login and is meant to be indexed.
 * - `updated` is the day the page's own text last changed (the date the page prints, or the data file's date).
 *   Leave it out when the page changes with live data (status, help answers from the admin): a sitemap date that
 *   is not true is worse than none.
 * - `schema` lists the JSON-LD types the page must carry; the admin's structured data check compares against it.
 *   Organization and WebSite come from the marketing layout on every page, so they are on every row.
 * - Pure data: no database, no server-only import. Server code that needs the admin's page switches uses
 *   lib/marketing/public-pages.ts publicPaths().
 *
 * (lib/landing.ts also has a PUBLIC_PAGES: that one is the admin's three page switches. Different list, different job.)
 */

export type PageGroup = "core" | "feature" | "solution" | "compare" | "guide" | "company" | "legal";

export type PublicPageEntry = {
  /** Site-relative path, the canonical one. */
  path: string;
  /** Short name: the link label in /llms.txt and in the admin. */
  label: string;
  group: PageGroup;
  /** JSON-LD types expected on the page. */
  schema: readonly string[];
  /** One line saying what the page holds. */
  note: string;
  /** The headline on the share picture; the label when left out. */
  card?: string;
  /** ISO day the page's text last changed. */
  updated?: string;
  changefreq: "daily" | "weekly" | "monthly" | "yearly";
  priority: number;
  /** The admin switch that takes the page down (Admin > Landing page > Public pages). */
  switch?: PageSwitch;
};

const SITE = ["Organization", "WebSite"] as const;
const with_ = (...types: string[]) => [...SITE, ...types] as const;

/** The day this round's pages and copy went live. Bump it when the text of a page built from product.ts changes. */
export const PRODUCT_COPY_UPDATED = "2026-12-04";

const CORE: PublicPageEntry[] = [
  { path: "/", label: "Home", group: "core", schema: with_("SoftwareApplication", "FAQPage"), note: "What Outlly is, what it does, the plans and the common questions", card: "The Content Growth Engine", updated: PRODUCT_COPY_UPDATED, changefreq: "weekly", priority: 1 },
  { path: FEATURES_HUB.path, label: "Features", group: "core", schema: with_("WebPage", "ItemList", "BreadcrumbList"), note: "Every feature that works today, grouped by what it is for, with the plans it is on and its limits", card: "Everything Outlly does", updated: productPagesUpdated(), changefreq: "monthly", priority: 0.9 },
  // R1450: the public page about Outlly Agent. A core page, not one of the eight feature pages: it is a showcase with a guided demo.
  { path: AGENT_PAGE.path, label: AGENT_PAGE.name, group: "core", schema: with_("WebPage", "FAQPage", "BreadcrumbList"), note: AGENT_PAGE.note, card: AGENT_PAGE.card, updated: AGENT_PAGE.updated, changefreq: "monthly", priority: 0.8 },
  { path: "/pricing", label: "Pricing", group: "core", schema: with_("WebPage", "SoftwareApplication", "FAQPage", "BreadcrumbList"), note: "The plans, their current prices and what each one includes", card: "Plans and pricing", changefreq: "weekly", priority: 0.9 },
  { path: "/integrations", label: "Integrations", group: "core", schema: with_("WebPage", "FAQPage", "BreadcrumbList"), note: "The platforms Outlly publishes to, what each one needs and how a connection works", card: "Platforms Outlly publishes to", changefreq: "weekly", priority: 0.8 },
];

/** A feature or audience page's row, read from the page's own data (product-pages.ts), so the two cannot drift. */
const productRow = (p: ProductPage): PublicPageEntry => ({
  path: productPagePath(p),
  // "For creators" reads well in a breadcrumb; on its own (a link label, a share picture) it needs the name.
  label: p.kind === "solution" ? `Outlly ${p.name.charAt(0).toLowerCase()}${p.name.slice(1)}` : p.name,
  group: p.kind,
  note: p.description,
  updated: p.updated,
  changefreq: "monthly",
  priority: p.kind === "feature" ? 0.8 : 0.7,
  // HowTo only where the page really describes a process (ProductPageView writes it from `steps`).
  schema: p.steps ? with_("WebPage", "FAQPage", "BreadcrumbList", "HowTo") : with_("WebPage", "FAQPage", "BreadcrumbList"),
});

const FEATURE: PublicPageEntry[] = FEATURE_PAGES.map(productRow);
const SOLUTION: PublicPageEntry[] = SOLUTION_PAGES.map(productRow);

const GUIDE: PublicPageEntry[] = [
  { path: "/guides", label: "How-to guides", group: "guide", schema: with_("CollectionPage"), note: "Step-by-step answers to the things creators search for", updated: GUIDES.map((g) => g.updated).sort().at(-1), changefreq: "weekly", priority: 0.7 },
  ...GUIDES.map((g) => ({ path: `/guides/${g.slug}`, label: g.title, group: "guide" as const, schema: with_("HowTo", "FAQPage", "BreadcrumbList"), note: g.description, updated: g.updated, changefreq: "monthly" as const, priority: 0.6 })),
];

const COMPARE: PublicPageEntry[] = [
  { path: "/compare", label: "How Outlly compares", group: "compare", schema: with_("CollectionPage"), note: "Row by row comparisons with other tools, each answer with a source and the date it was checked", updated: compareUpdated(), changefreq: "monthly", priority: 0.7, switch: "versus" },
  ...COMPARE_PAGES.map((p) => ({ path: `/compare/${p.slug}`, label: p.h1, group: "compare" as const, schema: with_("FAQPage", "BreadcrumbList"), note: p.lead, updated: compareUpdated(), changefreq: "monthly" as const, priority: 0.6, switch: "versus" as const })),
];

const COMPANY: PublicPageEntry[] = [
  { path: "/about", label: "About Outlly", group: "company", schema: with_("AboutPage", "FAQPage", "BreadcrumbList"), note: "What Outlly is, who it is for, how the pieces connect and what it does not do", card: "What is Outlly?", updated: PRODUCT_COPY_UPDATED, changefreq: "monthly", priority: 0.8 },
  { path: "/help", label: "Help centre", group: "company", schema: with_("FAQPage"), note: "Answers about billing, publishing and your account", changefreq: "weekly", priority: 0.6 },
  { path: "/blog", label: "Blog", group: "company", schema: with_("Blog"), note: "Articles for creators on growing an audience, planning content and publishing", changefreq: "weekly", priority: 0.7 },
  { path: "/changelog", label: "Changelog", group: "company", schema: SITE, note: "What changed in Outlly, newest first", updated: CHANGELOG.map((c) => c.date).sort().at(-1), changefreq: "weekly", priority: 0.4 },
  { path: "/status", label: "Status", group: "company", schema: SITE, note: "Whether Outlly is up right now, with links to the platforms' own status pages", changefreq: "daily", priority: 0.3 },
  { path: "/partners", label: "Partner With Us", group: "company", schema: SITE, note: "How content creators and influencers can apply to work with Outlly", changefreq: "monthly", priority: 0.7 },
  { path: "/contact", label: "Contact", group: "company", schema: SITE, note: "How to reach the team", changefreq: "monthly", priority: 0.5 },
  { path: "/security", label: "Security", group: "company", schema: SITE, note: "How Outlly protects your account, your connected platforms and your payments", updated: "2026-11-14", changefreq: "monthly", priority: 0.4 },
];

const LEGAL: PublicPageEntry[] = [
  { path: "/privacy", label: "Privacy", group: "legal", schema: SITE, note: "The privacy policy: what Outlly stores, why, and how to remove it", updated: "2026-11-18", changefreq: "yearly", priority: 0.3 },
  { path: "/terms", label: "Terms", group: "legal", schema: SITE, note: "The terms of service", updated: "2026-10-30", changefreq: "yearly", priority: 0.3 },
  { path: "/delete-account", label: "Delete your account", group: "legal", schema: SITE, note: "How to delete an Outlly account, what goes and what is kept", updated: "2026-11-27", changefreq: "yearly", priority: 0.3 },
];

/** Every static public page, in reading order: product first, proof next, the small print last. */
export const PUBLIC_PAGES: readonly PublicPageEntry[] = [...CORE, ...FEATURE, ...SOLUTION, ...GUIDE, ...COMPARE, ...COMPANY, ...LEGAL];

export const GROUP_LABEL: Record<PageGroup, string> = {
  core: "Product",
  feature: "Features",
  solution: "Who it is for",
  guide: "Guides",
  compare: "Comparisons",
  company: "Company",
  legal: "Legal",
};

/** The pages that are up right now: a page behind an admin switch that is off returns 404, so it is left out. */
export const pagesFor = (cfg: Pick<LandingConfig, "pages"> | null | undefined): PublicPageEntry[] => PUBLIC_PAGES.filter((p) => !p.switch || pageOn(cfg, p.switch));

export const pagesIn = (group: PageGroup, pages: readonly PublicPageEntry[] = PUBLIC_PAGES) => pages.filter((p) => p.group === group);

const norm = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);
export const pageByPath = (path: string) => PUBLIC_PAGES.find((p) => p.path === norm(path));

/** The page a share picture belongs to: "/og/features-ai-shorts-clipper.png" carries the key "features-ai-shorts-clipper". */
export const pageByOgKey = (key: string) => PUBLIC_PAGES.find((p) => ogKey(p.path) === key);
