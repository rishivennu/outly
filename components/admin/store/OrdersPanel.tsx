"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Download, ReceiptText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { Card, Empty, LoadingState, Table, fmtDate } from "@/components/admin/ui";
import { FilterSelect, SearchBox } from "@/components/admin/SearchBox";
import { Pagination } from "@/components/admin/Pagination";
import { adminApi } from "@/lib/client/admin-api";
import type { AdminOrderDetail, AdminOrderRow } from "@/lib/store/orders";
import { DeliveryBadge, OrderBadge } from "./bits";

const STATUS_OPTS = [
  { value: "", label: "Any status" },
  { value: "paid", label: "Paid" },
  { value: "pending", label: "Pending payment" },
  { value: "failed", label: "Failed, cancelled or expired" },
  { value: "refunded", label: "Refunded" },
  { value: "disputed", label: "Disputed" },
  { value: "delivery_failed", label: "Email not delivered" },
];
const MODE_OPTS = [
  { value: "", label: "Current mode" },
  { value: "live", label: "Live" },
  { value: "test", label: "Test" },
];
const SOLD = ["paid", "partially_refunded", "disputed"];

export type OrdersData = { rows: AdminOrderRow[]; total: number; page: number; pages: number; mode: string };

/** R1594 the orders table: search by reference, email or payment id; filters live in the URL; a row opens its detail. */
export function OrdersPanel({ data, products, filters, canMoney, query }: { data: OrdersData; products: { id: string; title: string }[]; filters: { q: string; status: string; product: string; mode: string }; canMoney: boolean; query: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const productOpts = [{ value: "", label: "Every product" }, ...products.map((p) => ({ value: p.id, label: p.title }))];
  const filtered = !!(filters.q || filters.status || filters.product || filters.mode);
  return (
    <Card>
      <div role="group" aria-label="Filter orders" className="mb-5 grid grid-cols-2 items-end gap-2.5 sm:flex sm:flex-wrap">
        <div className="col-span-2 min-w-0 sm:min-w-[16rem] sm:flex-1">
          <SearchBox placeholder="OS- reference, email or Dodo payment id" fit="field" />
        </div>
        <FilterSelect param="status" label="Status" options={STATUS_OPTS} current={filters.status} fill />
        <FilterSelect param="product" label="Product" options={productOpts} current={filters.product} fill />
        <FilterSelect param="mode" label="Mode" options={MODE_OPTS} current={filters.mode} fill />
        <Button asChild variant="outline" className="col-span-2 sm:col-span-1 sm:ml-auto">
          <a href={`/api/admin/store/orders?${query ? `${query}&` : ""}format=csv`} download>
            <Download className="h-4 w-4" aria-hidden /> Export CSV
          </a>
        </Button>
      </div>
      <p className="mb-3 text-[13px] text-muted-foreground">{data.total.toLocaleString("en-IN")} {data.total === 1 ? "order" : "orders"} in {data.mode} mode</p>
      {data.rows.length === 0 ? (
        filtered ? (
          <Empty title="No orders match these filters" body="Try another search, or clear the filters." action={<Button asChild variant="outline"><Link href="/admin/store/orders">Clear filters</Link></Button>} />
        ) : (
          <Empty icon={<ReceiptText />} title="No orders yet" body="Orders appear here the moment a buyer starts a checkout." />
        )
      ) : (
        <Table label="Orders" head={["Order", "Buyer", "Product", "Amount", "Payment", "Delivery", "Date", "Downloads"]} align={[undefined, undefined, undefined, "right", undefined, undefined, undefined, "right"]} minWidth={1060}>
          {data.rows.map((r) => (
            <tr key={r.id}>
              <td>
                <Button type="button" size="sm" variant="ghost" className="-ml-3 font-semibold tabular-nums" onClick={() => setOpen(r.id)}>
                  {r.ref}
                </Button>
              </td>
              <td>
                <span className="block [overflow-wrap:anywhere]">{r.email}</span>
                {r.name && <span className="block text-[12px] text-muted-foreground">{r.name}</span>}
              </td>
              <td className="[overflow-wrap:anywhere]">{r.product}</td>
              <td>{r.amount}</td>
              <td><OrderBadge status={r.status} /></td>
              <td><DeliveryBadge status={r.fulfillment} /></td>
              <td>{fmtDate(r.paidAt ?? r.createdAt, true)}</td>
              <td>{r.downloads}</td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination total={data.total} page={data.page} limit={50} className="mt-4" />
      <OrderSheet id={open} onClose={() => setOpen(null)} canMoney={canMoney} />
    </Card>
  );
}

function OrderSheet({ id, onClose, canMoney }: { id: string | null; onClose: () => void; canMoney: boolean }) {
  const toast = useToast();
  const [o, setO] = useState<AdminOrderDetail | null>(null);
  const [busy, setBusy] = useState("");
  const [email, setEmail] = useState("");
  const [refunding, setRefunding] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!id) return;
    let live = true;
    setO(null);
    setError("");
    setEmail("");
    setReason("");
    adminApi<{ order: AdminOrderDetail }>(`/api/admin/store/orders/${id}`)
      .then((r) => live && setO(r.order))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [id]);

  async function act(action: "resend" | "new_link" | "check" | "refund") {
    if (!o) return;
    setBusy(action);
    try {
      const body = action === "new_link" ? { action, email: email.trim() || undefined } : action === "refund" ? { action, reason } : { action };
      const r = await adminApi<{ message: string; order: AdminOrderDetail }>(`/api/admin/store/orders/${o.id}`, { method: "POST", json: body });
      setO(r.order);
      toast(r.message, "ok");
      if (action === "refund") setRefunding(false);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  const close = (v: boolean) => {
    if (!v) onClose();
  };

  return (
    <Sheet open={!!id} onOpenChange={close} title={o ? `Order ${o.ref}` : "Order"} description={o ? `${o.product} · ${o.amount} · ${o.mode} mode` : undefined}>
      {error && <p role="alert" className="text-[13.5px] text-destructive">{error}</p>}
      {!o && !error && <LoadingState lines={6} />}
      {o && (
        <div className="grid gap-5 text-[13.5px]">
          <div className="flex flex-wrap gap-2">
            <OrderBadge status={o.status} />
            <DeliveryBadge status={o.fulfillment} />
          </div>

          <Facts
            rows={[
              ["Delivery email", o.email],
              ["Email typed at checkout", o.typedEmail !== o.email ? o.typedEmail : ""],
              ["Email Dodo confirmed", o.paidEmail && o.paidEmail !== o.email ? o.paidEmail : ""],
              ["Name", o.name],
              ["Product", o.product],
              ["Charged", o.amount],
              ["List price", o.listPrice !== o.amount ? o.listPrice : ""],
              ["Started", fmtDate(o.createdAt, true)],
              ["Paid", o.paidAt ? fmtDate(o.paidAt, true) : ""],
              ["Refunded", o.refundedAt ? fmtDate(o.refundedAt, true) : ""],
              ["Source", o.source],
              ["Referrer", o.referrer],
              ["Terms accepted", o.acceptance ? `Version ${o.acceptance.version}, ${fmtDate(o.acceptance.acceptedAt, true)}` : ""],
              ["Dodo payment", o.paymentId ?? ""],
              ["Checkout session", o.checkoutSessionId ?? ""],
              ["Note", o.note],
            ]}
          />

          <section className="grid gap-2">
            <h3 className="font-semibold">Actions</h3>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={!!busy || o.entitlement?.status !== "active"} onClick={() => void act("resend")}>
                {busy === "resend" ? "Sending..." : "Resend email"}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={() => void act("check")}>
                {busy === "check" ? "Checking..." : "Check with Dodo"}
              </Button>
              {canMoney && SOLD.includes(o.status) && (
                <Button type="button" size="sm" variant="danger" disabled={!!busy} onClick={() => setRefunding(true)}>
                  Refund
                </Button>
              )}
            </div>
            {o.entitlement && (
              <div className="grid gap-1.5 rounded-2xl bg-secondary/40 p-3">
                <Label htmlFor="os-email">New download link (every older link stops working)</Label>
                <div className="flex flex-wrap gap-2">
                  <Input id="os-email" type="email" value={email} placeholder={`Send to ${o.email}, or type a corrected email`} onChange={(e) => setEmail(e.target.value)} className="min-w-0 flex-1" />
                  <Button type="button" size="sm" variant="outline" disabled={!!busy || o.entitlement.status !== "active"} onClick={() => void act("new_link")}>
                    {busy === "new_link" ? "Sending..." : "Send new link"}
                  </Button>
                </div>
              </div>
            )}
          </section>

          {o.entitlement && (
            <section className="grid gap-2">
              <h3 className="font-semibold">Download access</h3>
              <Facts
                rows={[
                  ["Access", o.entitlement.status === "active" ? "Active" : `${o.entitlement.status}${o.entitlement.reason ? `: ${o.entitlement.reason}` : ""}`],
                  ["File", `${o.entitlement.fileName} (version ${o.entitlement.version})`],
                  ["Downloads", `${o.entitlement.downloads}${o.entitlement.lastDownloadAt ? `, last ${fmtDate(o.entitlement.lastDownloadAt, true)}` : ""}`],
                  ["Emailed link", `${o.entitlement.linkFresh ? "Valid" : "Expired"}, issued ${fmtDate(o.entitlement.linkIssuedAt, true)}`],
                ]}
              />
            </section>
          )}

          {o.payments.length > 0 && (
            <section className="grid gap-2">
              <h3 className="font-semibold">Payment</h3>
              {o.payments.map((p) => (
                <Facts key={p.id} rows={[["Status", p.status], ["Amount", p.amount], ["Tax", p.tax ?? ""], ["Refunded", p.refunded], ["Method", p.method], ["Confirmed by", p.verifiedVia], ["Dodo id", p.providerPaymentId]]} />
              ))}
              <p className="text-[12px] text-muted-foreground">Card details never reach Outlly; Dodo Payments holds them.</p>
            </section>
          )}

          {o.deliveries.length > 0 && (
            <section className="grid gap-2">
              <h3 className="font-semibold">Emails</h3>
              <ul className="grid gap-1.5">
                {o.deliveries.map((d) => (
                  <li key={d.id} className="rounded-2xl bg-secondary/40 p-2.5">
                    <span className="font-semibold">{d.kind.replace(/_/g, " ")}</span> to {d.to} · {d.status} · {d.attempts} {d.attempts === 1 ? "try" : "tries"}{d.attached ? " · PDF attached" : ""}
                    <span className="block text-[12px] text-muted-foreground">{d.sentAt ? `Sent ${fmtDate(d.sentAt, true)}` : `Queued ${fmtDate(d.createdAt, true)}`}{d.requestedBy !== "system" ? ` by ${d.requestedBy}` : ""}</span>
                    {d.error && <span className="block text-[12px] text-destructive">{d.error}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {o.downloadLog.length > 0 && (
            <section className="grid gap-2">
              <h3 className="font-semibold">Download attempts</h3>
              <ul className="grid gap-1 text-muted-foreground">{o.downloadLog.map((d, i) => <li key={i}>{fmtDate(d.at, true)}: {d.outcome}</li>)}</ul>
            </section>
          )}

          {o.events.length > 0 && (
            <section className="grid gap-2">
              <h3 className="font-semibold">Dodo events</h3>
              <ul className="grid gap-1 text-muted-foreground">{o.events.map((e, i) => <li key={i}>{fmtDate(e.at, true)}: {e.event} ({e.status}){e.note ? `, ${e.note}` : ""}</li>)}</ul>
            </section>
          )}
        </div>
      )}
      <ConfirmDialog
        open={refunding}
        onOpenChange={setRefunding}
        title={o ? `Refund ${o.amount} to the buyer?` : "Refund?"}
        body="Dodo Payments returns the full amount and emails the buyer. Download access ends when Dodo confirms the refund."
        confirmLabel="Refund"
        busy={busy === "refund"}
        disabled={reason.trim().length < 3}
        onConfirm={() => void act("refund")}
        extra={
          <div className="grid gap-1.5">
            <Label htmlFor="os-reason">Reason (kept in the audit log)</Label>
            <Textarea id="os-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        }
      />
    </Sheet>
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  const shown = rows.filter(([, v]) => v);
  return (
    <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-1.5">
      {shown.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
