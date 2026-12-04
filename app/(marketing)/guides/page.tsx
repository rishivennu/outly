import type { Metadata } from "next";
import { ogImage, ogImagePath } from "@/lib/marketing/meta";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { JsonLd } from "@/components/blog/JsonLd";
import { PageHead, Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import { GUIDES } from "@/lib/marketing/guides";
import { siteUrl } from "@/lib/site-url";

/*
 * R1355: /guides, the index of the how-to pages. People search "how to schedule reels", not "creator publishing
 * workspace", so each guide is one such search answered in full, with the steps taken in Outlly. Static text from
 * lib/marketing/guides.ts: no database, no cookies, so the page is built once and cached. Open in waitlist mode
 * (middleware.ts OPEN and WAITLIST_OPEN); the call to action follows waitlist mode through SignupCta.
 */

const TITLE = "How-to guides";
const LEAD = "Short, step-by-step answers to the things creators search for: scheduling Reels and Shorts, posting to every platform at once, AI captions, one inbox for comments and planning a week of content.";

export const metadata: Metadata = {
  title: TITLE,
  description: "Step-by-step guides for creators: schedule Reels and Shorts, post to Instagram, YouTube and X at once, write AI captions and plan a week of content.", // 50-160 characters (tests/round-1355)
  keywords: GUIDES.flatMap((g) => g.searches.slice(0, 2)),
  alternates: { canonical: "/guides" },
  openGraph: { title: `${TITLE} · Outlly`, description: LEAD, url: "/guides", type: "website", siteName: "Outlly", images: [ogImage("/guides")] },
  twitter: { card: "summary_large_image", title: `${TITLE} · Outlly`, description: LEAD, images: [ogImagePath("/guides")] },
  robots: { index: true, follow: true },
};

export default function GuidesIndexPage() {
  const base = siteUrl();
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: `${TITLE} · Outlly`,
    description: LEAD,
    url: `${base}/guides`,
    mainEntity: {
      "@type": "ItemList",
      itemListElement: GUIDES.map((g, i) => ({ "@type": "ListItem", position: i + 1, name: g.title, url: `${base}/guides/${g.slug}` })),
    },
  };
  return (
    <section className="py-16 sm:py-24">
      <JsonLd data={jsonLd} />
      <Shell>
        <PageHead title={TITLE} lead={LEAD} />

        <ul className="mt-12 grid gap-4 sm:grid-cols-2">
          {GUIDES.map((g) => (
            <li key={g.slug}>
              <Link href={`/guides/${g.slug}`} className="group flex h-full flex-col rounded-[1.5rem] border border-border bg-card p-6 transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2">
                <h2 className="display flex items-start justify-between gap-3 text-[1.2rem] tracking-tight">
                  <span className="text-balance">{g.title}</span>
                  <ArrowUpRight className="mt-1 h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none" aria-hidden="true" />
                </h2>
                <p className="mt-3 text-pretty text-[15px] leading-relaxed text-muted-foreground">{g.description}</p>
                <p className="mt-auto pt-5 text-[13px] text-muted-foreground">
                  {g.steps.length} steps · {g.faq.length} questions answered
                </p>
              </Link>
            </li>
          ))}
        </ul>

        <div className="mt-16 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">Ready to try it yourself?</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">Every guide above is a few minutes of work in Outlly. The free plan covers the Reels and Shorts guides; posting to X needs a paid plan.</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <SignupCta className="inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none" />
            <Link href="/help" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              Help centre
            </Link>
          </div>
        </div>
      </Shell>
    </section>
  );
}
