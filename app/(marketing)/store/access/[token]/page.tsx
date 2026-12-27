import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { Shell } from "@/components/marketing/bits";
import { Button } from "@/components/ui/button";
import { pageMeta } from "@/lib/marketing/meta";
import { downloadError, fmtSize } from "@/lib/store/core";
import { accessByToken } from "@/lib/store/orders";

/*
 * R1594 the buyer's own download page: the link in the delivery email. The token in the address is the whole key,
 * so the page sends no referrer, is never indexed, and every download still re-checks the purchase server side.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...pageMeta({ title: "Your download", description: "Your Outlly Store download.", path: "/store/access", image: "/og/store/index.png", index: false }),
  referrer: "no-referrer",
};

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }) : "");

export default async function AccessPage(props: Props) {
  const [{ token }, sp] = await Promise.all([props.params, props.searchParams]);
  const a = await accessByToken(token).catch(() => null);
  const code = typeof sp.e === "string" && /^[A-Z_]{2,30}$/.test(sp.e) ? sp.e : null;

  if (!a) {
    return (
      <Frame>
        <h1 className="text-[28px] font-semibold leading-tight sm:text-[34px]">This download link doesn&apos;t work</h1>
        <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground">
          It was replaced by a newer link, or it isn&apos;t complete. Use the newest email from us, or get a fresh link with the email you bought with.
        </p>
        <div className="mt-6">
          <Button asChild variant="lime" size="lg">
            <Link href="/store/recover">Find my purchase</Link>
          </Button>
        </div>
      </Frame>
    );
  }

  const ready = a.active && a.fresh && a.downloadsLeft > 0;
  const why = code ? downloadError(code) : !a.active ? a.reason : !a.fresh ? downloadError("EXPIRED") : a.downloadsLeft <= 0 ? downloadError("LIMIT") : "";
  const facts = [
    { k: "Order reference", v: a.ref },
    { k: "Amount", v: a.amount },
    ...(a.paidAt ? [{ k: "Paid", v: fmt(a.paidAt) }] : []),
    { k: "Bought with", v: a.email },
    { k: "File", v: `${a.fileName}${a.sizeBytes ? `, ${fmtSize(a.sizeBytes)}` : ""}${a.pageCount ? `, ${a.pageCount} pages` : ""}` },
  ];

  return (
    <Frame>
      <div className="flex items-start gap-5">
        {a.coverUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={a.coverUrl} alt="" width={96} height={128} className="hidden aspect-[3/4] w-24 shrink-0 rounded-xl border border-foreground/10 bg-secondary object-cover sm:block" />
        )}
        <div className="min-w-0">
          <p className="eyebrow">Your download</p>
          <h1 className="mt-3 text-balance text-[28px] font-semibold leading-tight sm:text-[34px]">{a.title}</h1>
          {a.subtitle && <p className="mt-2 text-[16px] leading-relaxed text-muted-foreground">{a.subtitle}</p>}
        </div>
      </div>

      {why && (
        <p role="alert" className="mt-6 rounded-2xl bg-secondary px-4 py-3 text-[15px] font-medium leading-relaxed">
          {why}
        </p>
      )}

      <dl className="mt-6 divide-y divide-foreground/10 rounded-2xl border border-foreground/10 text-[15px]">
        {facts.map((f) => (
          <div key={f.k} className="flex items-start justify-between gap-4 px-4 py-3">
            <dt className="text-muted-foreground">{f.k}</dt>
            <dd className="min-w-0 break-words text-right font-medium">{f.v}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        {ready ? (
          <Button asChild variant="lime" size="lg">
            <a href={`/api/store/download?t=${encodeURIComponent(token)}`} rel="nofollow noreferrer">
              <Download size={18} aria-hidden="true" />
              Download your PDF
            </a>
          </Button>
        ) : a.active ? (
          <Button asChild variant="lime" size="lg">
            <Link href="/store/recover">Get a fresh link</Link>
          </Button>
        ) : null}
      </div>
      {ready && <p className="mt-3 text-[13px] text-muted-foreground">This link works for 30 days from when it was sent. {a.downloadsLeft} downloads left in the next 24 hours.</p>}

      <p className="mt-8 text-[14px] leading-relaxed text-muted-foreground">
        Need help? Write to{" "}
        <a className="underline underline-offset-2" href={`mailto:${a.supportEmail}?subject=${encodeURIComponent(`Order ${a.ref}`)}`}>
          {a.supportEmail}
        </a>{" "}
        with your order reference {a.ref}. The PDF is for your personal use; please don&apos;t share this link.
      </p>
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <section className="py-12 sm:py-20">
      <Shell>
        <div className="mx-auto max-w-2xl rounded-[1.6rem] border border-foreground/10 bg-card p-6 shadow-[0_24px_60px_-40px_rgb(0_0_0/.45)] sm:p-10">{children}</div>
      </Shell>
    </section>
  );
}
