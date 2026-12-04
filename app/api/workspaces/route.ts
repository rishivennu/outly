import { json, route } from "@/lib/http";
import { workspacesFor } from "@/lib/workspaces";

export const dynamic = "force-dynamic";

/**
 * R1373: the workspaces this person can switch into, which one they are in, and whether the plan includes switching.
 * Open to team members (it is not under /api/settings): a member sees the workspaces that hold an account they may
 * work on, with a count of those accounts only. Making, editing and removing a workspace stays with the owner
 * (/api/settings/brand).
 */
export const GET = route(async (_req, { user }) => {
  const w = await workspacesFor(user);
  // A pick the plan no longer covers, or one that was removed, reads as "All workspaces": getCurrentUser ignored it too.
  const active = user.ws && w.list.some((x) => x.key === user.ws!.key) ? user.ws.key : null;
  return json({ workspaces: w.list, active, canSwitch: w.canSwitch, planName: w.planName, owner: user.role === "owner" }, { headers: { "cache-control": "private, no-store" } });
});
