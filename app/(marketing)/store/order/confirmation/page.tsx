import type { Metadata } from "next";
import Link from "next/link";
import { Shell } from "@/components/marketing/bits";
import { OrderStatus } from "@/components/store/OrderStatus";
import { pageMeta } from "@/lib/marketing/meta";
import { REF_RE, TOKEN_RE } from "@/lib/store/rules";

/*
 * R1594 where Dodo sends the buyer back. The address carries the order reference and its private key; the page
 * shows nothing until the server says the payment is verified (components/store/OrderStatus).
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...pageMeta({ title: "Your order", description: "Your Outlly Store order.", path: "/store/order/confirmation", image: "/og/store/index.png", index: false }),
  referrer: "no-referrer",
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function ConfirmationPage(props: Props) {
  const sp = await props.searchParams;
  const o = one(sp.o);
  const k = one(sp.k);
  const e = one(sp.e);
  const ok = REF_RE.test(o) && TOKEN_RE.test(k);
  return (
    <section className="py-12 sm:py-20">
      <Shell>
        {ok ? (
          <OrderStatus o={o} k={k} e={/^[A-Z_]{2,30}$/.test(e) ? e : null} />
        ) : (
          <div className="mx-auto max-w-2xl rounded-[1.6rem] border border-foreground/10 bg-card p-6 sm:p-10">
            <h1 className="text-[28px] font-semibold leading-tight sm:text-[34px]">We couldn&apos;t find that order</h1>
            <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground">
              This link is incomplete. Use the link in your email, or{" "}
              <Link className="underline underline-offset-2" href="/store/recover">
                get a fresh one
              </Link>{" "}
              with the email you bought with.
            </p>
          </div>
        )}
      </Shell>
    </section>
  );
}
