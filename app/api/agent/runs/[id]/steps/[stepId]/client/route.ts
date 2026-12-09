import { HttpError, json, route } from "@/lib/http";
import { submitClientResult } from "@/lib/agent/engine";
import { FramesBody, pickFrames } from "@/lib/agent/route-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** The open tab finished a step only a browser can do (frames of a video). The frames go to the tool and are not stored. */
export const POST = route<{ params: { id: string; stepId: string } }>(
  async (req, { user, params }) => {
    const body = FramesBody.parse(await req.json());
    const frames = pickFrames(body.frames);
    if (!frames.length) throw new HttpError(413, "Those frames are too big to look at.", "TOO_BIG");
    const run = await submitClientResult(user.id, params.id, params.stepId, { kind: "frames", frames, duration: body.duration, transcript: body.transcript });
    return json({ run }, { headers: NO_STORE });
  },
  { limit: [20, 60_000] },
);
