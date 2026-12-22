import "server-only";
import type { SessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { agentAccess } from "@/lib/agent/access";
import { countPosts, whereOf } from "@/lib/agent/posts";
import { listOpsTools, plannerTools } from "@/lib/agent/registry";
import { whoOf } from "@/lib/agent/task";
import { NO_COUNTS, type WorkspaceContext } from "@/components/agent/workspace-core";

const DAY = 86_400_000;
const MAX_BATCHES = 12;

/**
 * R1566: what the Agent workspace needs to offer only real things. The tools the agent has (straight from the
 * registries, so a tool that does not exist is never suggested), how many posts are really there to work on, and the
 * batches that still have scheduled posts or drafts. Read-only, and through the same post filter the agent's own
 * tools use, so a team member only counts the accounts they may use. Without the agent on the plan it is empty.
 */
export async function workspaceContext(user: SessionUser, now = new Date()): Promise<WorkspaceContext> {
  const access = await agentAccess(user.id, user.role);
  if (access.code === "not_on_plan") return { tools: [], counts: NO_COUNTS, batches: [] };
  const who = await whoOf(user, now);
  const [scheduled, drafts, failed, noCaption, rows] = await Promise.all([
    countPosts(who, { statuses: ["scheduled"], from: now }),
    countPosts(who, { statuses: ["draft"] }),
    countPosts(who, { statuses: ["failed"], from: new Date(now.getTime() - 30 * DAY) }),
    countPosts(who, { statuses: ["scheduled"], from: now, missingCaption: true }),
    db.post.findMany({
      where: { AND: [whereOf(who, { statuses: ["scheduled", "draft"] }), { batchId: { not: null } }, { batchName: { not: null } }] },
      select: { batchId: true, batchName: true },
      distinct: ["batchId"],
      orderBy: { updatedAt: "desc" },
      take: MAX_BATCHES * 2,
    }),
  ]);
  const names = new Map<string, string>();
  for (const r of rows) {
    const name = (r.batchName ?? "").trim();
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return {
    tools: [...new Set([...listOpsTools(), ...plannerTools()].map((t) => t.name as string))].sort(),
    counts: { scheduled, drafts, failed, noCaption },
    batches: [...names.values()].slice(0, MAX_BATCHES).map((name) => ({ name })),
  };
}
