import { type NextRequest } from "next/server";
import { z } from "zod";
import { assertSameOrigin, clientIp, HttpError, json } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { completeAdminSignIn } from "@/lib/admin/two-factor";

const Body = z.object({ code: z.string().trim().min(1).max(40) });

/** R1521: second step of the admin sign-in. Needs the halfway cookie a right password set in /api/admin/login. */
export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
  } catch {
    return json({ error: "Blocked." }, { status: 403 });
  }
  const rl = rateLimit(`admin-2fa-ip:${clientIp(req)}`, 10, 15 * 60_000);
  if (!rl.ok) return json({ error: `Too many attempts. Try again in ${Math.ceil(rl.retryAfter / 60)} min.`, code: "RATE_LIMITED" }, { status: 429 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return json({ error: "Enter the 6-digit code from your authenticator app." }, { status: 400 });
  try {
    const r = await completeAdminSignIn(p.data.code);
    return json({ ok: true, role: r.role, recoveryLeft: r.recoveryLeft });
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, { status: e.status });
    console.error("[admin] 2-step sign-in", e);
    return json({ error: "Something went wrong on our side. Try again." }, { status: 500 });
  }
}
