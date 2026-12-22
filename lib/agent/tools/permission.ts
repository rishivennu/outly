import "server-only";
import { HttpError } from "../../http";
import type { WorkspaceRole } from "../../team/roles";
import { actingUser } from "./common";
import { needsRole, permissionRefusal } from "./permission-core";

/** R1569: the check behind every agent tool's declared `permission` (the rules are in ./permission-core.ts). */

type Person = { ownerId: string; actorId: string };

/**
 * The person's role in the workspace right now. The owner is the owner; anyone else is what their active seat says
 * (the lookup an /api/v1 key gets), so the role is read where it is kept and never taken from a caller's word.
 * Null = no active seat.
 */
export async function roleOf(who: Person): Promise<WorkspaceRole | null> {
  if (!who.actorId) return null;
  if (who.actorId === who.ownerId) return "owner";
  return (await actingUser(who))?.role ?? null;
}

/** Why this person may not use the tool, in words, or null when they may. */
export async function toolRefusal(tool: { permission: string }, who: Person): Promise<string | null> {
  return permissionRefusal(tool.permission, needsRole(tool.permission) ? await roleOf(who) : null);
}

/** Throws 403 ROLE unless this person may use the tool. The runners call it before the tool reads its input. */
export async function assertToolPermission(tool: { permission: string }, who: Person): Promise<void> {
  const no = await toolRefusal(tool, who);
  if (no) throw new HttpError(403, no, "ROLE");
}
