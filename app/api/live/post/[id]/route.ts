import { json, route } from "@/lib/http";
import { postDetail } from "@/lib/live-counts/board";
import { readSoon } from "@/lib/live-counts/now";
import { sawWatcher } from "@/lib/live-counts/watch";

export const dynamic = "force-dynamic";

/**
 * R1629 Outlly Live: one post's screen (its line, the last hour and day, the account's usual, its milestones). Opening
 * it also asks for a read when the numbers are older than four minutes; the answer does not wait for that read, it
 * arrives on the stream like any other.
 */
export const GET = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    const id = params.id.slice(0, 40);
    const detail = await postDetail(user, id); // 404 unless it is this person's to see
    sawWatcher(user.id, id);
    void readSoon(id);
    return json(detail, { headers: { "cache-control": "no-store" } });
  },
  { limit: [40, 60_000] },
);
