import { StatusBadge } from "@/components/admin/ui";
import { FULFILLMENT_LABEL, ORDER_STATUS_LABEL, PRODUCT_STATUS_LABEL, type Fulfillment, type OrderStatus, type ProductStatus } from "@/lib/store/core";

/** R1594 store statuses in the panel's one status vocabulary (StatusBadge), with the store's own words. */
const PRODUCT_BADGE: Record<ProductStatus, string> = { draft: "normal", published: "live", unpublished: "paused", archived: "canceled" };
const ORDER_BADGE: Record<OrderStatus, string> = {
  pending_payment: "pending",
  paid: "paid",
  partially_refunded: "paid",
  failed: "failed",
  cancelled: "canceled",
  expired: "canceled",
  refunded: "refunded",
  disputed: "attention",
  dispute_lost: "failed",
};
const DELIVERY_BADGE: Record<Fulfillment, string> = { pending: "normal", queued: "queued", sent: "completed", failed: "failed" };

export function ProductBadge({ status }: { status: string }) {
  return <StatusBadge size="sm" status={PRODUCT_BADGE[status as ProductStatus] ?? "normal"} label={PRODUCT_STATUS_LABEL[status as ProductStatus] ?? status} />;
}
export function OrderBadge({ status }: { status: string }) {
  return <StatusBadge size="sm" status={ORDER_BADGE[status as OrderStatus] ?? "normal"} label={ORDER_STATUS_LABEL[status as OrderStatus] ?? status} />;
}
export function DeliveryBadge({ status }: { status: string }) {
  return <StatusBadge size="sm" status={DELIVERY_BADGE[status as Fulfillment] ?? "normal"} label={FULFILLMENT_LABEL[status as Fulfillment] ?? status} />;
}

/** One number on the store dashboard: the label, the value, and what it is made of. */
export function StoreTile({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="admin-card h-full min-h-[88px] rounded-[24px] bg-card p-4">
      <span className="ad-tile-label block text-[12px] font-semibold text-muted-foreground">{label}</span>
      <span className="ad-tile-value mt-2 block font-display text-[1.45rem] font-semibold leading-tight tabular-nums [overflow-wrap:anywhere]">{value}</span>
      {sub && <span className="mt-1 block text-[12px] text-muted-foreground">{sub}</span>}
    </div>
  );
}

export const pct = (n: number | null) => (n === null ? "No data yet" : `${(n * 100).toFixed(n >= 0.1 ? 0 : 1)}%`);
