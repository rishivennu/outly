/**
 * R1577: the founder section on the landing page (components/marketing/Founder.tsx) and its Person node.
 *
 * The owner asked for it on 12-24, with his photo. Every line here is his own: the name he signs with, the city that
 * is already in COMPANY (site-jsonld.ts), and the story he tells in his build-in-public reels. There is no number
 * about Outlly's users in it; the 20 minutes is his own time on his own posts, as he says it in the reels.
 *
 * The Organization node stays as it was (nothing personal on it, tests/round-1373-public-copy.test.ts). The founder
 * is a Person node of its own, written only on the landing page and only while this section is shown.
 */

export const FOUNDER = {
  /** The name he signs with. */
  name: "Rishi Vennu",
  /** His full name, as his LinkedIn profile reads it. */
  fullName: "Tejeswara Naidu Vennu",
  role: "Founder, Outlly",
  place: "Vizianagaram, India",
  started: "2026",
  /** 200 x 200 webp (the size he sent). Shown at 176 css px or less, so it stays sharp enough on a phone. */
  photo: { src: "/brand/founder/rishi-vennu.webp", size: 200 },
  email: "rishi@outlly.com",
  linkedin: "https://www.linkedin.com/in/v-tejeswara-naidu-959572228",
  instagram: { handle: "@bizwithrishi", href: "https://www.instagram.com/bizwithrishi/" },
  /** The one rule from his reels. */
  rule: "If it doesn't save a creator real time, it doesn't go in.",
} as const;

/** The note, in his voice. The first paragraph opens it; the rule sits between the second and the last. */
export const FOUNDER_NOTE = {
  eyebrow: "From the founder",
  hello: `Hi, I'm Rishi. I make short videos as ${FOUNDER.instagram.handle}, and making them was never the hard part. Managing them was: the same video going up on Instagram, YouTube and Facebook, each with a caption I rewrote by hand.`,
  build:
    "So I started building Outlly at night, after my day job, about two hours at a time. The first thing it did was write a caption that fits each platform. That alone gave me back about 20 minutes a post.",
  public: "I'm sharing the whole build in public, one day at a time. Slow nights still add up.",
  signoff: "Peace,",
} as const;

/** The pile of stickers under the card, like the ones in Why it's different. */
export const FOUNDER_STICKERS: readonly { label: string; tone: string; r: number }[] = [
  { label: "Creator first", tone: "stk-lime", r: -5 },
  { label: "Built at night", tone: "stk-ink", r: 4 },
  { label: "Built in public", tone: "stk-purple", r: -3 },
  { label: "Made in India", tone: "stk-blue", r: 5 },
];

/** schema.org Person for the founder, tied to the Organization node the marketing layout writes (`/#organization`). */
export function founderJsonLd(base: string) {
  const root = base.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "Person",
    "@id": `${root}/#founder`,
    name: FOUNDER.fullName,
    alternateName: FOUNDER.name,
    jobTitle: "Founder",
    url: `${root}/#founder`,
    image: `${root}${FOUNDER.photo.src}`,
    email: `mailto:${FOUNDER.email}`,
    homeLocation: { "@type": "Place", name: FOUNDER.place },
    worksFor: { "@id": `${root}/#organization` },
    sameAs: [FOUNDER.linkedin, FOUNDER.instagram.href],
  };
}
