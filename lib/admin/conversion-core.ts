/**
 * R1535: free-to-paid conversion, the headline number for Overview and Analytics. Pure so tests pin the rules.
 *
 * A person converted when they made a real plan payment: succeeded, more than zero, not a credit top-up, not
 * sample data. Beta and referral gifts carry a price but nobody paid it, and they create no payment, so a gifted
 * person still counts as free. Sample accounts are left out of both sides.
 * Pricing Lab keeps the stricter 60-day cohort rate that the pricing decision rule uses.
 */
export type ConversionUser = { id: string; email: string; createdAt: Date };
export type ConversionPayment = { userId: string; createdAt: Date; status: string; purpose: string; amountMinor: number; sample: boolean };
export type ConversionSide = { users: number; paid: number; rate: number | null };
export type Conversion = {
  /** people who signed up inside the window, and how many of them have paid by now */
  window: ConversionSide | null;
  /** every real account, and how many have ever paid */
  allTime: ConversionSide;
  /** real plan payments ever made; 0 means nobody has paid yet */
  payments: number;
  /** median whole days from signing up to the first payment, over everyone who paid */
  medianDays: number | null;
};

const DAY = 86_400_000;

export function isRealPlanPayment(p: Pick<ConversionPayment, "status" | "purpose" | "amountMinor" | "sample">): boolean {
  return p.status === "succeeded" && p.purpose !== "topup" && p.amountMinor > 0 && !p.sample;
}

const side = (users: number, paid: number): ConversionSide => ({ users, paid, rate: users ? paid / users : null });

/** `win` is [from, end): signups on or after `from` and before `end`. */
export function freeToPaid(users: ConversionUser[], payments: ConversionPayment[], sampleDomain: string, win?: { from: Date; end: Date }): Conversion {
  const sample = "@" + sampleDomain.toLowerCase();
  const real = users.filter((u) => !u.email.trim().toLowerCase().endsWith(sample));
  const joined = new Map(real.map((u) => [u.id, u.createdAt.getTime()]));
  const first = new Map<string, number>();
  let count = 0;
  for (const p of payments) {
    if (!isRealPlanPayment(p) || !joined.has(p.userId)) continue;
    count++;
    const t = p.createdAt.getTime();
    if (t < (first.get(p.userId) ?? Infinity)) first.set(p.userId, t);
  }
  const days = [...first].map(([id, t]) => Math.max(0, Math.floor((t - joined.get(id)!) / DAY))).sort((a, b) => a - b);
  const mid = days.length >> 1;
  const medianDays = days.length ? (days.length % 2 ? days[mid] : Math.round((days[mid - 1] + days[mid]) / 2)) : null;
  const inWin = win ? real.filter((u) => u.createdAt >= win.from && u.createdAt < win.end) : null;
  return {
    window: inWin ? side(inWin.length, inWin.filter((u) => first.has(u.id)).length) : null,
    allTime: side(real.length, first.size),
    payments: count,
    medianDays,
  };
}

const num = (v: number) => v.toLocaleString("en-IN");
/** "0 of 1 account", "2 of 8 accounts" */
export const ofAccounts = (paid: number, users: number) => `${num(paid)} of ${num(users)} account${users === 1 ? "" : "s"}`;

/** The Overview card (classic and Aurora share it): all-time rate, with the last 30 days of sign-ups beneath. */
export function conversionCard(c: Conversion): { label: string; value: string; sub: string; hint: string } {
  const w = c.window;
  const all = `${ofAccounts(c.allTime.paid, c.allTime.users)} paid`;
  return {
    label: "Free to paid",
    value: conversionLabel(c.allTime),
    sub: !c.payments ? `No payments yet · ${all}` : w && w.users ? `${all} · ${conversionLabel(w)} of the last 30 days' sign-ups` : all,
    hint: `Share of all real accounts that ever made a plan payment: a successful payment above zero, not a credit top-up, a beta or referral gift, or sample data.${c.medianDays !== null ? ` Half of those who paid did so within ${c.medianDays} day${c.medianDays === 1 ? "" : "s"} of signing up.` : ""} Analytics shows the rate for any date range; Pricing Lab shows the 60-day rate the pricing decision uses.`,
  };
}

/** "3%", "<1%" for a tiny non-zero rate, "No sign-ups" when there is nobody to divide by. */
export function conversionLabel(s: ConversionSide | null): string {
  if (!s || s.rate === null) return "No sign-ups";
  if (s.rate > 0 && s.rate < 0.005) return "<1%";
  return `${s.rate < 0.1 && s.rate > 0 ? (s.rate * 100).toFixed(1).replace(/\.0$/, "") : Math.round(s.rate * 100)}%`;
}
