import { createHmac } from "node:crypto";
import { blockedHostReason } from "./net/public-host";
import type { WebhookEvent } from "./webhook-events";

/*
 * R1424: the pure half of outgoing webhooks (event names, signature, retry timing, URL rules), so tests and the
 * docs check the exact contract without a database.
 */
export { WEBHOOK_EVENTS, isWebhookEvent, type WebhookEvent } from "./webhook-events";

/** Wait before retry n (1-based): 1 m, 5 m, 30 m, 2 h, 6 h. After the last one the delivery is given up. */
export const WEBHOOK_RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000] as const;
export const WEBHOOK_TIMEOUT_MS = 10_000;
/** Deliveries in a row that ended failed before the webhook is switched off. Any success resets the count. */
export const WEBHOOK_MAX_FAILURES = 10;
export const MAX_WEBHOOKS = 5;

/** When the next try is due after `attempt` tries have failed, or null when there are no tries left. */
export function nextRetryAt(attempt: number, now = Date.now()): Date | null {
  const wait = WEBHOOK_RETRY_MS[attempt - 1];
  return wait === undefined ? null : new Date(now + wait);
}

/** X-Outlly-Signature: "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}` with the webhook secret>". */
export function webhookSignature(secret: string, t: number, body: string) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** What a receiver does: recompute and compare, and refuse a timestamp older than `toleranceS`. */
export function verifyWebhookSignature(secret: string, header: string, body: string, nowS = Math.floor(Date.now() / 1000), toleranceS = 300) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header);
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(nowS - t) > toleranceS) return false;
  const want = webhookSignature(secret, t, body).slice(-64);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0;
}

/** The URL rules that need no DNS: https, no user or password, a real host, not a private address. Null = fine. */
export function webhookUrlIssue(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "That URL isn't valid.";
  }
  if (u.protocol !== "https:") return "Webhook URLs must start with https://.";
  if (u.username || u.password) return "Take the user name and password out of the URL. Check the signature header instead.";
  // The standard https ports only, so a webhook can't be used to knock on other services of a public host.
  if (u.port && u.port !== "8443") return "Webhook URLs can use port 443 (the https default) or 8443 only.";
  if (raw.length > 2000) return "That URL is too long.";
  const why = blockedHostReason(u.hostname);
  return why ? `That URL points at ${why}, which can't receive webhooks.` : null;
}

export type WebhookPayload = { id: string; event: WebhookEvent | "test"; createdAt: string; data: unknown };
