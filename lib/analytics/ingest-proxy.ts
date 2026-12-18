import { posthogHost } from "./config";

/** R1520: what the /ingest proxy passes to PostHog. Never cookie, authorization or anything else the browser holds. */
export const INGEST_REQUEST_HEADERS = ["content-type", "content-encoding", "user-agent", "accept", "accept-language", "origin"] as const;
/** And what comes back: no set-cookie, no content-length or content-encoding (fetch has already decoded the body). */
export const INGEST_RESPONSE_HEADERS = ["content-type", "cache-control", "access-control-allow-origin", "vary"] as const;
/** Event batches are a few KB (session recording is off); anything near this is not ours. */
export const INGEST_BODY_MAX = 2 * 1024 * 1024;

const SEGMENT = /^[A-Za-z0-9._~-]{1,200}$/;

/** PostHog URL for /ingest/<path>; static files come from its assets host, as the old rewrite did. Null: refuse. */
export function ingestTarget(path: string[], search: string, host = posthogHost()): string | null {
  if (path.length === 0 || path.length > 8 || path.some((s) => !SEGMENT.test(s) || s === "." || s === "..")) return null;
  const base = path[0] === "static" ? host.replace(/^https:\/\/(us|eu)\.i\./, "https://$1-assets.i.") : host;
  if (!/^https:\/\/[a-z0-9.-]+$/.test(base) || search.length > 4096) return null;
  return `${base}/${path.join("/")}${search}`;
}
