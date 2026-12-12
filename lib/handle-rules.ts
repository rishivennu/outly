/**
 * The public @handle rules (1120), on their own so middleware can check a /@handle address (R1457) without pulling
 * the platform tables in lib/domain.ts into the edge bundle. lib/profile-card-core.ts re-exports these.
 */
export const HANDLE_MIN = 3;
export const HANDLE_MAX = 30;
/** Lowercase letters, digits, dots and underscores; starts and ends with a letter or digit; no ".." */
export const HANDLE_RE = /^[a-z0-9](?:[a-z0-9._]*[a-z0-9])?$/;

/** Words a public page or route may need one day; nobody can hold them as a handle. */
export const RESERVED_HANDLES = new Set(["admin", "administrator", "api", "app", "accounts", "billing", "calendar", "create", "help", "home", "inbox", "login", "logout", "me", "outlly", "outly", "pricing", "privacy", "root", "settings", "signup", "staff", "support", "system", "team", "terms", "verify", "www"]);
