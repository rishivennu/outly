import { HttpError, json, route } from "@/lib/http";
import { schedulePrefsSchema } from "@/lib/validation";
import { parsePatch } from "@/lib/patch-body";
import { readSchedulePrefs, saveSchedulePrefs } from "@/lib/schedule/calendar-server";
import { frequencyLabel } from "@/lib/schedule/calendar-core";

export const dynamic = "force-dynamic";

const view = (p: Awaited<ReturnType<typeof readSchedulePrefs>>, role: string) => ({ prefs: p, label: p.limit ? frequencyLabel(p.limit, "post") : null, canEdit: role !== "editor" });

/** R1589: the workspace's posting limit and preferred time (R1601: and the time rules: gap, hours, place times), used by every scheduler (lib/schedule/calendar-server). */
export const GET = route(async (_req, { user }) => json(view(await readSchedulePrefs(user.id), user.role)), { limit: [120, 60_000] });

/** Owner and managers set the limit for the workspace; a field not sent keeps its value, `limit: null` takes it off. */
export const PATCH = route(
  async (req, { user }) => {
    if (user.role === "editor") throw new HttpError(403, "Only the owner or a manager can change the posting limit.", "ROLE");
    const body = parsePatch(schedulePrefsSchema, await req.json());
    return json(view(await saveSchedulePrefs(user.id, body), user.role));
  },
  { limit: [30, 60_000] },
);
