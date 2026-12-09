import { HttpError, json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { canChangeAgent } from "@/lib/admin/perms";
import { audit, type Actor } from "@/lib/billing/access";
import { parsePatch } from "@/lib/patch-body";
import { AgentConfig, agentConfig, saveAgentConfig } from "@/lib/agent/config";
import { AGENT_AUDIT_ID, agentAdminConfig, agentAdminOverview } from "@/lib/agent/admin";
import { configChanges, mergeConfig, parseWindow } from "@/lib/agent/admin-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const actorOf = (a: { login: string; role: string }): Actor => ({ login: a.login, role: a.role });

/** R1410 Admin > Agent: totals for a window and the global switch. Counts, ids and masked emails only, never message text. */
export const GET = adminRoute("agent", async (req, { admin }) => {
  const window = parseWindow(req.nextUrl.searchParams.get("window"));
  const [overview, cfg] = await Promise.all([agentAdminOverview(window, admin.role), agentAdminConfig()]);
  return json({ overview, ...cfg, canChange: canChangeAgent(admin.role) }, { headers: NO_STORE });
});

export const PATCH = adminRoute(
  "agent",
  async (req, { admin }) => {
    if (!canChangeAgent(admin.role)) throw new HttpError(403, "Only a super admin can change the agent switch or its limits.", "FORBIDDEN");
    const patch = parsePatch(AgentConfig, await req.json());
    const before = await agentConfig();
    const after = await saveAgentConfig(mergeConfig(before, patch));
    const changes = configChanges(before, after);
    if (changes.length) {
      await audit({ actor: actorOf(admin), action: "agent.config", targetType: "config", targetId: AGENT_AUDIT_ID, before, after });
      const title = before.enabled !== after.enabled ? `${admin.name} turned the Outlly Agent ${after.enabled ? "on" : "off"} for everyone` : `${admin.name} changed the Outlly Agent limits`;
      await adminEvent("agent_config", title, changes.join(", "), "/admin/agent");
    }
    return json({ ok: true, changed: changes, ...(await agentAdminConfig()) }, { headers: NO_STORE });
  },
  [30, 60_000],
);
