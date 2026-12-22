import type { WorkspaceRole } from "../../team/roles";
import { canDecide } from "../approval-core";

/**
 * R1569: what a tool's declared `permission` asks of the person in the workspace. Every agent tool on existing
 * content names one (lib/agent/tools/posts.ts, insights.ts, editor.ts), and the runners check it before the tool
 * sees its input, so the declaration is a rule and not a note.
 *
 * member: anyone who works in the workspace (account limits are applied inside each tool). decider: the owner or a
 * manager, the same people lib/team/roles.ts lets change the thing by hand. A permission that is not listed here is
 * refused: a new tool has to say who may use it before anyone can.
 */
export type PermissionNeed = "member" | "decider";

const NEEDS = new Map<string, PermissionNeed>([
  ["posts:read", "member"],
  ["posts:write", "member"],
  ["analytics:read", "member"],
  ["media:read", "member"],
  ["engagement:read", "member"],
  ["clips:read", "member"],
  ["editor:read", "member"],
  ["editor:write", "member"],
  // An auto-reply answers comments and sends messages for the brand (lib/team/roles.ts, /api/auto-replies).
  ["engagement:write", "decider"],
]);

/** What a decider's permission says to an editor, in the words lib/team/roles.ts uses for the same thing by hand. */
const TO_EDITORS = new Map<string, string>([["engagement:write", "Editors can't change auto-replies. Ask the owner or a manager."]]);

export const SEAT_ENDED = "The person who started this no longer has access to this workspace.";
export const UNKNOWN_PERMISSION = "The agent isn't set up to do that yet, so nothing was changed.";

export const permissionNeed = (permission: string): PermissionNeed | null => NEEDS.get(permission) ?? null;

/** True when the answer depends on the person's role, so a caller only looks the role up when it is needed. */
export const needsRole = (permission: string): boolean => permissionNeed(permission) === "decider";

/**
 * Null = this person may use a tool that declares `permission`. Otherwise the sentence to answer with.
 * `role` is the person's role in the workspace right now, null when they have no active seat. It is read only for
 * a permission that needs a decider.
 */
export function permissionRefusal(permission: string, role: WorkspaceRole | null): string | null {
  const need = permissionNeed(permission);
  if (!need) return UNKNOWN_PERMISSION;
  if (need === "member") return null;
  if (!role) return SEAT_ENDED;
  return canDecide(role) ? null : (TO_EDITORS.get(permission) ?? "Editors can't do this. Ask the owner or a manager.");
}
