import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { limitShared } from "@/lib/rate-limit";
import { db } from "@/lib/db";
import { checkClaimToken, claimLinkOwnerIsMember, clearFoundingCache, isProven, markEmailVerified } from "@/lib/founding";

export const dynamic = "force-dynamic";

/**
 * The link in the "claim your founding seat" email. The signed token is the credential (it works in any
 * browser, signed in or not), it proves the inbox, and then the seat is claimed if one is still open and
 * the account has paid for a plan (1067).
 */
export async function GET(req: NextRequest) {
  // 1067: the seat's note lives on Billing now (Home only carries the one-time invitation).
  // R1539: the plain confirm link an admin sends (for=email) lands on Settings with a plain note, not the founding card.
  const plain = req.nextUrl.searchParams.get("for") === "email";
  const go = (state: string) =>
    NextResponse.redirect(new URL(plain ? `/settings?email=${state === "claimed" || state === "already" || state === "confirmed" ? "confirmed" : state === "busy" ? "busy" : "expired"}` : `/billing?founding=${state}`, env.APP_URL), 303);
  // The first X-Forwarded-For entry is whatever the client typed, so rotating it dodged this limit: use the trusted hop.
  const ip = clientIp(req);
  if (!(await limitShared(`founding:verify:${ip}`, 20, 10 * 60_000)).ok) return go("busy");
  const t = req.nextUrl.searchParams.get("t") ?? "";
  const u = await checkClaimToken(t);
  // Links work once. Opened again (or a mail scanner got there first) by someone already seated: that's fine.
  if (!u) return go((await claimLinkOwnerIsMember(t)) ? "claimed" : "expired");
  const r = await markEmailVerified(u.id);
  clearFoundingCache();
  if (plain) {
    const now = await db.user.findUnique({ where: { id: u.id }, select: { email: true, emailVerifiedAt: true, emailVerifiedFor: true } });
    return go(now && isProven(now) ? "confirmed" : "busy");
  }
  return go(r.result === "claimed" || r.result === "already" ? "claimed" : r.result);
}
