import "server-only";
import type { Webhook, WebhookDelivery } from "@prisma/client";
import { db } from "./db";
import { HttpError } from "./http";
import { decrypt, encrypt, randomToken, sha256 } from "./crypto";
import { assertPublicUrl } from "./net/assert-public";
import { enqueue } from "./queue";
import { apiBlock, assertApiPlan, pruneRevokedKeys } from "./api-keys";
import { entitlements } from "./billing/entitlements";
import { apiPost } from "./api-v1-core";
import {
  isWebhookEvent,
  MAX_WEBHOOKS,
  nextRetryAt,
  WEBHOOK_MAX_FAILURES,
  WEBHOOK_TIMEOUT_MS,
  webhookSignature,
  webhookUrlIssue,
  type WebhookEvent,
  type WebhookPayload,
} from "./webhooks-core";

/*
 * R1424: outgoing webhooks. An event writes one WebhookDelivery row per matching webhook and queues it (once per
 * post outcome: post.published / post.failed when the whole post settles, never per destination or per retry); the
 * delivery job (and the minute sweep, for retries further out than the in-process queue holds) sends it signed,
 * retries on 1 m, 5 m, 30 m, 2 h, 6 h, and switches the webhook off after WEBHOOK_MAX_FAILURES deliveries in a row
 * gave up. Nothing here may throw into publishing: emitPostEvent swallows every error.
 */

/** Swappable so tests can stand in for the receiving server. */
export const webhookHttp = { fetch: (url: string, init: RequestInit) => fetch(url, init) };

/** A claimed delivery is held this long, so a parallel sweep or job leaves it alone while it is being sent. */
const LEASE_MS = 2 * 60_000;
/** The sweep sends this many at once and starts no new batch after SWEEP_BUDGET_MS (each send may take 10 s). */
const SWEEP_BATCH = 5;
const SWEEP_BUDGET_MS = 20_000;

/** Webhooks are part of the API: a studio whose plan has no API (it moved to Free) sends nothing. */
const planAllows = async (ownerId: string) => !apiBlock(await entitlements(ownerId));

const eventsOf = (w: Pick<Webhook, "events">): WebhookEvent[] => {
  try {
    const v = JSON.parse(w.events);
    return Array.isArray(v) ? v.filter(isWebhookEvent) : [];
  } catch {
    return [];
  }
};

export const webhookView = (w: Webhook) => ({
  id: w.id,
  url: w.url,
  events: eventsOf(w),
  active: w.active,
  failures: w.failures,
  disabledAt: w.disabledAt?.toISOString() ?? null,
  createdAt: w.createdAt.toISOString(),
});
export type WebhookView = ReturnType<typeof webhookView>;

export const deliveryView = (d: WebhookDelivery) => ({
  id: d.id,
  eventId: d.eventId,
  event: d.event,
  status: d.status,
  statusCode: d.statusCode,
  error: d.error,
  attempt: d.attempt,
  nextAttemptAt: d.status === "pending" ? d.nextAttemptAt?.toISOString() ?? null : null,
  deliveredAt: d.deliveredAt?.toISOString() ?? null,
  createdAt: d.createdAt.toISOString(),
});
export type DeliveryView = ReturnType<typeof deliveryView>;

/** The URL rules, DNS included: every address the name resolves to must be public. */
export async function assertWebhookUrl(url: string) {
  const issue = webhookUrlIssue(url);
  if (issue) throw new HttpError(400, issue, "INVALID_URL");
  try {
    await assertPublicUrl(url);
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "That URL can't receive webhooks.", "INVALID_URL");
  }
}

export async function listWebhooks(ownerId: string) {
  const rows = await db.webhook.findMany({ where: { userId: ownerId }, orderBy: { createdAt: "desc" } });
  return rows.map(webhookView);
}

async function ownedWebhook(ownerId: string, id: string) {
  const w = await db.webhook.findFirst({ where: { id, userId: ownerId } });
  if (!w) throw new HttpError(404, "We couldn't find that webhook.", "NOT_FOUND");
  return w;
}

/** Adds a webhook. The signing secret is in the answer this one time only. */
export async function createWebhook(ownerId: string, input: { url: string; events: WebhookEvent[] }) {
  await assertApiPlan(ownerId);
  if ((await db.webhook.count({ where: { userId: ownerId } })) >= MAX_WEBHOOKS) throw new HttpError(409, `You have ${MAX_WEBHOOKS} webhooks already. Remove one first.`, "TOO_MANY_WEBHOOKS");
  const url = input.url.trim();
  await assertWebhookUrl(url);
  const secret = `whsec_${randomToken(24)}`;
  const row = await db.webhook.create({ data: { userId: ownerId, url, secret: encrypt(secret), events: JSON.stringify([...new Set(input.events)]) } });
  return { secret, webhook: webhookView(row) };
}

/** Turns a webhook on or off. Turning it back on clears the failure count. */
export async function setWebhookActive(ownerId: string, id: string, active: boolean) {
  await ownedWebhook(ownerId, id);
  if (active) await assertApiPlan(ownerId);
  const row = await db.webhook.update({ where: { id }, data: active ? { active, failures: 0, disabledAt: null } : { active } });
  return webhookView(row);
}

export async function deleteWebhook(ownerId: string, id: string) {
  await ownedWebhook(ownerId, id);
  await db.$transaction([db.webhookDelivery.deleteMany({ where: { webhookId: id } }), db.webhook.delete({ where: { id } })]);
}

export async function listDeliveries(ownerId: string, id: string, take = 20) {
  await ownedWebhook(ownerId, id);
  const rows = await db.webhookDelivery.findMany({ where: { webhookId: id }, orderBy: { createdAt: "desc" }, take });
  return rows.map(deliveryView);
}

const eventId = () => `evt_${randomToken(16)}`;

async function queueDelivery(webhookId: string, payload: WebhookPayload) {
  const row = await db.webhookDelivery.create({
    data: { webhookId, eventId: payload.id, event: payload.event, payload: JSON.stringify(payload), nextAttemptAt: new Date() },
  });
  await enqueue("WEBHOOK_DELIVER", { deliveryId: row.id }, { jobId: `wh-${row.id}-0` });
  return row;
}

const duplicate = (e: unknown) => (e as { code?: string })?.code === "P2002";

/**
 * Queues `event` for every webhook of the post's studio that wants it. `outcome` names one outcome of the post: the
 * event id is made from it, so a second call for the same outcome (two jobs settling the post at once) adds nothing.
 * Never throws, and does nothing (one indexed read) when the studio has no webhook for the event.
 */
export async function emitPostEvent(event: WebhookEvent, postId: string, outcome?: string) {
  try {
    const post = await db.post.findUnique({ where: { id: postId }, select: { userId: true } });
    if (!post) return;
    const hooks = (await db.webhook.findMany({ where: { userId: post.userId, active: true } })).filter((w) => eventsOf(w).includes(event));
    if (!hooks.length || !(await planAllows(post.userId))) return;
    const full = await db.post.findUnique({ where: { id: postId }, include: { targets: true, items: true } });
    if (!full) return;
    const payload: WebhookPayload = { id: outcome ? `evt_${sha256(outcome).slice(0, 32)}` : eventId(), event, createdAt: new Date().toISOString(), data: { post: apiPost(full) } };
    for (const w of hooks) await queueDelivery(w.id, payload).catch((e) => duplicate(e) || console.error("[webhooks] queue", e));
  } catch (e) {
    console.error("[webhooks] emit", event, e);
  }
}

/** R1433: why an account needs reconnecting, in the words a person reads, by the place that found out. */
export const DISCONNECT_REASONS = {
  token_refresh_refused: "The platform refused to renew Outlly's access. Reconnect the account in Outlly.",
  publish_auth_expired: "The platform said Outlly's access expired while sending a post. Reconnect the account in Outlly.",
  remove_auth_expired: "The platform said Outlly's access expired while taking a post down. Reconnect the account in Outlly.",
  // R1495: the Content Vault reading the account's past posts.
  import_auth_expired: "The platform said Outlly's access expired while importing past posts. Reconnect the account in Outlly.",
  // R1619: the analytics sync was refused the sign-in twice in a row (lib/analytics/sync.ts).
  analytics_auth_expired: "The platform refused Outlly's access while reading the account's numbers. Reconnect the account in Outlly.",
} as const;
export type DisconnectCause = keyof typeof DISCONNECT_REASONS;

/**
 * R1433: account.disconnected (it moved to needs_reconnect) and account.connected (connected for the first time, or
 * again). Callers emit only on the change itself, so one change is one event. The payload is the account's public
 * face (id, platform, username) and a reason: never a token, never the platform's raw error. Never throws.
 */
export async function emitAccountEvent(event: "account.disconnected" | "account.connected", accountId: string, why: { cause: string; reason: string }) {
  try {
    const a = await db.socialAccount.findUnique({ where: { id: accountId }, select: { id: true, userId: true, platform: true, username: true, displayName: true, status: true } });
    if (!a) return;
    const hooks = (await db.webhook.findMany({ where: { userId: a.userId, active: true } })).filter((w) => eventsOf(w).includes(event));
    if (!hooks.length || !(await planAllows(a.userId))) return;
    const account = { id: a.id, platform: a.platform, username: a.username, displayName: a.displayName, status: a.status };
    const payload: WebhookPayload = { id: eventId(), event, createdAt: new Date().toISOString(), data: { account, cause: why.cause, reason: why.reason } };
    for (const w of hooks) await queueDelivery(w.id, payload).catch((e) => duplicate(e) || console.error("[webhooks] queue", e));
  } catch (e) {
    console.error("[webhooks] emit", event, e);
  }
}

export const emitAccountDisconnected = (accountId: string, cause: DisconnectCause) => emitAccountEvent("account.disconnected", accountId, { cause, reason: DISCONNECT_REASONS[cause] });

/**
 * A post finished sending (lib/queue/handlers.ts syncPost, on the change into published, partial or failed): one
 * post.failed when a destination really failed, else one post.published when something is live. A Stop is not a
 * failure, so a post that was only stopped sends nothing. `before` is the post's updatedAt before the change: two
 * jobs that settle the same post at the same moment both read it, so they make the same event id.
 */
export async function emitPostSettled(postId: string, before: Date) {
  try {
    const targets = await db.postTarget.findMany({ where: { postId }, select: { platformStatus: true, errorCode: true } });
    const failed = targets.some((t) => t.platformStatus === "failed" && t.errorCode !== "CANCELED");
    const event = failed ? "post.failed" : targets.some((t) => t.platformStatus === "published") ? "post.published" : null;
    if (event) await emitPostEvent(event, postId, `${postId}:${event}:${before.toISOString()}`);
  } catch (e) {
    console.error("[webhooks] settled", e);
  }
}

/** A sample event to one webhook, sent now (no retries, no effect on the failure count). */
export async function sendTestEvent(ownerId: string, id: string) {
  await assertApiPlan(ownerId);
  await ownedWebhook(ownerId, id);
  const payload: WebhookPayload = { id: eventId(), event: "test", createdAt: new Date().toISOString(), data: { message: "This is a test event from Outlly." } };
  const row = await db.webhookDelivery.create({ data: { webhookId: id, eventId: payload.id, event: "test", payload: JSON.stringify(payload), nextAttemptAt: new Date() } });
  await deliverWebhook(row.id);
  return deliveryView((await db.webhookDelivery.findUnique({ where: { id: row.id } }))!);
}

async function send(w: Webhook, d: WebhookDelivery): Promise<{ ok: boolean; statusCode: number | null; error: string | null }> {
  try {
    await assertWebhookUrl(w.url);
  } catch (e) {
    return { ok: false, statusCode: null, error: e instanceof Error ? e.message : "Refused URL." };
  }
  const t = Math.floor(Date.now() / 1000);
  try {
    const res = await webhookHttp.fetch(w.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Outlly-Webhooks/1",
        "x-outlly-event": d.event,
        "x-outlly-delivery": d.id,
        "x-outlly-signature": webhookSignature(decrypt(w.secret), t, d.payload),
      },
      body: d.payload,
      // A redirect could hop to a private address after the check above, so a 30x is a failed delivery.
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});
    const ok = res.status >= 200 && res.status < 300;
    return { ok, statusCode: res.status, error: ok ? null : `The endpoint answered ${res.status}.` };
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { ok: false, statusCode: null, error: timedOut ? "No answer within 10 seconds." : "Couldn't reach the endpoint." };
  }
}

/** Sends one due delivery. Safe to call twice: the claim lets one caller through. */
export async function deliverWebhook(deliveryId: string) {
  const now = new Date();
  const claimed = await db.webhookDelivery.updateMany({
    // A second of slack: a timer can fire a hair before the time it was set for.
    where: { id: deliveryId, status: "pending", nextAttemptAt: { lte: new Date(now.getTime() + 1000) } },
    data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
  });
  if (!claimed.count) return;
  const d = await db.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { webhook: true } });
  if (!d) return;
  const test = d.event === "test";
  // A downgrade stops deliveries already queued too. Not the endpoint's fault, so it never counts toward switching off.
  if (!(await planAllows(d.webhook.userId))) {
    await db.webhookDelivery.update({ where: { id: d.id }, data: { status: "failed", error: "Your plan has no webhooks.", nextAttemptAt: null } });
    return;
  }
  if (!d.webhook.active && !test) {
    await db.webhookDelivery.update({ where: { id: d.id }, data: { status: "failed", error: "The webhook is turned off.", nextAttemptAt: null } });
    return;
  }
  const r = await send(d.webhook, d);
  const attempt = d.attempt + 1;
  if (r.ok) {
    await db.webhookDelivery.update({ where: { id: d.id }, data: { status: "delivered", statusCode: r.statusCode, error: null, attempt, deliveredAt: new Date(), nextAttemptAt: null } });
    if (!test && d.webhook.failures) await db.webhook.update({ where: { id: d.webhook.id }, data: { failures: 0 } });
    return;
  }
  const next = test ? null : nextRetryAt(attempt);
  await db.webhookDelivery.update({
    where: { id: d.id },
    data: { status: next ? "pending" : "failed", statusCode: r.statusCode, error: r.error, attempt, nextAttemptAt: next },
  });
  if (next) {
    await enqueue("WEBHOOK_DELIVER", { deliveryId: d.id }, { delayMs: next.getTime() - Date.now(), jobId: `wh-${d.id}-${attempt}` });
    return;
  }
  if (test) return;
  const failures = d.webhook.failures + 1;
  await db.webhook.update({
    where: { id: d.webhook.id },
    data: failures >= WEBHOOK_MAX_FAILURES ? { failures, active: false, disabledAt: new Date() } : { failures },
  });
}

/**
 * The minute sweep: deliveries whose time has come (retries hours out, or a job lost to a restart). It runs inside the
 * cron's time budget, so a few dead endpoints must not hold up the steps after it: SWEEP_BATCH at a time, and no new
 * batch once `budgetMs` is used. What is left waits for the next sweep.
 */
export async function sweepWebhooks(now = new Date(), opts: { limit?: number; prune?: boolean; budgetMs?: number } = {}) {
  const started = Date.now();
  const due = await db.webhookDelivery.findMany({ where: { status: "pending", nextAttemptAt: { lte: now } }, select: { id: true }, orderBy: { nextAttemptAt: "asc" }, take: opts.limit ?? 25 });
  let sent = 0;
  while (sent < due.length && Date.now() - started < (opts.budgetMs ?? SWEEP_BUDGET_MS)) {
    const batch = due.slice(sent, sent + SWEEP_BATCH);
    for (const r of await Promise.allSettled(batch.map((d) => deliverWebhook(d.id)))) if (r.status === "rejected") console.error("[webhooks] deliver", r.reason);
    sent += batch.length;
  }
  // The log is for "recent deliveries": 30 days is plenty. Revoked API keys go after 90 days on the same slot.
  const pruned = opts.prune ? (await db.webhookDelivery.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 30 * 86_400_000) }, status: { not: "pending" } } })).count : 0;
  const keys = opts.prune ? await pruneRevokedKeys(now) : 0;
  return { sent, left: due.length - sent, pruned, keys };
}
