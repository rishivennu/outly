import { ImageResponse } from "next/og";
import { OG_SIZE, ogKey } from "@/lib/marketing/meta";
import { cardTitle } from "@/lib/marketing/og-card";
import { CARD_CACHE, brandCard } from "@/lib/marketing/og-card-view";
import { GROUP_LABEL, PUBLIC_PAGES, pageByOgKey } from "@/lib/marketing/page-registry";

/*
 * R1367: the share picture of every public page, at /og/<key>.png (lib/marketing/meta.ts ogImagePath).
 *
 * Until now only the home page had one, so a guide or a comparison pasted into WhatsApp, X, LinkedIn or Slack
 * showed a bare link. Each picture is the page's own headline on the brand card, read from the page list
 * (lib/marketing/page-registry.ts), so a picture cannot exist for a page that does not, and its words cannot
 * drift from the page. Built once at build time for exactly the listed pages; any other name is a 404, so nobody
 * can make the server draw pictures on demand. The middleware skips .png paths (config.matcher), so the picture
 * is public in waitlist mode too. Blog articles have their own route (app/og/blog/[slug]/route.tsx).
 */

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return PUBLIC_PAGES.map((p) => ({ name: `${ogKey(p.path)}.png` }));
}

export async function GET(_req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  const page = /^[a-z0-9-]{1,90}\.png$/.test(name) ? pageByOgKey(name.slice(0, -4)) : undefined;
  if (!page) return new Response("Not found", { status: 404 });
  return new ImageResponse(brandCard({ title: cardTitle(page), note: page.note, tag: GROUP_LABEL[page.group] }), { ...OG_SIZE, headers: { "Cache-Control": CARD_CACHE } });
}
