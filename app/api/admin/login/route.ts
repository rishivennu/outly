import { type NextRequest } from "next/server";
import { z } from "zod";
import { assertSameOrigin, clientIp, json } from "@/lib/http";
import { isLimited, rateLimit } from "@/lib/rate-limit";
import { verifyAdminLogin } from "@/lib/admin/auth";
import { beginAdminSignIn } from "@/lib/admin/two-factor";

const Body = z.object({ login: z.string().trim().min(1).max(60), password: z.string().min(1).max(200) });

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
  } catch {
    return json({ error: "Blocked." }, { status: 403 });
  }
  const ip = clientIp(req);
  // 6 attempts per 15 min per IP: a 4-digit PIN needs this, or it falls in minutes.
  const rl = rateLimit(`admin-login:${ip}`, 6, 15 * 60_000);
  if (!rl.ok) return json({ error: `Too many attempts. Try again in ${Math.ceil(rl.retryAfter / 60)} min.`, code: "RATE_LIMITED" }, { status: 429 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return json({ error: "Enter your admin login and password." }, { status: 400 });
  // Second limiter per login name, so a botnet rotating IPs still can't brute-force one account. R1520: only
  // wrong passwords count, so the real admin signing in never uses it up, and a stranger needs 20 misses to lock it.
  const userKey = `admin-login-user:${p.data.login.toLowerCase()}`;
  if (isLimited(userKey, 20, 60 * 60_000)) return json({ error: "This login is locked for a while after too many attempts. Try again later.", code: "RATE_LIMITED" }, { status: 429 });
  const a = await verifyAdminLogin(p.data.login, p.data.password);
  if (!a) {
    rateLimit(userKey, 20, 60 * 60_000);
    return json({ error: "That login and password don't match." }, { status: 401 });
  }
  // R1521: with two-step sign-in on, a right password only earns the 5-minute halfway cookie; the session comes from
  // /api/admin/login/verify once the code checks out.
  if ((await beginAdminSignIn(a)).twoFactor) return json({ twoFactor: true });
  return json({ ok: true, role: a.role });
}
