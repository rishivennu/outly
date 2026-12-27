import Link from "next/link";
import { BadgeCheck, Mail, MapPin } from "lucide-react";
import { Shell } from "@/components/marketing/bits";
import { listingPath, type Storefront as StorefrontData } from "@/lib/marketplace/views";
import { money } from "@/lib/store/core";

/*
 * R1597 a seller's shelf, /store/<handle>. Only approved, published listings reach it (views.storefront). The seller
 * block names who is selling, as the Consumer Protection (E-Commerce) Rules ask of a marketplace.
 */

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

export function Storefront({ data }: { data: StorefrontData }) {
  const { seller: s, products } = data;
  return (
    <section className="py-12 sm:py-20" aria-labelledby="shop-title">
      <Shell>
        <div className="max-w-2xl">
          <p className="eyebrow">Sold on Outlly</p>
          <h1 id="shop-title" className="display mt-4 text-balance text-[clamp(2.4rem,6vw,4rem)] leading-[1.04]">
            {s.displayName}
          </h1>
          <p className="mt-3 text-[16px] text-muted-foreground">@{s.handle}</p>
          {!data.gate.checkout && <p className="mt-5 rounded-2xl bg-secondary px-4 py-3 text-[15px] leading-relaxed">Buying opens soon. You can look around now.</p>}
        </div>

        <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {products.map((p) => (
            <li key={p.id}>
              <Link href={listingPath(s.handle, p.slug)} className={`group flex h-full flex-col overflow-hidden rounded-[1.6rem] border border-foreground/10 bg-card transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_24px_50px_-30px_rgb(0_0_0/.45)] motion-reduce:transition-none ${FOCUS}`}>
                {p.coverUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.coverUrl} alt="" loading="lazy" decoding="async" width={600} height={800} className="aspect-[4/5] w-full bg-secondary object-cover" />
                ) : (
                  <div className="grid aspect-[4/5] w-full place-items-center bg-secondary p-6 text-center" aria-hidden="true">
                    <span className="display text-[22px] leading-tight">{p.title}</span>
                  </div>
                )}
                <div className="flex flex-1 flex-col p-5">
                  <h2 className="text-[19px] font-semibold leading-snug">{p.title}</h2>
                  {p.subtitle && <p className="mt-1.5 line-clamp-2 text-[15px] leading-relaxed text-muted-foreground">{p.subtitle}</p>}
                  <p className="mt-auto flex items-baseline gap-2 pt-5">
                    <span className="text-[18px] font-semibold tabular-nums">{money(p.chargeMinor, p.currency)}</span>
                    {p.onPromo && <s className="text-[14px] text-muted-foreground">{money(p.priceMinor, p.currency)}</s>}
                    <span className="text-[13px] text-muted-foreground">PDF{p.pageCount ? `, ${p.pageCount} pages` : ""}</span>
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>

        <SellerBlock seller={s} className="mt-14" />
      </Shell>
    </section>
  );
}

export function SellerBlock({ seller: s, className = "", reportHref }: { seller: StorefrontData["seller"]; className?: string; reportHref?: string }) {
  return (
    <aside aria-labelledby="seller-h" className={`max-w-3xl rounded-[1.6rem] border border-foreground/10 bg-card p-5 sm:p-6 ${className}`}>
      <h2 id="seller-h" className="text-[17px] font-semibold">
        About the seller
      </h2>
      <dl className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="flex items-start gap-3">
          <BadgeCheck size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div>
            <dt className="text-[13px] text-muted-foreground">Sold by</dt>
            <dd className="mt-0.5 text-[15px] font-medium">
              {s.legalName || s.displayName}{" "}
              <Link href={`/store/${s.handle}`} className="font-normal text-muted-foreground underline underline-offset-2">
                @{s.handle}
              </Link>
            </dd>
          </div>
        </div>
        {s.stateCode && (
          <div className="flex items-start gap-3">
            <MapPin size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div>
              <dt className="text-[13px] text-muted-foreground">Based in</dt>
              <dd className="mt-0.5 text-[15px] font-medium">{s.stateCode}, India</dd>
            </div>
          </div>
        )}
        {s.supportEmail && (
          <div className="flex items-start gap-3">
            <Mail size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0">
              <dt className="text-[13px] text-muted-foreground">Seller contact for complaints</dt>
              <dd className="mt-0.5 text-[15px] font-medium [overflow-wrap:anywhere]">
                <a href={`mailto:${s.supportEmail}`} className="underline underline-offset-2">
                  {s.supportEmail}
                </a>
              </dd>
            </div>
          </div>
        )}
      </dl>
      <p className="mt-5 text-[14px] leading-relaxed text-muted-foreground">
        Outlly runs this marketplace and processes the payment through Razorpay. The seller supplies the product. Refunds and order help come from Outlly support.{" "}
        <Link href="/store/terms#marketplace" className="underline underline-offset-2">
          Marketplace terms
        </Link>
        {reportHref && (
          <>
            {" · "}
            <a href={reportHref} className="underline underline-offset-2">
              Report this product
            </a>
          </>
        )}
      </p>
    </aside>
  );
}
