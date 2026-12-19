/**
 * Founding members (1036). While `enabled`, the first `limit` people who PROVE their email get a numbered
 * founding seat and `discountPct` off every paid plan, for life. Proving the inbox is what stops one person
 * farming seats with throwaway or dotted/plus-tagged addresses. Pure: safe to import on the client.
 */
export interface FoundingConfig {
  enabled: boolean;
  /** How many founding seats exist. Set by the admin. */
  limit: number;
  /** Lifetime discount. Locked into each member's row when they claim, so a later change never takes it away. */
  discountPct: number;
  /** Only Gmail (and googlemail) addresses can claim a seat. */
  gmailOnly: boolean;
  /** R1507: the welcome popup offers the free trial next to the founding offer. A trial never holds a seat. */
  showTrial: boolean;
}
export const FOUNDING_DEFAULT: FoundingConfig = { enabled: false, limit: 100, discountPct: 30, gmailOnly: true, showTrial: true };

export const normalizeFounding = (c: Partial<FoundingConfig> | null | undefined): FoundingConfig => ({
  enabled: c?.enabled ?? FOUNDING_DEFAULT.enabled,
  limit: Math.max(0, Math.min(100_000, Math.floor(Number(c?.limit ?? FOUNDING_DEFAULT.limit) || 0))),
  discountPct: Math.max(1, Math.min(90, Math.floor(Number(c?.discountPct) || FOUNDING_DEFAULT.discountPct))),
  gmailOnly: c?.gmailOnly ?? FOUNDING_DEFAULT.gmailOnly,
  showTrial: c?.showTrial ?? FOUNDING_DEFAULT.showTrial,
});

const GMAIL = /^([^@\s]+)@(gmail\.com|googlemail\.com)$/i;
export const isGmail = (email: string) => GMAIL.test(email.trim());

/**
 * One key per real inbox. Only Gmail's aliasing is folded: with gmailOnly off, other providers' +tags and
 * alias domains count as separate inboxes, so turning gmailOnly off trades some abuse resistance for reach.
 * Gmail ignores dots and anything after "+", and googlemail.com is the same
 * mailbox, so j.o.e+1@googlemail.com and joe@gmail.com are one person and get one seat.
 */
export function inboxKey(email: string): string {
  const e = email.trim().toLowerCase();
  const m = GMAIL.exec(e);
  if (!m) return e;
  return `${m[1].split("+")[0].replace(/\./g, "")}@gmail.com`;
}

/** Can this address hold a seat under these rules (verification aside)? */
export const eligibleEmail = (cfg: Pick<FoundingConfig, "gmailOnly">, email: string) => !cfg.gmailOnly || isGmail(email);

/** Payment gateways refuse charges under one currency unit (Razorpay: 100 paise). */
export const MIN_CHARGE_MINOR = 100;
/**
 * R1538: Dodo Payments also refuses anything under 0.50 USD (a Rs 1 test was turned away), so a rupee price stops at
 * Rs 50 and a dirham price at AED 2 (AED 1 is about 0.27 USD). One unit of every other currency we sell in clears it.
 */
const MIN_CHARGE_BY_CURRENCY: Readonly<Record<string, number>> = { INR: 5000, AED: 200 };
/** The smallest amount a payment in `currency` can be, in minor units. */
export const minChargeMinor = (currency: string) => MIN_CHARGE_BY_CURRENCY[currency] ?? MIN_CHARGE_MINOR;

/**
 * The founding price. Rounded DOWN to a whole currency unit (never more than the advertised discount), so
 * checkout and the plan card always agree, and never below what a gateway can charge in that currency.
 */
export function foundingPrice(minor: number, pct: number | null | undefined, currency: string): number {
  const floor = minChargeMinor(currency);
  if (!pct || minor <= floor) return minor;
  const off = Math.floor((minor * (100 - pct)) / 100);
  return Math.max(floor, Math.floor(off / 100) * 100);
}

export const seatsLeft = (cfg: Pick<FoundingConfig, "limit">, used: number) => Math.max(0, cfg.limit - used);

/**
 * R1507: can anyone actually pay right now? (lib/founding-admin.ts reads it.)
 *  none       no gateway set up: checkout is refused on a live site
 *  broken     a gateway is chosen but its keys are incomplete, so checkout can't use it
 *  test       a real gateway in test mode: payments are pretend, nobody real can pay
 *  simulated  the built-in test checkout (local and preview sites only)
 */
export type FoundingGateway = { name: string; live: boolean; problem: "none" | "broken" | "test" | "simulated" | null };
/** The free trial the welcome popup can offer, or null when the pricing policy gives none. */
export type FoundingTrial = { days: number; planName: string } | null;

/** R1507: a seat only comes with a first payment, so the admin page says plainly when nobody can pay. */
export function gatewayWarning(g: FoundingGateway): { title: string; body: string } | null {
  if (g.live) return null;
  if (g.problem === "broken") return { title: `${g.name} isn't fully set up`, body: "Its keys are incomplete, so checkout can't take a payment. Nobody can pay yet, so nobody can earn a founding seat." };
  if (g.problem === "test") return { title: `${g.name} is in test mode`, body: "Test payments aren't real money. Real customers can't pay, so nobody can earn a founding seat until it's switched to live." };
  if (g.problem === "simulated") return { title: "Checkout is simulated on this site", body: "Payments here are pretend. On the live site a real payment gateway is needed before anyone can earn a founding seat." };
  return { title: "No payment gateway is live", body: "Nobody can pay yet, so nobody can earn a founding seat. The welcome popup still invites people to subscribe." };
}
