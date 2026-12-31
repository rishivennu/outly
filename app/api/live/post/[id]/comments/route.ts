import { json, route } from "@/lib/http";
import { ownedTarget } from "@/lib/live-counts/board";
import { latestComments } from "@/lib/inbox";

export const dynamic = "force-dynamic";

/** R1629 Outlly Live: the newest comments of one post, through the Inbox's reader and its one-minute copy. */
export const GET = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    const id = params.id.slice(0, 40);
    await ownedTarget(user, id);
    return json(await latestComments(user.id, id, user.scope), { headers: { "cache-control": "no-store" } });
  },
  { limit: [20, 60_000] },
);
