import type { Metadata } from "next";
import { ogImage, ogImagePath } from "@/lib/marketing/meta";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { JsonLd } from "@/components/blog/JsonLd";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import { pageOn } from "@/lib/landing";
import { CELL_LABEL, CLIP_ROWS, ROWS } from "@/lib/marketing/comparison";
import { COMPARE_PAGES, EARLY_ACCESS, compareUpdated, competitorOf, longDate, tally } from "@/lib/marketing/compare";
import { getConfig } from "@/lib/settings";
import { siteUrl } from "@/lib/site-url";

/*
 * R1358: /compare, the index of the "Outlly vs" pages. One card per tool with the counted result (how many rows
 * read the same, how many each side does more on), then how to read the pages and what Outlly does not do, so a
 * visitor who needs something else can rule it out here. Open in waitlist mode (middleware.ts); switched off
 * together with the pages themselves (Admin > Landing page > Public pages, "Comparison pages").
 */

const TITLE = "Outlly vs Buffer, Later, Hootsuite, OpusClip and more"; // R1369 added Publer and OpusClip: six tools no longer fit a title
const HEAD = "How Outlly compares";
const LEAD = "Outlly publishes one upload to Instagram Reels, YouTube Shorts, X, Threads, Facebook and LinkedIn. These pages put it next to the tools creators weigh it against, row by row, and say where each of them is the better choice.";
const DESCRIPTION = "Row by row comparisons of Outlly with Buffer, Later, Hootsuite, Metricool, Publer and OpusClip for creators who post short video. Every answer has a source."; // 50-160 characters (tests/round-1358)

const enabled = () => getConfig("landing").then((cfg) => pageOn(cfg, "versus")).catch(() => true);
/** Sign-up is closed while the waitlist is on; the closing box then says how to get in (EARLY_ACCESS). */
const waitlistOn = () => getConfig("site").then((c) => !!c.waitlist).catch(() => false);

export async function generateMetadata(): Promise<Metadata> {
  if (!(await enabled())) return { title: "Comparison not found", robots: { index: false } };
  return {
    title: TITLE,
    description: DESCRIPTION,
    keywords: COMPARE_PAGES.flatMap((p) => p.searches.slice(0, 2)),
    alternates: { canonical: "/compare" },
    openGraph: { title: `${TITLE} · Outlly`, description: LEAD, url: "/compare", type: "website", siteName: "Outlly", images: [ogImage("/compare")] },
    twitter: { card: "summary_large_image", title: `${TITLE} · Outlly`, description: LEAD, images: [ogImagePath("/compare")] },
    robots: { index: true, follow: true },
  };
}

const CTA = "inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none";

export default async function CompareIndexPage() {
  if (!(await enabled())) notFound();
  const waitlist = await waitlistOn();
  const base = siteUrl();
  const checked = longDate(compareUpdated());
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: `${TITLE} · Outlly`,
    description: LEAD,
    url: `${base}/compare`,
    dateModified: compareUpdated(),
    mainEntity: {
      "@type": "ItemList",
      itemListElement: COMPARE_PAGES.map((p, i) => ({ "@type": "ListItem", position: i + 1, name: p.h1, url: `${base}/compare/${p.slug}` })),
    },
  };
  return (
    <section className="py-16 sm:py-24">
      <JsonLd data={jsonLd} />
      <Shell>
        <PageHead title={HEAD} updated={checked} lead={LEAD} />

        <ul className="mt-12 grid gap-4 sm:grid-cols-2">
          {COMPARE_PAGES.map((p) => {
            const c = competitorOf(p);
            const t = tally(p.id);
            return (
              <li key={p.slug}>
                <Link href={`/compare/${p.slug}`} className="group flex h-full flex-col rounded-[1.5rem] border border-border bg-card p-6 transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2">
                  <h2 className="display flex items-start justify-between gap-3 text-[1.2rem] tracking-tight">
                    <span className="text-balance">{p.h1}</span>
                    <ArrowUpRight className="mt-1 h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none" aria-hidden="true" />
                  </h2>
                  <p className="mt-3 text-pretty text-[15px] leading-relaxed text-muted-foreground">{p.lead}</p>
                  <p className="mt-auto pt-5 text-[13px] text-muted-foreground">
                    Same on {t.same.length} of {t.total} rows · {c.name} does more on {t.them.length} · Outlly on {t.outlly.length}
                    {t.unverified.length > 0 && ` · ${t.unverified.length} unverified`}
                  </p>
                </Link>
              </li>
            );
          })}
        </ul>

        <Prose>
          <h2>How to read these pages</h2>
          <p>
            The publishing tools are read against one list of {ROWS.length} rows: what they publish, how they help you write, how you plan and track, what they cost to start, and what they do beyond publishing. A clipping tool is read against {CLIP_ROWS.length} rows about clipping instead, because a scheduler&apos;s rows would say little about it. Every answer about another tool comes from that company&apos;s own pricing, feature or help pages, read on {checked}, and each page links to them.
          </p>
          <p>
            An answer of {CELL_LABEL.unknown} means the company&apos;s public pages did not say. It is never counted as a no, and it is never counted in Outlly&apos;s favour. These products change often, so check the source before you rely on a row.
          </p>

          <h2>What Outlly does not do</h2>
          <p>
            So you can rule it out quickly: publishing is supported to Instagram Reels (Business or Creator accounts), YouTube Shorts, X, Threads, Facebook Pages and LinkedIn profiles. TikTok is built and switches on once TikTok approves the Outlly app, and the <Link href="/integrations">integrations page</Link> shows what is open today. Its inbox covers comments on your own Instagram, YouTube, X and Threads posts, and direct messages for Instagram only. X is on its paid plans, and so are team seats; the free plan covers any three platforms except X. If you need TikTok or Pinterest today, LinkedIn company Pages, or one inbox for messages on several networks, the tools on these pages do that.
          </p>
          <p>
            What it is built for is one job: you upload a video once, the caption, hook and hashtags are written for each destination, the Shorts title is drafted separately, and each destination reports its own result. The <Link href="/guides">how-to guides</Link> show each step.
          </p>
        </Prose>

        <div className="mt-16 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">See if Outlly fits</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">One upload, a post on each of six platforms, each with its own caption.{waitlist && ` ${EARLY_ACCESS}`}</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <SignupCta className={CTA} />
            <Link href="/guides" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              How-to guides
            </Link>
          </div>
        </div>
      </Shell>
    </section>
  );
}
