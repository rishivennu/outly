/**
 * R1357: who Outlly is, in the form search engines read. Search Console (12-03) showed every query for the site was
 * a misspelling of the name: Google had a FAQ block on the home page and nothing saying "this is a brand".
 *
 * Organization + WebSite on the home page give Google the name, the logo and the site name for results.
 * There is no SoftwareApplication node on purpose: Google's app result needs a real rating or review, and we
 * never publish ratings we do not have.
 */

export const SITE_NAME = "Outlly";

export const SITE_SUMMARY =
  "Outlly is a publishing workspace for short video. Upload once, let AI write the caption, hook and hashtags for Instagram Reels, YouTube Shorts and X, then schedule, publish and track every post.";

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
        url: `${root}/`,
        logo: { "@type": "ImageObject", url: `${root}${SITE_LOGO.path}`, width: SITE_LOGO.size, height: SITE_LOGO.size },
        description: SITE_SUMMARY,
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
