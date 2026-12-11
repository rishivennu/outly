import { HttpError, json, route } from "@/lib/http";
import { recentPosts } from "@/lib/auto-replies/store";

export const dynamic = "force-dynamic";

/** R1455: the account's newest Instagram posts and reels, for picking which post an auto-reply is for. */
export const GET = route(
  async (req, { user }) => {
    const account = req.nextUrl.searchParams.get("account")?.slice(0, 40) ?? "";
    if (!account) throw new HttpError(400, "Pick an account first.");
    return json({ posts: await recentPosts(user.id, account, user.scope) }, { headers: { "Cache-Control": "no-store" } });
  },
  { limit: [20, 60_000] },
);
