/**
 * R1597 Creator marketplace (Razorpay Route), the pure half: settings shape and defaults, the flag matrix, split
 * math, the payment verdict, seller readiness and the payout labels. No database and no network here, so
 * lib/settings.ts, the server and the UI all judge the same way. Money is integer paise; rates are basis points.
 * Every money state shown to anyone comes from a Razorpay response or a signed webhook, never from elapsed time.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type MpMode = "test" | "live";

/** Tax rates are admin settings, never truths: every one needs the user's CA to confirm. */
export interface MarketplaceTax {
  gstOnCommission: boolean;
  gstBps: number;
  applyTds: boolean;
  tdsBps: number;
  tdsNoPanBps: number;
  tdsExemptMinor: number;
  applyTcs: boolean;
  tcsBps: number;
  note: string;
}

/** Live keys are the payments.razorpay account; test mode has its own pair. Each webhook endpoint has its own secret. */
export interface MarketplaceConfig {
  enabled: boolean;
  sellerOnboarding: boolean;
  checkout: boolean;
  transfers: boolean;
  mode: MpMode;
  test: { keyId: string; keySecret: string; webhookSecret: string };
  live: { webhookSecret: string };
  commissionBps: number;
  minCommissionMinor: number;
  holdDays: number;
  feeBearer: "platform" | "seller";
  minPriceMinor: number;
  maxPriceMinor: number;
  termsVersion: string;
  tax: MarketplaceTax;
  routeProbe: { ok: boolean; at: string; accountId: string };
  version: number;
}

export const MARKETPLACE_SECRET_PATHS = ["test.keySecret", "test.webhookSecret", "live.webhookSecret"];

export const MARKETPLACE_DEFAULT: MarketplaceConfig = {
  enabled: false,
  sellerOnboarding: false,
  checkout: false,
  transfers: false,
  mode: "test",
  test: { keyId: "", keySecret: "", webhookSecret: "" },
  live: { webhookSecret: "" },
  commissionBps: 500,
  minCommissionMinor: 0,
  holdDays: 7,
  feeBearer: "platform",
  minPriceMinor: 5_000,
  maxPriceMinor: 5_000_000,
  termsVersion: "2026-12-draft",
  tax: {
    gstOnCommission: false,
    gstBps: 1800,
    applyTds: false,
    tdsBps: 10,
    tdsNoPanBps: 500,
    tdsExemptMinor: 50_000_000,
    applyTcs: false,
    tcsBps: 50,
    note: "Illustrative rates. The CA must confirm every rate, section and threshold before any switch is turned on.",
  },
  routeProbe: { ok: false, at: "", accountId: "" },
  version: 1,
};

export const HOLD_DAYS_MAX = 90;
export const COOLING_MS = 24 * 3_600_000;
export const MP_CURRENCY = "INR";
export const MP_PROVIDER = "razorpay";
export const MP_EVENT_PROVIDER = "razorpay-mp";

export type MpKeys = { keyId: string; keySecret: string; webhookSecret: string };

/** The key pair for the current mode. Live uses the subscriptions Razorpay account (same business). */
export function mpKeys(cfg: MarketplaceConfig, liveAccount: { keyId?: string; keySecret?: string } | null | undefined): MpKeys {
  if (cfg.mode === "live") return { keyId: liveAccount?.keyId ?? "", keySecret: liveAccount?.keySecret ?? "", webhookSecret: cfg.live.webhookSecret };
  return { ...cfg.test };
}
export const keysReady = (k: MpKeys) => Boolean(k.keyId && k.keySecret);

// ---- flag matrix (DESIGN section 4) ----

export type MpGate = {
  storefront: boolean;
  onboarding: boolean;
  checkout: boolean;
  transfers: boolean;
  /** Why checkout or transfers are off although their switch is on. */
  problems: string[];
};

export function gate(cfg: MarketplaceConfig, keys: MpKeys): MpGate {
  const problems: string[] = [];
  const ready = keysReady(keys);
  if (cfg.enabled && cfg.checkout) {
    if (!ready) problems.push("Razorpay keys are missing for this mode.");
    if (!keys.webhookSecret) problems.push("The marketplace webhook secret is missing for this mode.");
    if (cfg.mode === "live" && !cfg.transfers) problems.push("Live checkout needs transfers on, so Outlly never holds seller money without Route.");
    if (cfg.mode === "live" && !cfg.routeProbe.ok) problems.push("Run the Route check first.");
  }
  const checkout = cfg.enabled && cfg.checkout && problems.length === 0;
  const transfers = checkout && cfg.transfers;
  return { storefront: cfg.enabled, onboarding: cfg.sellerOnboarding && ready, checkout, transfers, problems };
}

/** What an admin save would break. Empty = allowed. */
export function configProblems(next: MarketplaceConfig, keys: MpKeys): string[] {
  const out: string[] = [];
  if (next.transfers && !next.checkout) out.push("Transfers need checkout on.");
  if (next.mode === "live" && next.checkout && !next.transfers) out.push("Live checkout is refused unless transfers is also on.");
  if ((next.checkout || next.transfers || next.sellerOnboarding) && !keysReady(keys)) out.push("Add the Razorpay keys for this mode first.");
  if ((next.checkout || next.transfers) && !keys.webhookSecret) out.push("Add the marketplace webhook secret for this mode first.");
  if (next.mode === "live" && next.transfers && !next.routeProbe.ok) out.push("Run the Route check in live mode before turning transfers on.");
  if (!Number.isInteger(next.commissionBps) || next.commissionBps < 0 || next.commissionBps > 5000) out.push("Commission must be 0 to 50%.");
  if (!Number.isInteger(next.minCommissionMinor) || next.minCommissionMinor < 0) out.push("Minimum commission must be 0 or more.");
  if (!Number.isInteger(next.holdDays) || next.holdDays < 0 || next.holdDays > HOLD_DAYS_MAX) out.push(`Hold days must be 0 to ${HOLD_DAYS_MAX}.`);
  if (!Number.isInteger(next.minPriceMinor) || next.minPriceMinor < 100 || next.maxPriceMinor < next.minPriceMinor) out.push("Price bounds are invalid.");
  const t = next.tax;
  for (const [k, v] of [["gstBps", t.gstBps], ["tdsBps", t.tdsBps], ["tdsNoPanBps", t.tdsNoPanBps], ["tcsBps", t.tcsBps]] as const)
    if (!Number.isInteger(v) || v < 0 || v > 3000) out.push(`${k} must be 0 to 3000 basis points.`);
  if (next.minCommissionMinor > next.minPriceMinor) out.push("Minimum commission is above the minimum price.");
  return out;
}

// ---- split math (DESIGN section 3) ----

export type SplitInput = {
  grossMinor: number;
  cfg: Pick<MarketplaceConfig, "commissionBps" | "minCommissionMinor" | "feeBearer" | "tax" | "version">;
  seller: { gstin?: string | null; panLast4?: string | null };
  /** Caller decides the s.194-O style exemption (yearly totals need the database). */
  tdsExempt?: boolean;
  taxableMinor?: number;
};
export type Split = {
  grossMinor: number;
  commissionBps: number;
  commissionMinor: number;
  gstOnCommissionMinor: number;
  tdsBps: number;
  tdsMinor: number;
  tcsBps: number;
  tcsMinor: number;
  sellerNetMinor: number;
  feeBearer: "platform" | "seller";
  configVersion: string;
};

const bpsOf = (minor: number, bps: number) => Math.round((minor * bps) / 10_000);

export function split(i: SplitInput): Split {
  const g = i.grossMinor;
  if (!Number.isInteger(g) || g <= 0) throw new Error("gross must be a positive integer");
  const c = i.cfg;
  const commissionMinor = Math.min(g, Math.max(c.minCommissionMinor, bpsOf(g, c.commissionBps)));
  const gstOnCommissionMinor = c.tax.gstOnCommission ? bpsOf(commissionMinor, c.tax.gstBps) : 0;
  const tdsBps = c.tax.applyTds && !i.tdsExempt ? (i.seller.panLast4 ? c.tax.tdsBps : c.tax.tdsNoPanBps) : 0;
  const tdsMinor = bpsOf(g, tdsBps);
  const tcsBps = c.tax.applyTcs && i.seller.gstin ? c.tax.tcsBps : 0;
  const tcsMinor = bpsOf(i.taxableMinor ?? g, tcsBps);
  const sellerNetMinor = g - commissionMinor - gstOnCommissionMinor - tdsMinor - tcsMinor;
  if (sellerNetMinor < 0) throw new Error("deductions exceed the sale");
  return {
    grossMinor: g,
    commissionBps: c.commissionBps,
    commissionMinor,
    gstOnCommissionMinor,
    tdsBps,
    tdsMinor,
    tcsBps,
    tcsMinor,
    sellerNetMinor,
    feeBearer: c.feeBearer,
    configVersion: String(c.version),
  };
}

/** Ledger lines a paid order writes, seller perspective. They always sum to sellerNetMinor. */
export function saleLines(s: Split): { kind: string; amountMinor: number }[] {
  const lines = [
    { kind: "sale", amountMinor: s.grossMinor },
    { kind: "commission", amountMinor: -s.commissionMinor },
    { kind: "gst_commission", amountMinor: -s.gstOnCommissionMinor },
    { kind: "tds", amountMinor: -s.tdsMinor },
    { kind: "tcs", amountMinor: -s.tcsMinor },
  ];
  return lines.filter((l) => l.kind === "sale" || l.amountMinor !== 0);
}

/** The seller's share of a refund, proportional to the split; reversing more than was transferred is never asked. */
export function sellerShareOf(refundMinor: number, s: Pick<Split, "grossMinor" | "sellerNetMinor">): number {
  if (refundMinor >= s.grossMinor) return s.sellerNetMinor;
  return Math.min(s.sellerNetMinor, Math.round((refundMinor * s.sellerNetMinor) / s.grossMinor));
}

type FeeFacts = { feeBearer: string; sellerNetMinor: number; gatewayFeeMinor: number | null; gatewayTaxMinor: number | null };

/**
 * The gateway charge the seller bears: zero when Outlly bears it, null while Razorpay's fee is unknown (no transfer
 * then). Razorpay's payment `fee` already includes `tax` (GST on the fee), so the two lines sum to `fee`.
 */
export function sellerFeeOf(s: FeeFacts): { feeMinor: number; taxMinor: number } | null {
  if (s.feeBearer !== "seller") return { feeMinor: 0, taxMinor: 0 };
  if (s.gatewayFeeMinor == null) return null;
  const taxMinor = Math.max(0, Math.min(s.gatewayFeeMinor, s.gatewayTaxMinor ?? 0));
  return { feeMinor: Math.max(0, s.gatewayFeeMinor - taxMinor), taxMinor };
}

/** What the seller is paid for a sale before refunds: the share after deductions, less any gateway charge they bear. */
export function payableOf(s: FeeFacts): number {
  const f = sellerFeeOf(s);
  return Math.max(0, s.sellerNetMinor - (f ? f.feeMinor + f.taxMinor : 0));
}

const DISPUTE_LABEL: Record<string, string> = { open: "Open", under_review: "Under review", action_required: "Action required", won: "Won", lost: "Lost", closed: "Closed (treated as lost)" };
export const disputeLabel = (status: string) => DISPUTE_LABEL[status] ?? status;

export function holdUntil(paidAt: Date, holdDays: number): Date {
  return new Date(paidAt.getTime() + Math.max(0, holdDays) * 86_400_000);
}

// ---- Razorpay verdict ----

export type MpOrderFacts = { id: string; rzpOrderId: string | null; amountMinor: number; currency: string };
export type RzpPayment = {
  id: string;
  status: string;
  amount: number;
  currency: string;
  order_id?: string | null;
  email?: string | null;
  notes?: Record<string, unknown> | unknown[] | null;
  fee?: number | null;
  tax?: number | null;
  amount_refunded?: number | null;
  captured?: boolean;
};
export type MpVerdict =
  | { ok: true; paymentId: string; fee: number | null; tax: number | null }
  | { ok: false; kind: "pending" | "failed" | "mismatch"; reason: string };

/** The order is paid only when the payment read back from Razorpay matches the order on every field. */
export function verdict(o: MpOrderFacts, p: RzpPayment | null | undefined): MpVerdict {
  if (!p || typeof p.id !== "string") return { ok: false, kind: "pending", reason: "no payment" };
  if (!o.rzpOrderId || p.order_id !== o.rzpOrderId) return { ok: false, kind: "mismatch", reason: "order id differs" };
  const notes = p.notes && !Array.isArray(p.notes) ? p.notes : {};
  if ((notes as Record<string, unknown>).mpOrderId !== o.id) return { ok: false, kind: "mismatch", reason: "notes.mpOrderId differs" };
  if (p.currency !== o.currency || o.currency !== MP_CURRENCY) return { ok: false, kind: "mismatch", reason: "currency differs" };
  if (p.amount !== o.amountMinor) return { ok: false, kind: "mismatch", reason: `amount ${p.amount} != ${o.amountMinor}` };
  if (p.status === "failed") return { ok: false, kind: "failed", reason: "payment failed" };
  if (p.status !== "captured") return { ok: false, kind: "pending", reason: `status ${p.status}` };
  return { ok: true, paymentId: p.id, fee: typeof p.fee === "number" ? p.fee : null, tax: typeof p.tax === "number" ? p.tax : null };
}

function hexEqual(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
/** Checkout handler signature: HMAC-SHA256(order_id + "|" + payment_id, key secret). */
export function checkoutSignatureOk(keySecret: string, rzpOrderId: string, paymentId: string, signature: string): boolean {
  if (!keySecret || !rzpOrderId || !paymentId || typeof signature !== "string") return false;
  return hexEqual(signature, createHmac("sha256", keySecret).update(`${rzpOrderId}|${paymentId}`).digest("hex"));
}
/** Webhook signature: HMAC-SHA256 of the raw body with the marketplace endpoint's own secret. */
export function webhookSignatureOk(secret: string, raw: string, signature: string | null): boolean {
  if (!secret || !signature) return false;
  return hexEqual(signature, createHmac("sha256", secret).update(raw).digest("hex"));
}

// ---- sellers ----

export const SELLER_STATUSES = ["applied", "onboarding", "active", "suspended", "rejected", "closed"] as const;
export type SellerStatus = (typeof SELLER_STATUSES)[number];
export const ROUTE_STATUSES = ["requested", "needs_clarification", "under_review", "activated", "suspended"] as const;

export type SellerFacts = { status: string; routeStatus: string; linkedAccountId: string | null; transferableAt: Date | string | null; payoutHold?: boolean };

/** Why this seller cannot sell right now. Labels follow Razorpay's own words. */
export function sellerProblems(s: SellerFacts | null | undefined, now = Date.now()): string[] {
  if (!s) return ["Finish payout setup with Razorpay"];
  if (s.status === "suspended") return ["Seller is suspended"];
  if (s.status === "rejected" || s.status === "closed") return ["Seller account is closed"];
  const out: string[] = [];
  if (!s.linkedAccountId || s.routeStatus !== "activated") out.push("Finish payout setup with Razorpay");
  else if (!s.transferableAt || new Date(s.transferableAt).getTime() > now) out.push("Razorpay's 24-hour waiting period has not ended");
  return out;
}
export const sellerReady = (s: SellerFacts | null | undefined, now = Date.now()) => sellerProblems(s, now).length === 0;

export const ROUTE_STATUS_LABEL: Record<string, string> = {
  "": "Not started",
  requested: "Submitted to Razorpay",
  needs_clarification: "Razorpay needs more details",
  under_review: "Under review by Razorpay",
  activated: "Activated by Razorpay",
  suspended: "Suspended by Razorpay",
};

// ---- payout labels (DESIGN section 4) ----

export type TransferFacts = {
  status: string;
  settlementStatus: string | null;
  onHold: boolean;
  onHoldUntil: Date | string | null;
  recipientSettlementId: string | null;
  error?: string;
};
export type PayoutTone = "neutral" | "progress" | "hold" | "done" | "bad";
export type PayoutLabel = { tone: PayoutTone; icon: "dash" | "clock" | "lock" | "check" | "alert" | "undo"; text: string; detail: string };

const istDate = (d: Date | string) => new Date(new Date(d).getTime() + 330 * 60_000).toISOString().slice(0, 10);

export function payoutLabel(t: TransferFacts | null | undefined): PayoutLabel {
  if (!t) return { tone: "neutral", icon: "dash", text: "Not sent (transfers off)", detail: "" };
  switch (t.status) {
    case "requesting":
    case "created":
    case "pending":
      return { tone: "progress", icon: "clock", text: "Sending", detail: "" };
    case "failed":
      return { tone: "bad", icon: "alert", text: "Failed", detail: t.error || "" };
    case "cancelled":
      return { tone: "neutral", icon: "dash", text: "Not sent (nothing owed)", detail: t.error || "" };
    case "reversed":
    case "partially_reversed":
      return { tone: "bad", icon: "undo", text: t.status === "reversed" ? "Reversed" : "Partly reversed", detail: "" };
    case "processed":
      if (t.settlementStatus === "settled") return { tone: "done", icon: "check", text: "Paid to your bank", detail: t.recipientSettlementId ?? "" };
      if (t.settlementStatus === "on_hold" || (t.onHold && t.settlementStatus !== "pending"))
        return { tone: "hold", icon: "lock", text: t.onHoldUntil ? `On hold in your Razorpay account until ${istDate(t.onHoldUntil)}` : "On hold in your Razorpay account", detail: "" };
      return { tone: "progress", icon: "clock", text: "Settling", detail: "" };
    default:
      return { tone: "neutral", icon: "dash", text: t.status, detail: "" };
  }
}

/** Transfers off: an order shows this instead of any payout state. */
export const TRANSFERS_OFF_NOTE = "Seller share not sent: transfers are off";

// ---- views (shared with lane B) ----

export type SellerView = {
  id: string;
  userId: string;
  handle: string;
  displayName: string;
  legalName: string;
  businessType: string;
  email: string;
  phone: string;
  stateCode: string;
  gstin: string | null;
  panLast4: string;
  bankLast4: string;
  payoutMethod: string;
  status: SellerStatus;
  linkedAccountId: string | null;
  accountStatus: string;
  routeStatus: string;
  routeLabel: string;
  requirements: unknown[];
  activatedAt: string | null;
  transferableAt: string | null;
  termsVersion: string;
  termsAcceptedAt: string | null;
  suspendedReason: string;
  payoutHold: boolean;
  error: string;
  ready: boolean;
  problems: string[];
  createdAt: string;
};

export type KycEventView = { id: string; source: string; event: string; fromStatus: string; toStatus: string; requirements: unknown[]; createdAt: string };

/** sellerFeeMinor: gateway fee + GST the seller bears (null: not known yet); payoutMinor: payableOf the split. */
export type SplitView = Split & { gatewayFeeMinor: number | null; gatewayTaxMinor: number | null; sellerFeeMinor: number | null; payoutMinor: number | null };

export type TransferView = {
  id: string;
  orderId: string;
  orderRef: string;
  rzpTransferId: string | null;
  amountMinor: number;
  amountReversedMinor: number;
  status: string;
  settlementStatus: string | null;
  onHold: boolean;
  onHoldUntil: string | null;
  recipientSettlementId: string | null;
  error: string;
  mode: string;
  label: PayoutLabel;
  createdAt: string;
};

export type MpOrderView = {
  id: string;
  ref: string;
  productId: string;
  productTitle: string;
  sellerId: string;
  email: string;
  amountMinor: number;
  currency: string;
  mode: string;
  status: string;
  fulfillment: string;
  paymentId: string | null;
  createdAt: string;
  paidAt: string | null;
  split: SplitView | null;
  transfer: TransferView | null;
  payout: PayoutLabel;
  payoutNote: string;
};

export type LedgerLineView = { id: string; orderId: string | null; kind: string; amountMinor: number; ref: string; note: string; createdAt: string };

export type MpOrderDetail = MpOrderView & { ledger: LedgerLineView[]; reversals: { id: string; rzpReversalId: string; amountMinor: number; reason: string; createdAt: string }[]; disputes: { id: string; rzpDisputeId: string; status: string; phase: string; amountMinor: number; respondBy: string | null }[] };

/** "Earned" is our split arithmetic; the transfer buckets are Razorpay states. Never add them together as "paid". */
export type EarningsView = {
  earnedMinor: number;
  refundedMinor: number;
  debtMinor: number;
  notSentMinor: number;
  sendingMinor: number;
  onHoldMinor: number;
  settlingMinor: number;
  paidToBankMinor: number;
  failedMinor: number;
  reversedMinor: number;
};

export type StatementView = {
  id: string;
  sellerId: string;
  period: string;
  openingMinor: number;
  salesMinor: number;
  commissionMinor: number;
  tdsMinor: number;
  tcsMinor: number;
  refundsMinor: number;
  gatewayFeesMinor: number;
  debtMinor: number;
  transferredMinor: number;
  settledMinor: number;
  closingMinor: number;
  lineCount: number;
  generatedAt: string;
};

export type Page<T> = { rows: T[]; nextCursor: string | null };

/** "YYYY-MM" of a date in IST. */
export const istPeriod = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 7);
/** UTC bounds of an IST month. */
export function periodBounds(period: string): { from: Date; to: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error("bad period");
  const [y, m] = period.split("-").map(Number);
  const off = 330 * 60_000;
  return { from: new Date(Date.UTC(y, m - 1, 1) - off), to: new Date(Date.UTC(y, m, 1) - off) };
}
