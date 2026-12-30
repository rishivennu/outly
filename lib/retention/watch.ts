import "server-only";
import { dayStamp } from "../alerts-core";
import { db } from "../db";
import { PLATFORM_META, isPlatform } from "../domain";
import { parseNotifyPrefs, type NotifyPrefs } from "../notify-core";
import { recordEvent } from "../notify-engine";
import { isPracticeAccount } from "../social/registry";
import { zoneParts } from "./core";
import { notify } from "./notices";
import { CLASH_MIN, GATHER_HOUR, LATE_AFTER_MIN, LATE_UNTIL_MIN, clashKey, clashOf, gatherCopy, gatherDue, summaryCopy, type Slot } from "./watch-core";

/*
 * R1623: what the engine notices on its own, on the 5-minute housekeeping slot: a scheduled post still waiting past its
 * time, two posts booked on top of each other, the gathered note of whoever asked for one a day or a week, and the
 * evening summary. Each is a small indexed read that finds nothing on an ordinary run.
 */

const MIN = 60_000;
const DAY = 864e5;
const name = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);
const titleOf = (p: { title: string | null; hook: string | null }) => (p.title || p.hook || "Your post").split("\n")[0].slice(0, 60);

const TARGETS = { select: { platform: true, practice: true, socialAccountId: true, socialAccount: { select: { id: true, platformUserId: true } } } } as const;
type T = { platform: string; practice: boolean; socialAccountId: string | null; socialAccount: { id: string; platformUserId: string } | null };
const realOf = (ts: T[]) => ts.filter((t) => !t.practice && !(t.socialAccount && isPracticeAccount(t.socialAccount)));

const toldAlready = async (keys: string[]) => new Set(keys.length ? (await db.notice.findMany({ where: { key: { in: keys } }, select: { key: true } })).map((n) => n.key) : []);

/** Posts one run already saw waiting. The first sweep after a restart finds everything late and starts it, so a post is only called late when it was still there on the run after. */
const seenLate = new Set<string>();

export async function sweepLate(now = new Date()) {
  const posts = await db.post.findMany({
    where: { status: "scheduled", requireApproval: false, scheduledAt: { lte: new Date(now.getTime() - LATE_AFTER_MIN * MIN), gt: new Date(now.getTime() - LATE_UNTIL_MIN * MIN) } },
    select: { id: true, userId: true, title: true, hook: true, scheduledAt: true, targets: TARGETS },
    orderBy: { scheduledAt: "asc" },
    take: 50,
  });
  const keys = new Map(posts.map((p) => [`late:${p.id}:${p.scheduledAt!.getTime()}`, p]));
  // Said once: raising it again would mark a notice the person already read as new.
  const said = await toldAlready([...keys.keys()]);
  let sent = 0;
  for (const [key, p] of keys) {
    if (said.has(key) || !seenLate.has(key) || !realOf(p.targets).length) continue;
    const r = await notify(
      p.userId,
      { kind: "post_delayed", tone: "warn", title: "A scheduled post is running late", body: `"${titleOf(p)}" should be out by now and is still waiting. Outlly keeps trying. Open it to send it yourself.`, href: `/create?post=${p.id}`, action: "Open the post", key, postId: p.id },
      { now },
    );
    if (r.created) sent++;
  }
  seenLate.clear();
  for (const k of keys.keys()) seenLate.add(k);
  return { waiting: posts.length, sent };
}

/** Only posts booked or moved since the last few runs are compared, each with its neighbours in time. */
export async function sweepClashes(now = new Date()) {
  const fresh = await db.post.findMany({
    where: { status: "scheduled", scheduledAt: { gt: now }, updatedAt: { gte: new Date(now.getTime() - 12 * MIN) } },
    select: { id: true, userId: true, scheduledAt: true, format: true, batchId: true, splitGroup: true, targets: TARGETS },
    orderBy: { scheduledAt: "asc" },
    take: 60,
  });
  const slot = (p: (typeof fresh)[number]): Slot => ({ id: p.id, at: p.scheduledAt!.getTime(), format: p.format, batchId: p.batchId, splitGroup: p.splitGroup, accounts: realOf(p.targets).flatMap((t) => t.socialAccountId ?? []) });
  const told = new Set<string>();
  let sent = 0;
  for (const p of fresh) {
    // One a person a run: a drag that lands on three posts is one question, not three.
    if (told.has(p.userId)) continue;
    const mine = slot(p);
    if (!mine.accounts.length) continue;
    const near = await db.post.findMany({
      where: { userId: p.userId, id: { not: p.id }, status: "scheduled", scheduledAt: { gt: new Date(mine.at - CLASH_MIN * MIN), lt: new Date(mine.at + CLASH_MIN * MIN) } },
      select: { id: true, userId: true, title: true, hook: true, scheduledAt: true, format: true, batchId: true, splitGroup: true, targets: TARGETS },
      take: 20,
    });
    const hit = clashOf(mine, near.map(slot));
    if (!hit) continue;
    told.add(p.userId);
    const key = clashKey(mine, hit);
    if ((await toldAlready([key])).size) continue;
    const platform = p.targets.find((t) => t.socialAccountId && hit.accounts.includes(t.socialAccountId))?.platform ?? "";
    const tz = (await db.user.findUnique({ where: { id: p.userId }, select: { timezone: true } }))?.timezone || "UTC";
    const r = await notify(
      p.userId,
      { kind: "schedule_conflict", tone: "warn", title: `Two posts at almost the same time on ${name(platform)}`, body: "They are booked within 10 minutes of each other. Give each one some room, or leave it if you meant it.", href: `/calendar?day=${dayStamp(p.scheduledAt!, tz)}`, action: "Open calendar", key, platform, postId: p.id },
      { now },
    );
    if (r.created) sent++;
  }
  return { checked: fresh.length, sent };
}

/** What the platforms added per post since `since`. A post first read today brings its whole past with it, so it waits a day. */
async function gains(userId: string, since: Date, until: Date) {
  const inOwner = { practice: false, post: { userId } };
  const rows = await db.targetMetric.groupBy({ by: ["targetId"], where: { capturedAt: { gt: since, lte: until }, target: inOwner }, _sum: { views: true } });
  const up = rows.filter((r) => (r._sum.views ?? 0) > 0);
  if (!up.length) return [];
  const ids = up.map((r) => r.targetId);
  const [known, targets] = await Promise.all([
    db.targetMetric.groupBy({ by: ["targetId"], where: { targetId: { in: ids }, capturedAt: { lte: since } }, _count: { _all: true } }),
    db.postTarget.findMany({ where: { id: { in: ids } }, select: { id: true, postId: true, platform: true, title: true, publishedAt: true, post: { select: { title: true, hook: true } } } }),
  ]);
  const old = new Set(known.map((k) => k.targetId));
  const by = new Map(targets.map((t) => [t.id, t]));
  return up.flatMap((r) => {
    const t = by.get(r.targetId);
    if (!t || (!old.has(r.targetId) && (!t.publishedAt || t.publishedAt < since))) return [];
    return [{ id: t.postId, title: titleOf({ title: t.title || t.post.title, hook: t.post.hook }), platform: name(t.platform), views: r._sum.views ?? 0 }];
  });
}

const heldBack = (userId: string, reason: "daily" | "weekly", since: Date) =>
  db.notifyDelivery.groupBy({ by: ["category"], where: { userId, channel: "push", status: "skipped", reason, createdAt: { gte: since } }, _count: { _all: true } }).then((rs) => rs.map((r) => ({ tab: r.category, n: r._count._all })));

type Person = { id: string; timezone: string; notifyPrefs: string | null };
export async function sendEvening(u: Person, p: NotifyPrefs, now: Date): Promise<string[]> {
  const tz = u.timezone || "UTC";
  const { hour, day: weekday } = zoneParts(now, tz);
  if (hour !== GATHER_HOUR) return [];
  const day = dayStamp(now, tz);
  const due = gatherDue(p, hour, weekday);
  const wants = [...due.map((d) => `gathered:${u.id}:${d.every}:${day}`), ...(p.ev.daily_summary ? [`daysum:${u.id}:${day}`] : [])];
  if (!wants.length) return [];
  const done = new Set((await db.notifyEvent.findMany({ where: { idemKey: { in: wants } }, select: { idemKey: true } })).map((r) => r.idemKey));
  const out: string[] = [];
  const say = async (kind: "gathered" | "daily_summary", key: string, payload: Record<string, unknown>) => {
    const r = await recordEvent({ userId: u.id, kind, source: "sweep:evening", idemKey: key, payload: { tone: "info", key, ...payload }, nextAt: now });
    if (r.id && !r.duplicate) out.push(kind);
  };
  // One note in the evening, not two: with the summary on, what was gathered today rides along in it.
  let carried = false;
  const sumKey = `daysum:${u.id}:${day}`;
  if (p.ev.daily_summary) {
    if (done.has(sumKey)) carried = true;
    else {
      const since = new Date(now.getTime() - DAY);
      const [today, before, held] = await Promise.all([gains(u.id, since, now), gains(u.id, new Date(now.getTime() - 2 * DAY), since), due.some((d) => d.every === "daily") ? heldBack(u.id, "daily", since) : []]);
      const c = summaryCopy(today, before.reduce((t, r) => t + r.views, 0), held.reduce((t, h) => t + h.n, 0));
      if (c) {
        await say("daily_summary", sumKey, { title: c.title, body: c.body, href: "/analytics", action: "View insights", postId: c.bestId });
        carried = true;
      }
    }
  }
  for (const d of due) {
    const key = `gathered:${u.id}:${d.every}:${day}`;
    if (done.has(key) || (d.every === "daily" && carried)) continue;
    const c = gatherCopy(d.every, await heldBack(u.id, d.every, new Date(now.getTime() - d.days * DAY)));
    if (c) await say("gathered", key, { ...c, href: "/settings/notifications#nf-history", action: "Open notifications" });
  }
  return out;
}

/** Only people who asked for a rhythm or the summary are looked at: everyone else has neither word in their settings. */
export async function sweepEvening(now = new Date()) {
  const people: Person[] = await db.user.findMany({
    where: { OR: [{ notifyPrefs: { contains: ':"daily"' } }, { notifyPrefs: { contains: ':"weekly"' } }, { notifyPrefs: { contains: '"daily_summary":true' } }] },
    select: { id: true, timezone: true, notifyPrefs: true },
    take: 2000,
  });
  let sent = 0;
  for (const u of people) sent += (await sendEvening(u, parseNotifyPrefs(u.notifyPrefs), now).catch((e) => (console.error("[notify] evening", (e as Error).message), []))).length;
  return { looked: people.length, sent };
}

export async function sweepWatch(now = new Date()) {
  const late = await sweepLate(now).catch((e) => (console.error("[notify] late", e), null));
  const clash = await sweepClashes(now).catch((e) => (console.error("[notify] clash", e), null));
  const evening = await sweepEvening(now).catch((e) => (console.error("[notify] evening", e), null));
  return { late, clash, evening };
}
