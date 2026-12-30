import { json, route } from "@/lib/http";
import { liveTotals } from "@/lib/live/review";
import { pickInScope, readPick } from "@/lib/accounts-bar-core";

export const dynamic = "force-dynamic";

/** Polled by the live views counter about every 30 s while the tab is visible. R1624: ?account=id,id: the profiles picked. */
export const GET = route(async (req, { user }) => json(await liveTotals(user.id, pickInScope(readPick(req.nextUrl.searchParams.get("account")), user.scope)), { headers: { "cache-control": "no-store" } }), { limit: [40, 60_000] });
