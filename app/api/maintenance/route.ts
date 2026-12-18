import { z } from "zod";
import { json, route } from "@/lib/http";
import { subscribe } from "@/lib/site";
import { isDisposableEmail } from "@/lib/disposable-email";
import { limitShared } from "@/lib/rate-limit";
import { getConfig } from "@/lib/settings";
import { publicStatus } from "@/lib/startup-config";

/**
 * Public. Middleware polls this (cached a few seconds per instance) to decide whether to show /maintenance.
 * 1113: the same answer for everyone, so Vercel's edge keeps it 5 s (and serves it stale for up to 30 s while
 * refreshing). Middleware then reads it from the nearest edge instead of the function region. Browsers don't cache it.
 * Perf: a cold function answers from the shared data cache (expired when an admin saves the switch), not the database.
 */
export async function GET() {
  return json(await publicStatus(), {
    // Not "no-store": Vercel's edge refuses to keep a no-store answer even with cdn-cache-control set (checked live
    // 1113: always MISS). max-age=0 + must-revalidate still makes browsers ask every time.
    headers: { "cache-control": "public, max-age=0, must-revalidate", "cdn-cache-control": "public, s-maxage=15, stale-while-revalidate=30" },
  });
}

const Body = z.object({ email: z.string().trim().toLowerCase().email("That email doesn't look right.").max(200) });

export const POST = route(async (req) => {
  const { email } = Body.parse(await req.json());
  // R1520: only while the site is actually down, no throwaway inboxes, and a site-wide daily cap, so a script
  // can't fill the list with addresses that bounce when the "back online" mail goes out.
  if (!(await getConfig("site")).maintenance || isDisposableEmail(email)) return json({ ok: true });
  if (!(await limitShared("maint-sub:all", 500, 86_400_000)).ok) return json({ ok: true });
  await subscribe(email);
  return json({ ok: true });
}, { auth: false, limit: [8, 60_000] });

export const dynamic = "force-dynamic";
