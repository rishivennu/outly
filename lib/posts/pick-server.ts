import "server-only";
import type { Prisma } from "@prisma/client";
import type { SessionUser } from "@/lib/auth";
import { pickInScope } from "@/lib/accounts-bar-core";
import { listProfiles, postFilter } from "@/lib/profiles";
import { postAccountWhere } from "@/lib/profiles-core";
import { pickPostWhere, untiedPlatforms } from "./pick-where";

/**
 * R1624: the posts a page lists for its own profile pick. Asked for profiles: those, inside what this person may see.
 * `every`: all of them, said out loud. Either way the profile picked on Home stays out of it, or a pick here of another
 * profile would find nothing. Asked for nothing (another page, the phone app): Home's pick, as before.
 */
export async function pickedPosts(user: Pick<SessionUser, "id" | "scope">, asked: readonly string[], every = false): Promise<Prisma.PostWhereInput> {
  if (asked.length) {
    const ids = pickInScope(asked, user.scope) ?? [];
    return pickPostWhere(ids, user.scope, untiedPlatforms(ids, await listProfiles(user.id, user.scope)));
  }
  return every ? postAccountWhere(null, user.scope) : (await postFilter(user)).where;
}
