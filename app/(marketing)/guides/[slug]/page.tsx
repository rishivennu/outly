import type { Metadata } from "next";
import { ogImage, ogImagePath } from "@/lib/marketing/meta";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { Breadcrumbs } from "@/components/blog/Breadcrumbs";
import { JsonLd } from "@/components/blog/JsonLd";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";
import { SignupCta } from "@/components/marketing/SignupCta";
import { GUIDE_SLUGS, guideBySlug, guideQuestions, guideUpdated } from "@/lib/marketing/guides";
import { siteUrl } from "@/lib/site-url";

/*
 * R1355: one how-to guide, /guides/<slug>. The title is the search someone types ("How to schedule Instagram
 * Reels"), the body is the steps they take in Outlly, then the questions asked around it. Static text, built once
 * per slug (generateStaticParams), so there is no database or cookie read here. Structured data: HowTo with the
 * steps, FAQPage with the questions and a BreadcrumbList, so Google can show the steps in the result itself.
 */

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export function generateStaticParams() {
  return GUIDE_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const g = guideBySlug(slug);
  if (!g) return { title: "Guide not found", robots: { index: false } };
  return {
    title: g.title,
    description: g.description,
    keywords: g.searches,
    alternates: { canonical: `/guides/${g.slug}` },
    openGraph: { type: "article", siteName: "Outlly", title: `${g.title} · Outlly`, description: g.description, url: `/guides/${g.slug}`, modifiedTime: new Date(g.updated).toISOString(), section: "Guides", images: [ogImage(`/guides/${g.slug}`)] },
    twitter: { card: "summary_large_image", title: `${g.title} · Outlly`, description: g.description, images: [ogImagePath(`/guides/${g.slug}`)] },
    robots: { index: true, follow: true },
  };
}

export default async function GuidePage(props: Props) {
  const { slug } = await props.params;
  const g = guideBySlug(slug);
  if (!g) notFound();
  const base = siteUrl();
  const url = `${base}/guides/${g.slug}`;
  const related = g.related.map(guideBySlug).filter((r) => r !== undefined);
  const howTo = {
    "@context": "https://schema.org",
    "@type": "HowTo",
    name: g.title,
    description: g.description,
    dateModified: g.updated,
    tool: [{ "@type": "HowToTool", name: "Outlly" }],
    supply: g.needs.map((n) => ({ "@type": "HowToSupply", name: n })),
    step: g.steps.map((s, i) => ({ "@type": "HowToStep", position: i + 1, name: s.name, text: s.text, url: `${url}#step-${i + 1}` })),
  };
  const faq = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: guideQuestions(g).map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) };
  const crumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Guides", item: `${base}/guides` },
      { "@type": "ListItem", position: 2, name: g.title, item: url },
    ],
  };

  return (
    <article className="py-16 sm:py-24">
      <JsonLd data={howTo} />
      <JsonLd data={faq} />
      <JsonLd data={crumbs} />
      <Shell>
        <Breadcrumbs trail={[{ name: "Guides", href: "/guides" }, { name: g.title }]} />
        <div className="mt-6">
          <PageHead title={g.title} updated={guideUpdated(g)} lead={g.description} />
        </div>
        <p className="mt-4 max-w-2xl text-[14px] text-muted-foreground">Also searched as: {g.searches.join(", ")}.</p>

        <Prose>
          {g.answer && (
            <>
              <h2>{g.answer.q}</h2>
              <p>{g.answer.a}</p>
            </>
          )}
          {g.intro.map((p) => (
            <p key={p.slice(0, 40)} className="first:mt-10">
              {p}
            </p>
          ))}

          <h2>What you need</h2>
          <ul>
            {g.needs.map((n) => (
              <li key={n.slice(0, 40)}>{n}</li>
            ))}
          </ul>

          <h2>Steps</h2>
          <ol className="list-none space-y-5 pl-0">
            {g.steps.map((s, i) => (
              <li key={s.name} id={`step-${i + 1}`} className="grid grid-cols-[2.25rem_1fr] gap-x-4">
                <span aria-hidden="true" className="display flex h-9 w-9 items-center justify-center rounded-full bg-lime text-[15px] text-[hsl(var(--lime-foreground))]">
                  {i + 1}
                </span>
                <div>
                  <h3 className="!mt-1 text-foreground">{s.name}</h3>
                  <p className="!mb-0">{s.text}</p>
                </div>
              </li>
            ))}
          </ol>

          <h2>Questions people ask</h2>
          {g.faq.map((f) => (
            <div key={f.q}>
              <h3>{f.q}</h3>
              <p>{f.a}</p>
            </div>
          ))}
        </Prose>

        <div className="mt-14 rounded-2xl bg-foreground p-7 text-background sm:p-9">
          <h2 className="display max-w-xl text-balance text-[clamp(1.375rem,1.2vw+1rem,1.75rem)]">Try it in Outlly</h2>
          <p className="mt-3 max-w-xl text-pretty text-base leading-relaxed text-background/80">The steps above take a few minutes the first time and seconds after that. {g.needsX ? "The free plan connects any three platforms except X; posting to X needs a paid plan." : "The free plan is enough to follow this guide."}</p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <SignupCta className="inline-flex h-12 items-center justify-center rounded-full bg-lime px-6 text-[15px] font-semibold text-[hsl(var(--lime-foreground))] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2 focus-visible:ring-offset-foreground motion-reduce:transform-none" />
            <Link href="/help" className="inline-flex min-h-11 items-center px-2 text-[15px] font-medium underline decoration-background/40 underline-offset-4 hover:decoration-lime">
              Help centre
            </Link>
          </div>
        </div>

        {related.length > 0 && (
          <nav aria-labelledby="related-guides" className="mt-14">
            <h2 id="related-guides" className="display text-[1.35rem] tracking-tight">
              Related guides
            </h2>
            <ul className="mt-5 grid gap-4 sm:grid-cols-3">
              {related.map((r) => (
                <li key={r.slug}>
                  <Link href={`/guides/${r.slug}`} className="group flex h-full flex-col rounded-[1.25rem] border border-border bg-card p-5 transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime focus-visible:ring-offset-2">
                    <span className="flex items-start justify-between gap-3 text-[1.02rem] font-semibold tracking-tight">
                      <span className="text-balance">{r.title}</span>
                      <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </span>
                    <span className="mt-2 line-clamp-3 text-[14px] leading-relaxed text-muted-foreground">{r.description}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </Shell>
    </article>
  );
}
