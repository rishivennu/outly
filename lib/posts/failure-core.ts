/**
 * R1619: what kind of failure a destination has, and what the creator can do about it. Pure and client-safe: the
 * worker (retry policy), the attempt history, the Needs attention list and System Health all read this one table,
 * so a code can never be "temporary" in one place and "fix it yourself" in another.
 *
 *  - temporary: the platform or the network had a moment. Outlly tries again by itself, with backoff and jitter.
 *  - user: the creator can fix it (reconnect, change the file, shorten the words, pick a new time, approve it).
 *  - permanent: sending the same thing again cannot work as it stands (already posted, switched off, unknown).
 */
export type FailClass = "temporary" | "user" | "permanent";

const TEMPORARY = new Set(["NETWORK", "RATE_LIMITED", "PLATFORM_DOWN"]);
const USER = new Set(["AUTH_EXPIRED", "NOT_CONNECTED", "FORBIDDEN", "MEDIA_REJECTED", "TOO_LONG", "NEEDS_APPROVAL", "MISSED_SLOT", "CANCELED"]);

/** The codes the creator clears themselves. A stop is theirs too, but it is not a problem to fix, so it is left out. */
export const USER_FIX_CODES: readonly string[] = [...USER].filter((c) => c !== "CANCELED");

export function failureClass(code: string | null | undefined): FailClass {
  if (code && TEMPORARY.has(code)) return "temporary";
  if (code && USER.has(code)) return "user";
  return "permanent";
}

/** The fixes the Needs attention list offers for a failed destination, most useful first. "details" is always last. */
export type FixAction = "reconnect" | "fix_media" | "edit_caption" | "retry" | "reschedule" | "details";

export function fixActions(code: string | null | undefined): FixAction[] {
  switch (code) {
    case "AUTH_EXPIRED":
    case "NOT_CONNECTED":
      return ["reconnect", "retry", "details"];
    case "FORBIDDEN":
      return ["reconnect", "retry", "details"];
    case "MEDIA_REJECTED":
      return ["fix_media", "retry", "details"];
    case "TOO_LONG":
      return ["edit_caption", "retry", "details"];
    case "MISSED_SLOT":
    case "CANCELED":
      return ["retry", "reschedule", "details"];
    case "DUPLICATE":
    case "PLATFORM_OFF":
    case "NEEDS_APPROVAL":
      return ["details"];
    default:
      return failureClass(code) === "temporary" ? ["retry", "reschedule", "details"] : ["retry", "details"];
  }
}

/**
 * Masks credentials in a platform's error text before it is stored or logged: query-string and JSON tokens, bearer
 * headers, and any long opaque run (the same 32-character rule the connect screen uses). Ids people read (fbtrace_id,
 * HTTP codes, error names) are shorter and stay. Cut to `max` characters.
 */
export function redactSecrets(s: string | null | undefined, max = 2000): string | null {
  if (s == null) return null;
  const out = String(s)
    .replace(/((?:access|refresh|id)_token|client_secret|code|password|api_key|key|sig|signature)=([^&\s"']+)/gi, "$1=[hidden]")
    .replace(/("(?:access|refresh|id)_token"\s*:\s*")[^"]*"/gi, '$1[hidden]"')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, "$1 [hidden]")
    .replace(/[A-Za-z0-9_\-]{32,}/g, "[hidden]");
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}
