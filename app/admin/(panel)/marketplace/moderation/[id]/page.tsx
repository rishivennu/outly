import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requireAdmin } from "@/lib/admin/guard";
import { MODERATION_LABEL, mpPerms, reviewProduct } from "@/lib/marketplace/moderation";
import { Card, CardTitle, PageHead, fmtDate } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { AdminAct } from "@/components/marketplace/AdminAct";
import { inr } from "@/components/marketplace/bits";
import { fmtSize } from "@/lib/store/core";

export const metadata = { title: "Review product", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

/* R1597 one seller product under review: everything a buyer would see, the stored PDF, and the decision buttons. */
export default async function ReviewProductPage(props: Props) {
  const admin = await requireAdmin("store");
  const can = mpPerms(admin.role).moderate;
  const { id } = await props.params;
  const r = await reviewProduct(id);
  if (!r) notFound();
  const { product: p, listing: l } = r;
  const url = `/api/admin/marketplace/listings/${l.productId}`;
  const list = (k: string, v: string[]) =>
    v.length > 0 && (
      <div>
        <h3 className="text-[13px] font-semibold">{k}</h3>
        <ul className="mt-1 list-disc pl-5 text-[13.5px]">
          {v.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      </div>
    );
  return (
    <>
      <PageHead
        eyebrow={`Marketplace · ${MODERATION_LABEL[l.moderation]}`}
        title={p.title}
        body={`@${l.handle} · ${inr(p.priceMinor)}${p.promoPriceMinor ? ` (offer ${inr(p.promoPriceMinor)})` : ""} · link /store/${l.handle}/${l.slug}`}
        actions={
          <Button asChild variant="ghost">
            <Link href="/admin/marketplace/moderation">
              <ChevronLeft className="h-4 w-4" aria-hidden /> Review
            </Link>
          </Button>
        }
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <Card>
          <CardTitle hint="Check each claim against the PDF. Refuse guaranteed income or results, copied work and anything on the prohibited list.">The page</CardTitle>
          <div className="grid gap-4 text-[14px]">
            {p.headline && <p className="text-[17px] font-semibold">{p.headline}</p>}
            {p.subtitle && <p>{p.subtitle}</p>}
            {p.summary && <p className="text-muted-foreground">{p.summary}</p>}
            {p.description && <p className="whitespace-pre-line">{p.description}</p>}
            {list("What you'll get", p.benefits)}
            {list("What you'll be able to do", p.outcomes)}
            {list("Who it's for", p.audience)}
            {list("Problems it helps with", p.problems)}
            {list(
              "Table of contents",
              p.toc.map((t) => t.title),
            )}
            {p.faqs.length > 0 && (
              <div>
                <h3 className="text-[13px] font-semibold">Questions</h3>
                <dl className="mt-1 grid gap-2 text-[13.5px]">
                  {p.faqs.map((f, i) => (
                    <div key={i}>
                      <dt className="font-medium">{f.q}</dt>
                      <dd className="text-muted-foreground">{f.a}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            {p.terms && <p className="whitespace-pre-line text-muted-foreground">Product terms: {p.terms}</p>}
          </div>
        </Card>
        <div className="grid gap-5">
          <Card>
            <CardTitle hint={can ? "Approving lists it while storefronts are on. Buyers who paid keep access whatever you decide." : "Read only: super and marketing admins decide."}>Decision</CardTitle>
            {l.note && <p className="mb-3 rounded-2xl bg-secondary/50 p-3 text-[13.5px]">{l.note}</p>}
            {l.openReports > 0 && (
              <p className="mb-3 text-[13.5px]">
                <Link href="/admin/marketplace/reports" className="font-semibold underline underline-offset-4">
                  {l.openReports} open report{l.openReports === 1 ? "" : "s"}
                </Link>
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {l.moderation === "pending" && (
                <>
                  <AdminAct url={url} body={{ decision: "approve" }} label="Approve" variant="lime" disabled={!can} confirm={{ title: "Approve this product?", body: "It goes on the seller's storefront. It is on sale only while checkout is on and the seller's Razorpay account is ready.", tone: "primary" }} />
                  <AdminAct url={url} body={{ decision: "reject" }} label="Reject" disabled={!can} reason={{ field: "note", label: "Reason (the seller sees this)", required: true }} />
                </>
              )}
              {l.moderation === "approved" && <AdminAct url={url} body={{ decision: "takedown" }} label="Take down" variant="danger" disabled={!can} reason={{ field: "note", label: "Reason (the seller sees this)", required: true }} confirm={{ title: "Take this product down?", body: "It comes off sale and off the storefront. Buyers who paid keep their downloads." }} />}
              {l.moderation === "taken_down" && <AdminAct url={url} body={{ decision: "restore" }} label="Restore" disabled={!can} reason={{ field: "note", label: "Why it is back", required: true }} confirm={{ title: "Put it back on sale?", body: "The listing is approved again.", tone: "primary" }} />}
            </div>
            {l.decidedAt && (
              <p className="mt-3 text-[12.5px] text-muted-foreground">
                Last decision {fmtDate(l.decidedAt, true)}
                {l.decidedBy ? ` by ${l.decidedBy}` : ""}
              </p>
            )}
          </Card>
          <Card>
            <CardTitle>Files</CardTitle>
            <div className="grid gap-3 text-[13.5px]">
              {p.file ? (
                <>
                  <p>
                    <span className="font-semibold [overflow-wrap:anywhere]">{p.file.fileName}</span>
                    <span className="block text-muted-foreground">
                      Version {p.file.version} · {p.file.pageCount} pages · {fmtSize(p.file.sizeBytes)}
                    </span>
                  </p>
                  <a href={`/api/admin/store/products/${p.id}/file?v=${p.file.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
                    Open the PDF
                  </a>
                </>
              ) : (
                <p className="text-muted-foreground">No PDF uploaded.</p>
              )}
              {p.coverUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.coverUrl} alt={`Cover of ${p.title}`} className="aspect-[3/4] w-40 rounded-xl bg-secondary object-cover" />
              )}
              {p.previews.map((s) => (
                <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">
                  Sample: {s.label || s.kind}
                </a>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
