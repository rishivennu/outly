import "server-only";
import { db } from "../db";
import { env } from "../env";
import { getConfig } from "../settings";
import { sendEmail, templates } from "../email";
import { pushToUser } from "../push/fcm";
import { webPushToUser, type WebPushMessage } from "../push/webpush";
import { bucketOf, cooldownFor, decide, kindsInBucket, ttlFor, urgencyFor, type AssistKey, type CategoryId, type EventKey } from "../notify-core";
import { notifyConfig } from "../notify-config";
import { logDeliveries, plannedRows, type DeliveryRow } from "../notify-log";
import { loadNotifyPrefs, unreadCount } from "../notify";
import { PLATFORM_META, isPlatform } from "../domain";
import { isPracticeAccount } from "../social/registry";
import { coverPreviewUrl, fromApp, previewUrl } from "../media/preview";
import { noticeKey, parseKey, weekStamp } from "./core";

export interface NoticeInput {
  /** Every event a creator can switch, the assistant's own nudges, and three that answer to no switch (R1447 repeats, goals, R1623 gathered notes they asked for). */
  kind: EventKey | AssistKey | "goal_nudge" | "recycle" | "gathered";
  tone: "danger" | "warn" | "info";
  title: string;
  body: string;
  href?: string | null;
  action?: string | null;
  key: string;
  /** R1623: what it is about: its platform icon, its thumbnail, and the per-platform and per-account switches. */
  platform?: string | null;
  accountId?: string | null;
  postId?: string | null;
}

const platformName = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);
const absolute = (href: string) => (href.startsWith("http") ? href : `${env.APP_URL}${href}`);

/**
 * Records a notice once per key. A repeat of the same key brings an old, read notice back to
 * the top instead of piling up copies. Email goes out only the first time, and never in maintenance.
 * 1118: the creator's notification settings decide where it goes (lib/notify-core.ts decide): an event switched
 * off makes no notice at all; in-app off files it as read; push waits out quiet hours (it still lands in the bell).
 */
/** 1136: extras for the phone or computer notification only (the bell and email don't use them). */
export type PushExtras = Pick<WebPushMessage, "icon" | "platform" | "reply" | "who" | "keepOpen" | "actions"> & {
  /** Device tag: a newer push with the same tag replaces the older one (a busy post shows one comment, the latest). */
  tag?: string;
};

/**
 * 1141: when this cooldown bucket last spoke to this creator. The per-category cooldown reads it so a
 * burst of comments on one post, or three account warnings in a row, arrive as one buzz and not six.
 */
export async function lastBucketNotice(userId: string, bucket: CategoryId | "assist", now: Date) {
  const kinds = kindsInBucket(bucket);
  if (!kinds.length) return null;
  const row = await db.notice.findFirst({ where: { userId, kind: { in: kinds }, createdAt: { lte: now } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  return row?.createdAt ?? null;
}

export async function notify(userId: string, n: NoticeInput, opts: { email?: boolean; now?: Date; minutesLeft?: number; push?: PushExtras; eventId?: string | null } = {}) {
  const now = opts.now ?? new Date();
  const prefs = await loadNotifyPrefs(userId);
  // 1141: the admin's global pause and per-category cooldowns live in the Setting table, not in the creator's
  // own switches, so support can quiet a noisy rule for everyone without touching anyone's preferences.
  const cfg = await notifyConfig();
  const bucket = bucketOf(n.kind);
  const cooldownMin = cooldownFor(n.kind, cfg.cooldown);
  const lastInBucketAt = bucket && cooldownMin > 0 ? await lastBucketNotice(userId, bucket, now) : null;
  const d = decide(prefs, n.kind, now, prefs.tz, { paused: cfg.paused, cooldownMin, lastInBucketAt, platform: n.platform, accountId: n.accountId });
  const log = (rows: DeliveryRow[], noticeId?: string | null) => logDeliveries(userId, n.kind, rows, { eventId: opts.eventId ?? null, noticeId: noticeId ?? null });
  if (!d.wanted) {
    await log(plannedRows(d));
    return { created: false, id: null, skipped: true, reason: d.reason };
  }
  const existing = await db.notice.findUnique({ where: { key: n.key } });
  if (existing) {
    if (existing.readAt && d.bell) await db.notice.update({ where: { id: existing.id }, data: { readAt: null, hiddenAt: null, title: n.title, body: n.body, createdAt: now } });
    return { created: false, id: existing.id };
  }
  const created = await db.notice
    .create({ data: { userId, kind: n.kind, tone: n.tone, title: n.title, body: n.body, href: n.href ?? null, action: n.action ?? null, key: n.key, readAt: d.bell ? null : now, platform: n.platform ?? null, accountId: n.accountId ?? null, postId: n.postId ?? null } })
    .catch((e) => {
      // Two workers racing on the same key: the other one won, and that is quiet. Anything else is a real failure: it
      // is logged by name, and the caller carries on (the sweeps notify in loops; one bad row must not stop the rest).
      if ((e as { code?: string } | null)?.code !== "P2002") console.error(JSON.stringify({ evt: "notice.create_failed", kind: n.kind, error: (e as Error)?.name ?? "error" }));
      return null;
    });
  if (!created) return { created: false, id: null };
  const rows = plannedRows(d);
  // Same once-per-key rule as the notice itself, so a retry never buzzes the phone twice.
  if (d.push) {
    const fcm = await pushToUser(userId, { title: n.title, body: n.body, href: n.href });
    const web = await webPushToUser(
      userId,
      {
        title: n.title,
        body: n.body,
        href: n.href,
        tag: opts.push?.tag ?? n.key,
        kind: n.kind,
        id: created.id,
        badge: await unreadCount(userId).catch(() => 0),
        icon: opts.push?.icon ?? (n.platform && isPlatform(n.platform) ? `/brand/platforms/${n.platform}-192.png` : undefined),
        platform: opts.push?.platform,
        reply: opts.push?.reply,
        who: opts.push?.who,
        keepOpen: opts.push?.keepOpen,
        actions: opts.push?.actions,
      },
      { ttl: ttlFor(n.kind, opts.minutesLeft), urgency: urgencyFor(n.kind) as "normal" | "high" },
    );
    if (fcm.sent) rows.push({ channel: "fcm", status: "sent", detail: `${fcm.sent} device${fcm.sent === 1 ? "" : "s"}` });
    rows.push(
      web.sent ? { channel: "push", status: "sent", detail: `${web.sent} of ${web.devices}` } : web.queued ? { channel: "push", status: "queued", detail: `${web.queued} waiting` } : { channel: "push", status: web.devices ? "failed" : "skipped", reason: web.devices ? "push_error" : "no_device" },
    );
  }
  if (opts.email && d.email && !(await getConfig("site")).maintenance) {
    const u = await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
    if (u) {
      let ok = true;
      await sendEmail({
        to: u.email,
        kind: "notice",
        subject: n.title,
        html: templates.notice({ name: u.name.split(" ")[0], title: n.title, body: n.body, url: absolute(n.href ?? "/home"), action: n.action ?? "Open Outlly", tone: n.tone }),
      }).catch(() => {
        ok = false;
      });
      rows.push({ channel: "email", status: ok ? "sent" : "failed", reason: ok ? null : "email_error" });
    }
  }
  await log(rows, created.id);
  return { created: true, id: created.id };
}

/** Called when a target gives up for good. Practice runs stay quiet. One email per post, however many platforms failed. */
export async function noticeFailedTarget(targetId: string, code: string) {
  const t = await db.postTarget.findUnique({
    where: { id: targetId },
    select: { id: true, practice: true, platform: true, postId: true, socialAccount: { select: { id: true, platformUserId: true } }, post: { select: { userId: true, title: true, hook: true, scheduledAt: true } } },
  });
  if (!t || t.practice || (t.socialAccount && isPracticeAccount(t.socialAccount))) return;
  // The owner can switch failure alerts off (1037). A sign-out still raises the reconnect notice: that one blocks every post.
  if (!(await loadNotifyPrefs(t.post.userId)).ev.post_failed) {
    if (code === "AUTH_EXPIRED" && t.socialAccount) await noticeReconnect(t.post.userId, t.socialAccount.id, t.platform);
    return;
  }
  const name = platformName(t.platform);
  const title = (t.post.title || t.post.hook || "Your post").split("\n")[0].slice(0, 60);
  const prefix = `fail:${t.postId}:`;
  const sibling = await db.notice.count({ where: { key: { startsWith: prefix } } });
  await notify(
    t.post.userId,
    {
      kind: "post_failed",
      tone: "danger",
      title: `"${title}" didn't post to ${name}`,
      body:
        code === "AUTH_EXPIRED"
          ? `${name} signed Outlly out, so the post couldn't go out. Reconnect, then retry it.`
          : code === "PLATFORM_OFF"
            ? `${name} is switched off on Outlly right now, so the post wasn't sent there. The rest of the post is fine.`
            : code === "TOO_LONG"
              ? `The words couldn't be shortened to fit ${name}'s limit, so the post wasn't sent there. Edit it and retry.`
              : `${name} turned the post down. Open it to see why and retry.`,
      // R1623: the posting screen of that very post, where Retry is, instead of the list of failed posts.
      href: `/create?post=${t.postId}`,
      action: code === "AUTH_EXPIRED" || code === "PLATFORM_OFF" ? "See what happened" : "Retry publishing",
      key: noticeKey.failed(t.postId, t.id),
      platform: t.platform,
      accountId: t.socialAccount?.id ?? null,
      postId: t.postId,
    },
    { email: sibling === 0 },
  );
  if (code === "AUTH_EXPIRED" && t.socialAccount) await noticeReconnect(t.post.userId, t.socialAccount.id, t.platform);
}

export async function noticeReconnect(userId: string, accountId: string, platform: string, now = new Date()) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  const name = platformName(platform);
  return notify(
    userId,
    { kind: "reconnect", tone: "danger", title: `Reconnect ${name}`, body: `${name} signed Outlly out. Posts to it will fail until you reconnect, which takes about a minute.`, href: "/accounts", action: `Reconnect ${name}`, key: noticeKey.reconnect(accountId, weekStamp(now, u?.timezone ?? "UTC")), platform, accountId },
    { email: true },
  );
}

/**
 * Tokens that can't refresh themselves (no refresh token) and end within a week get a warning,
 * once per account per week. Accounts already marked for reconnect get the reconnect notice.
 */
export async function sweepAccountHealth(now = new Date()) {
  const soon = new Date(now.getTime() + 7 * 864e5);
  const accounts = await db.socialAccount.findMany({
    where: { OR: [{ status: "needs_reconnect" }, { status: "connected", refreshToken: null, tokenExpiresAt: { gt: now, lt: soon } }] },
    select: { id: true, userId: true, platform: true, platformUserId: true, status: true, tokenExpiresAt: true, user: { select: { timezone: true } } },
    take: 200,
  });
  let sent = 0;
  for (const a of accounts) {
    if (isPracticeAccount(a)) continue;
    const week = weekStamp(now, a.user.timezone);
    if (a.status === "needs_reconnect") {
      if ((await noticeReconnect(a.userId, a.id, a.platform, now)).created) sent++;
      continue;
    }
    const days = Math.max(1, Math.ceil((a.tokenExpiresAt!.getTime() - now.getTime()) / 864e5));
    const name = platformName(a.platform);
    const r = await notify(
      a.userId,
      { kind: "token_expiring", tone: "warn", title: `${name} access ends ${days <= 1 ? "tomorrow" : `in ${days} days`}`, body: `${name} only lets Outlly post for a limited time. Reconnect before then so nothing you scheduled fails.`, href: "/accounts", action: `Reconnect ${name}`, key: noticeKey.expiring(a.id, week), platform: a.platform, accountId: a.id },
      { email: true },
    );
    if (r.created) sent++;
  }
  return { checked: accounts.length, sent };
}

/** Marks notices read once the thing they were about is fixed: the post went out, or the account is healthy again. */
export async function resolveStale(userId: string, now = new Date()) {
  const open = await db.notice.findMany({ where: { userId, readAt: null, kind: { in: ["post_failed", "reconnect", "token_expiring"] } }, select: { id: true, key: true } });
  if (!open.length) return 0;
  const done: string[] = [];
  const targets = open.filter((n) => n.key.startsWith("fail:")).map((n) => ({ id: n.id, ...parseKey(n.key) }));
  const accts = open.filter((n) => !n.key.startsWith("fail:")).map((n) => ({ id: n.id, ...parseKey(n.key) }));
  if (targets.length) {
    const rows = await db.postTarget.findMany({ where: { id: { in: targets.map((t) => t.b) } }, select: { id: true, platformStatus: true } });
    const st = new Map(rows.map((r) => [r.id, r.platformStatus]));
    for (const t of targets) if (st.get(t.b) !== "failed") done.push(t.id); // published, retrying, or the post was deleted
  }
  if (accts.length) {
    const rows = await db.socialAccount.findMany({ where: { id: { in: accts.map((a) => a.a) } }, select: { id: true, status: true, refreshToken: true, tokenExpiresAt: true } });
    const by = new Map(rows.map((r) => [r.id, r]));
    const week = now.getTime() + 7 * 864e5;
    for (const a of accts) {
      const r = by.get(a.a);
      const healthy = !r || r.status === "disconnected" || (r.status === "connected" && (!!r.refreshToken || !r.tokenExpiresAt || r.tokenExpiresAt.getTime() > week));
      if (healthy) done.push(a.id);
    }
  }
  if (done.length) await db.notice.updateMany({ where: { id: { in: done } }, data: { readAt: now } });
  return done.length;
}

/** R1623: the pictures of the posts a page of notices is about. Only the owner's own posts, one query. */
async function thumbsOf(userId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const posts = await db.post.findMany({ where: { id: { in: [...new Set(ids)] }, userId }, select: { id: true, coverKey: true, media: { select: { id: true, storageKey: true, thumbnailKey: true, mimeType: true } } } });
  const app = await fromApp();
  const out = new Map<string, string>();
  for (const p of posts) {
    const url = (await coverPreviewUrl(p.id, p.coverKey, { app })) ?? (p.media ? await previewUrl(p.media, "thumb", { app }) : null);
    if (url) out.set(p.id, url);
  }
  return out;
}

/** The bell: unread first. History (Settings > Notifications): newest first, up to 60. Cleared ones never show. */
export async function listNotices(userId: string, opts: { history?: boolean } = {}) {
  await resolveStale(userId).catch(() => 0);
  const rows = await db.notice.findMany({
    where: { userId, hiddenAt: null },
    orderBy: opts.history ? [{ createdAt: "desc" }] : [{ readAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
    take: opts.history ? 60 : 30,
  });
  const thumbs = await thumbsOf(userId, rows.flatMap((n) => n.postId ?? [])).catch(() => new Map<string, string>());
  return rows.map((n) => ({
    id: n.id,
    kind: n.kind,
    tone: n.tone,
    title: n.title,
    body: n.body,
    href: n.href,
    action: n.action,
    read: !!n.readAt,
    createdAt: n.createdAt.toISOString(),
    platform: n.platform,
    postId: n.postId,
    thumb: n.postId ? (thumbs.get(n.postId) ?? null) : null,
  }));
}

/**
 * Called once when a send settles with at least one place live (10-16g). In-app only, no email: a
 * failure already has its own notice and email. Practice runs stay quiet. Links to the posting screen,
 * which shows the summary.
 */
export async function noticePostLive(postId: string) {
  const p = await db.post.findUnique({
    where: { id: postId },
    select: { userId: true, title: true, hook: true, targets: { select: { platform: true, platformStatus: true, practice: true, socialAccount: { select: { id: true, platformUserId: true } } } } },
  });
  if (!p) return;
  const real = p.targets.filter((t) => !t.practice && !(t.socialAccount && isPracticeAccount(t.socialAccount)));
  const live = real.filter((t) => t.platformStatus === "published");
  if (!live.length) return;
  const rest = real.filter((t) => t.platformStatus === "failed");
  const names = (ts: { platform: string }[]) => {
    const n = ts.map((t) => platformName(t.platform));
    return n.length <= 1 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
  };
  const title = (p.title || p.hook || "Your post").split("\n")[0].slice(0, 60);
  await notify(p.userId, {
    kind: "post_live",
    tone: rest.length ? "warn" : "info",
    title: `"${title}" is live on ${names(live)}`,
    body: rest.length ? `${names(rest)} still ${rest.length === 1 ? "needs" : "need"} a hand. Open it to see what happened.` : "Everything went out. Open it for the links to each post.",
    href: `/create?post=${postId}`,
    action: rest.length ? "See what happened" : "View post",
    key: noticeKey.live(postId),
    postId,
    platform: live.length === 1 && !rest.length ? live[0].platform : null,
    accountId: live.length === 1 && !rest.length ? (live[0].socialAccount?.id ?? null) : null,
  });
}
