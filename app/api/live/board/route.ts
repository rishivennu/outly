import { json, route } from "@/lib/http";
import { liveBoard } from "@/lib/live-counts/board";
import { sawWatcher } from "@/lib/live-counts/watch";

export const dynamic = "force-dynamic";

/**
 * R1629 Outlly Live: the whole board, from the database only. Asked for on load, and every 30 s by a page that cannot
 * hold a stream. ?rev= the board the page already shows: the answer is then just "nothing new".
 */
export const GET = route(
  async (req, { user }) => {
    sawWatcher(user.id, req.nextUrl.searchParams.get("post")?.slice(0, 40) || null);
    const board = await liveBoard(user);
    const same = req.nextUrl.searchParams.get("rev") === board.rev;
    return json(same ? { rev: board.rev, at: board.at, same: true } : board, { headers: { "cache-control": "no-store" } });
  },
  { limit: [30, 60_000] },
);
