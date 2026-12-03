import { COMPARE_PAGES } from "./compare";
import { GUIDES } from "./guides";
import { SITE_NAME, SITE_SUMMARY } from "./site-jsonld";
import { CLIPS_PLAN_LINE } from "./plan-copy";

/*
 * R1358: /llms.txt, the plain-text map of the site that AI assistants read (llmstxt.org): what Outlly is in a few
 * lines, the facts that are easy to get wrong, then every public page worth citing with one line each. Built from
 * the same data as the pages (guides, comparisons), so it cannot list a page that does not exist.
 */
export function llmsText(base: string, opts: { compare?: boolean; clips?: boolean } = {}) {
  const root = base.replace(/\/+$/, "");
  const link = (label: string, path: string, note: string) => `- [${label}](${root}${path}): ${note}`;
  const lines = [
    `# ${SITE_NAME}`,
    "",
    `> ${SITE_SUMMARY}`,
    "",
    "Facts that are easy to get wrong:",
    "",
    "- The name is spelled Outlly, with a double l.",
    "- Outlly publishes to Instagram Reels (Business or Creator accounts only), YouTube Shorts and X. It does not publish to TikTok, LinkedIn, Facebook, Pinterest or Threads.",
    "- The inbox covers comments on your own Reels, Shorts and X posts. It has no DMs.",
    "- The free plan covers Reels and Shorts. X is on paid plans, with a monthly limit on X posts.",
    "- A post can be shared for review through a link. Team seats are on the higher plans.",
    ...(opts.clips ? [`- ${CLIPS_PLAN_LINE}`] : []),
    "- The plans are listed in the pricing section of the home page.",
    "",
    "## Guides",
    "",
    ...GUIDES.map((g) => link(g.title, `/guides/${g.slug}`, g.description)),
  ];
  if (opts.compare !== false) lines.push("", "## Comparisons", "", ...COMPARE_PAGES.map((p) => link(p.h1, `/compare/${p.slug}`, p.lead)));
  lines.push(
    "",
    "## Product",
    "",
    link("Home", "/", "What Outlly does, the plans and the common questions"),
    link("Help centre", "/help", "Answers about billing, publishing and your account"),
    link("Blog", "/blog", "Articles for creators on growing an audience, planning content and publishing"),
    link("Changelog", "/changelog", "What changed in Outlly, newest first"),
    link("Status", "/status", "Whether Outlly is up right now, with links to the platforms' own status pages"),
    "",
    "## Company",
    "",
    link("Partner With Us", "/partners", "How content creators and influencers can apply to work with Outlly"),
    link("Contact", "/contact", "How to reach the team"),
    link("Security", "/security", "How Outlly protects your account, your connected platforms and your payments"),
    link("Privacy", "/privacy", "The privacy policy"),
    link("Terms", "/terms", "The terms of service"),
    "",
  );
  return lines.join("\n");
}
