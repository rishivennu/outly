import "server-only";
import { db } from "../db";
import type { PaymentConfig } from "../settings";
import { dodo } from "./providers";
import { cartProduct, dodoCacheKey, dodoVerdict, parseProductCache, productKey, productMatches, type DodoProductRef, type OurDodoPayment } from "./dodo-core";

async function readCache(mode: string) {
  const row = await db.setting.findUnique({ where: { key: dodoCacheKey(mode) } });
  return parseProductCache(row?.value);
}

/** Re-read just before writing, so a key another checkout added meanwhile is kept. Two racing creates both work. */
async function remember(mode: string, key: string, id: string) {
  const map = { ...(await readCache(mode)), [key]: id };
  const value = JSON.stringify(map);
  await db.setting.upsert({ where: { key: dodoCacheKey(mode) }, create: { key: dodoCacheKey(mode), value }, update: { value } });
}

/** The Dodo product for this exact price, made on first use and made again when the cached one is gone. */
export async function ensureDodoProduct(cfg: PaymentConfig, ref: DodoProductRef, currency: string, amountMinor: number): Promise<string> {
  const key = productKey(ref, currency, amountMinor);
  const hit = (await readCache(cfg.mode))[key];
  if (hit && (await dodo.product(cfg, hit))) return hit;
  const id = await dodo.createProduct(cfg, ref, currency, amountMinor);
  await remember(cfg.mode, key, id);
  return id;
}

/** What a Payment row bought, as the product it was charged through. Null when the row can't say. */
export async function productRefFor(p: { planId: string | null; purpose: string; interval: string; meta: string | null }): Promise<DodoProductRef | null> {
  if (p.purpose === "topup") {
    try {
      const m = JSON.parse(p.meta ?? "{}");
      return typeof m?.pack === "string" && m.pack ? { kind: "topup", ref: m.pack, cycle: "once", label: String(m.label ?? m.pack) } : null;
    } catch {
      return null;
    }
  }
  if (!p.planId) return null;
  const plan = await db.plan.findUnique({ where: { id: p.planId }, select: { slug: true, name: true } });
  return plan ? { kind: "plan", ref: plan.slug, cycle: p.interval === "year" ? "year" : "month", label: plan.name } : null;
}

/**
 * Was this product made by Outlly for exactly this payment's price? The cache answers first; a product the
 * cache has since replaced (a race, or a re-made archived one) is read from Dodo and must carry our key.
 */
export async function dodoProductOk(cfg: PaymentConfig, p: { planId: string | null; purpose: string; interval: string; meta: string | null; currency: string; amountMinor: number }, productId: string | null) {
  if (!productId) return false;
  const ref = await productRefFor(p);
  if (!ref) return false;
  const key = productKey(ref, p.currency, p.amountMinor);
  if ((await readCache(cfg.mode))[key] === productId) return true;
  const prod = await dodo.product(cfg, productId).catch(() => null);
  return productMatches(prod, key, p.currency, p.amountMinor);
}

/**
 * The one way a Dodo payment is judged: Dodo's own record of it (read with the server key), our row, and the
 * product it was charged through. Pending and failed come back as such; anything else that isn't ok is a mismatch.
 */
export async function judgeDodo(cfg: PaymentConfig, p: OurDodoPayment & { planId: string | null; purpose: string; interval: string; meta: string | null }, gatewayPaymentId: string) {
  const pay = await dodo.payment(cfg, gatewayPaymentId);
  const productId = cartProduct(pay);
  const ok = await dodoProductOk(cfg, p, productId);
  return { pay, verdict: dodoVerdict(p, pay, (id) => ok && id === productId) };
}
