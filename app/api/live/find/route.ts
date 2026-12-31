import { json, route } from "@/lib/http";
import { findPosts } from "@/lib/live-counts/board";

export const dynamic = "force-dynamic";

/** R1629 Outlly Live: posts by words, for the ones older than the board's own list. */
export const GET = route(async (req, { user }) => json({ posts: await findPosts(user, req.nextUrl.searchParams.get("q") ?? "") }, { headers: { "cache-control": "no-store" } }), { limit: [30, 60_000] });
