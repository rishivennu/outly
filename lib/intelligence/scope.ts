import "server-only";
import type { SessionUser } from "../auth";
import { analyticsScope, listProfiles } from "../profiles";
import { platformAccountIds, type IntelScope } from "./scope-core";

/**
 * R1553: the account ids one Content Intelligence read covers, from the same member-scoped account list the
 * analytics pages use. "All" is analyticsScope's rule (a member only reaches their own accounts, and Home's pick
 * narrows it). A platform is every account of it this person may see. One account they may not see reads as
 * nothing ([]), so a picked name never sits over another scope's numbers. R1624: the same for several, and All said
 * out loud (`every`) is every account this person may see, whatever Home has picked.
 */
export async function intelligenceAccounts(user: Pick<SessionUser, "id" | "scope">, scope: IntelScope): Promise<string[] | null> {
  if (scope.kind === "all") return scope.every ? user.scope : analyticsScope(user, null);
  const list = await listProfiles(user.id, user.scope);
  if (scope.kind === "platform") return platformAccountIds(list, scope.platform);
  if (scope.kind === "accounts") return scope.ids.filter((id) => list.some((p) => p.id === id));
  return list.some((p) => p.id === scope.id) ? [scope.id] : [];
}
