import { z } from "zod";
import { json, route } from "@/lib/http";
import { autoRepliesHome, createRule } from "@/lib/auto-replies/store";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// R1552: ?account= narrows the counts to one account in scope (see narrowScope), ?hits= reads up to 100 latest answers.
// Each is read on its own, so a bad ?hits= never drops the account; an account that is not listed reads as all of them,
// and the answer's `account` says which one was applied.
const Account = z.string().trim().min(1).max(40);
const Hits = z.coerce.number().int().min(1).max(100);

/** R1455: keyword auto-replies of this studio (rules, what they sent lately, who may use them). Editors read only. R1464: and the dashboard's day counts, in the creator's zone. */
export const GET = route(
  async (req, { user }) => {
    const a = Account.safeParse(req.nextUrl.searchParams.get("account") ?? undefined);
    const h = Hits.safeParse(req.nextUrl.searchParams.get("hits") ?? undefined);
    return json(await autoRepliesHome(user.id, user.scope, user.timezone, { account: a.success ? a.data : null, hits: h.success ? h.data : undefined }), { headers: NO_STORE });
  },
  { limit: [60, 60_000] },
);

export const POST = route(
  async (req, { user }) => {
    const rule = await createRule(user.id, await req.json(), user.scope);
    return json({ rule }, { status: 201, headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
