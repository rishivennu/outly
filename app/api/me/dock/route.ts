import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { patchUiPrefs, readUiPrefs } from "@/lib/ui-prefs";
import { parsePatch } from "@/lib/patch-body";
import { DOCK_LOOKS, DOCK_MODES, DOCK_MOTIONS, DOCK_QUICKS, applyDock, dockAnswer, parseDock } from "@/lib/client/dock-core";

export const dynamic = "force-dynamic";

const Fields = z.object({ mode: z.enum(DOCK_MODES), quick: z.enum(DOCK_QUICKS), motion: z.enum(DOCK_MOTIONS), look: z.enum(DOCK_LOOKS) }).strict();
const Reset = z.object({ reset: z.literal(true) }).strict();

/** R1620: this person's phone dock and whether they answered its announcement (web and the Android app alike). */
export const GET = route(async (_req, { user }) => {
  const prefs = await readUiPrefs(realUserId(user));
  return json(dockAnswer(prefs.dock, prefs.dockIntro), { headers: { "cache-control": "no-store" } });
});

/**
 * R1620: change the dock (any of its four fields) or `{ reset: true }` for the defaults. Saved on the account, so the
 * pick follows the person to every device; stamped with the server's time, the newer copy wins on a device.
 */
export const PUT = route(
  async (req, { user }) => {
    const body: unknown = await req.json();
    const change = body && typeof body === "object" && "reset" in body ? (Reset.parse(body), "reset" as const) : parsePatch(Fields, body);
    if (change !== "reset" && !Object.keys(change).length) throw new HttpError(400, "Nothing to change.", "EMPTY");
    const at = new Date().toISOString();
    const prefs = await patchUiPrefs(realUserId(user), (p) => ({ ...p, dock: applyDock(parseDock(p.dock), change, at) }));
    return json(dockAnswer(prefs.dock, prefs.dockIntro));
  },
  { limit: [30, 60_000] },
);
