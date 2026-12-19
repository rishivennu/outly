import { z } from "zod";
import { json, route } from "@/lib/http";
import { bookedPosts } from "@/lib/slots-server";

export const dynamic = "force-dynamic";

const PostId = z.string().cuid();

/** R1534: the posts already going out in the next three weeks, for Launch's picker. ?exclude=<postId> leaves out the post being booked. */
export const GET = route(
  async (req, { user }) => {
    const id = PostId.safeParse(req.nextUrl.searchParams.get("exclude"));
    return json({ posts: await bookedPosts(user, new Date(), id.success ? id.data : null) }, { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [60, 60_000] },
);
