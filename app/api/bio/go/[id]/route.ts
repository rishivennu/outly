import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { tapTarget } from "@/lib/bio";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

/**
 * R1457: a button on a link-in-bio page. Counts the tap (people only, once per button per visitor per 10 minutes) and
 * sends the visitor on. No session: visitors are not Outlly members. An unknown button goes to the home page.
 */
export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const headers = { "cache-control": "no-store", "referrer-policy": "strict-origin-when-cross-origin", "x-robots-tag": "noindex" };
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return new NextResponse(null, { status: 302, headers: { ...headers, location: siteUrl() } });
  if (!rateLimit(`bio-go:${clientIp(req)}`, 120, 60_000).ok) return new NextResponse("Too many requests. Try again in a minute.", { status: 429, headers: { "retry-after": "60", "cache-control": "no-store" } });
  const r = await tapTarget(id, clientIp(req), req.headers.get("user-agent")).catch(() => null);
  return new NextResponse(null, { status: 302, headers: { ...headers, location: r?.to ?? siteUrl() } });
}
