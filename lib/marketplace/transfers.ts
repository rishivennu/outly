/**
 * R1597 Route transfers: a `requesting` row is written before every POST, an unknown result is recovered by reading
 * the payment's transfers back, never by posting again. Holds, reversals, disputes and seller debt live here.
 *
 * Ledger lines are seller perspective. "Owed" (every line but seller_debt) is what Outlly still owes the seller;
 * seller_debt lines track money a seller owes back after a reversal Razorpay refused, netted from later transfers.
 */
import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { adminEvent } from "../admin/route";
import type { Actor } from "../store/products";
import { disputeLabel, holdUntil, payoutLabel, sellerFeeOf, type EarningsView, type Page, type TransferView } from "./core";
import { keysFor, marketplaceState, mpAudit, pollPendingKyc } from "./sellers";
import { RzpError, rzp, type RzpTransfer } from "./razorpay";

const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const unix = (d: Date) => Math.floor(d.getTime() / 1000);
const SOLD_STATES = ["paid", "partially_refunded", "disputed"];
const LIVE_STATES = ["created", "pending", "processed"];

export type DisputeView = { id: string; rzpDisputeId: string; orderId: string; orderRef: string; sellerId: string; phase: string; status: string; label: string; amountMinor: number; respondBy: string | null; createdAt: string };

type TRow = Awaited<ReturnType<typeof db.marketplaceTransfer.findUniqueOrThrow>>;

export async function mpAlert(title: string, body: string, ref?: string) {
  console.warn("[marketplace]", title, body);
  await adminEvent("store_alert", title, body, ref ? `/admin/marketplace/orders?q=${encodeURIComponent(ref)}` : "/admin/marketplace", { groupKey: `${title}:${ref ?? body}` }); // R1623: two orders with the same problem are two alerts
}

/** One ledger line, once: (kind, ref) is unique, so a retried step writes nothing new. */
export async function ledger(l: { sellerId: string; orderId?: string | null; kind: string; amountMinor: number; ref: string; note?: string }): Promise<boolean> {
  if (!l.amountMinor && l.kind !== "sale") return false;
  try {
    await db.marketplaceLedgerLine.create({ data: { sellerId: l.sellerId, orderId: l.orderId ?? null, kind: l.kind, amountMinor: l.amountMinor, ref: l.ref.slice(0, 120), note: (l.note ?? "").slice(0, 300) } });
    return true;
  } catch (e) {
    if (isUnique(e)) return false;
    throw e;
  }
}

export async function sellerDebt(sellerId: string): Promise<number> {
  const r = await db.marketplaceLedgerLine.aggregate({ where: { sellerId, kind: "seller_debt" }, _sum: { amountMinor: true } });
  return Math.max(0, r._sum.amountMinor ?? 0);
}

export function transferView(t: TRow, orderRef: string): TransferView {
  return {
    id: t.id,
    orderId: t.orderId,
    orderRef,
    rzpTransferId: t.rzpTransferId,
    amountMinor: t.amountMinor,
    amountReversedMinor: t.amountReversedMinor,
    status: t.status,
    settlementStatus: t.settlementStatus,
    onHold: t.onHold,
    onHoldUntil: iso(t.onHoldUntil),
    recipientSettlementId: t.recipientSettlementId,
    error: t.error,
    mode: t.mode,
    label: payoutLabel(t),
    createdAt: t.createdAt.toISOString(),
  };
}

async function viewOf(t: TRow): Promise<TransferView> {
  const o = await db.digitalProductOrder.findUnique({ where: { id: t.orderId }, select: { ref: true } });
  return transferView(t, o?.ref ?? "");
}

const notesOf = (t: RzpTransfer) => (t.notes && !Array.isArray(t.notes) ? (t.notes as Record<string, unknown>) : {});

/** Razorpay's transfer entity into our row. Reversed amounts that grew become one ledger line each. */
async function applyTransfer(row: TRow, t: RzpTransfer, refForReversal?: string): Promise<TRow> {
  const data = {
    rzpTransferId: t.id,
    status: t.status,
    settlementStatus: t.settlement_status ?? null,
    onHold: !!t.on_hold,
    onHoldUntil: t.on_hold_until ? new Date(t.on_hold_until * 1000) : null,
    recipientSettlementId: t.recipient_settlement_id ?? null,
    error: (t.error?.description ?? "").slice(0, 300),
    raw: JSON.stringify({ id: t.id, status: t.status, amount: t.amount, amount_reversed: t.amount_reversed, settlement_status: t.settlement_status, on_hold: t.on_hold, on_hold_until: t.on_hold_until, recipient: t.recipient, source: t.source }).slice(0, 4000),
  };
  const was = row.status;
  const reversed = typeof t.amount_reversed === "number" ? t.amount_reversed : row.amountReversedMinor;
  const delta = reversed - row.amountReversedMinor;
  if (delta > 0) {
    const n = await db.marketplaceTransfer.updateMany({ where: { id: row.id, amountReversedMinor: row.amountReversedMinor }, data: { ...data, amountReversedMinor: reversed } });
    if (n.count === 1) await ledger({ sellerId: row.sellerId, orderId: row.orderId, kind: "reversal", amountMinor: delta, ref: refForReversal ?? `sync:${t.id}:${reversed}`, note: "Razorpay reversed part of the transfer" });
  } else await db.marketplaceTransfer.update({ where: { id: row.id }, data });
  const out = await db.marketplaceTransfer.findUniqueOrThrow({ where: { id: row.id } });
  if (t.status === "failed" && was !== "failed") {
    // The money never left: what this transfer's debit line took is owed again. No debit line (adopted already
    // failed), no adjustment: the order's ledger never counted it as sent.
    const debit = await db.marketplaceLedgerLine.findFirst({ where: { orderId: row.orderId, kind: "transfer", ref: t.id }, select: { amountMinor: true } });
    if (debit) await ledger({ sellerId: row.sellerId, orderId: row.orderId, kind: "adjustment", amountMinor: -debit.amountMinor, ref: `failed:${t.id}`, note: "Transfer failed at Razorpay" });
    await mpAlert("A seller transfer failed", `${t.id}: ${data.error || "no reason given"}. Retry it in Admin > Marketplace > Transfers.`);
  }
  return out;
}

async function adopt(row: TRow, t: RzpTransfer): Promise<TRow> {
  const out = await applyTransfer(row, t);
  if (t.status !== "failed") await ledger({ sellerId: row.sellerId, orderId: row.orderId, kind: "transfer", amountMinor: -row.amountMinor, ref: t.id, note: "Sent to the seller's Razorpay account" });
  return out;
}

/** A `requesting` row whose POST got no answer: Razorpay's list of the payment's transfers says what happened. */
async function recover(row: TRow): Promise<{ row: TRow; found: boolean }> {
  const keys = await keysFor(row.mode);
  const list = await rzp(keys).paymentTransfers(row.paymentId);
  // After a forced retry the payment can list the old failed transfer and the new one: the newest live one wins.
  const ms = (list?.items ?? []).map((x, i) => ({ x, i })).filter(({ x }) => notesOf(x).mpOrderId === row.orderId);
  const rank = ({ x, i }: { x: RzpTransfer; i: number }) => [x.status === "failed" ? 0 : 1, x.created_at ?? 0, i];
  const better = (a: { x: RzpTransfer; i: number }, b: { x: RzpTransfer; i: number }) => {
    const [p, q] = [rank(a), rank(b)];
    for (let k = 0; k < p.length; k++) if (p[k] !== q[k]) return p[k] > q[k];
    return false;
  };
  const t = ms.reduce<{ x: RzpTransfer; i: number } | null>((best, m) => (!best || better(m, best) ? m : best), null)?.x;
  if (!t) return { row, found: false };
  return { row: await adopt(row, t), found: true };
}

type SRow = NonNullable<Awaited<ReturnType<typeof db.marketplaceSplit.findUnique>>>;

async function orderOwed(orderId: string): Promise<number> {
  const a = await db.marketplaceLedgerLine.aggregate({ where: { orderId, kind: { not: "seller_debt" } }, _sum: { amountMinor: true } });
  return a._sum.amountMinor ?? 0;
}

/**
 * What a transfer for this order sends now, the same for a first send and a retry: what the ledger still owes on the
 * order, less debt already netted on it, less the seller's other debt. `withheldMinor` is the seller's share of
 * refunds and disputes already kept out of it, so a later reversal never takes that share a second time.
 */
const NET_LINES = (orderId: string) => ({ orderId, kind: "seller_debt", OR: [{ ref: { startsWith: "net:" } }, { ref: { startsWith: "unnet:" } }] });
const netRef = (kind: "net" | "unnet", orderId: string, n: number) => (n ? `${kind}:${orderId}:${n}` : `${kind}:${orderId}`);

/**
 * Debt netted on an order is only paid off by what the order still pays out: a refund after a failed send hands the
 * part the order no longer covers back to the seller's debt, never forgives it.
 */
async function releaseNet(orderId: string, sellerId: string): Promise<{ owed: number; netMinor: number; lines: number }> {
  const [owed, net] = await Promise.all([orderOwed(orderId), db.marketplaceLedgerLine.aggregate({ where: NET_LINES(orderId), _sum: { amountMinor: true }, _count: { _all: true } })]);
  const netMinor = net._sum.amountMinor ?? 0;
  const excess = -netMinor - Math.max(0, owed);
  if (excess <= 0) return { owed, netMinor, lines: net._count._all };
  await ledger({ sellerId, orderId, kind: "seller_debt", amountMinor: excess, ref: netRef("unnet", orderId, net._count._all), note: "Back to seller debt: this sale no longer covers it" });
  return { owed, netMinor: netMinor + excess, lines: net._count._all + 1 };
}

async function sendable(orderId: string, sellerId: string): Promise<{ amountMinor: number; withheldMinor: number }> {
  const [{ owed, netMinor, lines }, kept] = await Promise.all([
    releaseNet(orderId, sellerId),
    db.marketplaceLedgerLine.aggregate({ where: { orderId, kind: { in: ["refund", "dispute"] } }, _sum: { amountMinor: true } }),
  ]);
  const avail = owed + netMinor;
  const netted = Math.max(0, Math.min(await sellerDebt(sellerId), avail));
  if (netted > 0) await ledger({ sellerId, orderId, kind: "seller_debt", amountMinor: -netted, ref: netRef("net", orderId, lines), note: "Taken from this sale for an earlier refund" });
  return { amountMinor: avail - netted, withheldMinor: -(kept._sum.amountMinor ?? 0) };
}

const RESEND_GAP_MS = 15 * 60_000;
const tooSoon = (row: TRow) => !!row.postedAt && Date.now() - row.postedAt.getTime() < RESEND_GAP_MS;
const NOTHING_OWED = "Nothing is owed on this order any more (refunded, or kept for an earlier refund).";

/**
 * feeBearer "seller": the payment's real Razorpay fee and its GST become ledger lines before the transfer, capped at
 * what the order still owes. False while the fee is unknown: the payment is read again, else the sweep retries.
 */
async function chargeSellerFee(sp: SRow, paymentId: string, mode: string): Promise<boolean> {
  if (sp.feeBearer !== "seller") return true;
  let facts = sp;
  if (sp.gatewayFeeMinor == null) {
    const p = await rzp(await keysFor(mode)).fetchPayment(paymentId);
    if (typeof p?.fee !== "number") return false;
    facts = await db.marketplaceSplit.update({ where: { orderId: sp.orderId }, data: { gatewayFeeMinor: p.fee, gatewayTaxMinor: typeof p.tax === "number" ? p.tax : 0 } });
  }
  const f = sellerFeeOf(facts);
  if (!f) return false;
  const before = await db.marketplaceLedgerLine.count({ where: { orderId: sp.orderId, kind: { in: ["gateway_fee", "gateway_tax"] } } });
  if (before) return true;
  const owed = await orderOwed(sp.orderId);
  const tax = Math.min(f.taxMinor, Math.max(0, owed));
  const fee = Math.min(f.feeMinor, Math.max(0, owed - tax));
  if (fee > 0) await ledger({ sellerId: sp.sellerId, orderId: sp.orderId, kind: "gateway_fee", amountMinor: -fee, ref: sp.orderId, note: "Razorpay payment fee (you bear it)" });
  if (tax > 0) await ledger({ sellerId: sp.sellerId, orderId: sp.orderId, kind: "gateway_tax", amountMinor: -tax, ref: sp.orderId, note: "GST on the Razorpay fee" });
  return true;
}

/**
 * Sends the seller's share of a paid order as one Route transfer, held in their Razorpay account until the refund
 * window ends. Safe to call again: one row per order, and an unanswered POST is read back, never repeated blind.
 */
export async function sendTransfer(orderId: string, o: { force?: boolean } = {}): Promise<TRow | null> {
  const st = await marketplaceState();
  if (!st.gate.transfers) return null;
  const order = await db.digitalProductOrder.findUnique({ where: { id: orderId } });
  if (o.force && order && ["refunded", "dispute_lost"].includes(order.status)) {
    const n = await db.marketplaceTransfer.updateMany({ where: { orderId, status: "failed" }, data: { status: "cancelled", amountMinor: 0, error: NOTHING_OWED } });
    if (n.count && order.sellerId) await releaseNet(orderId, order.sellerId);
  }
  if (!order || order.provider !== "razorpay" || !order.sellerId || !order.paymentId || !SOLD_STATES.includes(order.status) || order.status === "disputed") return null;
  const sp = await db.marketplaceSplit.findUnique({ where: { orderId } });
  const seller = await db.sellerProfile.findUnique({ where: { id: order.sellerId } });
  if (!sp || !seller?.linkedAccountId) return null;
  let row = await db.marketplaceTransfer.findUnique({ where: { orderId } });
  if (row && row.status === "requesting") {
    const r = await recover(row);
    if (r.found || !o.force) return r.row;
    // No idempotency key on Route transfers: a POST that may still land is never repeated inside the gap.
    if (tooSoon(row)) throw new HttpError(409, "This transfer was asked for less than 15 minutes ago. Wait, then retry.", "TOO_SOON");
  } else if (row && (row.status === "failed" || row.status === "cancelled") && o.force) {
    const r = await recover(row).catch(() => ({ row: row!, found: false }));
    if (r.found && r.row.status !== "failed") return r.row;
    if (row.recoverMisses > 0 && tooSoon(row)) throw new HttpError(409, "This transfer was asked for less than 15 minutes ago. Wait, then retry.", "TOO_SOON");
    const n = await db.marketplaceTransfer.updateMany({ where: { id: row.id, status: row.status }, data: { status: "requesting", error: "", rzpTransferId: null, recoverMisses: 0 } });
    if (n.count !== 1) return db.marketplaceTransfer.findUnique({ where: { orderId } });
    row = await db.marketplaceTransfer.findUniqueOrThrow({ where: { id: row.id } });
  } else if (row) return row;

  if (row) {
    // A retry sends what is owed now, never the amount of the attempt that failed.
    const s = await sendable(orderId, seller.id);
    if (s.amountMinor <= 0) {
      await db.marketplaceTransfer.update({ where: { id: row.id }, data: { status: "cancelled", amountMinor: 0, withheldMinor: s.withheldMinor, error: NOTHING_OWED } });
      return null;
    }
    row = await db.marketplaceTransfer.update({ where: { id: row.id }, data: { amountMinor: s.amountMinor, withheldMinor: s.withheldMinor } });
  } else {
    if (!(await chargeSellerFee(sp, order.paymentId, order.mode))) return null;
    const { amountMinor: amount, withheldMinor } = await sendable(orderId, seller.id);
    if (amount <= 0) return null;
    const indefinite = seller.payoutHold || seller.status === "suspended";
    const until = holdUntil(order.paidAt ?? new Date(), st.cfg.holdDays);
    try {
      row = await db.marketplaceTransfer.create({
        data: { orderId, sellerId: seller.id, linkedAccountId: seller.linkedAccountId, paymentId: order.paymentId, amountMinor: amount, withheldMinor, status: "requesting", onHold: indefinite || st.cfg.holdDays > 0, onHoldUntil: indefinite || st.cfg.holdDays === 0 ? null : until, mode: order.mode },
      });
    } catch (e) {
      if (isUnique(e)) return db.marketplaceTransfer.findUnique({ where: { orderId } });
      throw e;
    }
  }
  const body = {
    account: row.linkedAccountId,
    amount: row.amountMinor,
    notes: { mpOrderId: orderId, ref: order.ref },
    on_hold: row.onHold,
    ...(row.onHold && row.onHoldUntil ? { on_hold_until: unix(row.onHoldUntil) } : {}),
  };
  row = await db.marketplaceTransfer.update({ where: { id: row.id }, data: { postedAt: new Date() } });
  try {
    const res = await rzp(await keysFor(row.mode)).createTransfer(row.paymentId, body);
    const t = res?.items?.[0];
    if (!t?.id) throw new RzpError("Razorpay answered without a transfer", 0, "NO_TRANSFER", true);
    return await adopt(row, t);
  } catch (e) {
    const err = e instanceof RzpError ? e : new RzpError(String((e as Error)?.message ?? e), 0, "ERROR", true);
    if (err.unknown) {
      await db.marketplaceTransfer.update({ where: { id: row.id }, data: { error: "Razorpay did not answer; checking again shortly." } });
      return (await recover(row).catch(() => ({ row, found: false }))).row;
    }
    const failed = await db.marketplaceTransfer.update({ where: { id: row.id }, data: { status: "failed", error: err.message.slice(0, 300) } });
    await mpAlert("A seller transfer was refused", `${order.ref}: ${err.message}. Retry it in Admin > Marketplace > Transfers.`, order.ref);
    return failed;
  }
}

/** Reads one transfer back from Razorpay. */
export async function syncTransfer(row: TRow): Promise<TRow> {
  if (!row.rzpTransferId) return row.status === "requesting" ? (await recover(row)).row : row;
  const t = await rzp(await keysFor(row.mode)).fetchTransfer(row.rzpTransferId);
  return applyTransfer(row, t);
}

/** Holds one sent, unsettled transfer with no end date (dispute, suspension). False when there is nothing to hold. */
export async function holdOneTransfer(row: TRow): Promise<boolean> {
  if (!row.rzpTransferId || !LIVE_STATES.includes(row.status) || row.settlementStatus === "settled") return false;
  await applyTransfer(row, await rzp(await keysFor(row.mode)).holdTransfer(row.rzpTransferId, true));
  return true;
}

/** Holds every not-yet-settled transfer of a seller (suspension, payout hold). Returns how many Razorpay held. */
export async function holdSellerTransfers(sellerId: string, reason: string): Promise<number> {
  const rows = await db.marketplaceTransfer.findMany({ where: { sellerId, rzpTransferId: { not: null }, status: { in: LIVE_STATES }, OR: [{ settlementStatus: null }, { settlementStatus: { not: "settled" } }] }, take: 200 });
  let n = 0;
  for (const r of rows) {
    try {
      if (await holdOneTransfer(r)) n++;
    } catch (e) {
      console.warn("[marketplace] hold", reason, (e as Error).message);
    }
  }
  return n;
}

/** Back to the normal hold after a won dispute or a lifted hold: held until the refund window ends, then released. */
export async function releaseTransfer(row: TRow): Promise<TRow> {
  if (!row.rzpTransferId || row.settlementStatus === "settled") return row;
  const seller = await db.sellerProfile.findUnique({ where: { id: row.sellerId }, select: { payoutHold: true, status: true } });
  if (seller?.payoutHold || seller?.status === "suspended") return row;
  const order = await db.digitalProductOrder.findUnique({ where: { id: row.orderId }, select: { paidAt: true, status: true } });
  if (order?.status === "disputed") return row;
  const { cfg } = await marketplaceState();
  const until = holdUntil(order?.paidAt ?? new Date(), cfg.holdDays);
  const api = rzp(await keysFor(row.mode));
  return applyTransfer(row, until.getTime() > Date.now() ? await api.holdTransfer(row.rzpTransferId, true, unix(until)) : await api.holdTransfer(row.rzpTransferId, false));
}

/** After a lifted suspension or payout hold. Returns how many transfers went back to their normal hold. */
export async function releaseSellerTransfers(sellerId: string): Promise<number> {
  const rows = await db.marketplaceTransfer.findMany({ where: { sellerId, rzpTransferId: { not: null }, status: { in: LIVE_STATES }, OR: [{ settlementStatus: null }, { settlementStatus: { not: "settled" } }] }, take: 200 });
  let n = 0;
  for (const r of rows) {
    try {
      const out = await releaseTransfer(r);
      if (out !== r) n++;
    } catch (e) {
      console.warn("[marketplace] release", (e as Error).message);
    }
  }
  return n;
}

/**
 * Pulls back as much of the seller's share as `owedBack` says is due, from the order's transfer. What Razorpay
 * refuses (the seller's balance already settled) becomes seller debt, never a second attempt for the same paise.
 */
export async function reverseShare(orderId: string, owedBack: number, ref: string, reason: "refund" | "dispute" | "admin"): Promise<{ reversedMinor: number; debtMinor: number }> {
  let row = await db.marketplaceTransfer.findUnique({ where: { orderId } });
  const trf = row?.rzpTransferId;
  if (!row || !trf || row.status === "failed" || row.status === "requesting") return { reversedMinor: 0, debtMinor: 0 };
  row = await syncTransfer(row);
  if (row.status === "failed") return { reversedMinor: 0, debtMinor: 0 };
  const debtLines = await db.marketplaceLedgerLine.aggregate({ where: { orderId, kind: "seller_debt", ref: { startsWith: "debt:" } }, _sum: { amountMinor: true } });
  // owedBack is the share of every refund so far; the part kept out of the transfer at send time was never sent.
  const need = Math.min(row.amountMinor - row.amountReversedMinor, owedBack - row.withheldMinor - row.amountReversedMinor - (debtLines._sum.amountMinor ?? 0));
  if (need <= 0) return { reversedMinor: 0, debtMinor: 0 };
  try {
    const r = await rzp(await keysFor(row.mode)).reverseTransfer(trf, need);
    await db.marketplaceReversal.create({ data: { rzpReversalId: r.id, transferId: row.id, amountMinor: r.amount, reason, rzpRefundId: ref.startsWith("rfnd_") ? ref : null, raw: JSON.stringify(r).slice(0, 2000) } }).catch((e) => {
      if (!isUnique(e)) throw e;
    });
    await applyTransfer(row, await rzp(await keysFor(row.mode)).fetchTransfer(trf), r.id);
    return { reversedMinor: r.amount, debtMinor: 0 };
  } catch (e) {
    if (!(e instanceof RzpError) || e.unknown) throw e;
    const order = await db.digitalProductOrder.findUnique({ where: { id: orderId }, select: { ref: true } });
    await ledger({ sellerId: row.sellerId, orderId, kind: "seller_debt", amountMinor: need, ref: `debt:${ref}`, note: `Razorpay refused the reversal: ${e.message}` });
    await mpAlert("A seller owes a refund back", `${order?.ref ?? orderId}: Razorpay refused to reverse ${need} paise (${e.message}). It will be taken from the seller's next sales.`, order?.ref);
    return { reversedMinor: 0, debtMinor: need };
  }
}

// ------------------------------------------------------------------ webhooks

/** transfer.* and settlement.processed: the body names the transfer; Razorpay's API says its state. */
export async function transferWebhook(event: string, ev: any, mode: string): Promise<{ status: "processed" | "ignored"; paymentId: string | null; note: string }> {
  const p = ev?.payload ?? {};
  if (event.startsWith("settlement.")) {
    const acc = ev?.account_id;
    if (typeof acc !== "string" || !acc.startsWith("acc_")) return { status: "ignored", paymentId: null, note: "not a linked account settlement" };
    const rows = await db.marketplaceTransfer.findMany({ where: { linkedAccountId: acc, mode, status: "processed", OR: [{ settlementStatus: null }, { settlementStatus: { not: "settled" } }] }, take: 50 });
    for (const r of rows) await syncTransfer(r);
    return rows.length ? { status: "processed", paymentId: null, note: `${rows.length} transfers read back` } : { status: "ignored", paymentId: null, note: "no open transfers" };
  }
  const t = p.transfer?.entity;
  if (typeof t?.id !== "string") return { status: "ignored", paymentId: null, note: "no transfer" };
  let row = await db.marketplaceTransfer.findUnique({ where: { rzpTransferId: t.id } });
  if (!row) {
    const oid = t.notes && !Array.isArray(t.notes) ? t.notes.mpOrderId : null;
    row = typeof oid === "string" ? await db.marketplaceTransfer.findUnique({ where: { orderId: oid } }) : null;
    if (row && row.status !== "requesting" && row.rzpTransferId && row.rzpTransferId !== t.id) {
      // Two transfers for one order: a POST that landed after the read-back gave up (DESIGN, transfer idempotency).
      await mpAlert("Possible double transfer to a seller", `Order ${row.orderId} has ${row.rzpTransferId}, and Razorpay also made ${t.id}. Reverse the extra one in Razorpay.`);
      return { status: "ignored", paymentId: null, note: "second transfer for an order: admins alerted" };
    }
    if (!row || row.status !== "requesting") return { status: "ignored", paymentId: null, note: "not a marketplace transfer" };
  }
  if (row.mode !== mode) return { status: "ignored", paymentId: null, note: `transfer is ${row.mode} mode` };
  const fresh = await rzp(await keysFor(row.mode)).fetchTransfer(t.id);
  const out = row.rzpTransferId ? await applyTransfer(row, fresh) : await adopt(row, fresh);
  return { status: "processed", paymentId: row.paymentId, note: `${out.status}/${out.settlementStatus ?? "-"}` };
}

// ------------------------------------------------------------------ reads

type Bucket = Pick<TRow, "status" | "settlementStatus" | "onHold" | "onHoldUntil" | "recipientSettlementId" | "error" | "amountMinor" | "amountReversedMinor">;

function earningsOf(lines: { kind: string; amount: number }[], rows: Bucket[]): EarningsView {
  const sum = (k: string[]) => lines.filter((l) => k.includes(l.kind)).reduce((a, l) => a + l.amount, 0);
  const earnedMinor = sum(["sale", "commission", "gst_commission", "tds", "tcs", "gateway_fee", "gateway_tax"]);
  const refundedMinor = -sum(["refund", "dispute"]);
  const debtMinor = Math.max(0, sum(["seller_debt"]));
  const owed = lines.filter((l) => l.kind !== "seller_debt").reduce((a, l) => a + l.amount, 0);
  const b = { sendingMinor: 0, onHoldMinor: 0, settlingMinor: 0, paidToBankMinor: 0, failedMinor: 0, reversedMinor: 0 };
  for (const r of rows) {
    const left = r.amountMinor - r.amountReversedMinor;
    b.reversedMinor += r.amountReversedMinor;
    const tone = payoutLabel(r).tone;
    if (r.status === "failed") b.failedMinor += r.amountMinor;
    else if (tone === "progress" && r.status !== "processed") b.sendingMinor += left;
    else if (tone === "hold") b.onHoldMinor += left;
    else if (tone === "done") b.paidToBankMinor += left;
    else if (r.status === "processed") b.settlingMinor += left;
  }
  return { earnedMinor, refundedMinor, debtMinor, notSentMinor: Math.max(0, owed + sum(["seller_debt"]) - b.failedMinor), ...b };
}

export async function sellerEarnings(sellerId: string): Promise<EarningsView> {
  const [lines, rows] = await Promise.all([
    db.marketplaceLedgerLine.groupBy({ by: ["kind"], where: { sellerId }, _sum: { amountMinor: true } }),
    // One row per payout state, summed in the database: a seller's transfer count never reaches this process.
    db.marketplaceTransfer.groupBy({ by: ["status", "settlementStatus", "onHold"], where: { sellerId }, _sum: { amountMinor: true, amountReversedMinor: true } }),
  ]);
  const buckets: Bucket[] = rows.map((r) => ({ status: r.status, settlementStatus: r.settlementStatus, onHold: r.onHold, onHoldUntil: null, recipientSettlementId: null, error: "", amountMinor: r._sum.amountMinor ?? 0, amountReversedMinor: r._sum.amountReversedMinor ?? 0 }));
  return earningsOf(lines.map((l) => ({ kind: l.kind, amount: l._sum.amountMinor ?? 0 })), buckets);
}

async function pageOf(where: Record<string, unknown>, f: { cursor?: string; take?: number }): Promise<Page<TransferView>> {
  const take = Math.max(1, Math.min(100, f.take ?? 50));
  const rows = await db.marketplaceTransfer.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: take + 1, ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}) });
  const refs = new Map((await db.digitalProductOrder.findMany({ where: { id: { in: rows.map((r) => r.orderId) } }, select: { id: true, ref: true } })).map((o) => [o.id, o.ref]));
  return { rows: rows.slice(0, take).map((r) => transferView(r, refs.get(r.orderId) ?? "")), nextCursor: rows.length > take ? rows[take - 1].id : null };
}

export async function sellerTransfers(sellerId: string, f: { status?: string; cursor?: string; take?: number }): Promise<Page<TransferView>> {
  return pageOf({ sellerId, ...(f.status ? { status: f.status } : {}) }, f);
}
export async function adminTransfers(f: { sellerId?: string; status?: string; cursor?: string; take?: number }): Promise<Page<TransferView>> {
  return pageOf({ ...(f.sellerId ? { sellerId: f.sellerId } : {}), ...(f.status ? { status: f.status } : {}) }, f);
}

/** Failed transfer, or a paid order with no transfer row while transfers is on. */
export async function adminRetryTransfer(actor: Actor, orderId: string): Promise<TransferView> {
  const st = await marketplaceState();
  if (!st.gate.transfers) throw new HttpError(409, "Transfers are off.", "TRANSFERS_OFF");
  const before = await db.marketplaceTransfer.findUnique({ where: { orderId } });
  if (before && !["failed", "requesting", "cancelled"].includes(before.status)) throw new HttpError(409, "This transfer did not fail.", "NOT_FAILED");
  const row = await sendTransfer(orderId, { force: true });
  if (!row) throw new HttpError(409, "Nothing to send for this order (not paid, disputed, or netted against a refund).", "NOTHING_TO_SEND");
  await mpAudit(actor, "marketplace.transfer.retry", "marketplace_transfer", row.id, { status: row.status, rzpTransferId: row.rzpTransferId }, before ? { status: before.status, error: before.error } : undefined);
  return viewOf(row);
}

export async function adminSetTransferHold(actor: Actor, transferId: string, hold: boolean, until?: Date | null): Promise<TransferView> {
  const row = await db.marketplaceTransfer.findUnique({ where: { id: transferId } });
  if (!row) throw new HttpError(404, "That transfer doesn't exist.", "NOT_FOUND");
  if (!row.rzpTransferId || !LIVE_STATES.includes(row.status)) throw new HttpError(409, "Only a sent transfer can be held or released.", "NOT_SENT");
  if (row.settlementStatus === "settled") throw new HttpError(409, "This transfer is already paid to the seller's bank.", "SETTLED");
  if (until && until.getTime() <= Date.now()) throw new HttpError(400, "Pick a date in the future.", "VALIDATION");
  let out: TRow;
  try {
    out = await applyTransfer(row, await rzp(await keysFor(row.mode)).holdTransfer(row.rzpTransferId, hold, hold && until ? unix(until) : null));
  } catch (e) {
    throw e instanceof RzpError ? new HttpError(502, `Razorpay: ${e.message}`, "RAZORPAY") : e;
  }
  await mpAudit(actor, hold ? "marketplace.transfer.hold" : "marketplace.transfer.release", "marketplace_transfer", row.id, { onHold: out.onHold, onHoldUntil: iso(out.onHoldUntil) }, { onHold: row.onHold, onHoldUntil: iso(row.onHoldUntil) });
  return viewOf(out);
}

export async function adminDisputes(f: { status?: string; cursor?: string; take?: number }): Promise<Page<DisputeView>> {
  const take = Math.max(1, Math.min(100, f.take ?? 50));
  const rows = await db.marketplaceDispute.findMany({ where: f.status ? { status: f.status } : {}, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: take + 1, ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}) });
  const orders = new Map((await db.digitalProductOrder.findMany({ where: { id: { in: rows.map((r) => r.orderId) } }, select: { id: true, ref: true, sellerId: true } })).map((o) => [o.id, o]));
  return {
    rows: rows.slice(0, take).map((d) => ({ id: d.id, rzpDisputeId: d.rzpDisputeId, orderId: d.orderId, orderRef: orders.get(d.orderId)?.ref ?? "", sellerId: orders.get(d.orderId)?.sellerId ?? "", phase: d.phase, status: d.status, label: disputeLabel(d.status), amountMinor: d.amountMinor, respondBy: iso(d.respondBy), createdAt: d.createdAt.toISOString() })),
    nextCursor: rows.length > take ? rows[take - 1].id : null,
  };
}

// ------------------------------------------------------------------ the daily sweep

/**
 * Daily: KYC that may have moved without a webhook, transfers stuck in `requesting`, open transfers read back, paid
 * orders not yet sent (transfers on), and pending checkouts whose payment may have landed. Bounded per run.
 */
export async function marketplaceSweep(now = new Date()): Promise<{ transfers: number; kyc: number; created: number; recovered: number; errors: number }> {
  const out = { transfers: 0, kyc: 0, created: 0, recovered: 0, errors: 0 };
  const st = await marketplaceState();
  const step = async (f: () => Promise<unknown>) => {
    try {
      return await f();
    } catch (e) {
      out.errors++;
      console.warn("[marketplace] sweep", (e as Error).message);
      return null;
    }
  };
  if (st.gate.onboarding) out.kyc = ((await step(() => pollPendingKyc(20))) as number | null) ?? 0;

  const stuck = await db.marketplaceTransfer.findMany({ where: { status: "requesting", updatedAt: { lt: new Date(now.getTime() - 2 * 60_000) } }, take: 20 });
  for (const r of stuck) {
    const res = (await step(() => recover(r))) as { found: boolean } | null;
    if (res?.found) out.recovered++;
    else if (res && r.recoverMisses < 1) {
      // A POST can land late: one more sweep reads it back before the row is called failed.
      await db.marketplaceTransfer.updateMany({ where: { id: r.id, status: "requesting" }, data: { recoverMisses: { increment: 1 }, error: "Razorpay has no record of this transfer yet; checking again next sweep." } });
    } else if (res) {
      await db.marketplaceTransfer.updateMany({ where: { id: r.id, status: "requesting" }, data: { status: "failed", recoverMisses: { increment: 1 }, error: "Razorpay has no record of this transfer. Retry it." } });
      await mpAlert("A seller transfer needs a retry", `Order ${r.orderId}: Razorpay never made the transfer. Retry it in Admin > Marketplace > Transfers.`);
    }
  }

  const open = await db.marketplaceTransfer.findMany({ where: { rzpTransferId: { not: null }, status: { in: LIVE_STATES }, OR: [{ settlementStatus: null }, { settlementStatus: { not: "settled" } }], updatedAt: { lt: new Date(now.getTime() - 3_600_000) } }, orderBy: { updatedAt: "asc" }, take: 25 });
  for (const r of open) if (await step(() => syncTransfer(r))) out.transfers++;

  if (st.gate.transfers) {
    const unsent = await db.digitalProductOrder.findMany({ where: { provider: "razorpay", status: { in: ["paid", "partially_refunded"] }, paidAt: { gt: new Date(now.getTime() - 30 * 86_400_000) } }, select: { id: true }, orderBy: { paidAt: "asc" }, take: 50 });
    const have = new Set((await db.marketplaceTransfer.findMany({ where: { orderId: { in: unsent.map((o) => o.id) } }, select: { orderId: true } })).map((t) => t.orderId));
    for (const o of unsent.filter((x) => !have.has(x.id)).slice(0, 10)) if (await step(() => sendTransfer(o.id))) out.created++;
  }

  const { reconcileMarketplaceOrder } = await import("./orders");
  const pending = await db.digitalProductOrder.findMany({ where: { provider: "razorpay", status: "pending_payment", rzpOrderId: { not: null }, updatedAt: { lt: new Date(now.getTime() - 3 * 60_000) }, createdAt: { gt: new Date(now.getTime() - 3 * 86_400_000) } }, take: 10, select: { id: true } });
  for (const o of pending) {
    const r = (await step(() => reconcileMarketplaceOrder(o.id))) as { state: string } | null;
    if (r?.state === "paid") out.recovered++;
  }
  await db.digitalProductOrder.updateMany({ where: { provider: "razorpay", status: "pending_payment", createdAt: { lt: new Date(now.getTime() - 3 * 86_400_000) } }, data: { status: "expired" } });
  return out;
}
