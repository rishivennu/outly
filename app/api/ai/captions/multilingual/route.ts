import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { chargeAi, refundAi } from "@/lib/ai-quota";
import { voiceFor } from "@/lib/ai/voice";
import { PLATFORMS, type Platform } from "@/lib/domain";
import { REDO_IDS, REDO_MAX, type Redo } from "@/lib/ai/redo-core";
import { LANG_RE } from "@/lib/captions/languages";
import { generateVersions, redeemTicket, regenerateVersion, SOURCE_MAX } from "@/lib/captions/multilingual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const lang = z.string().max(20).regex(LANG_RE, "Pick the language from the list.");
const version = z.object({ lang, text: z.string().max(4000), tags: z.string().max(600).optional() });

const schema = z.object({
  /** generate: every version in `languages` not already in `keep`. regenerate: `version` only, the rest as context. */
  action: z.enum(["generate", "regenerate"]).default("generate"),
  languages: z.array(lang).min(1).max(3),
  script: z.enum(["native", "latin"]).optional(),
  transcript: z.string().max(SOURCE_MAX * 2).optional(),
  seen: z.string().max(1200).optional(),
  story: z.string().max(SOURCE_MAX * 2).optional(),
  keep: z.array(version).max(3).optional(),
  version: lang.optional(),
  previous: z.string().max(REDO_MAX * 4).optional(),
  reason: z.enum(REDO_IDS as [string, ...string[]]).nullish(),
  platform: z.enum(PLATFORMS as unknown as [Platform, ...Platform[]]).optional(),
  auto: z.boolean().optional(),
  postId: z.string().max(40).optional(),
  /** From /api/ai/video-caption: this call completes the caption the watch already paid for. */
  ticket: z.string().max(200).optional(),
});

/**
 * R1600: the caption in its other language(s), written natively in one model call (lib/captions/multilingual.ts).
 * The automatic follow-up to a watch (with its ticket) is free; a Regenerate, a Custom language change or any call
 * without a good ticket is one AI request, given back when nothing usable comes back.
 */
export const POST = route(
  async (req, { user }) => {
    const body = schema.parse(await req.json());
    const { action, languages, script, transcript, seen, story, keep = [], previous, reason, platform, auto, postId, ticket } = body;
    if (action === "regenerate" && !body.version) throw new HttpError(400, "Say which version to write again.", "BAD_REQUEST");
    if (!transcript?.trim() && !story?.trim() && !seen?.trim() && !keep.some((v) => v.text.trim())) {
      if (auto) return json({ skipped: "empty" });
      throw new HttpError(400, "There is nothing to write the caption from yet.", "EMPTY");
    }
    const uid = realUserId(user);
    const sources = { transcript: transcript ?? null, seen: seen ?? null, story: story ?? null };
    const voice = await voiceFor(uid, { about: transcript?.trim() || story?.trim() || null });
    const now = new Date();
    const free = action === "generate" && !!ticket && (await redeemTicket(uid, postId ?? "", ticket, now));
    let charged: { used: number } = { used: 0 };
    if (!free) {
      try {
        charged = await chargeAi(uid, "ai", now, undefined, "captions");
      } catch (e) {
        if (auto && e instanceof HttpError) return json({ skipped: e.code ?? "limit" });
        throw e;
      }
    }
    const opts = { signal: req.signal, cacheKey: uid, meter: { feature: "captions", userId: uid } };
    const run =
      action === "regenerate"
        ? regenerateVersion({ lang: body.version!, script, previous, reason: (reason ?? null) as Redo["reason"] }, keep, { sources, platform: platform ?? null, voice }, opts)
        : generateVersions({ languages, script, sources, keep, platform: platform ?? null, voice }, opts);
    const out = await run.catch(async (e) => {
      if (!free) await refundAi(uid, charged, "ai", now);
      throw e;
    });
    if (!out) {
      if (!free) await refundAi(uid, charged, "ai", now);
      console.warn(`[captions/multilingual] no usable versions: ${action} ${languages.join(",")}${auto ? ", auto" : ""}`);
      if (auto) return json({ skipped: "busy" });
      throw new HttpError(503, "The caption in the other language didn't come out right. Try again in a moment.", "AI_BUSY");
    }
    return json({ versions: out.versions, tags: out.tags, model: out.model, charged: !free });
  },
  { limit: [20, 60_000], maxBody: 256 * 1024 },
);
