/**
 * R1619: one answer to "can this account post right now, and if not, why", from what is stored. Pure and client-safe.
 * The database keeps three durable states (connected, needs_reconnect, disconnected); the other four the product
 * shows are derived here, so no new writer of SocialAccount.status was needed and every screen agrees:
 *  - reconnect_required: the platform refused the sign-in for good (status needs_reconnect).
 *  - provider_restricted: the platform is switched off on Outlly, or the app behind it is out of API credit.
 *  - refreshing: a token refresh is running right now (only the process doing it knows; callers pass it).
 *  - missing_permissions: the account was connected without a permission this needs, or the platform said so.
 *  - temporarily_unavailable: the last token refresh failed for a passing reason (network, platform down); Outlly
 *    tries again by itself and posts are not failed for it.
 */
export type AccountState =
  | "connected"
  | "refreshing"
  | "temporarily_unavailable"
  | "missing_permissions"
  | "reconnect_required"
  | "disconnected"
  | "provider_restricted";

export type AccountStateInput = {
  status: string;
  refreshError?: string | null;
  refreshErrorAt?: Date | string | null;
};
export type AccountStateSync = { lastError?: string | null; cooldownUntil?: Date | string | null } | null | undefined;
export type AccountStateOpts = {
  now?: number;
  refreshing?: boolean;
  /** The platform is switched off on Outlly, or its app has no API credit left. */
  restricted?: boolean;
  /** Permissions this use needs, and the ones the account granted (null: not known, so not judged). */
  needs?: readonly string[];
  granted?: readonly string[] | null;
};

/** A passing refresh failure older than this is no longer shown (the next good refresh clears it anyway). */
export const REFRESH_ERROR_SHOWN_MS = 6 * 3600_000;

const at = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).getTime());

export function accountState(a: AccountStateInput, sync?: AccountStateSync, o: AccountStateOpts = {}): AccountState {
  const now = o.now ?? Date.now();
  if (a.status === "disconnected") return "disconnected";
  if (a.status === "needs_reconnect") return "reconnect_required";
  if (o.restricted) return "provider_restricted";
  if (o.refreshing) return "refreshing";
  if (o.granted && o.needs?.some((n) => !o.granted!.includes(n))) return "missing_permissions";
  // The insights read was refused for a permission: posting may still work, but the account is not whole.
  const cool = at(sync?.cooldownUntil);
  if (sync?.lastError === "FORBIDDEN" && cool !== null && cool > now) return "missing_permissions";
  const failedAt = at(a.refreshErrorAt);
  if (a.refreshError && failedAt !== null && now - failedAt < REFRESH_ERROR_SHOWN_MS) return "temporarily_unavailable";
  return "connected";
}

/** Whether a post may be handed to this account now. A passing refresh problem does not stop a post: the worker retries. */
export const canPublish = (s: AccountState) => s === "connected" || s === "refreshing" || s === "temporarily_unavailable" || s === "missing_permissions";

export const ACCOUNT_STATE_COPY: Record<AccountState, { label: string; tone: "ok" | "info" | "warn" | "danger"; body: string; action?: string }> = {
  connected: { label: "Connected", tone: "ok", body: "Ready to post." },
  refreshing: { label: "Renewing access", tone: "info", body: "Outlly is renewing its access with the platform. This takes a moment." },
  temporarily_unavailable: { label: "Temporarily unavailable", tone: "warn", body: "The platform didn't answer when Outlly renewed its access. It tries again by itself; your posts still go out." },
  missing_permissions: { label: "Missing permissions", tone: "warn", body: "The account was connected without a permission Outlly needs. Reconnect it and allow everything Outlly asks for.", action: "Reconnect" },
  reconnect_required: { label: "Reconnect needed", tone: "danger", body: "The platform signed Outlly out. Posts to this account will fail until you reconnect.", action: "Reconnect" },
  disconnected: { label: "Disconnected", tone: "danger", body: "This account is no longer connected.", action: "Connect again" },
  provider_restricted: { label: "Paused by the platform", tone: "warn", body: "Posting to this platform is paused on Outlly right now. Nothing you need to do." },
};
