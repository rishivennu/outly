import "server-only";
import { db } from "../db";
import { payloadOf, pushToSub, type WebPushMessage } from "../push/webpush";
import { MAX_REJECTS, retryDelayMs } from "../push/webpush-core";
import { adminQuiet, BURST, categoriesFor, decideAdmin, deviceHealth, groupKeyOf, levelOf, parseAdminPrefs, ruleOf, speaksAgain, type AdminPrefs } from "./notify-core";
import type { AdminRole } from "./perms";

/*
 * R1623: the admin side of the notification engine. An AdminEvent used to end in the bell; now each one is also offered
 * to every admin who may see it, under their own choices, as one PushDelivery row per device. That table is the queue
 * (pending, retrying) and the record (accepted, failed, gone) in one, so nothing is lost by a restart and every
 * failure can be read afterwards in Admin > Alerts.
 *
 * Sending never happens inside the request that raised the event: rows are written, then a drain runs on its own and the
 * minute sweep picks up whatever is left. "accepted" means Apple, Google, Mozilla or Microsoft took the message; only a
 * receipt from the device itself (shownAt) says it was displayed.
 */

const SUB = { id: true, adminId: true, device: true, client: true, endpoint: true, p256dh: true, auth: true, vapidKey: true, failures: true, admin: { select: { active: true } } } as const;
export type AdminEventOpts = { /** Names the problem when the title changes from one repeat to the next. */ groupKey?: string; /** false: bell only, whatever the catalogue says. */ push?: boolean; /** A check that runs every few minutes found the same thing still going on: the open row gets the newest words, and nothing is counted or pushed again. */ refresh?: boolean };

/*
 * Reports of one problem take turns. Looking for the open row and then writing is two steps, so two reports in the
 * same moment both found nothing and both wrote a row (and rang twice). The site is one process, so a line kept in
 * memory is enough; while a deploy swaps processes two can still overlap for a moment.
 */
const lines = new Map<string, Promise<void>>();
function inTurn<T>(key: string, job: () => Promise<T>): Promise<T> {
  const mine = (lines.get(key) ?? Promise.resolve()).then(job);
  const tail = mine.then(() => {}, () => {});
  lines.set(key, tail);
  void tail.then(() => void (lines.get(key) === tail && lines.delete(key)));
  return mine;
}

/** Records the event (or raises the count of the row it repeats) and queues the pushes. Never throws. */
export async function raiseAdminEvent(kind: string, title: string, body?: string, href?: string, opts: AdminEventOpts = {}, now = new Date()) {
  try {
    const groupKey = groupKeyOf(kind, title, opts.groupKey);
    const write = async () => {
      if (groupKey) {
        const minutes = ruleOf(kind).group!;
        const open = await db.adminEvent.findFirst({ where: { groupKey, ...(Number.isFinite(minutes) ? { createdAt: { gte: new Date(now.getTime() - minutes * 60_000) } } : {}) }, orderBy: { createdAt: "desc" }, select: { id: true } });
        if (open) return { repeated: true, row: await db.adminEvent.update({ where: { id: open.id }, data: { ...(opts.refresh ? {} : { count: { increment: 1 } }), lastAt: now, kind, title, ...(body ? { body } : {}), ...(href ? { href } : {}) } }) };
      }
      return { repeated: false, row: await db.adminEvent.create({ data: { kind, title, body, href, groupKey } }) };
    };
    const { row, repeated } = groupKey ? await inTurn(groupKey, write) : await write();
    if (repeated) {
      if (opts.push !== false && !opts.refresh && speaksAgain(row.count)) await enqueue({ id: row.id, kind, title: `${title} (${row.count} times)`, body, href }, `${row.id}:${row.count}`, now);
      return { id: row.id, repeated: true };
    }
    if (opts.push !== false) await enqueue({ id: row.id, kind, title, body, href }, row.id, now);
    return { id: row.id, repeated: false };
  } catch (e) {
    console.error(JSON.stringify({ evt: "admin.event_failed", kind, error: (e as Error)?.name ?? "error" }));
    return null;
  }
}

type Ev = { id: string; kind: string; title: string; body?: string | null; href?: string | null };

async function enqueue(ev: Ev, tag: string, now: Date) {
  if (ruleOf(ev.kind).push !== true) return 0;
  const admins = await db.adminUser.findMany({ where: { active: true, pushSubs: { some: { muted: false } } }, select: { id: true, role: true, notifyPrefs: true, pushSubs: { where: { muted: false }, select: { id: true, device: true, client: true } } } });
  let n = 0;
  for (const a of admins) {
    const recent = await db.pushDelivery.findMany({ where: { scope: "admin", ownerId: a.id, createdAt: { gte: new Date(now.getTime() - BURST.minutes * 60_000) }, eventId: { not: null } }, distinct: ["eventId"], select: { eventId: true } });
    if (!decideAdmin(ev.kind, a.role as AdminRole, parseAdminPrefs(a.notifyPrefs), now, recent.length).push) continue;
    const level = levelOf(ev.kind);
    const r = await db.pushDelivery.createMany({
      data: a.pushSubs.map((s) => ({
        scope: "admin", ownerId: a.id, subId: s.id, device: `${s.device}, ${s.client}`, kind: ev.kind, tag: `ev:${tag}`, eventId: ev.id, status: "pending", nextAt: now,
        ttl: level === "critical" ? 24 * 3600 : 12 * 3600, urgency: level === "info" ? "normal" : "high",
        payload: payloadFor({ title: ev.title, body: ev.body ?? "Open the console for the details.", href: ev.href ?? "/admin", tag: `ev:${tag}`, kind: ev.kind }),
      })),
    });
    n += r.count;
  }
  if (n) kick();
  return n;
}

/** The message as JSON, kept on the row so a retry says exactly what the first try did. */
const payloadFor = (m: WebPushMessage) => JSON.stringify(m);

let running: Promise<unknown> | null = null;
/** Sends what is queued, soon and outside the request. The minute sweep is the safety net, so this may be lost. */
function kick() {
  if (process.env.NODE_ENV === "test" || running) return;
  running = new Promise((r) => setTimeout(r, 50)).then(() => drainAdminPushes()).catch((e) => console.error("[admin-push]", e)).finally(() => (running = null));
}

const LEASE_MS = 2 * 60_000;

export type DrainResult = { tried: number; accepted: number; retrying: number; failed: number; gone: number };

/** Sends every admin push that is due. Safe to run twice at once: a row is claimed before it is sent. */
export async function drainAdminPushes(now = new Date(), limit = 40): Promise<DrainResult> {
  const out: DrainResult = { tried: 0, accepted: 0, retrying: 0, failed: 0, gone: 0 };
  const began = Date.now();
  const rows = await db.pushDelivery.findMany({ where: { scope: "admin", status: { in: ["pending", "retrying"] }, nextAt: { lte: now } }, orderBy: { nextAt: "asc" }, take: limit });
  for (let i = 0; i < rows.length; i += 4)
    await Promise.all(
      rows.slice(i, i + 4).map(async (row) => {
        const mine = await db.pushDelivery.updateMany({ where: { id: row.id, status: row.status, nextAt: row.nextAt }, data: { nextAt: new Date(now.getTime() + (Date.now() - began) + LEASE_MS), attempts: { increment: 1 } } });
        if (!mine.count) return;
        out.tried++;
        out[await sendRow({ ...row, attempts: row.attempts + 1 }, now)]++;
      }),
    );
  return out;
}

type Row = { id: string; subId: string; payload: string | null; ttl: number; urgency: string; tag: string; attempts: number; createdAt: Date };
type End = "accepted" | "retrying" | "failed" | "gone";
export const statusText = (http: number | null, outcome: string) =>
  outcome === "gone" ? "The device is no longer subscribed" : outcome === "local" ? "The message could not be encrypted" : http === null ? "The push service did not answer" : http === 429 ? "The push service asked us to slow down" : http >= 500 ? `The push service had a problem (${http})` : `The push service refused it (${http})`;

async function finish(id: string, status: End, now: Date, data: { httpStatus?: number | null; error?: string | null; nextAt?: Date | null } = {}) {
  const over = status !== "retrying";
  await db.pushDelivery.update({ where: { id }, data: { status, httpStatus: data.httpStatus ?? null, error: data.error ?? null, nextAt: over ? null : data.nextAt, ...(over ? { payload: null } : {}), ...(status === "accepted" ? { sentAt: now } : {}) } }).catch(() => null);
  return status;
}

async function sendRow(row: Row, now: Date): Promise<End> {
  const sub = await db.adminPushSub.findUnique({ where: { id: row.subId }, select: SUB });
  if (!sub) return finish(row.id, "gone", now, { error: "The device was removed" });
  if (!sub.admin.active) return finish(row.id, "failed", now, { error: "That admin account is switched off" });
  const left = row.ttl - Math.floor((now.getTime() - row.createdAt.getTime()) / 1000);
  if (left <= 0 || !row.payload) return finish(row.id, "failed", now, { error: "It waited too long to still be worth sending" });
  const m = JSON.parse(row.payload) as WebPushMessage;
  const { outcome, status } = await pushToSub(sub, payloadOf({ ...m, deliveryId: row.id }), left, row.urgency, row.tag);
  if (outcome === "sent") {
    await db.adminPushSub.update({ where: { id: sub.id }, data: { failures: 0, lastPushAt: now, lastError: null } }).catch(() => null);
    return finish(row.id, "accepted", now, { httpStatus: status });
  }
  const error = statusText(status, outcome);
  if (outcome === "gone" || (outcome === "rejected" && sub.failures + 1 >= MAX_REJECTS)) {
    await db.adminPushSub.deleteMany({ where: { id: sub.id } });
    return finish(row.id, "gone", now, { httpStatus: status, error });
  }
  await db.adminPushSub.update({ where: { id: sub.id }, data: { lastError: error, lastErrorAt: now, ...(outcome === "rejected" ? { failures: { increment: 1 } } : {}) } }).catch(() => null);
  const delay = outcome === "retry" ? retryDelayMs(row.attempts) : undefined;
  if (delay === undefined) return finish(row.id, "failed", now, { httpStatus: status, error });
  return finish(row.id, "retrying", now, { httpStatus: status, error, nextAt: new Date(now.getTime() + delay) });
}

/**
 * One message to chosen devices right now, answered with what each push service said: the test button, Watchdog and Live
 * Support, whose callers need the outcome. A temporary refusal stays in the queue and goes out with the next sweep.
 */
export async function pushAdminsNow(m: WebPushMessage, subs: { id: string; adminId: string; device: string; client: string }[], o: { ttl: number; urgency: string; now?: Date; tag?: string }) {
  const now = o.now ?? new Date();
  const tag = o.tag ?? m.tag;
  return Promise.all(
    subs.map(async (s) => {
      const data = { scope: "admin", ownerId: s.adminId, device: `${s.device}, ${s.client}`, kind: m.kind ?? "", eventId: null, status: "pending", ttl: o.ttl, urgency: o.urgency, payload: payloadFor({ ...m, tag }), attempts: 1, nextAt: new Date(now.getTime() + LEASE_MS), createdAt: now };
      // The same subject again (a Watchdog reminder, a later chat message) reuses its row: one live record per device and tag.
      const row = await db.pushDelivery.upsert({ where: { subId_tag: { subId: s.id, tag } }, create: { subId: s.id, tag, ...data }, update: { ...data, sentAt: null, shownAt: null, clickedAt: null, error: null, httpStatus: null } });
      return { subId: s.id, adminId: s.adminId, deliveryId: row.id, status: await sendRow(row, now) };
    }),
  );
}

/** A device's own word that the alert was displayed or tapped (public/sw.js). The delivery id is the unguessable proof. */
export async function pushReceipt(id: string, what: "shown" | "clicked", now = new Date()) {
  const row = await db.pushDelivery.findUnique({ where: { id }, select: { scope: true, subId: true, shownAt: true, clickedAt: true, createdAt: true } });
  if (!row || now.getTime() - row.createdAt.getTime() > 3 * 864e5) return false;
  const shownAt = row.shownAt ?? now;
  await db.pushDelivery.update({ where: { id }, data: { shownAt, ...(what === "clicked" && !row.clickedAt ? { clickedAt: now } : {}) } });
  if (row.scope === "admin") await db.adminPushSub.updateMany({ where: { id: row.subId }, data: { lastShownAt: now } });
  return true;
}

export const KEEP_DAYS = 30;
/** Old delivery rows go in small bites on the housekeeping slot. */
export async function pruneDeliveries(now = new Date(), take = 500) {
  const old = await db.pushDelivery.findMany({ where: { createdAt: { lt: new Date(now.getTime() - KEEP_DAYS * 864e5) } }, select: { id: true }, take });
  if (!old.length) return 0;
  return (await db.pushDelivery.deleteMany({ where: { id: { in: old.map((r) => r.id) } } })).count;
}

export async function adminPrefsOf(adminId: string): Promise<AdminPrefs> {
  const a = await db.adminUser.findUnique({ where: { id: adminId }, select: { notifyPrefs: true } });
  return parseAdminPrefs(a?.notifyPrefs);
}

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/** Everything Admin > Alerts shows for the signed-in admin. Endpoints and keys never leave the server. */
export async function adminAlertState(admin: { id: string; role: AdminRole }, now = new Date()) {
  const [prefs, subs, log, ok, bad, waiting] = await Promise.all([
    adminPrefsOf(admin.id),
    db.adminPushSub.findMany({ where: { adminId: admin.id }, orderBy: { lastSeenAt: "desc" }, select: { id: true, platform: true, device: true, client: true, installed: true, muted: true, failures: true, createdAt: true, lastSeenAt: true, lastPushAt: true, lastShownAt: true, lastError: true, lastErrorAt: true } }),
    db.pushDelivery.findMany({ where: { scope: "admin", ownerId: admin.id }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, kind: true, device: true, status: true, error: true, attempts: true, createdAt: true, sentAt: true, shownAt: true, clickedAt: true, eventId: true } }),
    db.pushDelivery.findFirst({ where: { scope: "admin", ownerId: admin.id, status: "accepted" }, orderBy: { sentAt: "desc" }, select: { sentAt: true, device: true } }),
    db.pushDelivery.findFirst({ where: { scope: "admin", ownerId: admin.id, status: { in: ["failed", "gone", "retrying"] } }, orderBy: { createdAt: "desc" }, select: { createdAt: true, device: true, error: true, status: true } }),
    db.pushDelivery.count({ where: { scope: "admin", ownerId: admin.id, status: { in: ["pending", "retrying"] } } }),
  ]);
  const titles = new Map((await db.adminEvent.findMany({ where: { id: { in: log.flatMap((l) => (l.eventId ? [l.eventId] : [])) } }, select: { id: true, title: true } })).map((e) => [e.id, e.title]));
  return {
    prefs,
    categories: categoriesFor(admin.role),
    quietNow: adminQuiet(prefs, now),
    devices: subs.map((s) => ({ ...s, health: deviceHealth(s, now.getTime()), createdAt: s.createdAt.toISOString(), lastSeenAt: s.lastSeenAt.toISOString(), lastPushAt: iso(s.lastPushAt), lastShownAt: iso(s.lastShownAt), lastErrorAt: iso(s.lastErrorAt) })),
    lastOk: ok?.sentAt ? { at: ok.sentAt.toISOString(), device: ok.device } : null,
    lastFail: bad ? { at: bad.createdAt.toISOString(), device: bad.device, error: bad.error, status: bad.status } : null,
    waiting,
    log: log.map(({ eventId, ...l }) => ({ ...l, title: (eventId && titles.get(eventId)) || null, createdAt: l.createdAt.toISOString(), sentAt: iso(l.sentAt), shownAt: iso(l.shownAt), clickedAt: iso(l.clickedAt) })),
  };
}
export type AdminAlertState = Awaited<ReturnType<typeof adminAlertState>>;
