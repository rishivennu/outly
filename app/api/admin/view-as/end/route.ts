import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, HttpError, json } from "@/lib/http";
import { getAdmin } from "@/lib/admin/auth";
import { endViewAs } from "@/lib/view-as";

export const dynamic = "force-dynamic";

/**
 * R1459: stop viewing as a creator. Works without a live admin session too (it only removes the cookie), so a
 * View as left behind after signing out of the admin console can always be cleared. POST from the banner's form or
 * the console; GET when the 30 minutes run out. Both land back on Admin, Users at that person.
 */
async function end(req: NextRequest, wantsJson: boolean, audit = true) {
  const u = await endViewAs(await getAdmin(), audit);
  const to = u ? `/admin/users?q=${encodeURIComponent(u.email)}` : "/admin/users";
  if (wantsJson) return json({ ok: true, to });
  return NextResponse.redirect(new URL(to, req.url), 303);
}

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
  return end(req, (req.headers.get("content-type") ?? "").includes("application/json"));
}

/** The studio clearing a cookie that no longer holds. Only from this site (a link elsewhere changes nothing), no audit row. */
export async function GET(req: NextRequest) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return NextResponse.redirect(new URL("/admin/users", req.url), 303);
  return end(req, false, false);
}
