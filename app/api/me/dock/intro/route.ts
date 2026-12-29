import { z } from "zod";
import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { patchUiPrefs } from "@/lib/ui-prefs";
import { DOCK_INTRO_VERSION } from "@/lib/client/dock-core";

export const dynamic = "force-dynamic";

const Body = z.object({ state: z.enum(["dismissed", "customized"]) }).strict();

/** R1620: the dock announcement's answer, saved on the account for this DOCK_INTRO_VERSION, so no device shows it again. */
export const POST = route(
  async (req, { user }) => {
    const { state } = Body.parse(await req.json());
    await patchUiPrefs(realUserId(user), (p) => ({ ...p, dockIntro: { v: DOCK_INTRO_VERSION, state, at: new Date().toISOString() } }));
    return json({ ok: true });
  },
  { limit: [30, 60_000] },
);
