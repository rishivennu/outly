/**
 * R1597 an in-memory Razorpay (Route, orders, payments, transfers, reversals, refunds) behind globalThis.fetch.
 * Tests drive Razorpay's side through `rz.*` (pay, settle, activate...) and inject failures with `rz.fail`.
 * Only https://api.razorpay.com is faked; any other URL goes to the real fetch the test file saved.
 */
import { createHmac, randomBytes } from "node:crypto";

const BASE = "https://api.razorpay.com";
const id = (p: string) => `${p}_${randomBytes(7).toString("hex")}`;

export type FakeFail = { method: string; path: RegExp; times?: number; status?: number; code?: string; description?: string; field?: string; timeout?: boolean; afterApply?: boolean };

export function makeRazorpay(realFetch: typeof fetch) {
  const s = {
    accounts: new Map<string, any>(),
    products: new Map<string, any>(),
    orders: new Map<string, any>(),
    payments: new Map<string, any>(),
    transfers: new Map<string, any>(),
    reversals: [] as any[],
    refunds: [] as any[],
    disputes: new Map<string, any>(),
    idem: new Map<string, { body: string; res: any }>(),
    log: [] as { method: string; path: string; body: any; auth: string }[],
    fails: [] as FakeFail[],
    /** Linked account balance not yet settled, in paise: reversals beyond it fail like Razorpay's. */
    balance: new Map<string, number>(),
  };
  const err = (status: number, description: string, code = "BAD_REQUEST_ERROR", field = "") => Response.json({ error: { code, description, field } }, { status });

  async function handle(method: string, path: string, body: any, headers: Record<string, string>): Promise<Response> {
    let m: RegExpExecArray | null;
    if (path === "/v2/accounts" && method === "POST") {
      const key = headers["idempotency-key"] ?? "";
      const raw = JSON.stringify(body);
      const hit = key ? s.idem.get(key) : undefined;
      if (hit) return hit.body === raw ? Response.json(hit.res) : err(409, "Idempotency key reused with a different body");
      if (!body.tnc_accepted) return err(400, "tnc_accepted is required");
      if (!Array.isArray(body.settlement_accounts) || body.settlement_accounts.length !== 1) return err(400, "Send exactly one entry in settlement_accounts.");
      const sa = body.settlement_accounts[0];
      if (sa.method === "upi" && !/@/.test(sa.upi?.vpa ?? "")) return err(400, "Invalid VPA. Please enter a valid Virtual Payment Address", "BAD_REQUEST_ERROR", "settlement_accounts[0].upi.vpa");
      const acc = id("acc");
      const prd = id("acc_prd");
      const product = { id: prd, entity: "product", product_name: "route", activation_status: "under_review", requirements: [], active_configuration: { settlement_accounts: [{ method: sa.method, verification_status: "pending" }] } };
      s.products.set(prd, { ...product, account: acc });
      const res = { id: acc, entity: "linked_account", type: "route", reference_id: body.reference_id, status: "created", business_type: body.business_type, legal_business_name: body.legal_business_name, email: body.email, phone: body.phone, product_config: product, created_at: Math.floor(Date.now() / 1000) - 25 * 3600 };
      s.accounts.set(acc, { ...res, body });
      if (key) s.idem.set(key, { body: raw, res });
      return Response.json(res);
    }
    if ((m = /^\/v2\/accounts\/([\w]+)\/products\/([\w]+)$/.exec(path)) && method === "GET") {
      const p = s.products.get(m[2]);
      if (!p || p.account !== m[1]) return err(404, "not found", "NOT_FOUND");
      const { account: _a, ...rest } = p;
      return Response.json(rest);
    }
    if ((m = /^\/v2\/accounts\/([\w]+)$/.exec(path)) && method === "GET") {
      const a = s.accounts.get(m[1]);
      if (!a) return err(404, "The id provided does not exist", "BAD_REQUEST_ERROR");
      const { body: _b, ...rest } = a;
      return Response.json(rest);
    }
    if (path === "/v1/orders" && method === "POST") {
      const o = { id: id("order"), entity: "order", amount: body.amount, currency: body.currency, receipt: body.receipt, notes: body.notes, status: "created", payment_capture: body.payment_capture };
      s.orders.set(o.id, o);
      return Response.json(o);
    }
    if ((m = /^\/v1\/orders\/([\w]+)\/payments$/.exec(path))) return Response.json({ items: [...s.payments.values()].filter((p) => p.order_id === m![1]) });
    if ((m = /^\/v1\/payments\/([\w]+)\/refund$/.exec(path)) && method === "POST") {
      const p = s.payments.get(m[1]);
      if (!p) return err(400, "The id provided does not exist");
      const amount = body.amount ?? p.amount - p.amount_refunded;
      if (amount + p.amount_refunded > p.amount) return err(400, "The refund amount provided is greater than amount captured");
      if (body.reverse_all) {
        for (const t of [...s.transfers.values()].filter((t) => t.source === p.id && t.status === "processed")) {
          const left = t.amount - t.amount_reversed;
          if ((s.balance.get(t.recipient) ?? left) < left) return err(400, "Linked account does not have sufficient balance to process reversal");
          reverse(t, left);
        }
      }
      p.amount_refunded += amount;
      p.refund_status = p.amount_refunded >= p.amount ? "full" : "partial";
      const r = { id: id("rfnd"), entity: "refund", payment_id: p.id, amount, status: "processed", notes: body.notes ?? {} };
      s.refunds.push(r);
      return Response.json(r);
    }
    if ((m = /^\/v1\/payments\/([\w]+)\/transfers$/.exec(path))) {
      const p = s.payments.get(m[1]);
      if (!p) return err(400, "The id provided does not exist");
      if (method === "GET") return Response.json({ entity: "collection", count: 0, items: [...s.transfers.values()].filter((t) => t.source === p.id) });
      if (p.status !== "captured") return err(400, "Payment is not captured");
      const items = (body.transfers ?? []).map((t: any) => {
        if (!s.accounts.has(t.account)) throw Object.assign(new Error("acc"), { res: err(400, "The account id is invalid", "BAD_REQUEST_ERROR", "account") });
        const row = { id: id("trf"), entity: "transfer", status: "created", source: p.id, recipient: t.account, amount: t.amount, currency: t.currency, amount_reversed: 0, notes: t.notes ?? {}, on_hold: !!t.on_hold, on_hold_until: t.on_hold_until ?? null, settlement_status: null, recipient_settlement_id: null, created_at: Math.floor(Date.now() / 1000), error: { code: null, description: null, reason: null } };
        s.transfers.set(row.id, row);
        s.balance.set(t.account, (s.balance.get(t.account) ?? 0) + t.amount);
        return row;
      });
      return Response.json({ entity: "collection", count: items.length, items });
    }
    if ((m = /^\/v1\/payments\/([\w]+)$/.exec(path)) && method === "GET") {
      const p = s.payments.get(m[1]);
      return p ? Response.json(p) : err(400, "The id provided does not exist");
    }
    if ((m = /^\/v1\/disputes\/([\w]+)$/.exec(path)) && method === "GET") {
      const d = s.disputes.get(m[1]);
      return d ? Response.json(d) : err(400, "The id provided does not exist");
    }
    if ((m = /^\/v1\/transfers\/([\w]+)\/reversals$/.exec(path)) && method === "POST") {
      const t = s.transfers.get(m[1]);
      if (!t) return err(400, "The id provided does not exist");
      const amount = body.amount ?? t.amount - t.amount_reversed;
      if (amount > t.amount - t.amount_reversed) return err(400, "The reversal amount provided is greater than amount transferred");
      if ((s.balance.get(t.recipient) ?? 0) < amount) return err(400, "Linked account does not have sufficient balance to process reversal");
      return Response.json(reverse(t, amount));
    }
    if ((m = /^\/v1\/transfers\/([\w]+)$/.exec(path))) {
      const t = s.transfers.get(m[1]);
      if (!t) return err(400, "The id provided does not exist");
      if (method === "PATCH") {
        if (t.settlement_status === "settled") return err(400, "Transfer already settled");
        t.on_hold = !!body.on_hold;
        t.on_hold_until = body.on_hold ? body.on_hold_until ?? null : null;
        if (t.status === "processed") t.settlement_status = t.on_hold ? "on_hold" : "pending";
      }
      return Response.json(t);
    }
    return err(500, `unhandled ${method} ${path}`, "SERVER_ERROR");
  }

  function reverse(t: any, amount: number) {
    t.amount_reversed += amount;
    t.status = t.amount_reversed >= t.amount ? "reversed" : "partially_reversed";
    s.balance.set(t.recipient, (s.balance.get(t.recipient) ?? 0) - amount);
    const r = { id: id("rvrsl"), entity: "reversal", transfer_id: t.id, amount, currency: "INR", created_at: Math.floor(Date.now() / 1000) };
    s.reversals.push(r);
    return r;
  }

  const fake = (async (input: any, init: any = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(BASE)) return realFetch(input, init);
    const path = url.slice(BASE.length).split("?")[0];
    const method = String(init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init?.headers ?? {})) headers[k.toLowerCase()] = String(v);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    s.log.push({ method, path, body, auth: headers.authorization ?? "" });
    const f = s.fails.find((x) => x.method === method && x.path.test(path) && (x.times ?? 1) > 0);
    if (f && !f.afterApply) {
      f.times = (f.times ?? 1) - 1;
      if (f.timeout) throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
      return err(f.status ?? 400, f.description ?? "failed", f.code ?? "BAD_REQUEST_ERROR", f.field ?? "");
    }
    let res: Response;
    try {
      res = await handle(method, path, body, headers);
    } catch (e: any) {
      if (e?.res) return e.res;
      throw e;
    }
    if (f && f.afterApply) {
      // The call took effect at Razorpay but the answer was lost on the way back.
      f.times = (f.times ?? 1) - 1;
      throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
    }
    return res;
  }) as typeof fetch;

  const rz = {
    state: s,
    fetch: fake,
    fail: (f: FakeFail) => s.fails.push(f),
    calls: (method: string, path: RegExp) => s.log.filter((l) => l.method === method && path.test(l.path)).length,
    setRoute(acc: string, status: string, requirements: any[] = []) {
      const p = [...s.products.values()].find((x) => x.account === acc);
      if (!p) throw new Error("no product");
      p.activation_status = status;
      p.requirements = requirements;
      return { id: p.id, merchant_id: acc, activation_status: status };
    },
    /** A captured payment on an order, as Checkout.js would leave it. */
    pay(orderId: string, o: Record<string, unknown> = {}) {
      const ord = s.orders.get(orderId);
      if (!ord) throw new Error("no order");
      const p = { id: id("pay"), entity: "payment", amount: ord.amount, currency: ord.currency, status: "captured", order_id: ord.id, captured: true, method: "upi", email: "buyer@example.com", notes: ord.notes, fee: 118, tax: 18, amount_refunded: 0, refund_status: null, ...o };
      s.payments.set(p.id, p);
      ord.status = "paid";
      return p;
    },
    process(trf: string) {
      const t = s.transfers.get(trf);
      t.status = "processed";
      t.settlement_status = t.on_hold ? "on_hold" : "pending";
      return t;
    },
    settle(trf: string) {
      const t = s.transfers.get(trf);
      t.status = "processed";
      t.on_hold = false;
      t.settlement_status = "settled";
      t.recipient_settlement_id = id("setl");
      s.balance.set(t.recipient, (s.balance.get(t.recipient) ?? 0) - (t.amount - t.amount_reversed));
      return t;
    },
    /** Opens or moves a dispute on a payment; returns the entity a webhook would carry. */
    dispute(paymentId: string, status: string, disputeId?: string) {
      const p = s.payments.get(paymentId);
      if (!p) throw new Error("no payment");
      const d = (disputeId && s.disputes.get(disputeId)) || { id: id("disp"), entity: "dispute", payment_id: p.id, amount: p.amount, currency: p.currency, phase: "chargeback", respond_by: Math.floor(Date.now() / 1000) + 7 * 86400 };
      d.status = status;
      s.disputes.set(d.id, d);
      return d;
    },
    failTransfer(trf: string, description = "Insufficient balance in merchant account") {
      const t = s.transfers.get(trf);
      t.status = "failed";
      t.error = { code: "BAD_REQUEST_ERROR", description, reason: "insufficient_balance" };
      return t;
    },
  };
  return rz;
}

export function rzpSignature(secret: string, raw: string) {
  return createHmac("sha256", secret).update(raw).digest("hex");
}
export function checkoutSignature(secret: string, orderId: string, paymentId: string) {
  return createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
}
