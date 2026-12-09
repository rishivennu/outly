import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { parsePatch } from "@/lib/patch-body";
import { agentAccess } from "@/lib/agent/access";
import { getAgentSettings, saveAgentSettings, settingsUpdatedAt, settingsView } from "@/lib/agent/settings";
import { SettingsInput } from "@/lib/agent/settings-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = route(
  async (_req, { user }) => {
    const [view, updatedAt, access] = await Promise.all([getAgentSettings(user.id), settingsUpdatedAt(user.id), agentAccess(user.id, user.role)]);
    return json({ settings: settingsView(view, updatedAt), access }, { headers: NO_STORE });
  },
  { limit: [60, 60_000] },
);

/** Editors are blocked in memberBlock; the owner and managers change only the fields they send. */
export const PATCH = route(
  async (req, { user }) => {
    const patch = parsePatch(SettingsInput, await req.json());
    const settings = await saveAgentSettings(user.id, realUserId(user), patch);
    return json({ settings }, { headers: NO_STORE });
  },
  { limit: [30, 60_000] },
);
