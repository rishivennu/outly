import { ImageResponse } from "next/og";
import { OG_SIZE } from "@/lib/marketing/meta";
import { CARD_CACHE, brandCard } from "@/lib/marketing/og-card-view";
import { getConfig } from "@/lib/settings";
import { money } from "@/lib/store/core";
import { publicProduct } from "@/lib/store/products";

/*
 * R1594 a product's share picture, /og/store/<slug>.png: its title and price on the brand card (index.png is the
 * store's own). Only a product on sale gets one; anything else is a 404. Drawn once and kept in memory for an hour,
 * like the blog's, so a made-up query string past the CDN costs nothing.
 */

export const dynamic = "force-dynamic";

const KEEP = 40;
const TTL_MS = 60 * 60 * 1000;
const drawn = new Map<string, { at: number; png: ArrayBuffer }>();

const png = (body: ArrayBuffer) => new Response(body, { headers: { "Content-Type": "image/png", "Cache-Control": CARD_CACHE } });

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug: name } = await ctx.params;
  const slug = /^[a-z0-9-]{1,60}\.png$/.test(name) ? name.slice(0, -4) : "";
  if (!slug) return new Response("Not found", { status: 404 });

  const hit = drawn.get(slug);
  if (hit && Date.now() - hit.at < TTL_MS) return png(hit.png);

  let card: { title: string; note: string; tag: string } | null = null;
  if (slug === "index") {
    const cfg = await getConfig("store").catch(() => null);
    if (cfg?.enabled) card = { title: "Guides and playbooks for creators", note: "Pay once, get the PDF by email in minutes. No account needed.", tag: "Outlly Store" };
  } else {
    const r = await publicProduct(slug).catch(() => null);
    if (r) card = { title: r.product.title, note: `${r.product.subtitle || r.product.summary}`.slice(0, 140), tag: `PDF · ${money(r.product.chargeMinor, r.product.currency)}` };
  }
  if (!card) return new Response("Not found", { status: 404 });

  const body = await new ImageResponse(brandCard(card), OG_SIZE).arrayBuffer();
  if (drawn.size >= KEEP) drawn.delete(drawn.keys().next().value as string);
  drawn.delete(slug);
  drawn.set(slug, { at: Date.now(), png: body });
  return png(body);
}
