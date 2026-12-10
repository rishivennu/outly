/** R1424: the events a webhook can subscribe to. No imports, so the Settings screen can read the same list. */
export const WEBHOOK_EVENTS = ["post.published", "post.failed", "post.scheduled", "account.disconnected", "account.connected"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const isWebhookEvent = (v: unknown): v is WebhookEvent => typeof v === "string" && (WEBHOOK_EVENTS as readonly string[]).includes(v);
