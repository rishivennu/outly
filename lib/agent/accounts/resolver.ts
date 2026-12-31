import "server-only";
import { db } from "../../db";
import type { AccountRef, Resolution } from "../contract";
import type { Who } from "../posts";
import { resolveRefs, type AccountRow } from "./resolver-core";

/**
 * R1595: the owner's accounts as the resolver reads them: every status (a disconnected account is still named as
 * disconnected, never as "not found"), inside the member's own scope.
 */
export async function accountRows(who: Pick<Who, "ownerId" | "scope">): Promise<AccountRow[]> {
  return db.socialAccount.findMany({
    where: { userId: who.ownerId, ...(who.scope ? { id: { in: who.scope } } : {}) },
    select: { id: true, platform: true, username: true, displayName: true, status: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function resolveAccountsFor(who: Pick<Who, "ownerId" | "scope" | "settings" | "pick" | "op" | "once">, refs: AccountRef[], rows?: AccountRow[]): Promise<Resolution> {
  return resolveRefs(rows ?? (await accountRows(who)), refs, { limits: who.settings.permissions, pick: who.pick ?? null, op: who.op, once: who.once });
}
