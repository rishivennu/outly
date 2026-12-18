import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { createYouTubeJob } from "@/lib/clipper/jobs";
import { fileOrigin } from "@/lib/workspaces-core";

export const dynamic = "force-dynamic";

const body = z.object({
  /** As pasted; createYouTubeJob reads it (and says in words what is wrong with it). */
  url: z.string().max(4096),
  settings: z.unknown().optional(),
});

/**
 * R1511: a Clipper job from a YouTube link. 201 with a new job at stage "fetch" (the clip worker fetches the video);
 * 200 with the job this video already has. The video is filed like an upload by the person who pasted the link.
 */
export const POST = route(
  async (req, { user }) => {
    const b = body.parse(await req.json());
    const r = await createYouTubeJob(user.id, { url: b.url, settings: b.settings, filed: fileOrigin(user) }, { id: realUserId(user), role: user.role });
    return json(r, { status: r.created ? 201 : 200 });
  },
  { limit: [10, 60_000] },
);
