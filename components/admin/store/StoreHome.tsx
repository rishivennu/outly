"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, PackagePlus, Pencil, ReceiptText, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input, Label } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { Card, CardTitle, Empty, MetricGrid, Table, fmtDate } from "@/components/admin/ui";
import { FilterChips } from "@/components/admin/SearchBox";
import { adminApi } from "@/lib/client/admin-api";
import { STORE_CURRENCIES, money, type AdminProductView, type StoreCurrency } from "@/lib/store/core";
import type { StoreMetrics } from "@/lib/store/orders";
import { ProductBadge, StoreTile, pct } from "./bits";
import { majorToMinor } from "./form";

const DAYS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "12 months" },
];

/** R1594 the store's admin home: the sales numbers, then every product with its link, preview, editor and sales. */
export function StoreHome({ products, metrics, store, days }: { products: AdminProductView[]; metrics: StoreMetrics; store: { enabled: boolean; mode: "test" | "live" }; days: number }) {
  const router = useRouter();
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState("");
  const per = new Map(metrics.products.map((p) => [p.id, p]));
  const lines = (k: "gross" | "net" | "refunds") => (metrics.money.length ? metrics.money.map((m) => <span key={m.currency} className="block">{m[k]}</span>) : money(0, "INR"));

  async function preview(p: AdminProductView) {
    if (p.status === "published" && store.enabled) return void window.open(p.url, "_blank", "noopener");
    setBusy(p.id);
    try {
      const r = await adminApi<{ url: string }>(`/api/admin/store/products/${p.id}/action`, { method: "POST", json: { action: "preview_link" } });
      window.open(r.url, "_blank", "noopener");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="grid gap-5">
      {(!store.enabled || store.mode === "test") && (
        <Card tone="flat" aria-label="Store status">
          <p className="text-[14px] leading-relaxed">
            {!store.enabled ? "The store is off: product pages open only with a preview link, and nothing can be bought. " : ""}
            {store.mode === "test" ? "Test mode: checkouts use Dodo's test cards and no real money moves. " : ""}
            <Link href="/admin/store/settings" className="font-semibold underline underline-offset-4">Store settings</Link>
          </p>
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <FilterChips param="days" options={DAYS} current={String(days)} label="Period" />
        <span className="text-[13px] text-muted-foreground">{metrics.mode === "live" ? "Live payments" : "Test payments"}, last {days} days</span>
      </div>

      <MetricGrid aria-label="Store totals">
        <StoreTile label="Gross revenue" value={lines("gross")} sub="Charged, tax included" />
        <StoreTile label="Net revenue" value={lines("net")} sub="After refunds, lost disputes and tax" />
        <StoreTile label="Completed sales" value={metrics.sales.toLocaleString("en-IN")} />
        <StoreTile label="Conversion" value={pct(metrics.conversion)} sub={`${metrics.views.toLocaleString("en-IN")} views, ${metrics.checkouts.toLocaleString("en-IN")} checkouts`} />
        <StoreTile label="Pending payments" value={metrics.pending.toLocaleString("en-IN")} />
        <StoreTile label="Failed payments" value={metrics.failed.toLocaleString("en-IN")} />
        <StoreTile label="Refunds and disputes" value={(metrics.refunds + metrics.disputes).toLocaleString("en-IN")} sub={metrics.money.length ? metrics.money.map((m) => m.refunds).join(", ") : undefined} />
        <StoreTile label="Email delivery" value={pct(metrics.email.rate)} sub={`${metrics.email.sent} sent, ${metrics.email.failed} failed`} />
        <StoreTile label="Downloads" value={metrics.downloads.toLocaleString("en-IN")} />
      </MetricGrid>

      <Card>
        <CardTitle
          hint="Each product has its own page at outlly.com/store/<link>."
          action={
            <Button type="button" variant="lime" onClick={() => setCreating(true)}>
              <PackagePlus className="h-4 w-4" aria-hidden /> New product
            </Button>
          }
        >
          Products
        </CardTitle>
        {products.length === 0 ? (
          <Empty icon={<ShoppingBag />} title="No products yet" body="Create a product, upload its PDF and cover, then publish it." />
        ) : (
          <Table label="Products" head={["Product", "Status", "Price", "Sales", "Revenue", "Conversion", "Updated", <span key="a" className="sr-only">Actions</span>]} align={[undefined, undefined, "right", "right", "right", "right"]} minWidth={980}>
            {products.map((p) => {
              const m = per.get(p.id);
              return (
                <tr key={p.id}>
                  <td>
                    <div className="flex min-w-0 items-center gap-3">
                      {p.coverUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={p.coverUrl} alt="" width={36} height={48} className="h-12 w-9 shrink-0 rounded-md bg-secondary object-cover" />
                      ) : (
                        <span aria-hidden className="h-12 w-9 shrink-0 rounded-md bg-secondary" />
                      )}
                      <span className="min-w-0">
                        <Link href={`/admin/store/${p.id}`} className="block font-semibold [overflow-wrap:anywhere] hover:underline">{p.title}</Link>
                        <span className="block text-[12px] text-muted-foreground">/store/{p.slug}</span>
                      </span>
                    </div>
                  </td>
                  <td><ProductBadge status={p.status} /></td>
                  <td>
                    {money(p.promoPriceMinor ?? p.priceMinor, p.currency)}
                    {p.promoPriceMinor !== null && <span className="block text-[12px] text-muted-foreground line-through">{money(p.priceMinor, p.currency)}</span>}
                  </td>
                  <td>{(m?.sales ?? p.sales).toLocaleString("en-IN")}</td>
                  <td>{m?.revenue ?? money(p.revenueMinor, p.currency)}</td>
                  <td>{pct(m?.conversion ?? null)}</td>
                  <td>{fmtDate(p.updatedAt)}</td>
                  <td>
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <CopyButton size="sm" variant="outline" text={p.url} label="Copy link" what="Link" />
                      <Button type="button" size="sm" variant="outline" disabled={busy === p.id || p.status === "archived"} onClick={() => void preview(p)}>
                        <Eye className="h-4 w-4" aria-hidden /> Preview
                      </Button>
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/admin/store/${p.id}`}><Pencil className="h-4 w-4" aria-hidden /> Edit</Link>
                      </Button>
                      <Button asChild size="sm" variant="ghost">
                        <Link href={`/admin/store/orders?product=${p.id}`}><ReceiptText className="h-4 w-4" aria-hidden /> Sales</Link>
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      <NewProduct open={creating} onOpenChange={setCreating} onCreated={(id) => router.push(`/admin/store/${id}`)} />
    </div>
  );
}

function NewProduct({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [currency, setCurrency] = useState<StoreCurrency>("INR");
  const [price, setPrice] = useState("499");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function create() {
    const priceMinor = majorToMinor(price);
    if (priceMinor === null) return setError("Type the price as a number, like 499 or 499.50.");
    setBusy(true);
    setError("");
    try {
      const r = await adminApi<{ product: AdminProductView }>("/api/admin/store/products", { method: "POST", json: { title, currency, priceMinor } });
      toast("Draft created.", "ok");
      onOpenChange(false);
      onCreated(r.product.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="New product"
      description="A draft: nothing is on sale until you publish it."
      footer={
        <Button type="button" variant="lime" disabled={busy || title.trim().length < 3} onClick={() => void create()}>
          {busy ? "Creating..." : "Create draft"}
        </Button>
      }
    >
      <div className="grid gap-4">
        <div className="grid gap-1.5">
          <Label htmlFor="np-title">Title</Label>
          <Input id="np-title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="The Creator's Pricing Playbook" />
        </div>
        <div className="grid grid-cols-[7rem_1fr] gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="np-cur">Currency</Label>
            <select id="np-cur" value={currency} onChange={(e) => setCurrency(e.target.value as StoreCurrency)} className="h-11 w-full rounded-2xl border border-border/60 bg-secondary/50 px-3 text-[14px]">
              {STORE_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="np-price">Price</Label>
            <Input id="np-price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </div>
        {error && <p role="alert" className="text-[13px] text-destructive">{error}</p>}
      </div>
    </Sheet>
  );
}
