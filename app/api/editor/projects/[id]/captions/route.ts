import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { CaptionsBody, captionPart, captionProject } from "@/lib/editor/captions";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * R1567: auto captions for clips of the saved project (all of one library file). Charged as Caption Studio is: the
 * plan's AI captions allowance per file, one AI request per run.
 *
 * Body { clipIds, chunk?, run?, lang? }: one part's words in source seconds ({ chunk, chunks, words, language, lines,
 * silent }); the Editor asks for each part in turn, then puts the captions on its timeline as one Undo step.
 * Changes nothing.
 * Body { clipIds, apply: true, preset?, position?, lang?, run? }: hears every part and saves the captions as text
 * clips on a "Captions" track (each with `captionOf`), replacing only the captions these clips already had. For
 * videos of up to about four minutes. 409 STALE_REVISION when the project was saved meanwhile.
 */
export const POST = route(
  async (req, { user, params }) => {
    await assertEditor(user.id);
    const b = CaptionsBody.parse(await req.json().catch(() => ({})));
    const who = { ownerId: user.id, actorId: realUserId(user) };
    if (b.apply) return json(await captionProject(who, params.id, b, {}, req.signal));
    return json(await captionPart(who, params.id, b, {}, req.signal));
  },
  { limit: [30, 60_000], maxBody: 20_000 },
);
