import type { PublicProductView } from "./core";

/*
 * R1594 a product page's structured data. Only what the page shows: the name, the words, the cover and one offer at
 * the price charged. No rating, review or "sold" count, because the store has none to show.
 */

/** 13000 paise -> "130.00": every store currency has two decimals. */
export const majorUnits = (minor: number) => (Math.max(0, Math.round(minor)) / 100).toFixed(2);

export function productJsonLd(p: PublicProductView, base: string, coverAbs: string | null) {
  const root = base.replace(/\/+$/, "");
  const url = `${root}/store/${p.slug}`;
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${url}#product`,
    name: p.title,
    description: p.seoDescription || p.summary || p.subtitle,
    ...(coverAbs ? { image: [coverAbs] } : {}),
    sku: p.slug,
    category: "Digital PDF",
    brand: { "@type": "Brand", name: "Outlly" },
    offers: {
      "@type": "Offer",
      url,
      price: majorUnits(p.chargeMinor),
      priceCurrency: p.currency,
      availability: "https://schema.org/InStock",
      itemCondition: "https://schema.org/NewCondition",
      seller: { "@id": `${root}/#organization` },
    },
  };
}

export function storeListJsonLd(list: PublicProductView[], base: string) {
  const root = base.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "Outlly Store",
    itemListElement: list.map((p, i) => ({ "@type": "ListItem", position: i + 1, url: `${root}/store/${p.slug}`, name: p.title })),
  };
}

/** A cover's address for share cards and structured data: absolute, or the drawn card when there is no cover. */
export const absUrl = (base: string, u: string) => (/^https?:\/\//.test(u) ? u : `${base.replace(/\/+$/, "")}${u.startsWith("/") ? "" : "/"}${u}`);
