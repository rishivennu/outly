import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { parsePatch } from "@/lib/patch-body";
import { LANG_RE } from "@/lib/captions/languages";
import { PLAN_MODES } from "@/lib/captions/multilingual-core";
import { readPrefs, savePrefs } from "@/lib/captions/multilingual";

export const dynamic = "force-dynamic";

const schema = z.object({
  mode: z.enum(PLAN_MODES),
  custom: z.string().max(20).regex(LANG_RE, "Pick the language from the list."),
});

/** R1600: the caption plan a creator saved as their default (Original / English / Bilingual / Custom / one language only). */
export const GET = route(async (_req, { user }) => json(await readPrefs(user.id)));

export const PUT = route(
  async (req, { user }) => {
    const patch = parsePatch(schema, await req.json());
    if (!patch.mode && !patch.custom) throw new HttpError(400, "Pick how captions are written.", "BAD_REQUEST");
    return json(await savePrefs(user.id, patch));
  },
  { limit: [30, 60_000], maxBody: 4096 },
);
