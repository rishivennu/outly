import { z } from "zod";
import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { patchUiPrefs } from "@/lib/ui-prefs";
import { GLASS_INTRO_VERSION } from "@/lib/ui-style";

export const dynamic = "force-dynamic";

const Body = z.object({ state: z.enum(["dismissed", "tried"]) }).strict();

/**
 * R1501: the outcome of the "Try Liquid Glass" card, saved on the account for this GLASS_INTRO_VERSION, so no device
 * shows it again. "tried" also marks the glass tried.
 */
export const POST = route(
  async (req, { user }) => {
    const { state } = Body.parse(await req.json());
    const prefs = await patchUiPrefs(realUserId(user), (p) => ({ ...p, glassIntro: { v: GLASS_INTRO_VERSION, state, at: new Date().toISOString() }, ...(state === "tried" ? { glassTried: true } : {}) }));
    return json({ intro: prefs.glassIntro });
  },
  { limit: [30, 60_000] },
);
