import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getConfig } from "@/lib/settings";
import { listPlans } from "@/lib/billing/plans";
import { visitorCurrency } from "@/lib/billing/visitor";
import { chargeCurrency, localPrice } from "@/lib/billing/currency";
import { hasYearly, priceFor, yearlySaving } from "@/lib/billing/cycle";
import { normalizeDisplay } from "@/lib/billing/display";
import { formatMoney } from "@/lib/billing/money";
import { stripe } from "@/lib/billing/providers";
import { activeGateway, capturePaypal, completePayment, confirmDodo, confirmYoupi, expireSubscriptions, failPayment, VERIFYING_HOLD_MS } from "@/lib/billing/service";
import { BillingView, type ReturnNotice } from "@/components/billing/BillingView";
import { paymentReceipt } from "@/lib/billing/receipt";
import type { Receipt } from "@/lib/billing/receipt-core";
import { captionUsage, entitlements, postUsage, replyUsage, storageUsage, uploadLimitBytes, xPostUsage } from "@/lib/billing/entitlements";
import { legacyMeter, storageUsageFor } from "@/lib/storage/quota";
import { accountMeter, billingStatus, historyRows, nextCharge, pickCurrent, type HeldSub, type MeterView, type SubView } from "@/lib/billing/overview-core";
import { accessFor } from "@/lib/billing/access";
import { GIFT_PROVIDERS, isGiftProvider, isPaidSub } from "@/lib/billing/access-core";
import { betaConfig, myBetaCode } from "@/lib/beta";
import { myFounding, foundingPrice } from "@/lib/founding";
import { trustBadges } from "@/lib/badges";
import { refundStatus } from "@/lib/billing/guarantee";
import { experimentPrice } from "@/lib/billing/experiments";
import { aiQuota } from "@/lib/ai-quota";
import { AI_FEATURE_LABEL, type AiFeature } from "@/lib/ai/features";
import { featureUsageMonth } from "@/lib/ai/entitlements";
import { clipAllowance } from "@/lib/clipper/allowance";
import { clipsMeter } from "@/lib/billing/overview-core";
import { agentAllowance } from "@/lib/agent/usage";
import { campaignWho, quoteOffer } from "@/lib/campaign";
import { offerLabel, savingLabel } from "@/lib/campaign-core";
import { budgetState, getPolicy, quote, trialState, type Quote } from "@/lib/subscriptions";
import type { OfferView } from "@/components/billing/BillingView";
import type { Currency } from "@/lib/billing/money";

export const dynamic = "force-dynamic";
export const metadata = { title: "Billing" };

/** Stripe sends the customer back here. The webhook is the source of truth; this just makes the result instant. */
async function handleStripeReturn(userId: string, sessionId: string): Promise<ReturnNotice> {
  const p = await db.payment.findFirst({ where: { provider: "stripe", providerRef: sessionId, userId } });
  if (!p) return { tone: "error", text: "We couldn't match that checkout to your account. If you were charged, contact support." };
  if (p.status === "succeeded") return { tone: "ok", text: "Payment received. Your invoice is below." };
  try {
    const ses = await stripe.session(await getConfig("payments"), sessionId);
    if (ses.payment_status === "paid") {
      const { invoice } = await completePayment(p.id, sessionId);
      return { tone: "ok", text: `Payment received. Invoice ${invoice?.number ?? ""} is below and in your inbox.` };
    }
    return { tone: "info", text: "Your bank is still confirming the payment. This page updates as soon as it does." };
  } catch {
    return { tone: "info", text: "We're confirming your payment with Stripe. Refresh in a minute." };
  }
}

/** PayPal sends the buyer back with ?token={orderId}. The order is captured here (and by the webhook, whichever comes first). */
async function handlePaypalReturn(userId: string, orderId: string): Promise<ReturnNotice> {
  try {
    const r = await capturePaypal(orderId, userId);
    if (r.state === "paid") return { tone: "ok", text: `Payment received. Invoice ${r.invoice?.number ?? ""} is below and in your inbox.` };
    if (r.state === "pending") return { tone: "info", text: "PayPal is still confirming the payment. Your plan switches on as soon as it clears." };
    if (r.state === "failed") return { tone: "error", text: "PayPal declined the payment. You weren't charged. Try again or use another card." };
    return { tone: "error", text: "We couldn't match that checkout to your account. If you were charged, contact support." };
  } catch {
    return { tone: "info", text: "We're confirming your payment with PayPal. Refresh in a minute." };
  }
}

/** YOUPI sends the buyer back with ?p={our payment id}. We ask the gateway ourselves; the URL proves nothing. */
async function handleYoupiReturn(userId: string, paymentId: string): Promise<ReturnNotice> {
  try {
    const r = await confirmYoupi(paymentId, userId);
    if (r.state === "paid") return { tone: "ok", text: `Payment received. Invoice ${r.invoice?.number ?? ""} is below and in your inbox.` };
    if (r.state === "pending") return { tone: "info", text: "We're matching your UPI payment with the bank alert. This usually takes under a minute. Refresh to check." };
    if (r.state === "failed") return { tone: "error", text: "That UPI payment didn't go through or timed out. If money left your account, contact support with the UTR from your UPI app." };
    if (r.state === "mismatch") return { tone: "error", text: "We received a payment we couldn't match to this plan. Our team will check it by hand and get back to you. You don't need to pay again." };
    return { tone: "error", text: "We couldn't match that checkout to your account. If you were charged, contact support." };
  } catch {
    return { tone: "info", text: "We're confirming your UPI payment with the gateway. Refresh in a minute." };
  }
}

/**
 * R1482: Dodo sends the buyer back with ?p={our payment id}&payment_id=... The payment id only says where to look:
 * confirmDodo reads it from Dodo with the server key and judges it against our row. The webhook does the same.
 */
async function handleDodoReturn(userId: string, paymentId: string, gatewayPaymentId: string | undefined): Promise<ReturnNotice> {
  try {
    const r = await confirmDodo(paymentId, userId, gatewayPaymentId);
    if (r.state === "paid") return { tone: "ok", text: "Payment received. Dodo Payments emails you the tax invoice, and it's in your billing history below." };
    if (r.state === "pending") return { tone: "info", text: "We're confirming your payment with Dodo Payments. Your plan switches on as soon as it clears. Refresh in a minute." };
    if (r.state === "failed") return { tone: "error", text: "The payment didn't go through. You weren't charged. Try again or use another card." };
    if (r.state === "mismatch") return { tone: "error", text: "We received a payment we couldn't match to this plan. Our team will check it by hand and get back to you. You don't need to pay again." };
    return { tone: "error", text: "We couldn't match that checkout to your account. If you were charged, contact support." };
  } catch {
    return { tone: "info", text: "We're confirming your payment with Dodo Payments. Refresh in a minute." };
  }
}

type Sp = { checkout?: string; session_id?: string; token?: string; p?: string; payment_id?: string; plan?: string; paid?: string; cycle?: string; founding?: string; campaign?: string; review?: string };

/** The receipt slip for whatever checkout just came back (1053), read from our own payment row. */
async function receiptFor(userId: string, sp: Sp, cancelledId: string | null): Promise<Receipt | null> {
  if (cancelledId) return paymentReceipt(userId, cancelledId, { cancelled: true });
  let id: string | null = null;
  if (sp.checkout === "return" && sp.session_id) id = (await db.payment.findFirst({ where: { provider: "stripe", providerRef: sp.session_id, userId }, select: { id: true } }))?.id ?? null;
  else if (sp.checkout === "paypal" && sp.token) id = (await db.payment.findFirst({ where: { provider: "paypal", providerRef: sp.token, userId }, select: { id: true } }))?.id ?? null;
  else if ((sp.checkout === "youpi" || sp.checkout === "dodo") && sp.p) id = sp.p.slice(0, 64);
  else if (sp.paid) id = (await db.invoice.findFirst({ where: { number: sp.paid.slice(0, 40), userId }, select: { paymentId: true } }))?.paymentId ?? null;
  // 1386: a Razorpay payment still being confirmed keeps its slip on the page (a refresh or a second tab), for 24 h.
  if (!id) id = (await verifyingPayment(userId))?.id ?? null;
  return id ? paymentReceipt(userId, id) : null;
}

const verifyingPayment = (userId: string) =>
  db.payment.findFirst({ where: { userId, provider: "razorpay", status: "pending", verifyingAt: { gt: new Date(Date.now() - VERIFYING_HOLD_MS) } }, orderBy: { createdAt: "desc" }, select: { id: true } });

export default async function BillingPage(props: { searchParams: Promise<Sp> }) {
  const searchParams = await props.searchParams;
  const user = await getCurrentUser();
  if (!user) redirect("/api/auth/expired?next=/billing");
  if (user.actor) redirect("/home"); // billing belongs to the workspace owner
  if (!user.viewAs) await expireSubscriptions(user.id); // R1459: viewing as only looks

  let notice: ReturnNotice | null = null;
  let cancelledId: string | null = null;
  if (user.viewAs) notice = null;
  else if (searchParams.checkout === "return" && searchParams.session_id) notice = await handleStripeReturn(user.id, searchParams.session_id);
  else if (searchParams.checkout === "paypal" && searchParams.token) notice = await handlePaypalReturn(user.id, searchParams.token);
  else if (searchParams.checkout === "youpi" && searchParams.p) notice = await handleYoupiReturn(user.id, searchParams.p.slice(0, 64));
  else if (searchParams.checkout === "dodo" && searchParams.p) notice = await handleDodoReturn(user.id, searchParams.p.slice(0, 64), typeof searchParams.payment_id === "string" ? searchParams.payment_id : undefined);
  else if (searchParams.checkout === "cancelled") {
    // PayPal's cancel URL carries the order id; Stripe's and Dodo's don't, so take the latest pending redirect checkout.
    const pending = await db.payment.findFirst({
      where: { userId: user.id, status: "pending", ...(searchParams.token ? { provider: "paypal", providerRef: searchParams.token } : { provider: { in: ["stripe", "paypal", "dodo"] } }) },
      orderBy: { createdAt: "desc" },
    });
    if (pending) {
      await failPayment(pending.id, "Customer left checkout");
      cancelledId = pending.id;
    }
    notice = { tone: "info", text: "Checkout cancelled. You weren't charged." };
  } else if (searchParams.paid) {
    // 1386: a ?paid= link only says "received" for an invoice this person actually has.
    const inv = await db.invoice.findFirst({ where: { number: searchParams.paid.slice(0, 40), userId: user.id }, select: { number: true } });
    if (inv) notice = { tone: "ok", text: `Payment received. Invoice ${inv.number} is below and on its way to ${user.email}.` };
  }

  const receipt = await receiptFor(user.id, searchParams, cancelledId).catch(() => null);
  const now = new Date();
  const aiqP = aiQuota(user.id).catch(() => null); // 1112: runs alongside the batch below
  const quotaP = storageUsageFor(user.id, now).catch((e) => (console.error("[billing] quota", e), null)); // R1209
  const clipsP = clipAllowance(user.id, now).catch((e) => (console.error("[billing] clips", e), null)); // R1366
  const [plans, subs, invoices, gw, usage, display, replies, captions, upload, beta, betaCfg, founding, badges, storage, access, refund, ent, x, accounts, scheduled, seatsTaken, loose, lastEnded, heldSub, verifying, me] = await Promise.all([
    listPlans(),
    db.subscription.findMany({ where: { userId: user.id, status: "active" }, include: { plan: true }, orderBy: { createdAt: "desc" } }),
    db.invoice.findMany({ where: { userId: user.id }, orderBy: { issuedAt: "desc" }, take: 50, include: { payment: { select: { status: true, planId: true, interval: true, purpose: true } }, creditNote: { select: { number: true } } } }),
    activeGateway(),
    postUsage(user.id),
    getConfig("pricing").then(normalizeDisplay),
    replyUsage(user.id),
    captionUsage(user.id),
    uploadLimitBytes(user.id),
    myBetaCode(user.id),
    betaConfig(),
    myFounding(user.id),
    trustBadges(user.id),
    storageUsage(user.id),
    accessFor(user.id),
    refundStatus(user.id).catch(() => null),
    entitlements(user.id),
    xPostUsage(user.id),
    db.socialAccount.findMany({ where: { userId: user.id, status: { not: "disconnected" } }, select: { platform: true } }),
    db.post.count({ where: { userId: user.id, status: "scheduled" } }),
    db.teamMember.count({ where: { ownerId: user.id } }),
    // 1098: the plan that ended most recently, for "Expired"; after 60 days the page just says Free.
    // 1098: failed and UPI-pending payments have no invoice but belong in the history.
    // R1482: so do Dodo payments, whose tax invoice comes from Dodo (merchant of record), not from us.
    db.payment.findMany({ where: { userId: user.id, sample: false, invoice: null, OR: [{ status: { in: ["failed", "pending"] }, createdAt: { gt: new Date(now.getTime() - 60 * 86_400_000) } }, { provider: "dodo", status: { in: ["succeeded", "refunded"] } }] }, orderBy: { createdAt: "desc" }, take: 50 }),
    db.subscription.findFirst({ where: { userId: user.id, priceMinor: { gt: 0 }, provider: { notIn: [...GIFT_PROVIDERS] }, currentPeriodEnd: { lte: now, gt: new Date(now.getTime() - 60 * 86_400_000) } }, include: { plan: true }, orderBy: { currentPeriodEnd: "desc" } }),
    // 1386: a plan on hold over a dispute, or one a refund or chargeback ended in the last 30 days.
    db.subscription.findFirst({ where: { userId: user.id, OR: [{ status: "suspended" }, { status: "canceled", endReason: { in: ["refunded", "chargeback"] }, canceledAt: { gt: new Date(now.getTime() - 30 * 86_400_000) } }] }, include: { plan: { select: { name: true } } }, orderBy: { createdAt: "desc" } }),
    verifyingPayment(user.id),
    db.user.findUnique({ where: { id: user.id }, select: { suspendedAt: true } }),
  ]);
  // The plan card is about money: a paid subscription wins over a gift month running alongside it.
  // 1098: only one still in its period counts; a lapsed one (no cancel, no renewal) shows as Expired instead.
  const sub = pickCurrent(subs, (s) => isPaidSub(s), now);
  const ended = !sub && lastEnded && !isGiftProvider(lastEnded.provider) ? { planName: lastEnded.plan.name, endedAt: lastEnded.currentPeriodEnd.toISOString(), autoRenew: lastEnded.autoRenew && lastEnded.status === "active" } : null;
  // Access granted by our team or earned through a referral, shown so the plan in force is never a mystery.
  const best = access.best;
  const extra = best && (best.source === "admin" || best.source === "referral") && best.endsAt
    ? { planName: best.plan.name, source: best.source, endsAt: best.endsAt.toISOString() }
    : null;
  // Founding members see the price checkout will really charge, with the list price struck through.
  // 1067: so does anyone a payment would seat (a spot is open for them), because checkout charges them that too.
  const fpct = founding && founding.kind !== "full" ? founding.pct : null;
  const off = (minor: number, currency: string) => foundingPrice(minor, fpct, currency);
  // The redeem box shows to members holding a code, and to everyone while the beta is on (codes made by hand).
  const betaPlanName = (slug: string) => plans.find((p) => p.slug === slug)?.name ?? "Creator";
  const betaOffer = beta.redeemed
    ? null
    : beta.code
      ? { code: { code: beta.code.code, months: beta.code.months, planName: betaPlanName(beta.code.planSlug) }, redeemed: false }
      : betaCfg.enabled
        ? { code: null, redeemed: false }
        : null;

  const visitor = await visitorCurrency((plans.find((p) => p.priceMinor > 0)?.currency as any) ?? "INR");
  // Price each card in what the gateway will actually charge; if that isn't the visitor's currency, show their amount as a hint.
  // 1096: someone in a price test sees the tested price here (this is the exposure), the same number checkout charges.
  const tests = await Promise.all(
    plans.map((p) => {
      const cur = chargeCurrency(gw.provider, visitor.currency, p.currency);
      return p.priceMinor > 0 && cur === p.currency ? experimentPrice(user.id, p.slug, cur).catch(() => null) : null;
    }),
  );
  const priced = plans.map((p0, i) => {
    const t = tests[i];
    // Same scaling as checkout: the monthly list price becomes the test price, yearly keeps its ratio.
    const p = t ? { ...p0, priceMinor: t.priceMinor, yearlyMinor: p0.yearlyMinor ? Math.round((p0.yearlyMinor * t.priceMinor) / p0.priceMinor) : 0 } : p0;
    const lp = localPrice(p, chargeCurrency(gw.provider, visitor.currency, p.currency));
    const approx = lp.currency !== visitor.currency && p.priceMinor > 0 ? localPrice(p, visitor.currency) : null;
    // Yearly: same rules, so the number on the card is exactly what checkout charges.
    let year: { priceMinor: number; currency: string; approx: string | null; save: number; was: number | null } | null = null;
    if (hasYearly(p, display.yearly)) {
      const ly = priceFor(p, lp.currency, "year", display.freeMonths);
      const ay = approx ? priceFor(p, visitor.currency, "year", display.freeMonths) : null;
      year = { priceMinor: off(ly.priceMinor, ly.currency), currency: ly.currency, approx: ay ? `about ${formatMoney(off(ay.priceMinor, ay.currency), ay.currency)}` : null, save: yearlySaving(lp.priceMinor, ly.priceMinor), was: fpct ? ly.priceMinor : null };
    }
    return { ...p, priceMinor: off(lp.priceMinor, lp.currency), currency: lp.currency, approx: approx ? `about ${formatMoney(off(approx.priceMinor, approx.currency), approx.currency)}` : null, year, was: fpct && lp.priceMinor > 0 ? lp.priceMinor : null };
  });

  // 1122: a claimed offer (?campaign=) re-prices the cards it applies to, with the same server rules checkout uses.
  // The struck price is what this person pays today without it; an offer that no longer applies just says so.
  let offerNote: { tone: "ok" | "info"; text: string } | null = null;
  const claimedId = !user.actor && searchParams.campaign ? searchParams.campaign.slice(0, 40) : null;
  const claimed = claimedId ? await db.campaign.findUnique({ where: { id: claimedId } }) : null;
  if (claimedId) {
    const who = claimed ? await campaignWho(user.id) : null;
    const rows = claimed ? await db.plan.findMany({ where: { slug: { in: priced.map((p) => p.slug) } } }) : [];
    let hit = 0;
    for (const pp of priced) {
      const row = rows.find((r) => r.slug === pp.slug);
      if (!claimed || !who || !row) continue;
      const [m, y] = await Promise.all([
        quoteOffer(user.id, claimed, row, "month", gw.provider, visitor.currency, who).catch(() => null),
        pp.year ? quoteOffer(user.id, claimed, row, "year", gw.provider, visitor.currency, who).catch(() => null) : null,
      ]);
      // savingLabel: the real saving off the struck price (a founding member's struck price is their founding price).
      if (m && m.currency === pp.currency && m.cycle === (row.interval === "year" ? "year" : "month")) Object.assign(pp, { priceMinor: m.finalMinor, was: m.originalMinor, offer: claimed.id, offerLabel: savingLabel(claimed, m), approx: null }), hit++;
      if (y && pp.year && y.currency === pp.year.currency && y.cycle === "year") Object.assign(pp.year, { priceMinor: y.finalMinor, was: y.originalMinor, offer: claimed.id, offerLabel: savingLabel(claimed, y), approx: null }), hit++;
    }
    offerNote = hit && claimed
      ? { tone: "ok", text: `${claimed.title}: ${offerLabel(claimed)} is on the plan${hit > 1 ? "s" : ""} marked below, until ${claimed.endsAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: user.timezone || "Asia/Kolkata" })}. First payment only; the card shows the exact price you'll pay.` }
      : { tone: "info", text: "That offer has ended or doesn't apply to your account, so the cards show your regular prices." };
  }

  // 1147: while the subscription policy is on, each paid card carries the server quote (the number checkout charges),
  // and Billing adds the trial, the monthly allowance and the offer states. Off: nothing below changes the page.
  const policy = await getPolicy();
  let offer: OfferView | null = null;
  let plansOut: (Omit<(typeof priced)[number], "year"> & { quote?: Quote; year: ((typeof priced)[number]["year"] & { quote?: Quote }) | null })[] = priced;
  if (policy.enabled) {
    const ask = (slug: string, interval: "month" | "year") =>
      quote({ userId: user.id, planSlug: slug, currency: visitor.currency as Currency, interval, provider: gw.provider, now }).catch(() => null);
    const live = (q: Quote | null, currency: string, interval: string) => (q && q.reason !== "policy_off" && q.currency === currency && q.interval === interval ? q : null);
    const repriced = (q: Quote) => q.tier === "intro" || q.tier === "standard";
    plansOut = await Promise.all(
      priced.map(async (pp) => {
        // A claimed campaign offer prices its own card (checkout re-checks it), so it keeps that price and no summary.
        const claimedHere = (o: unknown) => !!(o as { offer?: string } | null)?.offer;
        if (pp.priceMinor <= 0 || pp.state !== "available") return pp;
        const cycle = pp.interval === "year" ? "year" : "month";
        const [m0, y0] = await Promise.all([claimedHere(pp) ? null : ask(pp.slug, cycle), pp.year && !claimedHere(pp.year) ? ask(pp.slug, "year") : null]);
        const m = live(m0, pp.currency, cycle);
        const y = pp.year ? live(y0, pp.year.currency, "year") : null;
        return {
          ...pp,
          ...(m ? { quote: m, ...(repriced(m) ? { priceMinor: m.priceMinor, was: null, approx: null } : {}) } : {}),
          year: pp.year ? { ...pp.year, ...(y ? { quote: y, ...(repriced(y) ? { priceMinor: y.priceMinor, was: null, approx: null } : {}) } : {}) } : null,
        };
      }),
    );
    const reasons = plansOut.flatMap((p) => [p.quote?.reason, p.year?.quote?.reason]);
    const [trial, budget, flag] = await Promise.all([
      trialState(user.id, now).catch(() => null),
      budgetState(user.id, now).catch(() => null),
      db.riskFlag.findFirst({ where: { userId: user.id, status: "open", action: { in: ["deny_offer", "verify"] } }, orderBy: { createdAt: "desc" }, select: { id: true } }),
    ]);
    const gate = reasons.includes("risk_denied") || trial?.reason === "risk_denied" ? "risk_denied" : reasons.includes("needs_verification") || trial?.reason === "needs_verification" ? "needs_verification" : null;
    offer = {
      graceDays: policy.graceDays,
      gate,
      flagId: flag?.id ?? null,
      review: searchParams.review === "1",
      budget: budget?.applies ? budget : null,
      trial: trial
        ? {
            status: trial.trial?.status ?? "none",
            planName: plans.find((p) => p.slug === trial.planSlug)?.name ?? "Creator",
            days: trial.trialDays,
            endsAt: trial.trial ? trial.trial.endsAt.toISOString() : null,
            // A running trial is shown as running; "used" only hides the start button.
            block: trial.trial ? null : trial.reason,
          }
        : null,
    };
  }

  const currentView: SubView | null = sub
    ? { planSlug: sub.plan.slug, planName: sub.plan.name, priceMinor: sub.priceMinor, currency: sub.currency, interval: sub.interval, periodEnd: sub.currentPeriodEnd.toISOString(), cancelAtPeriodEnd: sub.cancelAtPeriodEnd, pausedUntil: sub.pausedUntil && sub.pausedUntil > now ? sub.pausedUntil.toISOString() : null, provider: sub.provider, autoRenew: sub.autoRenew, gift: !isPaidSub(sub) }
    : null;
  const held: HeldSub | null = heldSub ? { kind: heldSub.status === "suspended" ? "suspended" : "refunded", planName: heldSub.plan.name, at: (heldSub.canceledAt ?? heldSub.createdAt).toISOString() } : null;
  const status = billingStatus({ current: currentView, grant: extra ? { planName: extra.planName, endsAt: extra.endsAt } : null, ended, held, verifying: !!verifying, accountHeld: !!me?.suspendedAt }, now);

  // 1098: the usage grid, in the plan's own terms. Unlimited = no bar; not on the plan = "Not included".
  const acc = accountMeter(ent, accounts);
  const aiq = await aiqP;
  const quota = await quotaP;
  const qm = quota ? legacyMeter(quota) : null;
  // With no monthly cap aiQuota skips counting, so the unlimited meter reads every AI call made this month.
  const clipM = clipsMeter(await clipsP, plans);
  const aiCalls = aiq?.unlimited ? (await featureUsageMonth(user.id, now).catch(() => [])).reduce((s, r) => s + r.count, 0) : 0;
  // R1440: the Outlly Agent's tasks and automatic replies (top-up replies on top); a plan without it shows it locked.
  const agentA = await agentAllowance(user.id, now).catch(() => null);
  const agentMeters: MeterView[] = !agentA ? [] : !agentA.on
    ? [{ key: "agent", label: "Outlly Agent", used: 0, limit: 0, unit: "", locked: true, note: `Not on ${ent.planName}` }]
    : [
        { key: "agent", label: "Agent tasks", used: agentA.runs.used, limit: agentA.runs.limit, unit: "tasks", note: "This month", href: "/agent" },
        ...(agentA.replies.limit > 0
          ? [{ key: "agent-replies", label: "Automatic agent replies", used: agentA.replies.used, limit: agentA.replies.limit, extra: agentA.replies.extra || undefined, unit: "replies", note: "This month", href: "/agent" }]
          : agentA.replies.extra > 0
          ? [{ key: "agent-replies", label: "Automatic agent replies", used: agentA.replies.packUsed, limit: agentA.replies.extra, unit: "replies", note: "From your top-up", href: "/agent" }]
          : []),
      ];
  const meters: MeterView[] = [
    { key: "posts", label: usage.postPeriod === "week" ? "Posts this week" : "Posts this month", used: usage.used, limit: usage.postLimit, unit: "posts", href: "/content" },
    { key: "scheduled", label: "Scheduled posts", used: scheduled, limit: 0, unit: "in the queue", note: scheduled ? "Waiting to publish" : "Nothing queued", href: "/calendar" },
    captions.unlimited
      ? { key: "ai", label: "AI-captioned videos", used: captions.used, limit: 0, unit: "videos", note: unlimitedNote(captions.unlimitedUntil) }
      : ent.aiCaptions
      ? { key: "ai", label: "AI-captioned videos", used: captions.used, limit: captions.captionVideos, extra: captions.credits || undefined, unit: "videos", note: "This month" }
      : { key: "ai", label: "AI captions", used: 0, limit: 0, unit: "", locked: true, note: `Not on ${ent.planName}` },
    { key: "accounts", label: "Connected accounts", used: acc.used, limit: acc.limit, unit: "accounts", note: acc.note, href: "/accounts" },
    qm && quota
      ? { key: "storage", label: qm.kind === "monthly" ? "Uploads this month" : "Storage", used: Math.round(qm.limitBytes > 0 ? Math.min(100, (qm.usedBytes / qm.limitBytes) * 100) : 0), limit: qm.limitBytes > 0 ? 100 : 0, unit: "%", display: qm.label, note: quota.canUpload ? (qm.kind === "monthly" ? "Deleting files does not give it back" : null) : "Full: new uploads are paused", href: "/settings#storage" }
      : { key: "storage", label: "Storage", used: Math.round(storage.pct), limit: storage.limitBytes > 0 ? 100 : 0, unit: "%", display: storage.label, note: storage.over ? "Over: new uploads are paused" : null },
    ent.seats > 0
      ? { key: "seats", label: "Team seats", used: seatsTaken, limit: ent.seats, unit: "seats", note: ent.extraSeats ? `Includes ${ent.extraSeats} from a top-up` : null, href: "/settings#team" }
      : { key: "seats", label: "Team seats", used: 0, limit: 0, unit: "", locked: true, note: `Not on ${ent.planName}` },
    ...(ent.xPostLimit > 0 ? [{ key: "x", label: "Posts to X", used: x.used, limit: ent.xPostLimit, extra: x.credits || undefined, unit: "posts", note: "This month" }] : []),
    ...(ent.xPostLimit < 0 ? [{ key: "x", label: "Posts to X", used: 0, limit: 0, unit: "", locked: true, note: `Not on ${ent.planName}` }] : []),
    // Phase 3: Unlimited AI Access on every feature shows as an indicator, never a limit bar or an upgrade nudge.
    ...(aiq?.unlimited ? [{ key: "ai-requests", label: "AI requests", used: aiCalls, limit: 0, unit: "requests", note: unlimitedNote(aiq.expiresAt) }] : []),
    ...(aiq && !aiq.unlimited && aiq.monthLimit > 0 ? [{ key: "ai-requests", label: "AI requests", used: aiq.monthUsed, limit: aiq.monthLimit, unit: "requests", note: aiq.grant ? `This month. Unlimited AI Access for ${grantText(aiq.grant.features)}` : aiq.limit ? `This month, up to ${aiq.limit} a day` : "This month" }] : []),
    ...(replies.replyLimit > 0 ? [{ key: "replies", label: "Replies this week", used: replies.used, limit: replies.replyLimit, unit: "replies", href: "/inbox" }] : []),
    ...agentMeters,
    ...(clipM ? [clipM] : []),
  ];
  const history = historyRows(
    invoices.map((i) => ({ number: i.number, description: i.description, amountMinor: i.amountMinor, currency: i.currency, issuedAt: i.issuedAt, creditNote: i.creditNote?.number ?? null, payment: i.payment })),
    loose,
    plans,
    now,
  );

  return (
    <BillingView
      status={status}
      nextCharge={nextCharge(currentView, now)}
      meters={meters}
      history={history}
      ended={ended}
      email={user.email}
      notice={notice}
      receipt={receipt}
      focusPlan={searchParams.plan ?? null}
      offerNote={offerNote}
      cycle={searchParams.cycle === "year" ? "year" : "month"}
      gateway={gw.provider}
      // Customers never see a test badge on the live site; it only shows on the local dev server.
      testMode={process.env.NODE_ENV !== "production" && (gw.provider === "mock" || gw.cfg.mode === "test")}
      plans={plansOut}
      offer={offer}
      currency={visitor.currency}
      // What the gateway actually charges: the cards are priced in it, so the pill has to name it too.
      charged={chargeCurrency(gw.provider, visitor.currency, plans.find((p) => p.priceMinor > 0)?.currency ?? "INR")}
      currencySource={visitor.source}
      current={sub ? { planSlug: sub.plan.slug, planName: sub.plan.name, priceMinor: sub.priceMinor, currency: sub.currency, interval: sub.interval, periodEnd: sub.currentPeriodEnd.toISOString(), cancelAtPeriodEnd: sub.cancelAtPeriodEnd, pausedUntil: sub.pausedUntil && sub.pausedUntil > new Date() ? sub.pausedUntil.toISOString() : null, provider: sub.provider, autoRenew: sub.autoRenew } : null}
      beta={betaOffer}
      founding={founding}
      foundingStatus={searchParams.founding?.slice(0, 20) ?? null}
      badges={badges}
      access={extra}
      usage={{
        used: usage.used, limit: usage.postLimit, seats: usage.seats, aiCaptions: usage.aiCaptions, period: usage.postPeriod,
        maxUploadMb: upload.planLimited ? upload.mb : 0,
        replies: { limit: replies.replyLimit, used: replies.used },
        captions: { limit: captions.captionVideos, used: captions.used, burn: captions.burnCaptions },
        storage: { usedBytes: storage.usedBytes, limitBytes: storage.limitBytes, pct: storage.pct, over: storage.over, label: storage.label },
      }}
      quota={quota}
      guarantee={refund ? (refund.state === "eligible" ? { ...refund, until: refund.until.toISOString() } : { state: refund.state }) : undefined}
    />
  );
}

const unlimitedNote = (until: Date | null) => `Unlimited AI Access${until ? ` until ${until.toISOString().slice(0, 10)}` : ""}`;
const grantText = (f: "all" | AiFeature[]) => (f === "all" ? "every AI feature" : f.map((x) => AI_FEATURE_LABEL[x].toLowerCase()).join(", "));
