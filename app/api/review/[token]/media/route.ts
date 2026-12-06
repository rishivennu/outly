import { route } from "@/lib/http";
import { reviewMediaKey } from "@/lib/review";
import { previewResponse } from "@/lib/media/preview";
import { partOf } from "@/lib/media/preview-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * R1387: the reviewer's view of the post's video and picture. The review token is the only credential (like the
 * review page itself), and it reaches that one post's media and nothing else.
 */
export const GET = route<{ params: { token: string } }>(
  async (req, { params }) => previewResponse(req, await reviewMediaKey(String(params.token ?? ""), partOf(req.nextUrl.searchParams.get("part")))),
  { auth: false, limit: [240, 60_000] },
);
