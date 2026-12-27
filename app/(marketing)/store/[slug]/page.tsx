import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";
import { ArrowLeft, Check, ChevronDown, FileText, Mail, Smartphone } from "lucide-react";
import { JsonLd } from "@/components/blog/JsonLd";
import { Storefront } from "@/components/marketplace/Storefront";
import { Shell } from "@/components/marketing/bits";
import { BuyBox } from "@/components/store/BuyBox";
import { StickyBuy } from "@/components/store/StickyBuy";
import { Button } from "@/components/ui/button";
import { faqJsonLd } from "@/lib/marketing/jsonld";
import { pageMeta } from "@/lib/marketing/meta";
import { storefront } from "@/lib/marketplace/views";
import { siteUrl } from "@/lib/site-url";
import { POLICY_LINKS, STORE_POLICY, fmtSize, money } from "@/lib/store/core";
import { bumpStat, publicProduct } from "@/lib/store/products";
import { istDay } from "@/lib/store/rules";
import { absUrl, productJsonLd } from "@/lib/store/seo";

/*
 * R1594 a product's public sales page, /store/<slug>. No sign-in and no studio navigation, only the site's own
 * header. Everything on it comes from the product record; the paid PDF has no address here at all (the samples are
 * separate files the admin chose to make public). A draft opens only with the admin's signed ?preview= link.
 * R1597: a slug that is no Outlly product may be a seller's handle, so /store/<handle> is that seller's shelf (Part 1
 * products win; lane MA's A2 refuses a handle that equals a product slug).
 */

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const load = cache(async (slug: string, preview: string) => publicProduct(slug, preview || null).catch(() => null));
const loadShop = cache(async (handle: string) => storefront(handle).catch(() => null));

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const H2 = "text-balance text-[26px] font-semibold leading-tight sm:text-[32px]";

export async function generateMetadata(props: Props): Promise<Metadata> {
  const [{ slug }, sp] = await Promise.all([props.params, props.searchParams]);
  const r = await load(slug, one(sp.preview));
  if (!r) {
    const shop = await loadShop(slug);
    if (!shop) notFound();
    const s = shop.seller;
    return pageMeta({
      title: `${s.displayName} (@${s.handle})`,
      description: `PDFs from ${s.displayName}, sold on Outlly. Pay once and get the PDF by email.`.slice(0, 160),
      path: `/store/${s.handle}`,
      image: shop.products.find((x) => x.coverUrl)?.coverUrl || "/og/store/index.png",
      index: shop.mode === "live" && shop.gate.checkout,
    });
  }
  const p = r.product;
  const description = (p.seoDescription || p.summary || p.subtitle || `${p.title}, a PDF from Outlly.`).slice(0, 160);
  return {
    ...pageMeta({ title: p.seoTitle || p.title, description, path: `/store/${p.slug}`, image: `/og/store/${p.slug}.png`, index: !r.preview && r.mode === "live" }),
    ...(r.preview ? { referrer: "no-referrer" as const } : {}),
  };
}

export default async function ProductPage(props: Props) {
  const [{ slug }, sp] = await Promise.all([props.params, props.searchParams]);
  const previewTok = one(sp.preview);
  const r = await load(slug, previewTok);
  if (!r) {
    const shop = await loadShop(slug);
    if (!shop) notFound();
    return <Storefront data={shop} />;
  }
  const { product: p, preview, buyable, mode } = r;
  if (!preview) after(() => bumpStat(p.id, "views", istDay()));

  const base = siteUrl();
  const price = money(p.chargeMinor, p.currency);
  const was = p.onPromo ? money(p.priceMinor, p.currency) : null;
  const cancelled = one(sp.checkout) === "cancelled";
  const samples = p.previews;
  const facts = [
    { icon: FileText, k: "Format", v: p.pageCount ? `PDF, ${p.pageCount} pages` : "PDF" },
    ...(p.sizeBytes ? [{ icon: FileText, k: "File size", v: fmtSize(p.sizeBytes) }] : []),
    { icon: Mail, k: "Delivery", v: "By email, right after payment" },
    { icon: Smartphone, k: "Works on", v: "Phone, tablet and computer" },
  ];

  return (
    <div className="overflow-x-clip pb-28 lg:pb-0">
      <JsonLd data={productJsonLd(p, base, p.coverUrl ? absUrl(base, p.coverUrl) : absUrl(base, `/og/store/${p.slug}.png`))} />
      {p.faqs.length > 0 && <JsonLd data={faqJsonLd(p.faqs)} />}

      {(preview || cancelled) && (
        <Shell className="pt-6">
          {preview && (
            <p className="rounded-2xl bg-secondary px-4 py-3 text-[14px] leading-relaxed">
              <span className="font-semibold">Admin preview.</span> This page isn&apos;t public. {mode === "test" ? "Buying works here in test mode." : "Buying is off until the product is published."}
            </p>
          )}
          {cancelled && (
            <p role="status" className="mt-3 rounded-2xl bg-secondary px-4 py-3 text-[14px] leading-relaxed">
              The payment was cancelled and nothing was charged. You can try again whenever you like.
            </p>
          )}
        </Shell>
      )}

      {/* hero */}
      <section className="py-10 sm:py-16" aria-labelledby="product-title">
        <Shell>
          <Link href="/store" className={`inline-flex min-h-10 items-center gap-2 rounded-full pr-3 text-[14px] text-muted-foreground hover:text-foreground touch:min-h-11 ${FOCUS}`}>
            <ArrowLeft size={16} aria-hidden="true" />
            Store
          </Link>
          <div className="mt-6 grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-16">
            <div className="min-w-0">
              <p className="eyebrow">Digital PDF · One-time purchase</p>
              <h1 id="product-title" className="display mt-4 text-balance text-[clamp(2.2rem,5vw,3.8rem)] leading-[1.04]">
                {p.title}
              </h1>
              {p.subtitle && <p className="mt-4 max-w-2xl text-pretty text-[19px] leading-snug text-foreground/85 sm:text-[21px]">{p.subtitle}</p>}
              {(p.headline || p.summary) && <p className="mt-5 max-w-2xl text-pretty text-[17px] leading-relaxed text-muted-foreground">{p.headline || p.summary}</p>}

              <div className="mt-8 flex flex-wrap items-end gap-x-4 gap-y-2">
                <p className="text-[clamp(2rem,4vw,2.75rem)] font-semibold leading-none tabular-nums">{price}</p>
                {was && (
                  <p className="pb-1 text-[18px] text-muted-foreground">
                    <span className="sr-only">Usual price </span>
                    <s>{was}</s>
                  </p>
                )}
                <p className="pb-1 text-[15px] text-muted-foreground">One-time payment · taxes included</p>
              </div>
              <div id="hero-buy" className="mt-6 flex flex-wrap items-center gap-3">
                <Button asChild variant="lime" size="lg">
                  <a href="#buy">Buy Now</a>
                </Button>
                {samples.length > 0 && (
                  <Button asChild variant="outline" size="lg">
                    <a href="#samples">See sample pages</a>
                  </Button>
                )}
              </div>
              <p className="mt-4 text-[14px] text-muted-foreground">The PDF is emailed to you as soon as your payment is confirmed. No account needed.</p>

              <dl className="mt-8 grid gap-4 rounded-[1.6rem] border border-foreground/10 bg-card p-5 sm:grid-cols-2 sm:p-6">
                {facts.map((f) => (
                  <div key={f.k} className="flex items-start gap-3">
                    <f.icon size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div>
                      <dt className="text-[13px] text-muted-foreground">{f.k}</dt>
                      <dd className="mt-0.5 text-[15px] font-medium">{f.v}</dd>
                    </div>
                  </div>
                ))}
              </dl>
            </div>

            <div className="mx-auto w-full max-w-sm lg:sticky lg:top-[calc(var(--sa-t)+6rem)]">
              {p.coverUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={p.coverUrl}
                  alt={`Cover of ${p.title}`}
                  width={600}
                  height={800}
                  fetchPriority="high"
                  className="aspect-[3/4] w-full rounded-[1.4rem] border border-foreground/10 bg-secondary object-cover shadow-[0_40px_80px_-40px_rgb(0_0_0/.55)]"
                />
              ) : (
                <div className="grid aspect-[3/4] w-full place-items-center rounded-[1.4rem] border border-foreground/10 bg-secondary p-8 text-center">
                  <p className="display text-[26px] leading-tight">{p.title}</p>
                </div>
              )}
            </div>
          </div>
        </Shell>
      </section>

      {(p.benefits.length > 0 || p.outcomes.length > 0) && (
        <section className="py-10 sm:py-14" aria-labelledby="get">
          <Shell>
            <div className="grid gap-10 lg:grid-cols-2 lg:gap-16">
              {p.benefits.length > 0 && (
                <div>
                  <h2 id="get" className={H2}>
                    What you&apos;ll get
                  </h2>
                  <Ticks items={p.benefits} />
                </div>
              )}
              {p.outcomes.length > 0 && (
                <div>
                  <h2 id={p.benefits.length ? undefined : "get"} className={H2}>
                    What you&apos;ll be able to do
                  </h2>
                  <Ticks items={p.outcomes} />
                </div>
              )}
            </div>
          </Shell>
        </section>
      )}

      {(p.paragraphs.length > 0 || p.problems.length > 0) && (
        <section className="py-10 sm:py-14" aria-labelledby="about">
          <Shell>
            <div className="max-w-[68ch]">
              <h2 id="about" className={H2}>
                About this PDF
              </h2>
              <div className="mt-5 space-y-4 text-[17px] leading-relaxed text-foreground/90">
                {p.paragraphs.map((t, i) => (
                  <p key={i} className="whitespace-pre-line text-pretty">
                    {t}
                  </p>
                ))}
              </div>
              {p.problems.length > 0 && (
                <>
                  <h3 className="mt-8 text-[19px] font-semibold">It helps when</h3>
                  <Ticks items={p.problems} />
                </>
              )}
            </div>
          </Shell>
        </section>
      )}

      {p.toc.length > 0 && (
        <section className="py-10 sm:py-14" aria-labelledby="inside">
          <Shell>
            <h2 id="inside" className={H2}>
              What&apos;s inside
            </h2>
            <p className="mt-3 text-[16px] text-muted-foreground">The table of contents. Open a chapter to see what it covers.</p>
            <ol className="mt-6 max-w-3xl divide-y divide-foreground/10 rounded-[1.6rem] border border-foreground/10 bg-card">
              {p.toc.map((s, i) => (
                <li key={i}>
                  {s.items.length > 0 ? (
                    <details className="group">
                      <summary className={`flex min-h-14 cursor-pointer list-none items-center gap-4 px-5 py-4 [&::-webkit-details-marker]:hidden ${FOCUS} rounded-[1.6rem]`}>
                        <span className="w-7 shrink-0 text-[14px] tabular-nums text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>
                        <span className="min-w-0 flex-1 text-[16px] font-medium">{s.title}</span>
                        {s.page ? <span className="shrink-0 text-[13px] text-muted-foreground">p. {s.page}</span> : null}
                        <ChevronDown size={18} className="shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                      </summary>
                      <ul className="space-y-2 px-5 pb-5 pl-16 text-[15px] leading-relaxed text-muted-foreground">
                        {s.items.map((t, j) => (
                          <li key={j} className="list-disc">
                            {t}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : (
                    <div className="flex min-h-14 items-center gap-4 px-5 py-4">
                      <span className="w-7 shrink-0 text-[14px] tabular-nums text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>
                      <span className="min-w-0 flex-1 text-[16px] font-medium">{s.title}</span>
                      {s.page ? <span className="shrink-0 text-[13px] text-muted-foreground">p. {s.page}</span> : null}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </Shell>
        </section>
      )}

      {samples.length > 0 && (
        <section id="samples" className="scroll-mt-24 py-10 sm:py-14" aria-labelledby="samples-h">
          <Shell>
            <h2 id="samples-h" className={H2}>
              Sample pages
            </h2>
            <p className="mt-3 text-[16px] text-muted-foreground">A free look before you buy. The full PDF is sent only after payment.</p>
            <ul className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {samples.map((s) =>
                s.kind === "image" ? (
                  <li key={s.id}>
                    <figure>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={s.url} alt={s.label || `Sample page from ${p.title}`} loading="lazy" decoding="async" className="w-full rounded-2xl border border-foreground/10 bg-secondary object-contain" />
                      {s.label && <figcaption className="mt-2 text-[14px] text-muted-foreground">{s.label}</figcaption>}
                    </figure>
                  </li>
                ) : (
                  <li key={s.id} className="flex flex-col justify-between rounded-2xl border border-foreground/10 bg-card p-5">
                    <div>
                      <FileText size={22} className="text-muted-foreground" aria-hidden="true" />
                      <p className="mt-3 text-[16px] font-medium">{s.label || "Free sample"}</p>
                      {s.pages.length > 0 && <p className="mt-1 text-[14px] text-muted-foreground">Pages {s.pages.join(", ")}</p>}
                    </div>
                    <Button asChild variant="outline" className="mt-5 self-start">
                      <a href={s.url} target="_blank" rel="noopener noreferrer">
                        Open the sample (PDF)
                      </a>
                    </Button>
                  </li>
                ),
              )}
            </ul>
          </Shell>
        </section>
      )}

      {p.audience.length > 0 && (
        <section className="py-10 sm:py-14" aria-labelledby="for">
          <Shell>
            <h2 id="for" className={H2}>
              Who this is for
            </h2>
            <Ticks items={p.audience} />
          </Shell>
        </section>
      )}

      <section className="py-10 sm:py-14" aria-labelledby="faq">
        <Shell>
          <h2 id="faq" className={H2}>
            Questions
          </h2>
          <div className="mt-6 max-w-3xl divide-y divide-foreground/10 rounded-[1.6rem] border border-foreground/10 bg-card">
            {p.faqs.map((f, i) => (
              <details key={i} className="group">
                <summary className={`flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-[16px] font-medium [&::-webkit-details-marker]:hidden ${FOCUS} rounded-[1.6rem]`}>
                  <h3 className="text-[16px] font-medium">{f.q}</h3>
                  <ChevronDown size={18} className="shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                </summary>
                <p className="px-5 pb-5 text-[15px] leading-relaxed text-muted-foreground">{f.a}</p>
              </details>
            ))}
          </div>
        </Shell>
      </section>

      <section className="py-10 sm:py-14" aria-labelledby="terms">
        <Shell>
          <h2 id="terms" className={H2}>
            Purchase terms
          </h2>
          <dl className="mt-6 grid max-w-4xl gap-x-10 gap-y-6 sm:grid-cols-2">
            {STORE_POLICY.map((t) => (
              <div key={t.title}>
                <dt className="text-[16px] font-semibold">{t.title}</dt>
                <dd className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{t.text}</dd>
              </div>
            ))}
          </dl>
          {p.terms && <p className="mt-6 max-w-3xl whitespace-pre-line text-[15px] leading-relaxed text-muted-foreground">{p.terms}</p>}
          <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[14px]">
            {POLICY_LINKS.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className="underline underline-offset-2">
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </Shell>
      </section>

      <section id="buy" className="scroll-mt-24 py-10 sm:py-16" aria-label="Buy">
        <Shell>
          <div className="mx-auto max-w-xl">
            <BuyBox slug={p.slug} title={p.title} currency={p.currency} chargeMinor={p.chargeMinor} priceMinor={p.priceMinor} onPromo={p.onPromo} buyable={buyable} preview={preview ? previewTok : null} testMode={mode === "test"} />
            <p className="mt-5 text-center text-[14px] text-muted-foreground">
              Bought before and lost the email?{" "}
              <Link href="/store/recover" className="underline underline-offset-2">
                Find my purchase
              </Link>
            </p>
          </div>
        </Shell>
      </section>

      {buyable && <StickyBuy price={price} was={was} title={p.title} />}
    </div>
  );
}

function Ticks({ items }: { items: string[] }) {
  return (
    <ul className="mt-5 space-y-3">
      {items.map((t, i) => (
        <li key={i} className="flex items-start gap-3 text-[16px] leading-relaxed">
          <span className="lime-bg mt-1 grid h-5 w-5 shrink-0 place-items-center rounded-full" aria-hidden="true">
            <Check size={13} strokeWidth={3} />
          </span>
          <span className="min-w-0 text-pretty">{t}</span>
        </li>
      ))}
    </ul>
  );
}
