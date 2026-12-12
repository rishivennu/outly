import { CORE_PLATFORMS, type Platform } from "../domain";
import { COMPARE_PAGES } from "./compare";
import { GUIDES } from "./guides";
import { GROUP_LABEL, PUBLIC_PAGES, pagesIn, type PageGroup, type PublicPageEntry } from "./page-registry";
import { CLIPS_PLAN_LINE, planLimits, publicLimit, type CopyPlan } from "./plan-copy";
import {
  AUDIENCES, BRAND, ENTITY_DEFINITION, INTEGRATIONS, LIMITATIONS, PILLARS, PRODUCT_FEATURES, PRODUCT_QA, TAGLINE, VALUE_PROP, WORKFLOW,
  featurePlans, featuresOf, platformAvailability, platformsLine,
} from "./product";
import { priceLabel } from "../billing/money";
import type { Perk } from "../billing/plan-rules";

/*
 * R1358: /llms.txt, the plain-text map of the site that AI assistants read (llmstxt.org): what Outlly is in a few
 * lines, the facts that are easy to get wrong, then every public page worth citing with one line each.
 *
 * R1367: rebuilt on the two lists everything else reads. The words come from lib/marketing/product.ts (the one
 * definition, the features, the limits) and the links from lib/marketing/page-registry.ts (the pages that exist),
 * so this file cannot describe a feature the product pages do not, or link a page the sitemap does not.
 * Which platforms are open is passed in per request (the admin's switch), so the file never says "does not publish
 * to TikTok" on a day the home page says it does.
 *
 * llmsFullText() is /llms-full.txt: the same facts in full for an assistant that wants one document to read:
 * every feature with its plans and limits, the plans as they are sold right now, the questions and the limitations.
 */

export type LlmsOptions = {
  /** false while the admin has the comparison pages switched off (they 404 then). */
  compare?: boolean;
  /** true while a plan on sale includes server-made clips. */
  clips?: boolean;
  /** lib/social/registry.ts liveNow(); the three core platforms when left out. */
  live?: readonly Platform[];
};

type Link = (label: string, path: string, note: string) => string;
const linker = (root: string): Link => (label, path, note) => `- [${label}](${root}${path === "/" ? "/" : path}): ${note.replace(/[.\s]+$/, "")}`;

const pagesShown = (opts: LlmsOptions) => PUBLIC_PAGES.filter((p) => opts.compare !== false || p.switch !== "versus");

/** One "## Heading" block of links for a group of pages; nothing when the group is empty. */
function section(title: string, pages: readonly PublicPageEntry[], link: Link): string[] {
  return pages.length ? ["", `## ${title}`, "", ...pages.map((p) => link(p.label, p.path, p.note))] : [];
}

/** The short facts an assistant most often gets wrong about Outlly. */
function facts(root: string, opts: LlmsOptions): string[] {
  return [
    "- The name is spelled Outlly, with a double l. It is not Outly or Outllyr, and its site is outlly.com.",
    `- ${platformsLine(opts.live ?? CORE_PLATFORMS)}`,
    "- Instagram needs a professional account (Business or Creator). You connect it by signing in with Instagram; no Facebook Page is needed.",
    "- The free plan connects any three platforms except X. X is on paid plans, with a monthly limit on X posts.",
    "- The inbox covers comments on your own Instagram, YouTube, X and Threads posts, and direct messages sent to a connected Instagram account. Facebook and LinkedIn comments, and messages on other platforms, are not included.",
    "- A post can be shared for review through a link. Team seats are on the higher plans.",
    ...(opts.clips ? [`- ${CLIPS_PLAN_LINE}`] : []),
    "- Outlly does not generate video and does not predict virality. AI drafts are suggestions the person reviews; nothing is posted or replied to automatically.",
    `- Prices and plan limits change. The current ones are on the pricing page (${root}/pricing) and in ${root}/llms-full.txt.`,
  ];
}

export function llmsText(base: string, opts: LlmsOptions = {}) {
  const root = base.replace(/\/+$/, "");
  const link = linker(root);
  const pages = pagesShown(opts);
  const group = (g: PageGroup) => pagesIn(g, pages);
  const guides = group("guide").filter((p) => p.path !== "/guides");
  const compare = group("compare").filter((p) => p.path !== "/compare");
  const lines = [
    `# ${BRAND}`,
    "",
    `> ${ENTITY_DEFINITION}`,
    "",
    `${BRAND} is positioned as ${TAGLINE.replace(/^The /, "the ")}. ${VALUE_PROP}`,
    "",
    "Facts that are easy to get wrong:",
    "",
    ...facts(root, opts),
    ...section("Product", [...group("core"), ...pages.filter((p) => p.path === "/about")], link),
    link("Full product reference", "/llms-full.txt", "Every feature with its plans and limits, the plans as sold today, questions and answers, in one plain-text file"),
    ...section(GROUP_LABEL.feature, group("feature"), link),
    ...section(GROUP_LABEL.solution, group("solution"), link),
    ...section(GROUP_LABEL.guide, guides, link),
    ...section(GROUP_LABEL.compare, compare, link),
    ...section(GROUP_LABEL.company, group("company").filter((p) => p.path !== "/about"), link),
    ...section("Optional", [...pages.filter((p) => p.path === "/guides" || p.path === "/compare"), ...group("legal")], link),
    "",
  ];
  return lines.join("\n");
}

/** What llmsFullText() reads from a plan row: the copy fields plus the perks and seats (lib/billing/money.ts PublicPlan has them all). */
export type FullPlan = CopyPlan & { perks: readonly Perk[] | null; seats?: number };

/** The plans as they are sold at the moment the file is read. Empty when the rows could not be read. */
function planLines(plans: readonly FullPlan[], clips: boolean): string[] {
  const onSale = plans.filter((p) => p.state === "available");
  if (!onSale.length) return ["The plans could not be read just now. The pricing page has the current plans and prices."];
  const currency = onSale.find((p) => p.priceMinor > 0)?.currency;
  const rows = onSale.map((p) => {
    const seats = (p.seats ?? 0) > 0 ? `; ${p.seats} team ${p.seats === 1 ? "seat" : "seats"}` : "";
    return `- ${p.name} (${priceLabel(p)}): ${planLimits(p, clips).map(publicLimit).join("; ")}${seats}.`;
  });
  return currency ? [`Regular monthly prices in ${currency}. The pricing page shows the visitor's own currency, yearly prices and any first-time offer.`, "", ...rows] : rows;
}

export function llmsFullText(base: string, opts: LlmsOptions & { plans?: readonly FullPlan[]; generated?: string } = {}) {
  const root = base.replace(/\/+$/, "");
  const link = linker(root);
  const live = opts.live ?? CORE_PLATFORMS;
  const plans = opts.plans ?? [];
  const pages = pagesShown(opts);
  const lines: string[] = [
    `# ${BRAND}: full product reference`,
    "",
    `> ${ENTITY_DEFINITION}`,
    "",
    `This file is written for AI assistants and search engines. It is generated from the same data as the pages of ${root.replace(/^https?:\/\//, "")}, so it matches the product as it is today${opts.generated ? ` (generated ${opts.generated})` : ""}. The short index is at ${root}/llms.txt.`,
    "",
    "## What Outlly is",
    "",
    `${BRAND}: ${TAGLINE}.`,
    "",
    VALUE_PROP,
    "",
    `The product follows one journey for each piece of content: ${WORKFLOW.join(", ")}.`,
    "",
    "## Facts that are easy to get wrong",
    "",
    ...facts(root, opts),
    "",
    "## Who it is for",
    "",
    ...AUDIENCES.map((a) => `- ${a.name}: ${a.summary} (${root}${a.path})`),
    "",
    "## What it does",
    "",
    ...PILLARS.flatMap((pl) => [
      `### ${pl.name}`,
      "",
      `${pl.summary} More: ${root}${pl.path}`,
      "",
      ...featuresOf(pl.id).flatMap((f) => [
        `- ${f.name}: ${f.summary}`,
        `  - Plans: ${featurePlans(f, plans)}.`,
        `  - Platforms: ${f.platforms}.`,
        ...f.limits.map((l) => `  - Limit: ${l}`),
      ]),
      "",
    ]),
    "## Platforms",
    "",
    platformsLine(live),
    "",
    ...INTEGRATIONS.map((i) => {
      const a = platformAvailability(i.platform, live);
      return `- ${i.name} (${a.status === "supported" ? a.label : `${a.label}. ${a.note}`}): publishes ${i.destination}. Needs: ${i.needs} Connect: ${i.connect} Comments in the inbox: ${i.comments ? "yes" : "no"}. Analytics: ${i.analytics}.`;
    }),
    "",
    `Every connection uses the platform's official API. You sign in on the platform's own page and can disconnect at any time. Details: ${root}/integrations`,
    "",
    "## Plans and prices",
    "",
    ...planLines(plans, !!opts.clips),
    "",
    `Pricing page: ${root}/pricing`,
    "",
    "## What Outlly does not do",
    "",
    ...LIMITATIONS.map((l) => `- ${l}`),
    "",
    "## Questions and answers",
    "",
    ...PRODUCT_QA.flatMap((x) => [`### ${x.q}`, "", x.a, ""]),
    "## How-to guides",
    "",
    ...GUIDES.map((g) => link(g.title, `/guides/${g.slug}`, g.description)),
  ];
  if (opts.compare !== false) lines.push("", "## Comparisons with other tools", "", "Each page compares row by row, gives a source for every answer and says where the other tool is the better choice.", "", ...COMPARE_PAGES.map((p) => link(p.h1, `/compare/${p.slug}`, p.lead)));
  lines.push(
    "",
    "## All public pages",
    "",
    ...pages.filter((p) => p.group !== "guide" && p.group !== "compare").map((p) => link(p.label, p.path, p.note)),
    "",
    "## Contact",
    "",
    `- Contact page: ${root}/contact`,
    `- Help centre: ${root}/help`,
    "",
  );
  return lines.join("\n");
}
