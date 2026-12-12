import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { clearVoice, pasteVoice, setVoiceOn, voiceStatus } from "@/lib/ai/voice";
import { PASTE_MAX } from "@/lib/ai/voice-core";

/** Voice memory: what Outlly has learned from your captions (count and a short preview). */
export const GET = route(async (_req, { user }) => json(await voiceStatus(realUserId(user))));

const Put = z.object({
  on: z.boolean().optional(),
  /** R1480: 2 or 3 captions the creator wrote before, pasted in. */
  samples: z.array(z.string().max(2200, "Keep each caption under 2,200 characters.")).max(PASTE_MAX, `Paste up to ${PASTE_MAX} captions.`).optional(),
});

/** On or off (turning it off also forgets the samples), or captions pasted in, which turns it on. */
export const PUT = route(async (req, { user }) => {
  const { on, samples } = Put.parse(await req.json());
  if (samples) await pasteVoice(realUserId(user), samples);
  else if (on !== undefined) await setVoiceOn(realUserId(user), on);
  else throw new HttpError(400, "Nothing to change.");
  return json(await voiceStatus(realUserId(user)));
}, { limit: [20, 60_000] });

/** Forget the samples but keep learning from the next posts. */
export const DELETE = route(async (_req, { user }) => {
  await clearVoice(realUserId(user));
  return json(await voiceStatus(realUserId(user)));
}, { limit: [20, 60_000] });
