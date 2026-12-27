import Link from "next/link";
import { requireAdmin } from "@/lib/admin/guard";
import { listReports, mpPerms } from "@/lib/marketplace/moderation";
import { Card, Empty, PageHead, fmtDate } from "@/components/admin/ui";
import { AdminAct } from "@/components/marketplace/AdminAct";
import { AdminNav } from "@/components/marketplace/AdminNav";

export const metadata = { title: "Marketplace reports", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const KIND: Record<string, string> = { abuse: "Rules", copyright: "Copyright", appeal: "Seller appeal" };
const STATES = ["open", "actioned", "dismissed"] as const;

type Props = { searchParams: Promise<{ status?: string }> };

/* R1597 buyer and rights-holder reports, and seller appeals. Acting can take a product down (or restore it on appeal). */
export default async function ReportsPage(props: Props) {
  const admin = await requireAdmin("store");
  const can = mpPerms(admin.role).moderate;
  const sp = await props.searchParams;
  const status = (STATES as readonly string[]).includes(sp.status ?? "") ? sp.status! : "open";
  const rows = await listReports({ status });
  return (
    <>
      <PageHead eyebrow="Marketplace" title="Reports" body={can ? "Reply to the reporter by email after you decide." : "Read only: super and marketing admins decide."} />
      <AdminNav current="/reports" />
      <nav aria-label="Report state" className="mb-4 flex flex-wrap gap-2 text-[13px]">
        {STATES.map((s) => (
          <Link key={s} href={`/admin/marketplace/reports?status=${s}`} aria-current={s === status ? "page" : undefined} className={`inline-flex min-h-11 items-center rounded-full px-3 capitalize ${s === status ? "bg-foreground text-background" : "bg-secondary hover:bg-secondary/70"}`}>
            {s}
          </Link>
        ))}
      </nav>
      {rows.length === 0 ? (
        <Card>
          <Empty title={`No ${status} reports`} />
        </Card>
      ) : (
        <ul className="grid gap-4">
          {rows.map((r) => {
            const url = `/api/admin/marketplace/reports/${r.id}`;
            const appeal = r.kind === "appeal";
            return (
              <li key={r.id}>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[12.5px] text-muted-foreground">
                        {KIND[r.kind] ?? r.kind} · {fmtDate(r.createdAt, true)} · listing {r.moderation}
                      </p>
                      <h2 className="mt-1 text-[16px] font-semibold">
                        <Link href={`/admin/marketplace/moderation/${r.productId}`} className="underline underline-offset-4">
                          {r.title}
                        </Link>{" "}
                        <span className="font-normal text-muted-foreground">@{r.handle}</span>
                      </h2>
                      <p className="mt-2 whitespace-pre-line text-[14px] [overflow-wrap:anywhere]">{r.details}</p>
                      <p className="mt-2 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
                        From {r.reporterEmail}
                        {r.evidenceUrl && (
                          <>
                            {" · "}
                            <a href={r.evidenceUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-4">
                              evidence
                            </a>
                          </>
                        )}
                      </p>
                      {r.decidedAt && (
                        <p className="mt-1 text-[12.5px] text-muted-foreground">
                          {r.status} {fmtDate(r.decidedAt, true)} by {r.decidedBy}
                        </p>
                      )}
                    </div>
                    {r.status === "open" && (
                      <div className="flex flex-wrap gap-2">
                        {appeal ? (
                          <AdminAct url={url} body={{ status: "actioned", apply: true }} label="Accept appeal and restore" disabled={!can} reason={{ field: "note", label: "Note (the seller sees this)", required: true }} confirm={{ title: "Accept the appeal?", body: "The listing goes back on sale.", tone: "primary" }} />
                        ) : (
                          <AdminAct url={url} body={{ status: "actioned", apply: true }} label="Take the product down" variant="danger" disabled={!can} reason={{ field: "note", label: "Reason (the seller sees this)", required: true }} confirm={{ title: "Take this product down?", body: "It comes off sale. Buyers who paid keep their downloads." }} />
                        )}
                        <AdminAct url={url} body={{ status: "dismissed" }} label={appeal ? "Refuse appeal" : "Dismiss"} disabled={!can} reason={{ field: "note", label: "Note", required: true }} />
                      </div>
                    )}
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
