import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { PLATFORMS } from "@/lib/domain";
import { accountStates, loadBatches, loadRangePage, loadSearch, loadSummary, loadUnscheduled, loadUpcoming, SEARCH_CURSOR } from "@/lib/calendar/load";
import { DRAFTS_PAGE, UPCOMING_PAGE, validRange } from "@/lib/calendar/range";
import { ACCOUNT_LIST, BATCH_ID, CAL_Q_MAX, CAL_STATUSES, SEARCH_PAGE, accountIdsOf, accountParam, cleanQ, pickOnly, type CalFilters } from "@/lib/calendar/filters";
import { ALL_PROFILES } from "@/lib/accounts-bar-core";

export const dynamic = "force-dynamic";

const cursor = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).nullish();
// R1558: the same search and filters on every post list, so a filtered Calendar never mixes in other posts.
const filters = {
  q: z.string().max(CAL_Q_MAX).optional(),
  platform: z.enum(PLATFORMS).optional(),
  account: z.string().regex(ACCOUNT_LIST).optional(),
  batch: z.string().regex(BATCH_ID).optional(),
  status: z.enum(CAL_STATUSES).optional(),
};
const query = z.discriminatedUnion("list", [
  z.object({ list: z.literal("range"), from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }), ...filters }),
  z.object({ list: z.literal("upcoming"), cursor, take: z.coerce.number().int().min(1).max(UPCOMING_PAGE).optional(), ...filters }),
  z.object({ list: z.literal("drafts"), cursor, take: z.coerce.number().int().min(1).max(DRAFTS_PAGE * 3).optional(), ...filters }),
  z.object({ list: z.literal("search"), cursor: z.string().max(70).regex(SEARCH_CURSOR).nullish(), take: z.coerce.number().int().min(1).max(SEARCH_PAGE).optional(), ...filters }),
  z.object({ list: z.literal("batches"), ...filters }),
  z.object({ list: z.literal("summary"), ...filters }),
]);
type F = { q?: string; platform?: CalFilters["platform"]; account?: string; batch?: string; status?: CalFilters["status"] };
const filtersOf = (q: F): CalFilters => ({ q: cleanQ(q.q), platform: q.platform ?? null, account: q.account && q.account !== ALL_PROFILES ? accountParam(accountIdsOf(q.account)) : null, batch: q.batch ?? null, status: q.status ?? null, ...(q.account === ALL_PROFILES ? { every: true as const } : {}) });

/**
 * P2: the calendar's reads, one visible window at a time. range = the days on screen (at most a 6-week month grid);
 * upcoming and drafts page with a cursor. R1558: search = every matching post, dated ones in time order then the
 * undated; batches = the Batch filter's choices; summary = the chips' counts. Always the signed-in studio's own
 * posts, through the same profile filter as the page.
 */
export const GET = route(
  async (req, { user }) => {
    const sp = new URL(req.url).searchParams;
    const q = query.parse({ ...Object.fromEntries(sp), list: sp.get("list") ?? "range" });
    const f = filtersOf(q);
    // R1624: both follow the profiles picked on the page, never its search or other filters.
    if (q.list === "batches") return json({ batches: await loadBatches(user, pickOnly(f)) });
    if (q.list === "summary") return json({ summary: await loadSummary(user, user.timezone, new Date(), pickOnly(f)) });
    const accounts = await accountStates(user.id, user.scope);
    if (q.list === "range") {
      const from = new Date(q.from);
      const to = new Date(q.to);
      if (!validRange(from, to)) throw new HttpError(400, "Pick a range of up to six weeks.", "RANGE");
      const { posts, truncated } = await loadRangePage(user, from, to, f);
      return json({ posts, nextCursor: null, accounts, truncated });
    }
    if (q.list === "search") return json({ ...(await loadSearch(user, f, q.cursor ?? null, q.take)), accounts });
    const page = q.list === "upcoming" ? await loadUpcoming(user, q.cursor ?? null, q.take, new Date(), f) : await loadUnscheduled(user, q.cursor ?? null, q.take, f);
    return json({ ...page, accounts });
  },
  { limit: [240, 60_000] },
);
