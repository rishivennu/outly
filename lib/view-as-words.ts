/**
 * R1459: Admin "View as", the rules with no keys in them: the cookie's name, the words, who may, and what is refused
 * while it is set. No imports, so the browser (banner, lib/client/api.ts) and middleware share them. Signing and
 * reading the cookie is lib/view-as-core.ts.
 */

export const VIEW_AS_COOKIE = "outly_viewas";
/** Set by middleware on every studio request (page or API) while the cookie is there; lib/view-as-guard.ts reads it. */
export const VIEW_AS_HEADER = "x-view-as";
export const VIEW_AS_TTL_S = 30 * 60;
export const VIEW_AS_REASON_MIN = 4;
export const VIEW_AS_REASON_MAX = 300;
export const VIEW_AS_ROLES = ["super", "support"] as const;
export const canViewAs = (role: string | null | undefined) => !!role && (VIEW_AS_ROLES as readonly string[]).includes(role);

export const VIEW_AS_WORDS = "You are viewing this account as an admin. Nothing can be changed. Stop viewing to work as yourself again.";

/** The admin console itself (pages and API): never marked, never refused. */
export const isConsolePath = (path: string) => path === "/admin" || path.startsWith("/admin/") || path === "/api/admin" || path.startsWith("/api/admin/");

/** Reads that hand over the person's documents or private details (invoices with tax ids, devices and IP addresses). */
const PRIVATE_READS = [/^\/api\/pip\/file(\/|$)/, /^\/api\/billing\/(invoices|credit-notes)\//, /^\/api\/me\/(sessions|devices)(\/|$)/];

/**
 * While the cookie is set: what this request may not do (null = fine). Every write anywhere but the admin console,
 * plus the reads that act or hand over the person's data: connecting or reconnecting an account (OAuth start and
 * callback), signing in or out, the data export, the public API, two-step sign-in (under /api/auth), clip downloads,
 * invoices and the device list. Media previews stay, or the studio would be blank. Reads that would change
 * something on the way (marking a message read, an AI charge) are stopped at the database (lib/view-as-guard.ts).
 */
export function viewAsBlock(method: string, path: string): string | null {
  if (isConsolePath(path)) return null;
  const write = !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  if (write && path.startsWith("/api/")) return VIEW_AS_WORDS;
  if (!path.startsWith("/api/")) return null;
  if (/^\/api\/accounts\/[^/]+\/(connect|callback)$/.test(path)) return VIEW_AS_WORDS;
  if (path === "/api/auth" || path.startsWith("/api/auth/")) return VIEW_AS_WORDS;
  if (path === "/api/v1" || path.startsWith("/api/v1/")) return VIEW_AS_WORDS;
  if (path === "/api/settings/export" || path.startsWith("/api/settings/export/")) return VIEW_AS_WORDS;
  if (/^\/api\/clipper\/clips\/[^/]+\/download$/.test(path)) return VIEW_AS_WORDS;
  if (PRIVATE_READS.some((r) => r.test(path))) return VIEW_AS_WORDS;
  return null;
}

/** "12 min left", for the banner. */
export function minutesLeft(exp: number, now = Date.now()) {
  return Math.max(0, Math.ceil((exp * 1000 - now) / 60_000));
}
