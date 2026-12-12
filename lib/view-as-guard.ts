import type { PrismaClient } from "@prisma/client";
import { VIEW_AS_HEADER, VIEW_AS_WORDS } from "./view-as-words";

/**
 * R1459 review: View as is read only at the database too. Blocking writes by HTTP method was not enough: some reads
 * change things on the way (opening a DM thread marks it read, an ideas list charges the AI allowance, the billing
 * page settles a cancelled checkout). So while an admin views as a creator, every write this request tries is refused
 * where it happens, whatever the route. The request is known by the header middleware sets (VIEW_AS_HEADER); a
 * process-wide clock (set when a View as request starts here) keeps every other request from even looking, so
 * normal traffic, the sweep and the workers never pay for it. Outside a request (cron, queue, inside after() of a
 * page) there is no header and nothing is refused.
 */

const g = globalThis as unknown as { __outllyViewAsUntil?: number };
const GUARDED = Symbol.for("outlly.viewAsGuard");

/** A View as request reached this process: look at writes until a little after it ends. */
export function markViewing(exp: number) {
  g.__outllyViewAsUntil = Math.max(g.__outllyViewAsUntil ?? 0, exp * 1000 + 120_000);
}

/** R1459 review: the middleware's header alone starts the clock (route() calls this first), so a fresh process is guarded from its first View as request, before anyone is signed in. */
export function viewingSeen(header: string | null | undefined) {
  if (header === "1") markViewing(Math.floor(Date.now() / 1000) + 30 * 60);
}

/** Is this request an admin viewing as a creator? False outside a request, and false fast when nobody is viewing. */
export async function viewingNow(): Promise<boolean> {
  if (!g.__outllyViewAsUntil || Date.now() > g.__outllyViewAsUntil) return false;
  try {
    const { headers } = await import("next/headers");
    return (await headers()).get(VIEW_AS_HEADER) === "1";
  } catch {
    return false;
  }
}

const WRITES = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "upsert", "delete", "deleteMany", "executeRaw", "executeRawUnsafe"]);
/** What may still be written while viewing: the admin's own trail and the error log. */
export const VIEW_AS_WRITABLE = new Set(["AuditLog", "AdminEvent", "ErrorGroup", "ErrorDay", "ErrorHit"]);

export class ViewAsWriteError extends Error {
  status = 403;
  code = "VIEW_AS";
  constructor() {
    super(VIEW_AS_WORDS);
  }
}

/** Installed once on the shared client (lib/db.ts). Prisma 5 middleware runs inside transactions too.
 *  Prisma 6 removes $use: an upgrade must move this to a client extension (tests/round-1459-view-as.test.ts fails first). */
export function installViewAsGuard(client: PrismaClient) {
  // Per client, not per process: Next can load lib/db.ts in more than one bundle, and each copy needs the guard.
  const c = client as PrismaClient & { [GUARDED]?: boolean };
  if (c[GUARDED]) return;
  c[GUARDED] = true;
  client.$use(async (params, next) => {
    if (WRITES.has(params.action) && !(params.model && VIEW_AS_WRITABLE.has(params.model)) && (await viewingNow())) throw new ViewAsWriteError();
    return next(params);
  });
}
