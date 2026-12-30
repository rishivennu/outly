import { z } from "zod";
import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { NOTIFY_INTRO_STATES, NOTIFY_INTRO_VERSION } from "@/lib/nav-config";
import { patchUiPrefs } from "@/lib/ui-prefs";

export const dynamic = "force-dynamic";

const Body = z.object({ state: z.enum(NOTIFY_INTRO_STATES) }).strict();

/** R1623: the answer to "Never miss a milestone.", saved on the account for this version, so no device shows it again. */
export const POST = route(
  async (req, { user }) => {
    const { state } = Body.parse(await req.json());
    await patchUiPrefs(realUserId(user), (p) => ({ ...p, notifyIntro: { v: NOTIFY_INTRO_VERSION, state, at: new Date().toISOString() } }));
    return json({ ok: true });
  },
  { limit: [30, 60_000] },
);
