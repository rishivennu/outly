import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { getConfig } from "@/lib/settings";
import { patchUiPrefs } from "@/lib/ui-prefs";
import { UI_STYLES, normalizeGlass } from "@/lib/ui-style";
import { uiFor } from "@/lib/ui-style-server";

export const dynamic = "force-dynamic";

const Body = z.object({ style: z.enum(UI_STYLES) }).strict();

/** R1501: classic or Liquid Glass for this person, and whether the admin offers the glass (what POST answers 403 to). */
export const GET = route(async () => {
  const ui = await uiFor();
  return json({ style: ui.style, offer: ui.offer }, { headers: { "cache-control": "no-store" } });
});

/**
 * This person's look (R1501), saved on their account so it follows them to every device. Turning the glass on also
 * marks it tried, so the "Try Liquid Glass" card never returns after they go back to classic. Classic is always
 * allowed; the glass only while the admin offers it.
 */
export const POST = route(
  async (req, { user }) => {
    const { style } = Body.parse(await req.json());
    if (style === "glass" && !normalizeGlass(await getConfig("glass")).offer) throw new HttpError(403, "Liquid Glass is not available right now.", "locked");
    await patchUiPrefs(realUserId(user), (p) => ({ ...p, ui: style, ...(style === "glass" ? { glassTried: true } : {}) }));
    return json({ style });
  },
  { limit: [30, 60_000] },
);
