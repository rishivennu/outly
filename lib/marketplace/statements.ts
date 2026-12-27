/**
 * R1597 monthly seller statements, built from ledger lines after the IST month closes and never edited.
 * Amounts are paise; sales, deductions, refunds and transfers are shown as positive figures. "Settled" is a Razorpay
 * state (transfers it paid to the seller's bank), never derived from the ledger.
 */
import "server-only";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { db } from "../db";
import { HttpError } from "../http";
import { getConfig } from "../settings";
import { istPeriod, periodBounds, type StatementView } from "./core";

type SRow = Awaited<ReturnType<typeof db.marketplaceStatement.findUniqueOrThrow>>;

const view = (s: SRow): StatementView => ({
  id: s.id,
  sellerId: s.sellerId,
  period: s.period,
  openingMinor: s.openingMinor,
  salesMinor: s.salesMinor,
  commissionMinor: s.commissionMinor,
  tdsMinor: s.tdsMinor,
  tcsMinor: s.tcsMinor,
  refundsMinor: s.refundsMinor,
  gatewayFeesMinor: s.gatewayFeesMinor,
  debtMinor: s.debtMinor,
  transferredMinor: s.transferredMinor,
  settledMinor: s.settledMinor,
  closingMinor: s.closingMinor,
  lineCount: s.lineCount,
  generatedAt: s.generatedAt.toISOString(),
});

const prevPeriod = (now: Date) => {
  const [y, m] = istPeriod(now).split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

/** The figures of one seller's month. Pure arithmetic over the ledger, so a statement always reconciles. */
export function summarise(before: { kind: string; amountMinor: number }[], inPeriod: { kind: string; amountMinor: number }[], debtAtEnd: number, settledMinor: number) {
  const owed = (ls: typeof before) => ls.filter((l) => l.kind !== "seller_debt").reduce((a, l) => a + l.amountMinor, 0);
  const sum = (k: string[]) => inPeriod.filter((l) => k.includes(l.kind)).reduce((a, l) => a + l.amountMinor, 0);
  const openingMinor = owed(before);
  return {
    openingMinor,
    salesMinor: sum(["sale"]),
    commissionMinor: -sum(["commission", "gst_commission"]),
    tdsMinor: -sum(["tds"]),
    tcsMinor: -sum(["tcs"]),
    refundsMinor: -sum(["refund", "dispute"]),
    gatewayFeesMinor: -sum(["gateway_fee", "gateway_tax"]),
    debtMinor: Math.max(0, debtAtEnd),
    transferredMinor: -sum(["transfer", "reversal", "adjustment"]),
    settledMinor,
    closingMinor: openingMinor + owed(inPeriod),
    lineCount: inPeriod.length,
  };
}

/** Sellers with any ledger line before `to`, a page of 200 at a time, so the run never loads every seller at once. */
async function* sellersWithLines(to: Date): AsyncGenerator<string> {
  let after = "";
  for (;;) {
    const page = await db.marketplaceLedgerLine.groupBy({ by: ["sellerId"], where: { createdAt: { lt: to }, sellerId: { gt: after } }, orderBy: { sellerId: "asc" }, take: 200 });
    for (const p of page) yield p.sellerId;
    if (page.length < 200) return;
    after = page[page.length - 1].sellerId;
  }
}

/** Closed months only; an existing statement is never rewritten. */
export async function generateStatements(period?: string, now = new Date()): Promise<{ created: number; skipped: number }> {
  const p = period ?? prevPeriod(now);
  const { from, to } = periodBounds(p);
  if (to.getTime() > now.getTime()) return { created: 0, skipped: 0 };
  const out = { created: 0, skipped: 0 };
  for await (const sellerId of sellersWithLines(to)) {
    if (await db.marketplaceStatement.findUnique({ where: { sellerId_period: { sellerId, period: p } }, select: { id: true } })) {
      out.skipped++;
      continue;
    }
    const [before, inPeriod, debt, settled] = await Promise.all([
      db.marketplaceLedgerLine.groupBy({ by: ["kind"], where: { sellerId, createdAt: { lt: from } }, _sum: { amountMinor: true } }),
      db.marketplaceLedgerLine.findMany({ where: { sellerId, createdAt: { gte: from, lt: to } }, select: { kind: true, amountMinor: true } }),
      db.marketplaceLedgerLine.aggregate({ where: { sellerId, kind: "seller_debt", createdAt: { lt: to } }, _sum: { amountMinor: true } }),
      db.marketplaceTransfer.findMany({ where: { sellerId, settlementStatus: "settled", createdAt: { gte: from, lt: to } }, select: { amountMinor: true, amountReversedMinor: true } }),
    ]);
    const s = summarise(
      before.map((b) => ({ kind: b.kind, amountMinor: b._sum.amountMinor ?? 0 })),
      inPeriod,
      debt._sum.amountMinor ?? 0,
      settled.reduce((a, t) => a + t.amountMinor - t.amountReversedMinor, 0),
    );
    try {
      await db.marketplaceStatement.create({ data: { sellerId, period: p, ...s } });
      out.created++;
    } catch (e) {
      if ((e as { code?: string })?.code !== "P2002") throw e;
      out.skipped++;
    }
  }
  return out;
}

export async function sellerStatements(sellerId: string): Promise<StatementView[]> {
  return (await db.marketplaceStatement.findMany({ where: { sellerId }, orderBy: { period: "desc" }, take: 60 })).map(view);
}

export async function statementFor(sellerId: string, period: string): Promise<StatementView | null> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return null;
  const s = await db.marketplaceStatement.findUnique({ where: { sellerId_period: { sellerId, period } } });
  return s ? view(s) : null;
}

export async function adminStatements(period?: string): Promise<StatementView[]> {
  return (await db.marketplaceStatement.findMany({ where: period ? { period } : {}, orderBy: [{ period: "desc" }, { sellerId: "asc" }], take: 500 })).map(view);
}

const rupees = (minor: number) => `Rs ${(minor / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// The standard PDF fonts only cover WinAnsi; anything else becomes "?" rather than failing the whole statement.
const ascii = (s: string) => s.replace(/[^\x20-\x7E]/g, "?");
const KIND_LABEL: Record<string, string> = { sale: "Sale", commission: "Commission", gst_commission: "GST on commission", tds: "TDS", tcs: "TCS", refund: "Refund", dispute: "Dispute", transfer: "Transfer", reversal: "Reversal", gateway_fee: "Razorpay fee", gateway_tax: "GST on Razorpay fee", adjustment: "Adjustment", seller_debt: "Seller debt" };

export async function statementPdf(sellerId: string, period: string): Promise<{ pdf: Buffer; fileName: string }> {
  const s = await statementFor(sellerId, period);
  const seller = await db.sellerProfile.findUnique({ where: { id: sellerId } });
  if (!s || !seller) throw new HttpError(404, "There is no statement for that month.", "NOT_FOUND");
  const { from, to } = periodBounds(period);
  const lines = await db.marketplaceLedgerLine.findMany({ where: { sellerId, createdAt: { gte: from, lt: to } }, orderBy: { createdAt: "asc" }, take: 2000 });
  const tax = (await getConfig("marketplace")).tax;

  const doc = await PDFDocument.create();
  doc.setTitle(`Outlly seller statement ${period}`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([595, 842]);
  let y = 800;
  const text = (t: string, x: number, o: { size?: number; b?: boolean; right?: boolean } = {}) => {
    const f = o.b ? bold : font;
    const size = o.size ?? 10;
    const str = ascii(t);
    page.drawText(str, { x: o.right ? x - f.widthOfTextAtSize(str, size) : x, y, size, font: f, color: rgb(0.1, 0.1, 0.12) });
  };
  const next = (h = 16) => {
    y -= h;
    if (y < 60) {
      page = doc.addPage([595, 842]);
      y = 800;
    }
  };
  text("Outlly seller statement", 48, { size: 18, b: true });
  next(24);
  text(`${seller.legalName} (@${seller.handle})`, 48);
  next();
  text(`Period ${period} (IST). Generated ${s.generatedAt.slice(0, 10)}.`, 48);
  next(28);
  const rows: [string, number][] = [
    ["Opening balance", s.openingMinor],
    ["Sales", s.salesMinor],
    ["Commission (incl. GST on it)", -s.commissionMinor],
    ["TDS", -s.tdsMinor],
    ["TCS", -s.tcsMinor],
    ["Refunds and disputes", -s.refundsMinor],
    ...(s.gatewayFeesMinor ? [["Razorpay fees (incl. GST)", -s.gatewayFeesMinor] as [string, number]] : []),
    ["Sent to your Razorpay account", -s.transferredMinor],
    ["Closing balance", s.closingMinor],
  ];
  for (const [k, v] of rows) {
    text(k, 48, { b: k.endsWith("balance") });
    text(rupees(v), 547, { right: true, b: k.endsWith("balance") });
    next();
  }
  next(6);
  text(`Of the transfers sent this month, paid to your bank by Razorpay so far: ${rupees(s.settledMinor)}`, 48);
  next();
  if (s.debtMinor) {
    text(`Owed back from earlier refunds: ${rupees(s.debtMinor)}`, 48);
    next();
  }
  next(18);
  text("Lines", 48, { b: true, size: 12 });
  next(18);
  for (const l of lines) {
    text(new Date(l.createdAt.getTime() + 330 * 60_000).toISOString().slice(0, 10), 48, { size: 9 });
    text(KIND_LABEL[l.kind] ?? l.kind, 120, { size: 9 });
    text(l.ref.slice(0, 40), 230, { size: 9 });
    text(rupees(l.amountMinor), 547, { size: 9, right: true });
    next(13);
  }
  next(18);
  text(tax.note.slice(0, 120), 48, { size: 8 });
  const pdf = Buffer.from(await doc.save());
  return { pdf, fileName: `outlly-statement-${seller.handle}-${period}.pdf` };
}
