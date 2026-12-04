import "server-only";
import { getCurrentUser } from "../auth";
import { requestScope } from "../profiles";
import { listWorkspaces } from "../workspaces";
import type { Scope } from "../profiles-core";
import { baseScopeOf, visibleWorkspaces } from "../workspaces-core";
import { fileVisible } from "./library-core";

/**
 * R1373: the lock on a file, for everything that opens, changes, attaches, trashes or restores one by its id.
 *
 * The studio owner, a team member with every account and a background job reach every file of the studio. A team
 * member limited to some accounts reaches what their library could list in any workspace they may enter: the files
 * shared with every workspace, the files of their workspaces and their own uploads. The workspace someone is in right
 * now is a view, not a permission (the same rule as posts, lib/profiles.ts requestScope), so a draft kept in the
 * browser still opens after a switch.
 *
 * A file that is not filed under a workspace costs nothing here: no cookie read, no query. On a plan without
 * "Shared media library" nothing is ever filed, so nothing changes for it.
 */
type Filed = { workspaceKey: string | null; uploadedById: string | null };

/** The files of `ownerId` out of `files` that whoever is making this request may reach. */
export async function reachableMedia<M extends Filed>(ownerId: string, files: readonly M[]): Promise<M[]> {
  if (!files.some((f) => f.workspaceKey)) return [...files];
  const scope = await requestScope(ownerId);
  if (scope === null) return [...files];
  const [user, spaces] = await Promise.all([getCurrentUser(), listWorkspaces(ownerId)]);
  const who = { active: null, visible: visibleWorkspaces(spaces, scope).map((w) => w.key), me: user?.actor?.id ?? "" };
  return files.filter((f) => fileVisible(f, who));
}

/**
 * The same lock for a caller that carries who is asking instead of reading it from the request (the assistant's
 * tools: lib/pip). `scope` null = the owner or a member with every account; `me` = the member's own user id.
 */
export async function reachableFor<M extends Filed>(ownerId: string, who: { scope: Scope; me: string | null }, files: readonly M[]): Promise<M[]> {
  if (who.scope === null || !files.some((f) => f.workspaceKey)) return [...files];
  const visible = visibleWorkspaces(await listWorkspaces(ownerId), who.scope).map((w) => w.key);
  return files.filter((f) => fileVisible(f, { active: null, visible, me: who.me ?? "" }));
}

/** One file. Callers answer false with the same 404 as a file that does not exist, so nobody can probe for ids. */
export async function canReachMedia(ownerId: string, file: Filed): Promise<boolean> {
  return (await reachableMedia(ownerId, [file])).length === 1;
}

/**
 * Would this person's library list the file right now? The lock above plus the workspace they are in. For starting
 * something new from a file (/create?media=<id>): inside one client's workspace, another client's video in the
 * composer is a mix-up waiting to be posted, even for the owner. No plan check: the page decides who gets a library.
 */
export async function inLibraryView(user: { id: string; actor: { id: string } | null; scope: Scope; baseScope?: Scope; ws?: { key: string } | null }, file: Filed): Promise<boolean> {
  if (!file.workspaceKey) return true;
  const base = baseScopeOf(user);
  const visible = base === null ? null : visibleWorkspaces(await listWorkspaces(user.id), base).map((w) => w.key);
  return fileVisible(file, { active: user.ws?.key ?? null, visible, me: user.actor?.id ?? user.id });
}
