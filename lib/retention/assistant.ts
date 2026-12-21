import "server-only";
import { db } from "../db";
import { dayStamp } from "../alerts-core";
import { notifyConfig } from "../notify-config";
import { assistKey, dueIdleTier, dueSlot, minutesAway, pickLine } from "../notify-assist";
import { parseNotifyPrefs, GREET_LABEL, type GreetSlot } from "../notify-core";
import { recordEvent } from "../notify-engine";
import { FACTS_FRESH_MS, INDIA_ZONES, fillName, greetingBody, idleCopy, laterBody, type NudgeFacts } from "../notify-voice-core";
import { zoneParts } from "./core";
import { goalFor } from "./sweep";

/**
 * 1141 section 19: the assistant's own two nudges, both decided in the creator's own time zone by the
 * minute sweeper.
 *
 *   Greetings     at 08:00, 13:00, 18:00 and 21:00 local, once per slot per day, only the slots the
 *                 creator left on. The line rotates (admin templates), the second line is read from their
 *                 own calendar, so it never claims anything that is not true.
 *   Inactivity    30 minutes, a day, three days and a week away, one step each spell away.
 *
 * Both go through the event table rather than straight to notify(), so a push service having a bad minute
 * means a retry and not a missed day. Nobody is nudged who has been gone longer than AWAY_GIVE_UP: after a
 * month it is the win-back email's job, and a greeting would read as if we had not noticed.
 */
export const AWAY_GIVE_UP_MIN = 30 * 24 * 60;
/** How many creators one sweep will look at. Greetings land inside a nine-minute window, so this is plenty. */
export const SCAN = 2000;
/** And how many will actually be written in one minute, so a big slot cannot stall the sweeper. */
export const SEND_CAP = 300;

type Cand = { id: string; name: string; timezone: string; notifyPrefs: string | null; lastActiveAt: Date | null; lastSeenAt: Date | null };

/** The creators worth looking at: anyone who has used Outlly at least once and not left for good. */
export async function assistCandidates(now: Date) {
  const floor = new Date(now.getTime() - AWAY_GIVE_UP_MIN * 60_000);
  return db.user.findMany({
    where: { OR: [{ lastActiveAt: { gte: floor } }, { lastSeenAt: { gte: floor } }] },
    select: { id: true, name: true, timezone: true, notifyPrefs: true, lastActiveAt: true, lastSeenAt: true },
    take: SCAN,
  });
}

const lastHere = (u: Cand) => {
  const a = u.lastActiveAt?.getTime() ?? 0;
  const s = u.lastSeenAt?.getTime() ?? 0;
  return a || s ? new Date(Math.max(a, s)) : null;
};

/**
 * The one true line under a greeting, read from the creator's own posts. No numbers are invented: if there
 * is nothing to say, it says there is nothing scheduled yet.
 */
export async function greetBody(userId: string, now: Date) {
  const soon = new Date(now.getTime() + 864e5);
  const [due, drafts] = await Promise.all([
    db.post.count({ where: { userId, status: "scheduled", scheduledAt: { gte: now, lt: soon } } }),
    db.post.count({ where: { userId, status: "draft" } }),
  ]);
  if (due) return `You have ${due} post${due === 1 ? "" : "s"} going out in the next day.`;
  if (drafts) return `${drafts} draft${drafts === 1 ? " is" : "s are"} waiting. Pick one up when you have a minute.`;
  return "Nothing is scheduled yet. A few minutes now sets up the day.";
}

/**
 * R1550: everything a personal nudge may mention, read from the creator's own posts at send time. Nothing
 * else reaches the warm lines, so they cannot claim what is not true.
 */
export async function nudgeFacts(userId: string, now: Date): Promise<NudgeFacts> {
  const soon = new Date(now.getTime() + 864e5);
  const [user, dueSoon, scheduled, drafts, last] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { postingGoal: true, timezone: true } }),
    db.post.count({ where: { userId, status: "scheduled", scheduledAt: { gte: now, lt: soon } } }),
    db.post.count({ where: { userId, status: "scheduled", scheduledAt: { gte: now } } }),
    db.post.count({ where: { userId, status: "draft", archivedAt: null } }),
    db.postTarget.findFirst({ where: { post: { userId }, practice: false, platformStatus: "published", publishedAt: { not: null, lte: now } }, orderBy: { publishedAt: "desc" }, select: { publishedAt: true } }),
  ]);
  const timezone = user?.timezone || "UTC";
  let week = { done: 0, goal: 0, streak: 0 };
  try {
    if (user) week = await goalFor({ id: userId, postingGoal: user.postingGoal, timezone }, now);
  } catch {
    // A broken time zone: say nothing about the week rather than something wrong.
  }
  return {
    drafts,
    dueSoon,
    scheduled,
    weekDone: week.done,
    goal: Math.max(0, week.goal),
    streak: week.streak,
    lastPostDays: last?.publishedAt ? Math.floor((now.getTime() - last.publishedAt.getTime()) / 864e5) : null,
    india: INDIA_ZONES.has(timezone),
  };
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

/**
 * The keys of `keys` already recorded, in one read per 500. The sweeps run every minute and re-offer the same
 * greeting or away step until its window passes, so this comes first: a creator's posts are only read (nudgeFacts)
 * for a nudge that is really about to be written.
 */
async function sentKeys(keys: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < keys.length; i += 500) {
    const rows = await db.notifyEvent.findMany({ where: { idemKey: { in: keys.slice(i, i + 500) } }, select: { idemKey: true } }).catch(() => []);
    for (const r of rows) out.add(r.idemKey);
  }
  return out;
}

/** What a personal nudge carries so a late send falls back to a line without facts (lib/notify-engine noticeHandler). */
const freshness = (now: Date, seed: string) => ({ freshUntil: new Date(now.getTime() + FACTS_FRESH_MS).toISOString(), later: laterBody(seed) });

/**
 * Records the greeting event for one creator and slot. Exported so a test, or the admin's test send, can call it.
 * `personal` (the admin's switch, on by default) writes the line underneath for this creator; off keeps the plain one.
 */
export async function recordGreeting(u: { id: string; name: string }, slot: GreetSlot, day: string, lines: string[], now: Date, personal = true) {
  const seed = `${u.id}:${day}:${slot}`;
  const key = assistKey.greet(u.id, day, slot);
  const title = pickLine(lines, seed, firstName(u.name) || "there");
  if (!title) return { id: null, duplicate: true };
  // Already greeted in this slot: done, before any of their posts are read.
  const seen = await db.notifyEvent.findUnique({ where: { idemKey: key }, select: { id: true } }).catch(() => null);
  if (seen) return { id: seen.id, duplicate: true };
  const body = personal ? greetingBody(slot, await nudgeFacts(u.id, now), seed, title) : await greetBody(u.id, now);
  return recordEvent({
    userId: u.id,
    kind: "greet",
    source: `sweep:greet:${slot}`,
    idemKey: key,
    payload: { title, body, href: "/home", action: "Open Outlly", tone: "info", key, ...(personal ? freshness(now, seed) : {}) },
    nextAt: now,
  });
}

export async function sweepGreetings(now = new Date(), cand?: Cand[]) {
  const cfg = await notifyConfig();
  const users = cand ?? (await assistCandidates(now));
  const out = { looked: users.length, sent: 0 };
  const due: { u: Cand; slot: GreetSlot; day: string; key: string }[] = [];
  for (const u of users) {
    const tz = u.timezone || "UTC";
    let hour = 0, minute = 0, day = "";
    try {
      ({ hour, minute } = zoneParts(now, tz));
      day = dayStamp(now, tz);
    } catch {
      continue;
    }
    const slot = dueSlot(hour, minute);
    if (!slot || !cfg.greet[slot].on) continue;
    if (!parseNotifyPrefs(u.notifyPrefs).assist.greet[slot]) continue;
    due.push({ u, slot, day, key: assistKey.greet(u.id, day, slot) });
  }
  // A slot is open for nine minutes: every creator greeted in the first one is skipped here in one read.
  const sent = await sentKeys(due.map((d) => d.key));
  for (const d of due) {
    if (out.sent >= SEND_CAP) break;
    if (sent.has(d.key)) continue;
    // One bad row (a broken time zone, a deleted user) skips that creator, never the rest of the sweep.
    const r = await recordGreeting(d.u, d.slot, d.day, cfg.greet[d.slot].lines, now, cfg.personal).catch(() => null);
    if (r?.id && !r.duplicate) out.sent++;
  }
  return out;
}

export async function sweepInactivity(now = new Date(), cand?: Cand[]) {
  const cfg = await notifyConfig();
  const users = cand ?? (await assistCandidates(now));
  const out = { looked: users.length, sent: 0 };
  const due: { u: Cand; tier: NonNullable<ReturnType<typeof dueIdleTier>>; away: number; key: string }[] = [];
  for (const u of users) {
    if (!parseNotifyPrefs(u.notifyPrefs).assist.inactivity) continue;
    const since = lastHere(u);
    const away = minutesAway(since, now);
    if (!Number.isFinite(away) || away > AWAY_GIVE_UP_MIN) continue;
    const tier = dueIdleTier(away, cfg.idle);
    if (!tier) continue;
    due.push({ u, tier, away, key: assistKey.idle(u.id, tier, since) });
  }
  // A step stays due every minute until the next one, so most of these were sent already: one read skips them all.
  const sent = await sentKeys(due.map((d) => d.key));
  for (const { u, tier, away, key } of due) {
    if (out.sent >= SEND_CAP) break;
    if (sent.has(key)) continue;
    const step = cfg.idle[tier];
    const name = firstName(u.name);
    // R1550: the nudge asks after them first, then says one true thing about their own posts.
    const facts = cfg.personal ? await nudgeFacts(u.id, now).catch(() => null) : null;
    const copy = facts ? idleCopy(tier, step, { ...facts, awayDays: Math.floor(away / 1440) }, key, name) : { title: fillName(step.title, name), body: fillName(step.body, name) };
    const r = await recordEvent({
      userId: u.id,
      kind: "inactivity",
      source: `sweep:idle:${tier}`,
      idemKey: key,
      payload: { ...copy, href: tier === "m30" ? "/create" : "/home", action: "Open Outlly", tone: "info", key, ...(facts ? freshness(now, key) : {}) },
      nextAt: now,
    }).catch(() => null);
    if (r?.id && !r.duplicate) out.sent++;
  }
  return out;
}

/** What the minute sweeper calls: one scan of creators, both rules, then the events are drained as usual. */
export async function sweepAssistant(now = new Date()) {
  const users = await assistCandidates(now);
  const [greet, idle] = [await sweepGreetings(now, users), await sweepInactivity(now, users)];
  return { looked: users.length, greeted: greet.sent, nudged: idle.sent };
}

/** For the settings screen: the four slots with their label and whether the admin has the slot switched on. */
export async function greetSlots() {
  const cfg = await notifyConfig();
  return (Object.keys(GREET_LABEL) as GreetSlot[]).map((s) => ({ slot: s, label: GREET_LABEL[s], available: cfg.greet[s].on }));
}
