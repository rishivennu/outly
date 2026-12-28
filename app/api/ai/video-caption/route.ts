import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { chargeAi, refundAi } from "@/lib/ai-quota";
import { voiceFor } from "@/lib/ai/voice";
import { generateVideoStory, TRANSCRIPT_MAX } from "@/lib/ai/video-caption";
import type { Redo } from "@/lib/ai/redo-core";
import { LANG_RE } from "@/lib/captions/languages";
import { heardFor } from "@/lib/captions/multilingual-core";
import { REDO_IDS, REDO_MAX } from "@/lib/ai/redo-core";
import { recordGenerated } from "@/lib/ai/signals";
import { captionTicket } from "@/lib/captions/multilingual";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** One JPEG frame as plain base64 (no data: prefix). 512px on the long side comes to 30 to 90 KB. */
const frame = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, "Each frame is a base64 JPEG.").min(200).max(600_000);

const schema = z.object({
  frames: z.array(frame).min(1, "Add a video first.").max(6),
  /** The lines already read from the video's sound (the caption editor), when there are any. */
  transcript: z.string().max(TRANSCRIPT_MAX * 2).optional(),
  duration: z.number().positive().max(24 * 3600).optional(),
  /** R1480: the spoken language the transcript was read in ("hi", "ta"), a hint for the caption's language. Anything else is ignored. */
  language: z.string().max(20).optional(),
  /** Asked by the workspace on its own (a video was just added): a plan or quota stop is a quiet skip, not an error. */
  auto: z.boolean().optional(),
  /** R1545: Regenerate caption: the caption the creator turned down, and why (no reason: just another one). */
  redo: z
    .object({
      previous: z.string().max(REDO_MAX * 4),
      reason: z.enum(REDO_IDS as [string, ...string[]]).nullish(),
    })
    .optional(),
  /** R1544: the draft this caption is for, so the launch can be matched back to it. */
  postId: z.string().max(40).optional(),
});

/** Gemini takes about 20 MB per request and Vercel 4.5 MB per body; frames past this many base64 bytes are left out. */
const BUDGET = 3 * 1024 * 1024;

/**
 * 1160: the Outlly assistant watches the creator's video (frames the browser read from the file, plus the
 * transcript when captions were already read) and writes the story the caption writers start from.
 */
export const POST = route(
  async (req, { user }) => {
    const { frames, transcript, duration, auto, language, redo: asked, postId } = schema.parse(await req.json());
    const redo = asked?.previous.trim() ? { previous: asked.previous.trim().slice(0, REDO_MAX), reason: (asked.reason ?? null) as Redo["reason"] } : null;
    const picked: { mime: string; data: string }[] = [];
    let total = 0;
    for (const data of frames) {
      if (total + data.length > BUDGET) break;
      total += data.length;
      picked.push({ mime: "image/jpeg", data });
    }
    if (!picked.length) {
      if (auto) return json({ skipped: "too_big" });
      throw new HttpError(413, "Those frames are too big for the assistant to look at.");
    }

    const uid = realUserId(user);
    // R1540: read before the charge, so nothing between the charge and the refund below can throw.
    // R1607b: an English translation "heard" for a Telugu video is not what was said: the watch goes by the frames.
    const heard = heardFor(language && LANG_RE.test(language) ? language : null, transcript).slice(0, TRANSCRIPT_MAX) || null;
    const voice = await voiceFor(uid, { about: heard });
    const now = new Date();
    let charged: { used: number };
    try {
      charged = await chargeAi(uid, "ai", now, undefined, "captions");
    } catch (e) {
      if (auto && e instanceof HttpError) return json({ skipped: e.code ?? "limit" });
      throw e;
    }
    const lang = language && LANG_RE.test(language) ? language : null;
    let model: string | null = null;
    const began = Date.now();
    const out = await generateVideoStory(picked, heard, { signal: req.signal, voice, cacheKey: uid, duration, language: lang, redo, onModel: (m) => (model = m), meter: { feature: "captions", userId: uid } }).catch(async (e) => {
      await refundAi(uid, charged, "ai", now); // an error is not a caption either
      throw e;
    });
    if (!out) {
      // R1540: nothing came back, so nothing is counted: a retry (the workspace makes one on its own) is free.
      await refundAi(uid, charged, "ai", now);
      // Each model's refusal is already in the [llm] lines above this one; this says what was asked.
      console.warn(`[video-caption] no model watched the video: ${picked.length} frame(s), ${Math.round(total / 1024)} KB${heard ? ", with transcript" : ""}${auto ? ", auto" : ""}`);
      if (auto) return json({ skipped: "busy" });
      throw new HttpError(503, "The assistant couldn't watch your video just now. Try again in a moment, or tell me about it yourself.", "AI_BUSY");
    }
    // R1607d: how long the watch took and whether the words reached it (no words, no ids).
    console.info(`[video-caption] ${model ?? "?"} in ${Date.now() - began} ms, ${heard ? `transcript ${heard.length} chars` : "no transcript"}${lang ? `, ${lang}` : ""}${redo ? ", redo" : ""}`);
    void recordGenerated(uid, { surface: "video", model, text: out.story, redo, postId: postId ?? null }); // R1544, never throws
    // R1600: the versions call that completes this caption in its other language(s) rides on this charge.
    return json({ story: out.story, ...(out.seen ? { seen: out.seen } : {}), ticket: captionTicket(uid, postId ?? "") });
  },
  { limit: [20, 60_000] },
);
