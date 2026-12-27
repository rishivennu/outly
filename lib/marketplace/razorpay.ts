/**
 * R1597 the Razorpay REST calls the marketplace makes (Route linked accounts, orders, payments, transfers,
 * reversals). Thin on purpose: every caller stores what Razorpay answered, never what it hoped for. A timeout or a
 * network error is `RzpError.unknown`: the request may have happened, so callers read back instead of retrying.
 */
import "server-only";
import type { MpKeys, RzpPayment } from "./core";

export const RZP_BASE = "https://api.razorpay.com";
const TIMEOUT_MS = 15_000;

export class RzpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    /** No answer (timeout, network): the call may or may not have taken effect. */
    readonly unknown = false,
    readonly field = "",
  ) {
    super(message);
  }
}

type Opts = { idempotencyKey?: string; timeoutMs?: number };

async function call<T>(keys: Pick<MpKeys, "keyId" | "keySecret">, method: string, path: string, body?: unknown, o: Opts = {}): Promise<T> {
  if (!keys.keyId || !keys.keySecret) throw new RzpError("Razorpay keys are not set", 0, "NO_KEYS");
  const headers: Record<string, string> = { authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString("base64")}`, accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (o.idempotencyKey) headers["idempotency-key"] = o.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(`${RZP_BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS), redirect: "error" });
  } catch (e) {
    throw new RzpError(`Razorpay did not answer: ${(e as Error)?.name === "TimeoutError" ? "timeout" : String((e as Error)?.message ?? e).slice(0, 120)}`, 0, "NO_ANSWER", true);
  }
  const text = await res.text().catch(() => "");
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = data?.error ?? {};
    // A 5xx after the request reached Razorpay is as unknown as a timeout.
    throw new RzpError(String(err.description || `Razorpay HTTP ${res.status}`).slice(0, 300), res.status, String(err.code || "HTTP_ERROR"), res.status >= 500, String(err.field || ""));
  }
  return data as T;
}

export type RzpAccount = {
  id: string;
  status: string;
  reference_id?: string;
  product_config?: RzpProductConfig;
};
export type RzpRequirement = { field_reference?: string; resolution_url?: string; reason_code?: string; description?: string; status?: string };
export type RzpProductConfig = {
  id: string;
  product_name?: string;
  activation_status: string;
  requirements?: RzpRequirement[];
  active_configuration?: { settlement_accounts?: { method?: string; verification_status?: string }[] };
};
export type RzpOrder = { id: string; amount: number; currency: string; receipt?: string; status: string; notes?: Record<string, unknown> };
export type RzpTransfer = {
  id: string;
  status: string;
  source?: string;
  recipient?: string;
  amount: number;
  currency?: string;
  amount_reversed?: number;
  created_at?: number;
  settlement_status?: string | null;
  on_hold?: boolean;
  on_hold_until?: number | null;
  recipient_settlement_id?: string | null;
  notes?: Record<string, unknown> | unknown[];
  error?: { code?: string | null; description?: string | null; reason?: string | null } | null;
};
export type RzpReversal = { id: string; transfer_id: string; amount: number; currency?: string };
export type RzpDispute = { id: string; payment_id: string; amount: number; currency?: string; status: string; phase?: string; respond_by?: number | null };
export type RzpRefund = { id: string; payment_id: string; amount: number; status: string };
type List<T> = { items: T[]; count?: number };

export type CompositeAccount = {
  reference_id: string;
  legal_business_name: string;
  business_type: string;
  email: string;
  phone: string;
  legal_info?: { pan?: string; gst?: string };
  settlement: { method: "bank_account"; account_number: string; ifsc: string; beneficiary_name: string } | { method: "upi"; vpa: string; beneficiary_name: string };
  notes?: Record<string, string>;
};

export function rzp(keys: Pick<MpKeys, "keyId" | "keySecret">) {
  return {
    /** Composite mode: linked account + Route product + settlement account, atomically. */
    createAccount: (a: CompositeAccount, idempotencyKey: string) =>
      call<RzpAccount>(
        keys,
        "POST",
        "/v2/accounts",
        {
          type: "route",
          tnc_accepted: true,
          reference_id: a.reference_id,
          legal_business_name: a.legal_business_name,
          business_type: a.business_type,
          email: a.email,
          phone: a.phone,
          ...(a.legal_info ? { legal_info: a.legal_info } : {}),
          ...(a.notes ? { notes: a.notes } : {}),
          settlement_accounts: [
            a.settlement.method === "upi"
              ? { method: "upi", upi: { vpa: a.settlement.vpa, beneficiary_name: a.settlement.beneficiary_name, currency: "INR", is_default: true } }
              : { method: "bank_account", bank_account: { account_number: a.settlement.account_number, beneficiary_name: a.settlement.beneficiary_name, code_type: "ifsc", code: a.settlement.ifsc, currency: "INR", is_default: true } },
          ],
        },
        { idempotencyKey },
      ),
    fetchAccount: (id: string) => call<RzpAccount>(keys, "GET", `/v2/accounts/${encodeURIComponent(id)}`),
    fetchProduct: (accountId: string, productId: string) => call<RzpProductConfig>(keys, "GET", `/v2/accounts/${encodeURIComponent(accountId)}/products/${encodeURIComponent(productId)}`),
    createOrder: (o: { amount: number; currency: string; receipt: string; notes: Record<string, string> }) => call<RzpOrder>(keys, "POST", "/v1/orders", { ...o, payment_capture: 1 }),
    fetchPayment: (id: string) => call<RzpPayment>(keys, "GET", `/v1/payments/${encodeURIComponent(id)}`),
    orderPayments: (orderId: string) => call<List<RzpPayment>>(keys, "GET", `/v1/orders/${encodeURIComponent(orderId)}/payments`),
    refund: (paymentId: string, b: { amount: number; reverse_all?: boolean; notes?: Record<string, string> }, idempotencyKey?: string) => call<RzpRefund>(keys, "POST", `/v1/payments/${encodeURIComponent(paymentId)}/refund`, b, { idempotencyKey }),
    createTransfer: (paymentId: string, t: { account: string; amount: number; notes: Record<string, string>; on_hold: boolean; on_hold_until?: number }) =>
      call<List<RzpTransfer>>(keys, "POST", `/v1/payments/${encodeURIComponent(paymentId)}/transfers`, { transfers: [{ ...t, currency: "INR" }] }),
    paymentTransfers: (paymentId: string) => call<List<RzpTransfer>>(keys, "GET", `/v1/payments/${encodeURIComponent(paymentId)}/transfers`),
    fetchTransfer: (id: string) => call<RzpTransfer>(keys, "GET", `/v1/transfers/${encodeURIComponent(id)}`),
    holdTransfer: (id: string, onHold: boolean, until?: number | null) => call<RzpTransfer>(keys, "PATCH", `/v1/transfers/${encodeURIComponent(id)}`, { on_hold: onHold, ...(onHold && until ? { on_hold_until: until } : {}) }),
    fetchDispute: (id: string) => call<RzpDispute>(keys, "GET", `/v1/disputes/${encodeURIComponent(id)}`),
    reverseTransfer: (id: string, amount: number) => call<RzpReversal>(keys, "POST", `/v1/transfers/${encodeURIComponent(id)}/reversals`, { amount }),
  };
}
export type Rzp = ReturnType<typeof rzp>;
