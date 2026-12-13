import { HttpError, json, route } from "@/lib/http";
import { autoHideAction } from "@/lib/threads/auto-hide-core";
import { checkNow, listRules, saveRule, unhideOne } from "@/lib/threads/auto-hide";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
/** The same people who may hide a reply in the Inbox (lib/team/roles.ts refuses /api/inbox/moderate to editors). */
const EDITOR_NO = "Editors can't change auto hide. Ask the owner or a manager.";

/** R1481: auto hide of Threads replies, per connected Threads account. */
export const GET = route(async (_req, { user }) => json({ rules: await listRules(user.id, user.scope) }, { headers: NO_STORE }));

export const PATCH = route(
  async (req, { user }) => {
    if (user.role === "editor") throw new HttpError(403, EDITOR_NO, "FORBIDDEN");
    return json(await saveRule(user.id, await req.json(), user.scope), { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);

/** "Check now", or show one auto-hidden reply again. */
export const POST = route(
  async (req, { user }) => {
    if (user.role === "editor") throw new HttpError(403, EDITOR_NO, "FORBIDDEN");
    const body = autoHideAction.parse(await req.json());
    if (body.action === "check") return json(await checkNow(user.id, body.accountId, user.scope), { headers: NO_STORE });
    if (!body.replyId) throw new HttpError(400, "Pick a reply to show again.");
    return json(await unhideOne(user.id, body.accountId, body.replyId, user.scope), { headers: NO_STORE });
  },
  { limit: [10, 60_000] },
);
