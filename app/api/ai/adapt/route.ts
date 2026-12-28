import { json, ndjson, route, wantsStream } from "@/lib/http";
import { adaptRequestSchema } from "@/lib/validation";
import { adaptCaptions, adaptKey, remember, remembered } from "@/lib/ai/adapt";
import { clarifyFor } from "@/lib/ai/adapt-core";
import { chargeAi } from "@/lib/ai-quota";
import { realUserId } from "@/lib/auth";
import { voiceFor } from "@/lib/ai/voice";
import { captionTicket } from "@/lib/captions/multilingual";

/**
 * 1190 "Write once. Outlly adapts it everywhere." One message in, one caption per place out, streamed card by
 * card (Accept: application/x-ndjson). Too little to go on: Pip asks one question and nothing is charged. The
 * same words again within 30 minutes: the saved answer, also free. Regenerate sends `fresh` to really write again.
 */
export const POST = route(
  async (req, { user }) => {
    const raw = await req.json();
    const { fresh, noClarify, ...input } = adaptRequestSchema.parse(raw);
    // R1607: a batch row written from typed words asks for its other language(s) right after this paid answer: like the
    // watch's (R1600), a ticket lets that one follow-up ride this charge, so the row is one AI request in all.
    const pair = !!raw && typeof raw === "object" && (raw as { pair?: unknown }).pair === true;
    const clarify = noClarify ? null : clarifyFor(input.text);
    if (clarify) return json({ clarify });
    const uid = realUserId(user);
    const key = adaptKey(uid, input);
    const hit = fresh ? null : remembered(key);
    if (hit) return json({ ...hit, cached: true });
    await chargeAi(uid, "ai", undefined, undefined, "captions");
    const opts = { cacheKey: uid, signal: req.signal, voice: await voiceFor(uid, { about: input.text, platforms: input.platforms }) };
    if (!wantsStream(req)) {
      const out = await adaptCaptions(input, opts);
      remember(key, out);
      return json(pair && out.source === "ai" ? { ...out, ticket: captionTicket(uid, "") } : out);
    }
    return ndjson(async (send) => {
      const out = await adaptCaptions(input, { ...opts, onEvent: (e) => send(e) });
      remember(key, out);
      return out;
    });
  },
  { limit: [30, 60_000] },
);
