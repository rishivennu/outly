import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { assertInboxWrite, getInboxItem, sendInboxReply, viewsFor } from "@/lib/agent/community";

export const dynamic = "force-dynamic";

const Body = z.object({ text: z.string().trim().min(1).max(2000), confirmResend: z.boolean().optional() });

const STATUS: Record<string, number> = { NOT_FOUND: 404, VALIDATION: 400, DUPLICATE: 409, ALREADY_ANSWERING: 409, WINDOW_CLOSED: 409, CHANGED: 409, UNCONFIRMED: 409 };
const BY_OUTCOME: Record<string, number> = { rate_limited: 429, out_of_credits: 402, permission_required: 403, not_supported: 409, unknown: 502, failed: 502 };

/** R1410: the creator sends their reply (the draft as is, or edited) to one comment or DM. */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => {
    await assertInboxWrite(user, { agentWorks: false });
    const { text, confirmResend } = Body.parse(await req.json());
    const id = String(params.id).slice(0, 64);
    await getInboxItem(user.id, id, user.scope);
    const r = await sendInboxReply({ ownerId: user.id, actorId: realUserId(user), scope: user.scope, inboxItemId: id, text, source: "creator", confirmResend: confirmResend === true });
    if (r.outcome !== "ok") {
      const status = (r.code && STATUS[r.code]) || BY_OUTCOME[r.outcome] || 502;
      throw new HttpError(status, r.message, r.code ?? "FAILED", r.retryAfterMs ? { retryAfter: Math.ceil(r.retryAfterMs / 1000) } : undefined);
    }
    const [item] = await viewsFor(user.id, [await getInboxItem(user.id, id, user.scope)]);
    return json({ item, practice: r.practice }, { headers: { "Cache-Control": "no-store" } });
  },
  { limit: [30, 60_000] },
);
