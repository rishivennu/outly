import { ImageResponse } from "next/og";
import { getPublished } from "@/lib/blog/public";
import { OG_SIZE } from "@/lib/marketing/meta";
import { CARD_CACHE, brandCard } from "@/lib/marketing/og-card-view";

/*
 * R1367: a blog article's share picture, at /og/blog/<slug>.png: the article's own title on the brand card.
 * Articles had no picture at all, so a shared article was a bare link and its Article data had no image.
 *
 * Only a published article gets one; any other name is a 404. Articles live in the database, so this cannot be
 * built ahead like /og/<page>.png. To keep the cost flat, each picture is drawn once and the bytes are kept in
 * memory for an hour (at most KEEP articles, about 50 KB each): a request with a made-up query string, which
 * gets past the CDN, is then answered from memory instead of drawing again.
 */

export const dynamic = "force-dynamic";

const KEEP = 40;
const TTL_MS = 60 * 60 * 1000;
const drawn = new Map<string, { at: number; png: ArrayBuffer }>();

const png = (body: ArrayBuffer) => new Response(body, { headers: { "Content-Type": "image/png", "Cache-Control": CARD_CACHE } });

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug: name } = await ctx.params;
  const slug = /^[a-z0-9-]{1,120}\.png$/.test(name) ? name.slice(0, -4) : "";
  if (!slug) return new Response("Not found", { status: 404 });

  const hit = drawn.get(slug);
  if (hit && Date.now() - hit.at < TTL_MS) return png(hit.png);

  const post = await getPublished(slug).catch(() => null);
  if (!post) return new Response("Not found", { status: 404 });

  const body = await new ImageResponse(brandCard({ title: post.title, note: post.excerpt || post.metaDescription, tag: post.category || "Blog" }), OG_SIZE).arrayBuffer();
  if (drawn.size >= KEEP) drawn.delete(drawn.keys().next().value as string); // oldest first: a Map keeps insertion order
  drawn.delete(slug);
  drawn.set(slug, { at: Date.now(), png: body });
  return png(body);
}
