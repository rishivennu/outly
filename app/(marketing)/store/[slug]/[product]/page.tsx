import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ArrowLeft, Check, FileText, Mail, Smartphone } from "lucide-react";
import { JsonLd } from "@/components/blog/JsonLd";
import { MpBuyBox } from "@/components/marketplace/MpBuyBox";
import { ReportForm } from "@/components/marketplace/ReportForm";
import { MP_BUYER_POLICY, MP_TERMS_DRAFT } from "@/components/marketplace/policy";
import { SellerBlock } from "@/components/marketplace/Storefront";
import { Shell } from "@/components/marketing/bits";
import { Button } from "@/components/ui/button";
import { faqJsonLd } from "@/lib/marketing/jsonld";
import { pageMeta } from "@/lib/marketing/meta";
import { sellerPath, sellerProductPage } from "@/lib/marketplace/views";
import { fmtSize, money } from "@/lib/store/core";

/*
 * R1597 a seller's product page, /store/<handle>/<slug>. Only an approved listing on a published product of a seller
 * in good standing opens (views.sellerProductPage), and only while storefronts are on. The buy box opens Razorpay
 * Checkout only when checkout is on and the seller's Route account is ready; otherwise it says why.
 */

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string; product: string }> };

const load = cache(async (handle: string, slug: string) => sellerProductPage(handle, slug).catch(() => null));

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const H2 = "text-balance text-[26px] font-semibold leading-tight sm:text-[32px]";

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug, product } = await props.params;
  const r = await load(slug, product);
  if (!r) notFound();
  const p = r.product;
  const description = (p.seoDescription || p.summary || p.subtitle || `${p.title}, a PDF by ${r.seller.displayName}.`).slice(0, 160);
  return pageMeta({ title: `${p.seoTitle || p.title} by ${r.seller.displayName}`, description, path: `/store/${r.seller.handle}/${p.slug}`, image: p.coverUrl || "/og/store/index.png", index: r.mode === "live" && r.buyable });
}

export default async function SellerProductPage(props: Props) {
  const { slug, product } = await props.params;
  const r = await load(slug, product);
  if (!r) notFound();
  const { product: p, seller: s, buyable, reason, mode } = r;
  const price = money(p.chargeMinor, p.currency);
  const was = p.onPromo ? money(p.priceMinor, p.currency) : null;
  const facts = [
    { icon: FileText, k: "Format", v: p.pageCount ? `PDF, ${p.pageCount} pages` : "PDF" },
    ...(p.sizeBytes ? [{ icon: FileText, k: "File size", v: fmtSize(p.sizeBytes) }] : []),
    { icon: Mail, k: "Delivery", v: "By email, right after payment" },
    { icon: Smartphone, k: "Works on", v: "Phone, tablet and computer" },
  ];

  return (
    <div className="overflow-x-clip">
      {p.faqs.length > 0 && <JsonLd data={faqJsonLd(p.faqs)} />}

      <section className="py-10 sm:py-16" aria-labelledby="product-title">
        <Shell>
          <Link href={sellerPath(s.handle)} className={`inline-flex min-h-10 items-center gap-2 rounded-full pr-3 text-[14px] text-muted-foreground hover:text-foreground touch:min-h-11 ${FOCUS}`}>
            <ArrowLeft size={16} aria-hidden="true" />
            More from {s.displayName}
          </Link>
          <div className="mt-6 grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-16">
            <div className="min-w-0">
              <p className="eyebrow">Digital PDF · Sold by {s.displayName}</p>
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
                <p className="pb-1 text-[15px] text-muted-foreground">One-time payment</p>
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Button asChild variant={buyable ? "lime" : "outline"} size="lg">
                  <a href="#buy">{buyable ? "Buy Now" : reason || "Not on sale yet"}</a>
                </Button>
              </div>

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
                <img src={p.coverUrl} alt={`Cover of ${p.title}`} width={600} height={800} fetchPriority="high" className="aspect-[3/4] w-full rounded-[1.4rem] border border-foreground/10 bg-secondary object-cover shadow-[0_40px_80px_-40px_rgb(0_0_0/.55)]" />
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

      {p.paragraphs.length > 0 && (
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
            <ol className="mt-6 max-w-3xl divide-y divide-foreground/10 rounded-[1.6rem] border border-foreground/10 bg-card">
              {p.toc.map((t, i) => (
                <li key={i} className="flex min-h-14 items-center gap-4 px-5 py-4">
                  <span className="w-7 shrink-0 text-[14px] tabular-nums text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>
                  <span className="min-w-0 flex-1 text-[16px] font-medium">{t.title}</span>
                  {t.page ? <span className="shrink-0 text-[13px] text-muted-foreground">p. {t.page}</span> : null}
                </li>
              ))}
            </ol>
          </Shell>
        </section>
      )}

      {p.previews.length > 0 && (
        <section className="py-10 sm:py-14" aria-labelledby="samples-h">
          <Shell>
            <h2 id="samples-h" className={H2}>
              Sample pages
            </h2>
            <ul className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {p.previews.map((x) =>
                x.kind === "image" ? (
                  <li key={x.id}>
                    <figure>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={x.url} alt={x.label || `Sample page from ${p.title}`} loading="lazy" decoding="async" className="w-full rounded-2xl border border-foreground/10 bg-secondary object-contain" />
                      {x.label && <figcaption className="mt-2 text-[14px] text-muted-foreground">{x.label}</figcaption>}
                    </figure>
                  </li>
                ) : (
                  <li key={x.id} className="flex flex-col justify-between rounded-2xl border border-foreground/10 bg-card p-5">
                    <p className="text-[16px] font-medium">{x.label || "Free sample"}</p>
                    <Button asChild variant="outline" className="mt-5 self-start">
                      <a href={x.url} target="_blank" rel="noopener noreferrer">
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
          <dl className="mt-6 max-w-3xl space-y-6">
            {p.faqs.map((f, i) => (
              <div key={i}>
                <dt className="text-[16px] font-semibold">{f.q}</dt>
                <dd className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{f.a}</dd>
              </div>
            ))}
          </dl>
        </Shell>
      </section>

      <section className="py-10 sm:py-14" aria-labelledby="terms">
        <Shell>
          <h2 id="terms" className={H2}>
            Purchase terms
          </h2>
          <dl className="mt-6 grid max-w-4xl gap-x-10 gap-y-6 sm:grid-cols-2">
            {MP_BUYER_POLICY.map((t) => (
              <div key={t.id}>
                <dt className="text-[16px] font-semibold">{t.title}</dt>
                <dd className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{t.text}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-6 text-[14px] text-muted-foreground">
            {MP_TERMS_DRAFT}{" "}
            <Link href="/store/terms#marketplace" className="underline underline-offset-2">
              Full marketplace terms
            </Link>
          </p>
          {p.terms && <p className="mt-6 max-w-3xl whitespace-pre-line text-[15px] leading-relaxed text-muted-foreground">{p.terms}</p>}
          <SellerBlock seller={s} className="mt-10" reportHref="#report" />
        </Shell>
      </section>

      <section id="buy" className="scroll-mt-24 py-10 sm:py-16" aria-label="Buy">
        <Shell>
          <div className="mx-auto max-w-xl">
            <MpBuyBox productId={p.id} title={p.title} sellerName={s.legalName || s.displayName} currency={p.currency} chargeMinor={p.chargeMinor} priceMinor={p.priceMinor} onPromo={p.onPromo} buyable={buyable} reason={reason} testMode={mode === "test"} />
            <p className="mt-5 text-center text-[14px] text-muted-foreground">
              Bought before and lost the email?{" "}
              <Link href="/store/recover" className="underline underline-offset-2">
                Find my purchase
              </Link>
            </p>
          </div>
        </Shell>
      </section>

      <section id="report" className="scroll-mt-24 pb-16" aria-label="Report">
        <Shell>
          <div className="mx-auto max-w-xl rounded-[1.6rem] border border-foreground/10 bg-card p-5 sm:p-6">
            <ReportForm productId={p.id} />
          </div>
        </Shell>
      </section>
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
