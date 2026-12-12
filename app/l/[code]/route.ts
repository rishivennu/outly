import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { tapShort } from "@/lib/short-links";
import { siteUrl } from "@/lib/site-url";
import { VIEW_AS_COOKIE } from "@/lib/view-as-words";

export const dynamic = "force-dynamic";

/**
 * R1458: a tracked short link, outlly.com/l/<code>. Counts the tap (people only, once per link per visitor per
 * 10 minutes) and sends the visitor on. No session: the visitor is not an Outlly member. Unknown, switched off or
 * turned off by an admin: the home page.
 */
export async function GET(req: NextRequest, props: { params: Promise<{ code: string }> }) {
  const { code } = await props.params;
  const headers = { "cache-control": "no-store", "referrer-policy": "strict-origin-when-cross-origin", "x-robots-tag": "noindex" };
  if (!rateLimit(`short-go:${clientIp(req)}`, 120, 60_000).ok) return new NextResponse("Too many requests. Try again in a minute.", { status: 429, headers: { "retry-after": "60", "cache-control": "no-store" } });
  // R1458 review: a HEAD (link checkers, mail scanners) or a browser prefetch is sent on but never counted.
  // R1459: nor an admin opening a creator's link while viewing as them.
  const ahead = !!req.cookies.get(VIEW_AS_COOKIE) || req.method === "HEAD" || /prefetch/i.test(req.headers.get("sec-purpose") ?? "") || req.headers.get("purpose") === "prefetch";
  const r = await tapShort(code.slice(0, 20), clientIp(req), ahead ? null : req.headers.get("user-agent")).catch(() => null);
  return new NextResponse(null, { status: 302, headers: { ...headers, location: r?.to ?? siteUrl() } });
}
