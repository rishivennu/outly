/**
 * R1597 creator marketplace, the pure rules: split math, the flag matrix and admin save refusals, the Razorpay
 * payment verdict, signatures, seller readiness and payout labels. No database, no network.
 */
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  MARKETPLACE_DEFAULT,
  type MarketplaceConfig,
  checkoutSignatureOk,
  disputeLabel,
  payableOf,
  sellerFeeOf,
  configProblems,
  gate,
  holdUntil,
  mpKeys,
  payoutLabel,
  periodBounds,
  istPeriod,
  saleLines,
  sellerProblems,
  sellerShareOf,
  split,
  verdict,
  webhookSignatureOk,
} from "../lib/marketplace/core";

const cfg = (over: Partial<MarketplaceConfig> = {}): MarketplaceConfig => ({ ...structuredClone(MARKETPLACE_DEFAULT), ...over });
const KEYS = { keyId: "rzp_test_x", keySecret: "sec", webhookSecret: "wh" };
const tax = (over: Partial<MarketplaceConfig["tax"]>) => ({ ...MARKETPLACE_DEFAULT.tax, ...over });

describe("defaults", () => {
  test("every flag off, 5% commission, 7 hold days, test mode, taxes off with a CA note", () => {
    const d = MARKETPLACE_DEFAULT;
    expect([d.enabled, d.sellerOnboarding, d.checkout, d.transfers]).toEqual([false, false, false, false]);
    expect(d.commissionBps).toBe(500);
    expect(d.holdDays).toBe(7);
    expect(d.mode).toBe("test");
    expect([d.tax.applyTds, d.tax.applyTcs, d.tax.gstOnCommission]).toEqual([false, false, false]);
    expect(d.tax.note).toMatch(/CA/);
  });
});

describe("split", () => {
  test("Rs 500 at 5% with taxes off: seller gets the rest", () => {
    const s = split({ grossMinor: 50_000, cfg: cfg(), seller: { panLast4: "1234" } });
    expect(s.commissionMinor).toBe(2500);
    expect(s.sellerNetMinor).toBe(47_500);
    expect([s.tdsMinor, s.tcsMinor, s.gstOnCommissionMinor]).toEqual([0, 0, 0]);
  });
  test("design example: TDS 0.1%, TCS 0.5% with a GSTIN -> 47200", () => {
    const s = split({ grossMinor: 50_000, cfg: cfg({ tax: tax({ applyTds: true, applyTcs: true }) }), seller: { panLast4: "1234", gstin: "29ABCDE1234F1Z5" } });
    expect([s.commissionMinor, s.tdsMinor, s.tcsMinor, s.sellerNetMinor]).toEqual([2500, 50, 250, 47_200]);
  });
  test("TCS only when the seller has a GSTIN; TDS no-PAN rate; exemption", () => {
    const c = cfg({ tax: tax({ applyTds: true, applyTcs: true }) });
    expect(split({ grossMinor: 50_000, cfg: c, seller: { panLast4: "1234" } }).tcsMinor).toBe(0);
    expect(split({ grossMinor: 50_000, cfg: c, seller: { panLast4: "" } }).tdsMinor).toBe(2500);
    expect(split({ grossMinor: 50_000, cfg: c, seller: { panLast4: "1234" }, tdsExempt: true }).tdsMinor).toBe(0);
  });
  test("GST on commission is deducted when switched on", () => {
    const s = split({ grossMinor: 50_000, cfg: cfg({ tax: tax({ gstOnCommission: true }) }), seller: {} });
    expect(s.gstOnCommissionMinor).toBe(450);
    expect(s.sellerNetMinor).toBe(50_000 - 2500 - 450);
  });
  test("minimum commission applies, never above the sale", () => {
    expect(split({ grossMinor: 5_000, cfg: cfg({ minCommissionMinor: 1000 }), seller: {} }).commissionMinor).toBe(1000);
    expect(split({ grossMinor: 500, cfg: cfg({ minCommissionMinor: 1000 }), seller: {} }).commissionMinor).toBe(500);
  });
  test("integers only, and the ledger lines always sum to the seller net", () => {
    for (const g of [5_000, 9_999, 12_345, 50_000, 99_901, 4_999_999]) {
      const s = split({ grossMinor: g, cfg: cfg({ minCommissionMinor: 300, tax: tax({ applyTds: true, applyTcs: true, gstOnCommission: true }) }), seller: { panLast4: "1", gstin: "29ABCDE1234F1Z5" } });
      for (const v of [s.commissionMinor, s.tdsMinor, s.tcsMinor, s.gstOnCommissionMinor, s.sellerNetMinor]) expect(Number.isInteger(v)).toBe(true);
      expect(saleLines(s).reduce((a, l) => a + l.amountMinor, 0)).toBe(s.sellerNetMinor);
      expect(s.commissionMinor + s.gstOnCommissionMinor + s.tdsMinor + s.tcsMinor + s.sellerNetMinor).toBe(g);
    }
  });
  test("bad gross and deductions above the sale are refused", () => {
    expect(() => split({ grossMinor: 0, cfg: cfg(), seller: {} })).toThrow();
    expect(() => split({ grossMinor: 10.5, cfg: cfg(), seller: {} })).toThrow();
    expect(() => split({ grossMinor: 1000, cfg: cfg({ commissionBps: 5000, tax: tax({ gstOnCommission: true, gstBps: 3000, applyTds: true, tdsNoPanBps: 3000, applyTcs: true, tcsBps: 3000 }) }), seller: { gstin: "29ABCDE1234F1Z5" } })).toThrow();
  });
  test("refund share is proportional and capped", () => {
    const s = { grossMinor: 50_000, sellerNetMinor: 47_500 };
    expect(sellerShareOf(50_000, s)).toBe(47_500);
    expect(sellerShareOf(60_000, s)).toBe(47_500);
    expect(sellerShareOf(10_000, s)).toBe(9_500);
  });
  test("hold until = paidAt + holdDays", () => {
    const paid = new Date("2026-12-01T10:00:00Z");
    expect(holdUntil(paid, 7).toISOString()).toBe("2026-12-08T10:00:00.000Z");
  });
});

describe("flag matrix", () => {
  test("all off", () => {
    expect(gate(cfg(), KEYS)).toMatchObject({ storefront: false, onboarding: false, checkout: false, transfers: false });
  });
  test("onboarding only (enabled off)", () => {
    expect(gate(cfg({ sellerOnboarding: true }), KEYS)).toMatchObject({ storefront: false, onboarding: true, checkout: false });
    expect(gate(cfg({ sellerOnboarding: true }), { keyId: "", keySecret: "", webhookSecret: "" }).onboarding).toBe(false);
  });
  test("enabled, checkout off = storefront only", () => {
    expect(gate(cfg({ enabled: true }), KEYS)).toMatchObject({ storefront: true, checkout: false, transfers: false });
  });
  test("checkout without enabled stays off", () => {
    expect(gate(cfg({ checkout: true }), KEYS).checkout).toBe(false);
  });
  test("test mode: checkout on, transfers off", () => {
    expect(gate(cfg({ enabled: true, checkout: true }), KEYS)).toMatchObject({ checkout: true, transfers: false });
  });
  test("live mode refuses checkout without transfers and without the Route check", () => {
    const g = gate(cfg({ enabled: true, checkout: true, mode: "live" }), KEYS);
    expect(g.checkout).toBe(false);
    expect(g.problems.join(" ")).toMatch(/transfers/);
    expect(gate(cfg({ enabled: true, checkout: true, transfers: true, mode: "live" }), KEYS).checkout).toBe(false);
    expect(gate(cfg({ enabled: true, checkout: true, transfers: true, mode: "live", routeProbe: { ok: true, at: "x", accountId: "acc_x" } }), KEYS)).toMatchObject({ checkout: true, transfers: true });
  });
  test("missing keys or webhook secret block checkout", () => {
    expect(gate(cfg({ enabled: true, checkout: true }), { ...KEYS, keySecret: "" }).checkout).toBe(false);
    expect(gate(cfg({ enabled: true, checkout: true }), { ...KEYS, webhookSecret: "" }).checkout).toBe(false);
  });
  test("full flow", () => {
    expect(gate(cfg({ enabled: true, checkout: true, transfers: true }), KEYS)).toMatchObject({ storefront: true, checkout: true, transfers: true, problems: [] });
  });
  test("admin save refusals", () => {
    expect(configProblems(cfg(), { keyId: "", keySecret: "", webhookSecret: "" })).toEqual([]);
    expect(configProblems(cfg({ transfers: true }), KEYS).join(" ")).toMatch(/checkout/);
    expect(configProblems(cfg({ mode: "live", checkout: true }), KEYS).join(" ")).toMatch(/Live checkout/);
    expect(configProblems(cfg({ checkout: true }), { keyId: "", keySecret: "", webhookSecret: "" }).length).toBeGreaterThan(0);
    expect(configProblems(cfg({ commissionBps: 6000 }), KEYS).length).toBe(1);
    expect(configProblems(cfg({ holdDays: 91 }), KEYS).length).toBe(1);
    expect(configProblems(cfg({ commissionBps: 2.5 }), KEYS).length).toBe(1);
  });
  test("live keys come from the subscriptions account, test keys from the marketplace settings", () => {
    const c = cfg({ mode: "live", live: { webhookSecret: "lw" }, test: KEYS });
    expect(mpKeys(c, { keyId: "rzp_live_a", keySecret: "ls" })).toEqual({ keyId: "rzp_live_a", keySecret: "ls", webhookSecret: "lw" });
    expect(mpKeys(cfg({ test: KEYS }), { keyId: "rzp_live_a", keySecret: "ls" })).toEqual(KEYS);
  });
});

describe("verdict", () => {
  const o = { id: "ord1", rzpOrderId: "order_A", amountMinor: 50_000, currency: "INR" };
  const p = { id: "pay_A", status: "captured", amount: 50_000, currency: "INR", order_id: "order_A", notes: { mpOrderId: "ord1" }, fee: 1180, tax: 180 };
  test("match", () => expect(verdict(o, p)).toEqual({ ok: true, paymentId: "pay_A", fee: 1180, tax: 180 }));
  test("mismatches", () => {
    expect(verdict(o, { ...p, amount: 49_999 })).toMatchObject({ ok: false, kind: "mismatch" });
    expect(verdict(o, { ...p, currency: "USD" })).toMatchObject({ ok: false, kind: "mismatch" });
    expect(verdict(o, { ...p, order_id: "order_B" })).toMatchObject({ ok: false, kind: "mismatch" });
    expect(verdict(o, { ...p, notes: { mpOrderId: "other" } })).toMatchObject({ ok: false, kind: "mismatch" });
    expect(verdict(o, { ...p, notes: [] })).toMatchObject({ ok: false, kind: "mismatch" });
    expect(verdict({ ...o, rzpOrderId: null }, p)).toMatchObject({ ok: false, kind: "mismatch" });
  });
  test("authorized is pending, failed is failed, none is pending", () => {
    expect(verdict(o, { ...p, status: "authorized" })).toMatchObject({ ok: false, kind: "pending" });
    expect(verdict(o, { ...p, status: "failed" })).toMatchObject({ ok: false, kind: "failed" });
    expect(verdict(o, null)).toMatchObject({ ok: false, kind: "pending" });
  });
});

describe("signatures", () => {
  test("checkout signature", () => {
    const sig = createHmac("sha256", "sec").update("order_A|pay_A").digest("hex");
    expect(checkoutSignatureOk("sec", "order_A", "pay_A", sig)).toBe(true);
    expect(checkoutSignatureOk("sec", "order_A", "pay_B", sig)).toBe(false);
    expect(checkoutSignatureOk("other", "order_A", "pay_A", sig)).toBe(false);
    expect(checkoutSignatureOk("", "order_A", "pay_A", sig)).toBe(false);
    expect(checkoutSignatureOk("sec", "order_A", "pay_A", "zz")).toBe(false);
  });
  test("webhook signature on the raw body", () => {
    const raw = '{"event":"payment.captured"}';
    const sig = createHmac("sha256", "wh").update(raw).digest("hex");
    expect(webhookSignatureOk("wh", raw, sig)).toBe(true);
    expect(webhookSignatureOk("wh", raw + " ", sig)).toBe(false);
    expect(webhookSignatureOk("wh", raw, null)).toBe(false);
    expect(webhookSignatureOk("", raw, sig)).toBe(false);
  });
});

describe("seller readiness", () => {
  const now = Date.parse("2026-12-10T00:00:00Z");
  const ok = { status: "active", routeStatus: "activated", linkedAccountId: "acc_1", transferableAt: new Date(now - 1000) };
  test("ready", () => expect(sellerProblems(ok, now)).toEqual([]));
  test("not activated, cooling, suspended, missing", () => {
    expect(sellerProblems({ ...ok, routeStatus: "under_review" }, now)).toEqual(["Finish payout setup with Razorpay"]);
    expect(sellerProblems({ ...ok, transferableAt: new Date(now + 1000) }, now)[0]).toMatch(/24-hour/);
    expect(sellerProblems({ ...ok, status: "suspended" }, now)).toEqual(["Seller is suspended"]);
    expect(sellerProblems(null, now)).toEqual(["Finish payout setup with Razorpay"]);
  });
});

describe("payout labels come only from Razorpay states", () => {
  const t = { status: "processed", settlementStatus: "on_hold", onHold: true, onHoldUntil: new Date("2026-12-08T10:00:00Z"), recipientSettlementId: null };
  test("each state", () => {
    expect(payoutLabel(null).text).toBe("Not sent (transfers off)");
    expect(payoutLabel({ ...t, status: "requesting", settlementStatus: null }).text).toBe("Sending");
    expect(payoutLabel({ ...t, status: "created", settlementStatus: null }).text).toBe("Sending");
    expect(payoutLabel(t).text).toBe("On hold in your Razorpay account until 2026-12-08");
    expect(payoutLabel({ ...t, settlementStatus: "pending", onHold: false }).text).toBe("Settling");
    expect(payoutLabel({ ...t, settlementStatus: "settled", onHold: false, recipientSettlementId: "setl_1" })).toMatchObject({ text: "Paid to your bank", detail: "setl_1" });
    expect(payoutLabel({ ...t, status: "failed", error: "insufficient balance" })).toMatchObject({ text: "Failed", detail: "insufficient balance" });
    expect(payoutLabel({ ...t, status: "reversed" }).text).toBe("Reversed");
  });
  test("an expired hold date alone never changes the label", () => {
    const old = { ...t, onHoldUntil: new Date("2020-01-01T00:00:00Z") };
    expect(payoutLabel(old).tone).toBe("hold");
  });
});

describe("periods", () => {
  test("IST month and bounds", () => {
    expect(istPeriod(new Date("2026-11-30T19:00:00Z"))).toBe("2026-12");
    const b = periodBounds("2026-12");
    expect(b.from.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(b.to.toISOString()).toBe("2026-12-31T18:30:00.000Z");
    expect(() => periodBounds("2026-13")).toThrow();
  });
});

describe("who bears the gateway fee", () => {
  const sp = (o: Partial<Parameters<typeof payableOf>[0]>) => ({ feeBearer: "seller", sellerNetMinor: 47_405, gatewayFeeMinor: 1180, gatewayTaxMinor: 180, ...o });
  test("platform: nothing comes off", () => {
    expect(sellerFeeOf(sp({ feeBearer: "platform" }))).toEqual({ feeMinor: 0, taxMinor: 0 });
    expect(payableOf(sp({ feeBearer: "platform", gatewayFeeMinor: null }))).toBe(47_405);
  });
  test("seller: Razorpay's fee already includes its GST", () => {
    expect(sellerFeeOf(sp({}))).toEqual({ feeMinor: 1000, taxMinor: 180 });
    expect(payableOf(sp({}))).toBe(46_225);
  });
  test("seller, fee unknown: null, never a guess", () => expect(sellerFeeOf(sp({ gatewayFeeMinor: null }))).toBeNull());
  test("a fee larger than the share pays nothing, never negative", () => expect(payableOf(sp({ sellerNetMinor: 500 }))).toBe(0));
  test("a cancelled transfer says nothing was owed", () => expect(payoutLabel({ status: "cancelled", settlementStatus: null, onHold: false, onHoldUntil: null, recipientSettlementId: null, error: "Nothing is owed" } as any)).toMatchObject({ tone: "neutral", text: "Not sent (nothing owed)" }));
  test("dispute labels", () => {
    expect(disputeLabel("closed")).toBe("Closed (treated as lost)");
    expect(disputeLabel("won")).toBe("Won");
  });
});
