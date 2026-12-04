/*
 * R1367: the small structured-data builders every public page shares, so a FAQ, a breadcrumb trail or a how-to is
 * written the same way everywhere. Pure functions, no imports: pages pass the result to <JsonLd data={...} />.
 * Only what is visible on the page goes in: a question that is not on the page is not in its FAQPage.
 */

export type QA = { q: string; a: string };

export function faqJsonLd(faqs: readonly QA[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };
}

/** `trail` runs from the first level under the home page to the page itself; paths are site-relative. */
export function breadcrumbJsonLd(base: string, trail: readonly { name: string; path: string }[]) {
  const root = base.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, item: `${root}${t.path}` })),
  };
}

export function howToJsonLd(base: string, h: { name: string; description: string; path: string; updated?: string; steps: readonly { name: string; text: string }[] }) {
  const url = `${base.replace(/\/+$/, "")}${h.path}`;
  return {
    "@context": "https://schema.org",
    "@type": "HowTo",
    name: h.name,
    description: h.description,
    ...(h.updated ? { dateModified: h.updated } : {}),
    tool: [{ "@type": "HowToTool", name: "Outlly" }],
    step: h.steps.map((s, i) => ({ "@type": "HowToStep", position: i + 1, name: s.name, text: s.text, url: `${url}#step-${i + 1}` })),
  };
}

/** A plain WebPage node tied to the site and the organisation, for pages that are neither an article nor a how-to. */
export function webPageJsonLd(base: string, p: { name: string; description: string; path: string; updated?: string }) {
  const root = base.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": `${root}${p.path}#webpage`,
    url: `${root}${p.path}`,
    name: p.name,
    description: p.description,
    inLanguage: "en",
    isPartOf: { "@id": `${root}/#website` },
    // The product node itself is on the home page and /pricing. The name and URL ride along so the reference
    // still says what it points at on a page that does not carry that node. Typed Thing on purpose: a second
    // SoftwareApplication without offers would only add an incomplete product to every page.
    about: { "@type": "Thing", "@id": `${root}/#software`, name: "Outlly", url: `${root}/` },
    publisher: { "@id": `${root}/#organization` },
    ...(p.updated ? { dateModified: p.updated } : {}),
  };
}
