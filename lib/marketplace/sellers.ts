/**
 * R1597 marketplace sellers: apply (Razorpay composite linked account), KYC status from Razorpay, admin actions and
 * the marketplace settings save. Full PAN and bank numbers go to Razorpay and are never stored.
 */
import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { getConfig, saveConfig } from "../settings";
import { adminEvent } from "../admin/route";
import { RESERVED_HANDLES } from "../handle-rules";
import { RESERVED_SLUGS } from "../store/core";
import type { Actor } from "../store/products";
import { COOLING_MS, ROUTE_STATUS_LABEL, configProblems, gate, mpKeys, sellerProblems, type KycEventView, type MarketplaceConfig, type MpGate, type MpKeys, type Page, type SellerStatus, type SellerView } from "./core";
import { RzpError, rzp, type RzpAccount, type RzpProductConfig } from "./razorpay";

export const SellerApplyInput = z.object({
  legalName: z.string().trim().min(2).max(120),
  displayName: z.string().trim().min(2).max(60),
  email: z.string().trim().toLowerCase().email().max(200),
  phone: z.string().trim().regex(/^\+?[0-9]{10,13}$/),
  stateCode: z.string().trim().regex(/^[A-Z]{2}$/),
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/).nullable().optional(),
  payout: z.discriminatedUnion("method", [
    z.object({ method: z.literal("bank_account"), accountNumber: z.string().trim().regex(/^[0-9]{6,20}$/), ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/), beneficiaryName: z.string().trim().min(2).max(120) }),
    z.object({ method: z.literal("upi"), vpa: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{2,64}@[a-z]{2,32}$/) }),
  ]),
  acceptTerms: z.literal(true),
  termsVersion: z.string().trim().min(1).max(40),
});
export type SellerApplyInputT = z.infer<typeof SellerApplyInput>;

export type MarketplaceState = { cfg: MarketplaceConfig; keys: MpKeys; gate: MpGate };

export async function marketplaceState(): Promise<MarketplaceState> {
  const [cfg, pay] = await Promise.all([getConfig("marketplace"), getConfig("payments")]);
  const keys = mpKeys(cfg, pay.razorpay);
  return { cfg, keys, gate: gate(cfg, keys) };
}

/** The keys of a given mode: an order or transfer is always read with the keys of the mode it was made in. */
export async function keysFor(mode: string): Promise<MpKeys> {
  const [cfg, pay] = await Promise.all([getConfig("marketplace"), getConfig("payments")]);
  return mpKeys({ ...cfg, mode: mode === "live" ? "live" : "test" }, pay.razorpay);
}

/** Every marketplace admin action lands in the audit log, like the store's. */
export async function mpAudit(actor: Actor, action: string, targetType: "marketplace_settings" | "seller" | "marketplace_order" | "marketplace_transfer", targetId: string | null, after?: unknown, before?: unknown) {
  await db.auditLog
    .create({ data: { actor: actor.login, actorRole: actor.role, action, targetType, targetId, before: before === undefined ? null : JSON.stringify(before).slice(0, 8000), after: after === undefined ? null : JSON.stringify(after).slice(0, 8000) } })
    .catch((e) => console.warn("[marketplace] audit", (e as Error).message));
}

const bps = z.number().int().min(0).max(10_000);
const secret = z.string().max(400).nullable();
const ConfigPatch = z
  .object({
    enabled: z.boolean(),
    sellerOnboarding: z.boolean(),
    checkout: z.boolean(),
    transfers: z.boolean(),
    mode: z.enum(["test", "live"]),
    test: z.object({ keyId: z.string().max(100), keySecret: secret, webhookSecret: secret }).partial().strict(),
    live: z.object({ webhookSecret: secret }).partial().strict(),
    commissionBps: bps,
    minCommissionMinor: z.number().int().min(0),
    holdDays: z.number().int().min(0),
    feeBearer: z.enum(["platform", "seller"]),
    minPriceMinor: z.number().int().min(0),
    maxPriceMinor: z.number().int().min(0),
    termsVersion: z.string().trim().min(1).max(40),
    tax: z.object({ gstOnCommission: z.boolean(), gstBps: bps, applyTds: z.boolean(), tdsBps: bps, tdsNoPanBps: bps, tdsExemptMinor: z.number().int().min(0), applyTcs: z.boolean(), tcsBps: bps, note: z.string().max(500) }).partial().strict(),
  })
  .partial()
  .strict();

const MONEY_KEYS = ["commissionBps", "minCommissionMinor", "feeBearer", "tax"] as const;

/** Applies the masked-form rule of saveConfig ("" keeps a secret, null clears it) to judge the result before saving. */
function preview(cur: MarketplaceConfig, p: z.infer<typeof ConfigPatch>): MarketplaceConfig {
  const keep = (now: string, v: string | null | undefined) => (v === undefined || v === "" ? now : v === null ? "" : v);
  return {
    ...cur,
    ...p,
    test: { keyId: p.test?.keyId ?? cur.test.keyId, keySecret: keep(cur.test.keySecret, p.test?.keySecret), webhookSecret: keep(cur.test.webhookSecret, p.test?.webhookSecret) },
    live: { webhookSecret: keep(cur.live.webhookSecret, p.live?.webhookSecret) },
    tax: { ...cur.tax, ...p.tax },
    routeProbe: p.mode && p.mode !== cur.mode ? { ok: false, at: "", accountId: "" } : cur.routeProbe,
  } as MarketplaceConfig;
}

export async function saveMarketplaceConfig(actor: Actor, patch: unknown): Promise<{ ok: true; cfg: MarketplaceConfig } | { ok: false; problems: string[] }> {
  const parsed = ConfigPatch.safeParse(patch);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join(".") || "settings"}: ${i.message}`) };
  const p = parsed.data;
  const { cfg: cur } = await marketplaceState();
  const next = preview(cur, p);
  const pay = await getConfig("payments");
  const problems = configProblems(next, mpKeys(next, pay.razorpay));
  if (problems.length) return { ok: false, problems };
  const moneyChanged = MONEY_KEYS.some((k) => JSON.stringify(next[k]) !== JSON.stringify(cur[k]));
  const saved = await saveConfig("marketplace", { ...p, routeProbe: next.routeProbe, version: moneyChanged ? cur.version + 1 : cur.version });
  const flags = (c: MarketplaceConfig) => ({ enabled: c.enabled, sellerOnboarding: c.sellerOnboarding, checkout: c.checkout, transfers: c.transfers, mode: c.mode, commissionBps: c.commissionBps, minCommissionMinor: c.minCommissionMinor, holdDays: c.holdDays, feeBearer: c.feeBearer, tax: c.tax, version: c.version });
  await mpAudit(actor, "marketplace.settings", "marketplace_settings", null, flags(saved), flags(cur));
  return { ok: true, cfg: saved };
}

/** Proves Route works with these keys: Razorpay must return the linked account. Recorded for the live-mode gate. */
export async function probeRoute(actor: Actor, accountId?: string): Promise<{ ok: boolean; detail: string }> {
  const { cfg, keys } = await marketplaceState();
  const id = accountId?.trim() || (await db.sellerProfile.findFirst({ where: { linkedAccountId: { not: null } }, orderBy: { createdAt: "asc" }, select: { linkedAccountId: true } }))?.linkedAccountId;
  if (!id || !/^acc_[A-Za-z0-9]{6,40}$/.test(id)) return { ok: false, detail: "Paste a linked account id (acc_...) from the Razorpay dashboard." };
  let out: { ok: boolean; detail: string };
  try {
    const a = await rzp(keys).fetchAccount(id);
    out = a?.id === id ? { ok: true, detail: `Razorpay returned ${id} (${a.status}).` } : { ok: false, detail: "Razorpay answered without that account." };
  } catch (e) {
    out = { ok: false, detail: e instanceof RzpError ? e.message : "Razorpay could not be reached." };
  }
  // A mode switch while the probe ran makes its answer about the wrong keys: keep the reset probe instead.
  if ((await getConfig("marketplace")).mode !== cfg.mode) return { ok: false, detail: "The mode changed while Route was being checked. Check again." };
  await saveConfig("marketplace", { routeProbe: { ok: out.ok, at: new Date().toISOString(), accountId: id } });
  await mpAudit(actor, "marketplace.route_probe", "marketplace_settings", null, { ...out, mode: cfg.mode, accountId: id });
  return out;
}

// ------------------------------------------------------------------ views

type Row = Awaited<ReturnType<typeof db.sellerProfile.findUniqueOrThrow>>;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const parseArr = (s: string) => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

export function sellerView(r: Row, now = Date.now()): SellerView {
  const problems = sellerProblems(r, now);
  return {
    id: r.id,
    userId: r.userId,
    handle: r.handle,
    displayName: r.displayName,
    legalName: r.legalName,
    businessType: r.businessType,
    email: r.email,
    phone: r.phone,
    stateCode: r.stateCode,
    gstin: r.gstin,
    panLast4: r.panLast4,
    bankLast4: r.bankLast4,
    payoutMethod: r.payoutMethod,
    status: r.status as SellerStatus,
    linkedAccountId: r.linkedAccountId,
    accountStatus: r.accountStatus,
    routeStatus: r.routeStatus,
    routeLabel: ROUTE_STATUS_LABEL[r.routeStatus] ?? r.routeStatus,
    requirements: parseArr(r.requirements),
    activatedAt: iso(r.activatedAt),
    transferableAt: iso(r.transferableAt),
    termsVersion: r.termsVersion,
    termsAcceptedAt: iso(r.termsAcceptedAt),
    suspendedReason: r.suspendedReason,
    payoutHold: r.payoutHold,
    error: r.error,
    ready: problems.length === 0,
    problems,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function sellerForUser(userId: string): Promise<SellerView | null> {
  const r = await db.sellerProfile.findUnique({ where: { userId } });
  return r ? sellerView(r) : null;
}
export async function sellerById(id: string): Promise<SellerView | null> {
  const r = await db.sellerProfile.findUnique({ where: { id } });
  return r ? sellerView(r) : null;
}
export async function sellerByHandle(handle: string): Promise<SellerView | null> {
  const h = handle.trim().toLowerCase();
  if (!h || h.length > 30) return null;
  const r = await db.sellerProfile.findUnique({ where: { handle: h } });
  return r ? sellerView(r) : null;
}

export async function sellerKycEvents(sellerId: string): Promise<KycEventView[]> {
  const rows = await db.sellerKycEvent.findMany({ where: { sellerId }, orderBy: { createdAt: "desc" }, take: 100 });
  return rows.map((e) => ({ id: e.id, source: e.source, event: e.event, fromStatus: e.fromStatus, toStatus: e.toStatus, requirements: parseArr(e.requirements), createdAt: e.createdAt.toISOString() }));
}

export async function listSellers(f: { status?: string; q?: string; cursor?: string; take?: number }): Promise<Page<SellerView>> {
  const take = Math.max(1, Math.min(100, f.take ?? 50));
  const q = (f.q ?? "").trim().toLowerCase().slice(0, 80);
  const rows = await db.sellerProfile.findMany({
    where: { ...(f.status ? { status: f.status } : {}), ...(q ? { OR: [{ handle: { contains: q } }, { email: { contains: q } }, { displayName: { contains: q } }, { linkedAccountId: q }] } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
  });
  return { rows: rows.slice(0, take).map((r) => sellerView(r)), nextCursor: rows.length > take ? rows[take - 1].id : null };
}

// ------------------------------------------------------------------ apply + KYC

const last4 = (s: string) => s.replace(/\s+/g, "").slice(-4);

async function handleProblem(handle: string): Promise<string | null> {
  if ((RESERVED_SLUGS as readonly string[]).includes(handle) || RESERVED_HANDLES.has(handle)) return "This @handle can't be used for a store. Change it in your profile first.";
  if (await db.digitalProduct.findUnique({ where: { slug: handle }, select: { id: true } })) return "This @handle matches an Outlly product link. Change it in your profile first.";
  return null;
}

/** Razorpay's answer into our row: only the fields it states. Writes a KYC event when the Route status moved. */
async function applyAccountState(s: Row, o: { account?: RzpAccount | null; product?: RzpProductConfig | null; source: "webhook" | "poll" | "admin" | "api"; event: string; rzpEventId?: string | null }): Promise<Row> {
  const prod = o.product ?? o.account?.product_config ?? null;
  const routeStatus = prod?.activation_status ?? s.routeStatus;
  const requirements = prod?.requirements ? JSON.stringify(prod.requirements).slice(0, 8000) : prod ? "[]" : s.requirements;
  const activated = routeStatus === "activated";
  const status = s.status === "applied" || s.status === "onboarding" ? (activated ? "active" : "onboarding") : s.status;
  const data = {
    ...(o.account ? { linkedAccountId: o.account.id, accountStatus: o.account.status ?? s.accountStatus } : {}),
    ...(prod?.id ? { productConfigId: prod.id } : {}),
    routeStatus,
    requirements,
    status,
    error: "",
    ...(activated && !s.activatedAt ? { activatedAt: new Date() } : {}),
  };
  const moved = routeStatus !== s.routeStatus || requirements !== s.requirements;
  const [row] = await db.$transaction([
    db.sellerProfile.update({ where: { id: s.id }, data }),
    ...(moved || o.rzpEventId
      ? [db.sellerKycEvent.create({ data: { sellerId: s.id, source: o.source, event: o.event.slice(0, 80), fromStatus: s.routeStatus, toStatus: routeStatus, requirements, rzpEventId: o.rzpEventId ?? null } })]
      : []),
  ]);
  if (routeStatus !== s.routeStatus && routeStatus) await import("../notify-moments").then((m) => m.payoutMoved(s.userId, s.id, routeStatus)).catch(() => {}); // R1623
  if (moved && routeStatus === "suspended") await adminEvent("payment_review", `Razorpay suspended a seller's payouts: @${s.handle}`, "New sales are refused. Check the seller in Admin > Marketplace.", "/admin/marketplace");
  return row;
}

export async function applyAsSeller(userId: string, input: SellerApplyInputT): Promise<SellerView> {
  const st = await marketplaceState();
  if (!st.gate.onboarding) throw new HttpError(503, "Seller sign-up isn't open yet.", "ONBOARDING_OFF");
  if (input.termsVersion !== st.cfg.termsVersion) throw new HttpError(409, "The seller terms were updated. Read them again, then submit.", "TERMS_CHANGED");
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, handle: true } });
  if (!user) throw new HttpError(404, "Sign in again.", "NOT_FOUND");
  if (!user.handle) throw new HttpError(409, "Pick your @handle in your profile first. It becomes your store's address.", "NO_HANDLE");
  const handle = user.handle.toLowerCase();
  const existing = await db.sellerProfile.findUnique({ where: { userId } });
  if (existing?.linkedAccountId) return sellerView(existing);
  if (existing && !["applied", "onboarding"].includes(existing.status)) throw new HttpError(409, "This seller account is closed.", "CLOSED");
  const why = await handleProblem(handle);
  if (why) throw new HttpError(409, why, "HANDLE_TAKEN");
  const taken = await db.sellerProfile.findUnique({ where: { handle }, select: { userId: true } });
  if (taken && taken.userId !== userId) throw new HttpError(409, "This @handle already has a store.", "HANDLE_TAKEN");

  const payout = input.payout;
  const fields = {
    handle,
    displayName: input.displayName,
    legalName: input.legalName,
    businessType: "individual",
    email: input.email,
    phone: input.phone,
    stateCode: input.stateCode,
    gstin: input.gstin ?? null,
    panLast4: last4(input.pan),
    bankLast4: payout.method === "upi" ? last4(payout.vpa.split("@")[0]) : last4(payout.accountNumber),
    payoutMethod: payout.method,
    termsVersion: input.termsVersion,
    termsAcceptedAt: new Date(),
    status: "onboarding",
  };
  // The linked account lives under this mode's keys; every later read of it uses the same keys (keysFor(mode)).
  const s = existing ? await db.sellerProfile.update({ where: { id: existing.id }, data: { ...fields, mode: st.cfg.mode } }) : await db.sellerProfile.create({ data: { userId, ...fields, mode: st.cfg.mode } });
  const body = {
    reference_id: s.id,
    legal_business_name: input.legalName,
    business_type: "individual",
    email: input.email,
    phone: input.phone,
    legal_info: { pan: input.pan, ...(input.gstin ? { gst: input.gstin } : {}) },
    settlement: payout.method === "upi" ? { method: "upi" as const, vpa: payout.vpa, beneficiary_name: input.legalName } : { method: "bank_account" as const, account_number: payout.accountNumber, ifsc: payout.ifsc, beneficiary_name: payout.beneficiaryName },
    notes: { outllySeller: s.id },
  };
  // Same body, same key: a retry after a lost answer gets Razorpay's cached result instead of a second account.
  const key = `mp-seller-${s.id}-${createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 24)}`;
  let acc: RzpAccount;
  try {
    acc = await rzp(st.keys).createAccount(body, key);
  } catch (e) {
    const err = e instanceof RzpError ? e : new RzpError(String(e), 0, "ERROR", true);
    await db.sellerProfile.update({ where: { id: s.id }, data: { error: (err.unknown ? "Razorpay did not answer. Submit again; the same details are safe to resend." : err.message).slice(0, 300) } });
    await db.sellerKycEvent.create({ data: { sellerId: s.id, source: "api", event: `create_failed:${err.code}`.slice(0, 80), fromStatus: s.routeStatus, toStatus: s.routeStatus, requirements: JSON.stringify([{ field_reference: err.field, description: err.message }]) } });
    throw new HttpError(err.unknown ? 502 : 422, err.unknown ? "Razorpay did not answer. Please submit again." : `Razorpay: ${err.message}`, err.unknown ? "RAZORPAY_UNKNOWN" : "RAZORPAY_REFUSED", err.field ? { field: err.field } : undefined);
  }
  if (!acc?.id) throw new HttpError(502, "Razorpay answered without an account. Please submit again.", "RAZORPAY_UNKNOWN");
  const createdAt = typeof (acc as any).created_at === "number" ? new Date((acc as any).created_at * 1000) : new Date();
  await db.sellerProfile.update({ where: { id: s.id }, data: { transferableAt: new Date(createdAt.getTime() + COOLING_MS) } });
  const row = await applyAccountState(await db.sellerProfile.findUniqueOrThrow({ where: { id: s.id } }), { account: acc, source: "api", event: "account.created" });
  return sellerView(row);
}

/** Asks Razorpay for the Route product's status now. */
export async function refreshSellerKyc(sellerId: string, source: "poll" | "admin" | "api", o: { event?: string; rzpEventId?: string | null } = {}): Promise<SellerView> {
  const s = await db.sellerProfile.findUnique({ where: { id: sellerId } });
  if (!s) throw new HttpError(404, "That seller doesn't exist.", "NOT_FOUND");
  if (!s.linkedAccountId) return sellerView(s);
  const st = await marketplaceState();
  // A seller's own "check again" calls Razorpay only while sign-up is open; admin, poll and webhook reads stay on.
  if (source === "api" && !o.event && !st.gate.onboarding) throw new HttpError(503, "Payout setup checks are paused while the marketplace is off.", "ONBOARDING_OFF");
  // Rows from before the account's mode was stored ("") are read with the current mode's keys, as they always were.
  const api = rzp(s.mode ? await keysFor(s.mode) : st.keys);
  let product: RzpProductConfig | null = null;
  let account: RzpAccount | null = null;
  try {
    if (s.productConfigId) product = await api.fetchProduct(s.linkedAccountId, s.productConfigId);
    else account = await api.fetchAccount(s.linkedAccountId);
  } catch (e) {
    if (source === "poll") return sellerView(s);
    throw e instanceof RzpError ? new HttpError(502, `Razorpay: ${e.message}`, "RAZORPAY") : e;
  }
  const row = await applyAccountState(s, { product, account, source: o.rzpEventId ? ("webhook" as const) : source, event: o.event ?? "refresh", rzpEventId: o.rzpEventId });
  return sellerView(row);
}

/** product.route.* and account.* webhooks: find the seller, then read the state back from Razorpay. */
export async function kycWebhook(event: string, ev: any, rzpEventId: string | null): Promise<{ status: "processed" | "ignored"; note: string }> {
  const p = ev?.payload ?? {};
  const acc = p.merchant_product?.entity?.merchant_id ?? p.account?.entity?.id ?? ev?.account_id;
  if (typeof acc !== "string" || !acc.startsWith("acc_")) return { status: "ignored", note: "no linked account" };
  const s = await db.sellerProfile.findUnique({ where: { linkedAccountId: acc } });
  if (!s) return { status: "ignored", note: "not a marketplace seller" };
  if (rzpEventId && (await db.sellerKycEvent.findUnique({ where: { rzpEventId }, select: { id: true } }))) return { status: "ignored", note: "duplicate" };
  const v = await refreshSellerKyc(s.id, "api", { event, rzpEventId });
  return { status: "processed", note: `${s.handle}: ${v.routeStatus}` };
}

/** Pending KYC, oldest first: the daily cron reads Razorpay for each. */
export async function pollPendingKyc(limit = 20): Promise<number> {
  const rows = await db.sellerProfile.findMany({ where: { linkedAccountId: { not: null }, routeStatus: { in: ["requested", "needs_clarification", "under_review", ""] }, status: { in: ["onboarding", "active"] } }, orderBy: { updatedAt: "asc" }, take: limit, select: { id: true } });
  for (const r of rows) await refreshSellerKyc(r.id, "poll").catch((e) => console.warn("[marketplace] kyc poll", (e as Error).message));
  return rows.length;
}

// ------------------------------------------------------------------ admin

export async function adminSetSellerStatus(actor: Actor, sellerId: string, to: "active" | "suspended" | "rejected" | "closed", reason: string): Promise<SellerView> {
  const s = await db.sellerProfile.findUnique({ where: { id: sellerId } });
  if (!s) throw new HttpError(404, "That seller doesn't exist.", "NOT_FOUND");
  const why = reason.trim().slice(0, 300);
  if (to !== "active" && !why) throw new HttpError(400, "Give a reason.", "VALIDATION");
  // "active" here means "lift the suspension": the Route status still decides whether they can sell.
  const status = to === "active" ? (s.routeStatus === "activated" ? "active" : "onboarding") : to;
  const row = await db.sellerProfile.update({ where: { id: s.id }, data: { status, suspendedReason: to === "active" ? "" : why } });
  const t = await import("./transfers");
  const held = to !== "active" ? await t.holdSellerTransfers(s.id, `seller ${to}`) : 0;
  const released = to === "active" && s.status === "suspended" && !s.payoutHold ? await t.releaseSellerTransfers(s.id) : 0;
  await mpAudit(actor, `marketplace.seller.${to}`, "seller", s.id, { status, reason: why, held, released }, { status: s.status });
  return sellerView(row);
}

export async function adminSetPayoutHold(actor: Actor, sellerId: string, hold: boolean, reason: string): Promise<SellerView> {
  const s = await db.sellerProfile.findUnique({ where: { id: sellerId } });
  if (!s) throw new HttpError(404, "That seller doesn't exist.", "NOT_FOUND");
  const row = await db.sellerProfile.update({ where: { id: s.id }, data: { payoutHold: hold } });
  const t = await import("./transfers");
  const held = hold ? await t.holdSellerTransfers(s.id, "payout hold") : 0;
  const released = !hold && s.payoutHold && row.status !== "suspended" ? await t.releaseSellerTransfers(s.id) : 0;
  await mpAudit(actor, hold ? "marketplace.seller.payout_hold" : "marketplace.seller.payout_release", "seller", s.id, { payoutHold: hold, reason: reason.slice(0, 300), held, released }, { payoutHold: s.payoutHold });
  return sellerView(row);
}
