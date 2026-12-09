import { z } from "zod";
import { json, route } from "@/lib/http";
import { nextSlotFor } from "@/lib/slots-server";

export const dynamic = "force-dynamic";

const PostId = z.string().cuid();

/** R1421: the earliest open queue slot. ?exclude=<postId> leaves the post being booked out of the taken times. */
export const GET = route(
  async (req, { user }) => {
    const id = PostId.safeParse(req.nextUrl.searchParams.get("exclude"));
    const exclude = id.success ? id.data : null;
    return json(await nextSlotFor(user, new Date(), exclude), { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [60, 60_000] },
);
