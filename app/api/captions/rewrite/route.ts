import { z } from "zod";
import { realUserId } from "@/lib/auth";
import { LANG_RE } from "@/lib/captions/languages";
import { rewriteCaptions } from "@/lib/captions/rewrite";
import { applyRewrite, rewritePost } from "@/lib/captions/rewrite-post";
import { PLATFORMS, type Platform } from "@/lib/domain";
import { HttpError, json, route } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const language = z.string().max(20).regex(LANG_RE, "Pick the language from the list.");
const platform = z.enum(PLATFORMS as unknown as [Platform, ...Platform[]]);

const schema = z.discriminatedUnion("action", [
  /** A post's captions in `language`, as a preview. `places` = words typed in a form and not saved yet. */
  z.object({ action: z.literal("preview"), postId: z.string().min(1).max(40), language, places: z.array(z.object({ platform, text: z.string().max(5000) })).max(12).optional(), hashtags: z.boolean().optional() }),
  /** The previewed words the creator said yes to. Each is saved only where the place still holds `before`. */
  z.object({
    action: z.literal("apply"),
    postId: z.string().min(1).max(40),
    language,
    items: z.array(z.object({ targetId: z.string().min(1).max(40), before: z.string().max(5000), after: z.string().min(1).max(5000), hashtagsBefore: z.string().max(1000).optional(), hashtags: z.string().max(1000).optional() })).min(1).max(12),
  }),
  /** Words with no post yet (the editor's main caption). */
  z.object({ action: z.literal("text"), language, text: z.string().min(1).max(12_000), heard: z.string().max(12_000).optional(), seen: z.string().max(1200).optional() }),
]);

/**
 * R1628: a caption that already exists, in another language (Tenglish, Telugu, Hindi, English...). One AI request per
 * post, given back when nothing usable came. Dates, media, accounts and titles never change here.
 */
export const POST = route(
  async (req, { user }) => {
    const b = schema.parse(await req.json());
    if (b.action === "preview") return json(await rewritePost(user, user.id, { postId: b.postId, language: b.language, places: b.places, tags: b.hashtags }, { signal: req.signal }));
    if (b.action === "apply") return json(await applyRewrite(user, user.id, b.postId, b.language, b.items));
    const w = await rewriteCaptions(user.id, { language: b.language, places: [{ id: "text", platform: null, text: b.text }], heard: b.heard, seen: b.seen }, { chargeAs: "captions", payer: realUserId(user), signal: req.signal });
    if (!w.ok) throw w.blocked ?? new HttpError(503, "The caption didn't come out right. Try again in a moment.", "AI_BUSY");
    return json({ text: w.items[0]!.text });
  },
  { limit: [20, 60_000], maxBody: 96 * 1024 },
);
