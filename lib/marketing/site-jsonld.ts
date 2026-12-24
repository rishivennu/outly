import { ENTITY_DEFINITION, PRODUCT_FEATURES, SHORT_DESCRIPTION, TAGLINE } from "./product";

/**
 * R1357: who Outlly is, in the form search engines read. Search Console (12-03) showed every query for the site was
 * a misspelling of the name: Google had a FAQ block on the home page and nothing saying "this is a brand".
 *
 * Organization + WebSite give Google the name, the logo and the site name for results. R1367: they are on every
 * public page now (the marketing layout), and the description is the one definition in lib/marketing/product.ts.
 *
 * R1367: softwareAppJsonLd() describes the product itself (SoftwareApplication) with one Offer per plan on sale,
 * read from the live plan rows. It carries no rating and no review: we publish none, so Google will not show its
 * star-rating app result for it and may list the node as incomplete. That is expected. The node is there so search
 * engines and AI assistants can read what the product is, what it costs and what it does.
 */

export const SITE_NAME = "Outlly";

/** The one definition of Outlly (lib/marketing/product.ts), under the name older code imports. */
export const SITE_SUMMARY = ENTITY_DEFINITION;

/** Square logo in public/brand, served as a plain file. */
export const SITE_LOGO = { path: "/brand/avatar-512.png", size: 512 } as const;

/**
 * Outlly's own public profiles (full https URLs), for `sameAs`. Only accounts that exist and that Outlly owns:
 * never a profile we do not own, and never a personal one (the founder's channels are not Outlly's).
 * R1360 (12-03): the LinkedIn company page and the YouTube channel exist. Add X and Instagram here the day
 * those brand accounts are created, and update the pin in tests/round-1360-brand-profiles.test.ts.
 */
export const SOCIAL_PROFILES: readonly string[] = [
  "https://www.linkedin.com/company/outlly",
  "https://www.youtube.com/@outlly",
];

/**
 * R1373: the company facts search engines and directories ask for. Both are on a public record already: the year is
 * on Outlly's company page, and the city is in the postal address printed on every email Outlly sends. The street
 * address and the exact day stay off the site until the owner says how they should read.
 * R1577 (12-24): the owner asked for a founder section with his name and photo. He is a Person node of his own on
 * the landing page (lib/marketing/founder.ts); the Organization below still carries nothing personal.
 */
export const COMPANY = { founded: "2026", city: "Vizianagaram", region: "Andhra Pradesh", country: "India", countryCode: "IN" } as const;

export function siteJsonLd(base: string, profiles: readonly string[] = SOCIAL_PROFILES) {
  const root = base.replace(/\/+$/, "");
  const orgId = `${root}/#organization`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": orgId,
        name: SITE_NAME,
        slogan: TAGLINE,
        url: `${root}/`,
        logo: { "@type": "ImageObject", url: `${root}${SITE_LOGO.path}`, width: SITE_LOGO.size, height: SITE_LOGO.size },
        description: SITE_SUMMARY,
        foundingDate: COMPANY.founded,
        address: { "@type": "PostalAddress", addressLocality: COMPANY.city, addressRegion: COMPANY.region, addressCountry: COMPANY.countryCode },
        ...(profiles.length ? { sameAs: [...profiles] } : {}),
      },
      {
        "@type": "WebSite",
        "@id": `${root}/#website`,
        name: SITE_NAME,
        url: `${root}/`,
        description: SITE_SUMMARY,
        inLanguage: "en",
        publisher: { "@id": orgId },
      },
    ],
  };
}

/** What softwareAppJsonLd() reads from a plan row (lib/billing/money.ts PublicPlan has all of it). */
export type OfferPlan = { name: string; state: string; priceMinor: number; currency: string; interval?: string };

/** "399.00" from 39900 minor units; "0" for a free plan. Every currency Outlly sells in has two decimals. */
const major = (minor: number) => (minor > 0 ? (minor / 100).toFixed(2) : "0");

/**
 * The product as a SoftwareApplication, with an Offer for each plan on sale. Prices are the regular monthly prices
 * in the plan's own currency, straight from the rows the pricing cards read; a hidden or coming-soon plan is left out.
 * With no plan to read (a database hiccup) the node is written without offers rather than with made-up ones.
 */
export function softwareAppJsonLd(base: string, plans: readonly OfferPlan[] = []) {
  const root = base.replace(/\/+$/, "");
  const offers = plans
    .filter((p) => p.state === "available" && p.priceMinor >= 0 && !!p.currency)
    .map((p) => ({
      "@type": "Offer",
      name: `${p.name} plan`,
      price: major(p.priceMinor),
      priceCurrency: p.currency,
      url: `${root}/pricing`,
      category: p.priceMinor > 0 ? "subscription" : "free",
      ...(p.priceMinor > 0
        ? { priceSpecification: { "@type": "UnitPriceSpecification", price: major(p.priceMinor), priceCurrency: p.currency, billingDuration: p.interval === "year" ? "P1Y" : "P1M" } }
        : {}),
    }));
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": `${root}/#software`,
    name: SITE_NAME,
    alternateName: `${SITE_NAME}: ${TAGLINE}`,
    url: `${root}/`,
    description: ENTITY_DEFINITION,
    disambiguatingDescription: SHORT_DESCRIPTION,
    applicationCategory: "BusinessApplication",
    applicationSubCategory: "Social media management",
    operatingSystem: "Web",
    browserRequirements: "A current version of Chrome, Edge, Safari or Firefox with JavaScript on",
    inLanguage: "en",
    image: `${root}${SITE_LOGO.path}`,
    publisher: { "@id": `${root}/#organization` },
    featureList: PRODUCT_FEATURES.map((f) => f.name),
    ...(offers.length ? { offers } : {}),
  };
}
