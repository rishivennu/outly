import { realUserId } from "@/lib/auth";
import { HttpError, json, route } from "@/lib/http";
import { readClipPrefs, saveClipPrefs } from "@/lib/clipper/prefs";

export const dynamic = "force-dynamic";

/** R1590: the Clipper choices this person keeps for the next video. */
export const GET = route(async (_req, { user }) => json({ prefs: await readClipPrefs(realUserId(user)) }, { headers: { "cache-control": "private, no-store" } }), { limit: [120, 60_000] });

export const PUT = route(
  async (req, { user }) => {
    if (Number(req.headers.get("content-length") ?? 0) > 16_384) throw new HttpError(413, "Those settings are too big to save.", "TOO_LARGE");
    return json({ prefs: await saveClipPrefs(realUserId(user), await req.json()) });
  },
  { limit: [60, 60_000] },
);
