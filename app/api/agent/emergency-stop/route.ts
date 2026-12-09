import { z } from "zod";
import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { emergencyStop } from "@/lib/agent/engine";
import { getAgentSettings, settingsUpdatedAt, settingsView } from "@/lib/agent/settings";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const Body = z.object({ reason: z.string().max(300).nullish(), unscheduleAgentPosts: z.boolean().optional() });

/** Open to every workspace member (safety first): stops the agent for the whole workspace. */
export const POST = route(
  async (req, { user }) => {
    const body = Body.parse(await req.json().catch(() => ({})));
    const stopped = await emergencyStop(user.id, realUserId(user), { reason: body.reason ?? null, unscheduleAgentPosts: body.unscheduleAgentPosts === true });
    const settings = settingsView(await getAgentSettings(user.id), await settingsUpdatedAt(user.id));
    return json({ settings, stopped }, { headers: NO_STORE });
  },
  { limit: [10, 60_000] },
);
