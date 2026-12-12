import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { deleteJob, jobDetail } from "@/lib/clipper/jobs";

export const dynamic = "force-dynamic";

/** R1321: one job with its source media, transcript (cues), ranked candidates and clips. Owner-scoped. */
/** `?transcript=1` includes the subtitle lines (the editor needs them once); polling leaves them out. */
export const GET = route(async (req, { user, params }) => json(await jobDetail(user.id, params.id, { transcript: new URL(req.url).searchParams.get("transcript") === "1" }), { headers: { "cache-control": "private, no-store" } }), { limit: [240, 60_000] });

/**
 * R1476: delete the video from Clipper history. Its clips go to Trash with their files; published clips and clips
 * with a post stay (`job` is then the video with just those, else null). Refused while it is still being worked on.
 */
export const DELETE = route(async (_req, { user, params }) => json(await deleteJob(user.id, params.id, { id: realUserId(user), role: user.role })), { limit: [30, 60_000] });
