import { json, route } from "@/lib/http";
import { moderateComment } from "@/lib/inbox";
import { inboxModerateSchema } from "@/lib/inbox-moderate";
import { setModeration } from "@/lib/inbox-state";
import { track } from "@/lib/analytics/activity";
import { realUserId } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** R1423: hide, unhide or delete a comment on the platform. Not a reply, so it never uses the weekly reply allowance. */
export const POST = route(
  async (req, { user }) => {
    const body = inboxModerateSchema.parse(await req.json());
    const done = await moderateComment(user.id, body.targetId, body.commentId, body.action, user.scope);
    // The platform already did it, so this answers 200 either way. Instagram and Threads keep the label only here:
    // one retry, then stateSaved:false so the creator hears it may show again after a refresh.
    const save = () => setModeration(user.id, done.accountId, body.commentId, body.action);
    const state = await save()
      .catch(save)
      .then(
        (s) => ({ ...s, stateSaved: true }),
        (e) => {
          console.error("[inbox] moderation state not saved", body.action, e);
          return { hidden: body.action === "hide", deleted: body.action === "delete", stateSaved: false };
        },
      );
    track("comment_managed", realUserId(user), { kind: body.action });
    return json({ commentId: body.commentId, accountId: done.accountId, practice: done.practice, ...state });
  },
  { limit: [60, 60_000] },
);
