import { cache } from "react";
import type { Metadata } from "next";
import { ogImage, ogImagePath } from "@/lib/marketing/meta";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { Breadcrumbs } from "@/components/blog/Breadcrumbs";
import { JsonLd } from "@/components/blog/JsonLd";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import { Verdict } from "@/components/marketing/Verdict";
import { clipsSold } from "@/lib/billing/clips-sold";
import { pageOn } from "@/lib/landing";
import { CELL_LABEL } from "@/lib/marketing/comparison";
import { CLIPS_PLAN_LINE } from "@/lib/marketing/plan-copy";
import { COMPARE_PAGES, COMPARE_SLUGS, EARLY_ACCESS, compareBySlug, compareFaq, compareGroups, competitorOf, longDate, tallySentence } from "@/lib/marketing/compare";
import { getConfig } from "@/lib/settings";
import { siteUrl } from "@/lib/site-url";

/*
 * R1358: one comparison, /compare/outlly-vs-<tool>. The title is the search someone types ("Buffer alternative"),
 * the page answers it both ways: when the other tool is the better choice (first), when Outlly is, then every row
 * of the checked table with its reason, the questions asked around it and the competitor's own pages as sources.
 * All of it is server-rendered text from lib/marketing/compare.ts and comparison.ts, nothing folded away.
 *
 * The admin can take these pages down (Admin > Landing page > Public pages, "Comparison pages"): they answer 404
 * then, leave the sitemap and lose their footer link. A database hiccup leaves them up, they are static text.
 */

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export function generateStaticParams() {
  return COMPARE_SLUGS.map((slug) => ({ slug }));
}

const enabled = cache(async () => pageOn(await getConfig("landing").catch(() => null), "versus"));
/** Sign-up is closed while the waitlist is on; the closing box then says how to get in (EARLY_ACCESS). */
const waitlistOn = () => getConfig("site").then((c) => !!c.waitlist).catch(() => false);

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const p = compareBySlug(slug);
  if (!p || !(await enabled())) return { title: "Comparison not found", robots: { index: false } };
  const c = competitorOf(p);
  return {
    title: { absolute: p.title }, // the brand is in the title already; the " · Outlly" suffix would push it past 65 characters
    description: p.description,
    keywords: p.searches,
    alternates: { canonical: `/compare/${p.slug}` },
    openGraph: { type: "article", siteName: "Outlly", title: p.title, description: p.description, url: `/compare/${p.slug}`, modifiedTime: new Date(c.lastVerified).toISOString(), section: "Comparisons", images: [ogImage(`/compare/${p.slug}`)] },
    twitter: { card: "summary_large_image", title: p.title, description: p.description, images: [ogImagePath(`/compare/${p.slug}`)] },
    robots: { index: true, follow: true },
  };
}

const CTA = "inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none";

export default async function ComparePage(props: Props) {
  const { slug } = await props.params;
  const p = compareBySlug(slug);
  if (!p || !(await enabled())) notFound();
  const c = competitorOf(p);
  const base = siteUrl();
  const url = `${base}/compare/${p.slug}`;
  const checked = longDate(c.lastVerified);
  const groups = compareGroups(p.id);
  const faqs = compareFaq(p);
  const others = COMPARE_PAGES.filter((o) => o.slug !== p.slug);
  const waitlist = await waitlistOn();
  // R1366: the deployment switch, not a plan read: this page can be prerendered, and a plan read there would run ensurePlans in the build.
  const clips = clipsSold();

  const faq = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) };
  const crumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Compare", item: `${base}/compare` },
      { "@type": "ListItem", position: 2, name: p.h1, item: url },
    ],
  };

  return (
    <article className="py-16 sm:py-24">
      <JsonLd data={faq} />
      <JsonLd data={crumbs} />
      <Shell>
        <Breadcrumbs trail={[{ name: "Compare", href: "/compare" }, { name: p.h1 }]} />
        <div className="mt-6">
          <PageHead title={p.h1} updated={checked} lead={p.lead} />
        </div>

        <Prose>
          <h2>The short answer</h2>
          <p>{tallySentence(p)}</p>
          {p.answer.map((t) => (
            <p key={t.slice(0, 40)}>{t}</p>
          ))}

          <h2>Choose {c.name} if</h2>
          <ul>
            {p.pickThem.map((t) => (
              <li key={t.slice(0, 40)}>{t}</li>
            ))}
          </ul>

          <h2>Choose Outlly if</h2>
          <ul>
            {p.pickOutlly.map((t) => (
              <li key={t.slice(0, 40)}>{t}</li>
            ))}
          </ul>
          {/* Sign-up is closed in waitlist mode: say so beside the "free plan" lines, not only in the closing box. */}
          {clips && <p>{CLIPS_PLAN_LINE}</p>}
          {waitlist && <p>{EARLY_ACCESS}</p>}
        </Prose>

        <section aria-labelledby="rows" className="mt-14 max-w-3xl">
          <h2 id="rows" className="display text-[1.35rem] tracking-tight">
            Outlly and {c.name}, row by row
          </h2>
          <p className="mt-3 text-pretty text-base leading-relaxed text-muted-foreground">
            {c.name}&apos;s answers come from its own pricing, feature and help pages, read on {checked} and linked under Sources. {CELL_LABEL.unknown} means the page did not say; it does not mean the feature is missing.
          </p>
          {groups.map((g) => (
            <div key={g.label} className="mt-9">
              <h3 className="text-[1.05rem] font-semibold tracking-tight">{g.label}</h3>
              <ul className="mt-4 space-y-4">
                {g.rows.map((r) => (
                  <li key={r.feature} className="rounded-[1.25rem] border border-border bg-card p-5">
                    <h4 className="text-[1rem] font-semibold leading-snug">{r.feature}</h4>
                    {r.detail && <p className="mt-1 text-[14px] leading-relaxed text-muted-foreground">{r.detail}</p>}
                    <dl className="mt-4 grid gap-3 sm:grid-cols-2">
                      <div className="cmp-note cmp-note-us rounded-[1rem] p-4">
                        <dt className="text-[14px] font-semibold">Outlly</dt>
                        <dd className="mt-2">
                          <Verdict value={r.outlly.value} />
                          {r.outlly.note && <p className="mt-2 text-[14px] leading-relaxed text-foreground/75">{r.outlly.note}</p>}
                        </dd>
                      </div>
                      <div className="cmp-note rounded-[1rem] p-4">
                        <dt className="text-[14px] font-semibold">{c.name}</dt>
                        <dd className="mt-2">
                          <Verdict value={r.them.value} />
                          {r.them.note && <p className="mt-2 text-[14px] leading-relaxed text-foreground/75">{r.them.note}</p>}
                        </dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>

        <Prose>
          <h2>Questions people ask</h2>
          {faqs.map((f) => (
            <div key={f.q}>
              <h3>{f.q}</h3>
              <p>{f.a}</p>
            </div>
          ))}

          <h2>Sources</h2>
          <p>
            {c.name}: {c.positioning} Read on {checked}:
          </p>
          <ul>
            {c.sources.map((s) => (
              <li key={s.url}>
                <a href={s.url} rel="nofollow noopener noreferrer" target="_blank">
                  {s.label}
                </a>
              </li>
            ))}
          </ul>
          <p>
            {c.name} is a trademark of its owner. Outlly is not affiliated with {c.name}. If a row is out of date, <Link href="/contact">tell us</Link> and we will correct it.
          </p>
        </Prose>

        <div className="mt-14 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">See if Outlly fits</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">One upload, a post on each of six platforms, each with its own caption. {waitlist ? EARLY_ACCESS : "The how-to guides show every step before you sign up."}</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <SignupCta className={CTA} />
            <Link href="/guides" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              How-to guides
            </Link>
          </div>
        </div>

        <nav aria-labelledby="other-comparisons" className="mt-14">
          <h2 id="other-comparisons" className="display text-[1.35rem] tracking-tight">
            Other comparisons
          </h2>
          <ul className="mt-5 grid gap-4 sm:grid-cols-3">
            {others.map((o) => (
              <li key={o.slug}>
                <Link href={`/compare/${o.slug}`} className="group flex h-full flex-col rounded-[1.25rem] border border-border bg-card p-5 transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2">
                  <span className="flex items-start justify-between gap-3 text-[1.02rem] font-semibold tracking-tight">
                    <span className="text-balance">{o.h1}</span>
                    <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </span>
                  <span className="mt-2 line-clamp-3 text-[14px] leading-relaxed text-muted-foreground">{o.lead}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </Shell>
    </article>
  );
}
