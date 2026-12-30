import { HttpError, json, route } from "@/lib/http";
import { isPlatform } from "@/lib/domain";
import { parseScope } from "@/lib/intelligence/scope-core";
import { intelligenceAccounts } from "@/lib/intelligence/scope";
import { isObjective } from "@/lib/intelligence/core";
import { accountIdsForClient, getBrandProfile } from "@/lib/intelligence/memory";
import { overview } from "@/lib/intelligence/service";
import { CLIENT_KEY_MAX } from "@/components/intelligence/view-core";
import { entitlements } from "@/lib/billing/entitlements";
import { analyticsWindow, fitWindow } from "@/lib/billing/plan-rules";

export const dynamic = "force-dynamic";

/** The windows the dashboard offers. Anything else is a typed URL, not a choice the app can make. */
const DAYS = [7, 28, 90];

/**
 * R1236: the Content Intelligence read model. ?days= picks the window (28 by default) and ?objective= judges this
 * read against another objective without saving it. Member scope is respected through analyticsScope, so a member
 * only ever sees the accounts they may work on.
 * R1553: ?platform= reads every account of one platform this person may see (?account= wins when both are sent).
 * R1624: ?account= takes several ids, and "all" for every one of them whatever Home has picked.
 */
export const GET = route(
  async (req, { user }) => {
    const q = req.nextUrl.searchParams;
    const raw = q.get("days");
    const days = raw === null ? 28 : Number(raw);
    if (!DAYS.includes(days)) throw new HttpError(400, `Pick a window of ${DAYS.join(", ")} days.`, "BAD_DAYS");
    // R1388: never past the plan's analytics history (Free keeps 30 days, so 90 reads 28), like /api/dashboard.
    const { maxDays } = analyticsWindow(await entitlements(user.id), days);
    const span = fitWindow(DAYS, days, maxDays);
    const objective = q.get("objective");
    if (objective !== null && !isObjective(objective)) throw new HttpError(400, "Choose an objective: awareness, engagement, community, traffic, leads or sales.", "BAD_OBJECTIVE");
    // R1243: ?client= reads an agency client's brand profile for its objective. R1246: a client with accounts also
    // narrows the numbers to those accounts; one with none keeps the workspace's numbers and says so (clientAccounts 0).
    const client = q.get("client");
    let clientObjective: string | undefined;
    let clientIds: string[] | null = null;
    if (client) {
      if (user.role !== "owner") throw new HttpError(403, "Only the workspace owner can switch clients.", "OWNER_ONLY");
      if (client.length > CLIENT_KEY_MAX) throw new HttpError(400, "That client key is too long.", "BAD_CLIENT");
      const profile = await getBrandProfile(user.id, client);
      if (!profile) throw new HttpError(404, "That client profile no longer exists.", "NO_CLIENT");
      clientObjective = profile.objective;
      clientIds = (await accountIdsForClient(user.id, client)) ?? [];
    }
    const platform = q.get("platform");
    if (platform !== null && !isPlatform(platform)) throw new HttpError(400, "That platform is not one Outlly reads.", "BAD_PLATFORM");
    const scoped = await intelligenceAccounts(user, parseScope({ account: q.get("account"), platform }));
    // Picking an account the client does not own leaves nothing, and the dashboard shows that as an empty read.
    // `scoped` is user.scope itself only when nothing narrows this read, on this page or on Home.
    const own = clientIds?.length ? new Set(clientIds) : null;
    const accountIds = own ? (scoped ? scoped.filter((id) => own.has(id)) : [...own]) : scoped;
    // R1249: a client read stores and reads its recommendations under the client's scopeKey, never the workspace's "".
    const data = await overview(user, { days: span, objective: objective ?? clientObjective, accountIds, scopeKey: client ?? "", narrowed: scoped !== user.scope });
    const body = clientIds ? { ...data, maxDays, clientAccounts: clientIds.length } : { ...data, maxDays };
    return json(body, { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [60, 60_000] },
);
