import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { chargeAi, refundAi } from "@/lib/ai-quota";
import { voiceFor } from "@/lib/ai/voice";
import { rewriteText, textRooms } from "@/lib/ai/adapt";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { TEXT_PLATFORMS } from "@/lib/formats";
import { TEXT_NEEDS_MEDIA } from "@/components/create/format-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const schema = z.object({
  text: z.string().trim().min(1, "Write your post first.").max(5000, "That's over 5000 characters, the most any place takes. Shorten it first."),
  hashtags: z.string().max(1000).optional(),
  platforms: z
    .array(z.string())
    .min(1, "Pick at least one place to post this.")
    .max(TEXT_PLATFORMS.length)
    .refine((ps) => ps.every((p) => (TEXT_PLATFORMS as readonly string[]).includes(p)), TEXT_NEEDS_MEDIA)
    .transform((ps) => ps as Platform[]),
  mode: z.enum(["tighten", "rewrite"]),
});

/**
 * R1425: the assistant on a text post. It tightens or rewrites the creator's own words to fit every place they
 * picked, and adds nothing of its own. Same allowance and plan switch as the photo caption helper.
 */
export const POST = route(
  async (req, { user }) => {
    const input = schema.parse(await req.json());
    const full = textRooms(input.platforms, input.hashtags).find((r) => r.room < 1);
    if (full) throw new HttpError(400, `Your hashtags fill ${PLATFORM_META[full.platform].name}'s ${full.limit} characters. Take some out first.`);
    const uid = realUserId(user);
    const voice = await voiceFor(uid, { about: input.text, platforms: input.platforms });
    const now = new Date();
    const charged = await chargeAi(uid, "ai", now, undefined, "captions");
    // A creator is never charged for a rewrite they did not get: no answer, an answer that strayed, or an error.
    const giveBack = () => refundAi(uid, charged, "ai", now);
    const out = await rewriteText(input, { signal: req.signal, voice, cacheKey: uid, meter: { feature: "captions", userId: uid } }).catch(async (e) => {
      await giveBack();
      throw e;
    });
    if (!out) {
      await giveBack();
      throw new HttpError(503, "The assistant couldn't rework your words just now. Try again in a moment, or edit them yourself.", "AI_BUSY");
    }
    return json(out);
  },
  { limit: [20, 60_000] },
);
