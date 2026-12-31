import { z } from "zod";
import { json, route } from "@/lib/http";
import { LANG_RE } from "@/lib/captions/languages";
import { PLAN_MODES, planNeedsLanguage } from "@/lib/captions/multilingual-core";
import { postCaptions } from "@/lib/captions/post-captions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const lang = z.string().max(20).regex(LANG_RE, "Pick the language from the list.");

const schema = z
  .object({
    postId: z.string().min(1).max(40),
    plan: z.object({ mode: z.enum(PLAN_MODES), custom: lang.optional() }).optional(),
    pick: lang.optional(),
    apply: z.boolean().optional(),
    replace: z.boolean().optional(),
    regenerate: z.boolean().optional(),
    /** R1607: Combine with AI (one mixed caption from the versions). */
    merge: z.boolean().optional(),
  })
  .refine((b) => !planNeedsLanguage(b.plan?.mode) || !!b.plan?.custom, { message: "Pick the language first.", path: ["plan", "custom"] });

/**
 * R1602: captions in the post's languages for a post already made, a scheduled one included (lib/captions/post-captions).
 * apply false = preview: the versions are written (one AI request, refunded when empty) and kept on the post; apply
 * true writes each destination's words where it still holds what was read. Time, media and destinations never change;
 * the creator's own words stay unless `replace`.
 */
export const POST = route(
  async (req, { user }) => {
    const body = schema.parse(await req.json());
    return json(await postCaptions(user, user.id, body, { signal: req.signal }));
  },
  { limit: [20, 60_000], maxBody: 8 * 1024 },
);
