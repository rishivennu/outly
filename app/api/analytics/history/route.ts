import { json, route } from "@/lib/http";
import { accountHistory } from "@/lib/analytics/history";

export const dynamic = "force-dynamic";

/**
 * Recent posts on the connected Instagram and YouTube accounts in scope; ?account= narrows to one or several of them.
 * ?scope= is the key the page was drawn with: a different current scope answers 409, never another scope's posts.
 */
export const GET = route(
  async (req, { user }) => {
    const q = req.nextUrl.searchParams;
    return json(await accountHistory(user, q.get("account")?.slice(0, 6500) || null, { scope: q.get("scope")?.slice(0, 64) || null }), { headers: { "cache-control": "no-store" } });
  },
  { limit: [20, 60_000] },
);
