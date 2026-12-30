import { randomUUID } from "node:crypto";
import { z } from "zod";
import { json, route } from "@/lib/http";
import { inboxReplySchema } from "@/lib/validation";
import { replyToComment } from "@/lib/inbox";
import { replyFailure, setCommentStates } from "@/lib/inbox-state";
import { reserveReply } from "@/lib/billing/entitlements";
import { PublisherError } from "@/lib/social/types";
import { track } from "@/lib/analytics/activity";
import { realUserId } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** R1624: the account the reply was written for. Older clients do not send it. */
const bodySchema = inboxReplySchema.extend({ accountId: z.string().min(1).max(64).optional() });

export const POST = route(
  async (req, { user }) => {
    const body = bodySchema.parse(await req.json());
    // The slot is held before sending (so two replies at once can't both take the last one) and given back on failure.
    const slot = await reserveReply(user.id, `${body.commentId}:${randomUUID()}`);
    let reply: Awaited<ReturnType<typeof replyToComment>>;
    try {
      reply = await replyToComment(user.id, body.targetId, body.commentId, body.text, user.scope, body.rootId ?? null, body.accountId ?? null);
    } catch (err) {
      await slot.release();
      // 1258: the creator sees a plain sentence; the platform's own words go to the log so a refusal can be traced.
      if (err instanceof PublisherError) {
        console.error("[inbox] reply refused", err.code, err.technical ?? err.message);
        throw replyFailure(err);
      }
      throw err;
    }
    // Answered means seen: the comment stops showing as unread.
    await setCommentStates(user.id, { items: [{ accountId: reply.accountId, itemId: body.rootId ?? body.commentId }], read: true }, user.scope).catch((e) => console.error("[inbox] mark read", e));
    // Practice accounts are for trying things out, so their replies don't use the weekly allowance.
    if (reply.practice) await slot.release();
    const left = slot.replyLimit > 0 ? (reply.practice ? Math.min(slot.replyLimit, slot.left + 1) : slot.left) : null;
    track("comment_managed", realUserId(user), { kind: "reply" });
    return json({ reply, repliesLeft: left }, { status: 201 });
  },
  { limit: [30, 60_000] },
);
