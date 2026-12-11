import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { isBotAgent, isHttpsUrl } from "@/lib/auto-replies/core";

export const dynamic = "force-dynamic";

/**
 * R1455: the button in an auto-reply message opens this link, which counts the tap and sends the person on to the
 * address the creator saved on the rule (https only). Link previews and bots are not counted. No session: the person
 * tapping is not an Outlly member. An unknown link goes to the home page. A tap counts once an hour per message (a
 * second tap, or a browser opening it twice, is the same person), and one address may open 120 links a minute.
 */
export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const home = new URL("/", env.APP_URL);
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return NextResponse.redirect(home, 302);
  if (!rateLimit(`ar-go:${clientIp(req)}`, 120, 60_000).ok) return new NextResponse("Too many requests. Try again in a minute.", { status: 429, headers: { "retry-after": "60", "cache-control": "no-store" } });
  const hit = await db.ruleHit.findUnique({ where: { id }, select: { rule: { select: { buttonUrl: true } } } }).catch(() => null);
  const to = hit?.rule.buttonUrl && isHttpsUrl(hit.rule.buttonUrl) ? hit.rule.buttonUrl : null;
  if (!to) return NextResponse.redirect(home, 302);
  if (req.method === "GET" && !isBotAgent(req.headers.get("user-agent"))) {
    const now = new Date();
    await db.ruleHit.updateMany({ where: { id, OR: [{ clickedAt: null }, { clickedAt: { lt: new Date(now.getTime() - 3600_000) } }] }, data: { clicks: { increment: 1 }, clickedAt: now } }).catch(() => null);
  }
  return new NextResponse(null, { status: 302, headers: { location: to, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex" } });
}
