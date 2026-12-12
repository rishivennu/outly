/* Which parts of the landing page are shown. Pure data + helpers (no imports), shared by the landing page,
   the admin table, the status API and the marketing nav/footer. */

export const LANDING_SECTIONS = [
  { id: "hero", anchor: "", label: "Hero", shows: "Headline, sign-up button and product preview", core: true },
  { id: "platforms", anchor: "platforms", label: "Platforms", shows: "Publishing destinations and access notes" },
  { id: "how", anchor: "how", label: "How it works", shows: "Three steps from upload to publishing" },
  { id: "try", anchor: "try", label: "Try it", shows: "The interactive caption and title generator" },
  { id: "features", anchor: "features", label: "Features", shows: "Four links to the main tools" },
  { id: "trust", anchor: "trust", label: "Publishing stats", shows: "Aggregated real publishing activity when enough creators have published" },
  { id: "reviews", anchor: "testimonials", label: "App reviews", shows: "Hidden until at least one customer review is approved for public display" },
  { id: "pricing", anchor: "pricing", label: "Pricing", shows: "Plans, priced for the visitor's country" },
  { id: "faq", anchor: "faq", label: "FAQ", shows: "Answers from the admin FAQ" },
] as const;
export type LandingSection = (typeof LANDING_SECTIONS)[number]["id"];

/** Legacy landing table preferences, retained for existing configuration records. */
export const LANDING_COMPETITORS = [
  { id: "buffer", label: "Buffer" },
  { id: "metricool", label: "Metricool" },
  { id: "later", label: "Later" },
  { id: "hootsuite", label: "Hootsuite" },
] as const;

/** Row groups of the comparison table, by their heading. Must match ROW_GROUPS in lib/marketing/comparison.ts. */
export const LANDING_GROUPS = ["Publishing", "Creating", "Planning and tracking", "Insight and price", "Beyond publishing"] as const;

/**
 * R1310: public pages and menu entries the admin can switch off. `workshops` takes /workshops and every session page
 * down (404) and drops the menu link; `resources` only drops the Resources menu link (help, blog and changelog stay
 * reachable by URL, the help centre is where support links point).
 *
 * R1358: `versus` is the /compare pages (Outlly vs Buffer and so on). It is separate from the `compare` SECTION
 * above, which is the retired landing table. The id is not
 * "compare" because hiddenAnchors() puts section anchors and page ids in one list, and it is lower-case letters
 * only because the middleware keeps nothing else in the hint cookie.
 */
export const PUBLIC_PAGES = [
  { id: "workshops", label: "Workshops page", path: "/workshops", shows: "The Creator Hub: /workshops, every session page and the Workshops link in the menu" },
  { id: "resources", label: "Resources link", path: "/help", shows: "The Resources link in the menu (help centre, blog, changelog). The pages themselves stay up" },
  { id: "versus", label: "Comparison pages", path: "/compare", shows: "The Outlly vs pages at /compare (Buffer, Metricool, Later, Hootsuite, Publer and OpusClip), and the footer link to them" },
] as const;
export type PublicPage = (typeof PUBLIC_PAGES)[number]["id"];

export interface LandingConfig {
  sections: Record<LandingSection, boolean>;
  competitors: Record<string, boolean>;
  groups: Record<string, boolean>;
  pages: Record<PublicPage, boolean>;
}

export const LANDING_DEFAULT: LandingConfig = {
  sections: Object.fromEntries(LANDING_SECTIONS.map((s) => [s.id, true])) as Record<LandingSection, boolean>,
  competitors: Object.fromEntries(LANDING_COMPETITORS.map((c) => [c.id, true])),
  groups: Object.fromEntries(LANDING_GROUPS.map((g) => [g, true])),
  pages: Object.fromEntries(PUBLIC_PAGES.map((p) => [p.id, true])) as Record<PublicPage, boolean>,
};

/** Missing keys count as on, like sections. */
export const pageOn = (cfg: Pick<LandingConfig, "pages"> | null | undefined, id: PublicPage) => cfg?.pages?.[id] !== false;

/** Missing keys count as shown, so a new section appears by default until the admin hides it. */
export const shown = (cfg: LandingConfig | null | undefined, id: LandingSection) => cfg?.sections?.[id] !== false;

/** Anchors (#how, #pricing ...) the nav and footer should drop because their section is hidden. */
export function hiddenAnchors(cfg: LandingConfig | null | undefined): string[] {
  const out: string[] = LANDING_SECTIONS.filter((s) => s.anchor && !shown(cfg, s.id)).map((s) => s.anchor);
  for (const p of PUBLIC_PAGES) if (!pageOn(cfg, p.id)) out.push(p.id); // R1310: the menu drops the Workshops / Resources link the same way
  return out;
}

/** Readable cookie hint ("how.pricing") the middleware keeps in step, so cached pages can trim their links. */
export const LANDING_HINT = "outlly_lh";
