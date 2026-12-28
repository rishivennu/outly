import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { db } from "../db";
import { HttpError } from "../http";
import { isPlatform, type Platform } from "../domain";
import { ACTIVE_WHERE } from "../posts/library";
import { connectedAccounts } from "../services";
import { inScope, pickAccount, type Scope } from "../profiles-core";
import { scheduledJobState, enqueue } from "../queue";
import { addDays, civilAt, civilKey, daysBetween, dayStart, type Civil } from "../agent/dates-core";
import {
  DEFAULT_SCHEDULE_PREFS,
  NO_CONFLICTS,
  PLAN_HORIZON_DAYS,
  batchConflicts,
  batchSummary,
  calendarGrid,
  commitCheck,
  conflictLine,
  findAvailable,
  frequencyLabel,
  frequencyOf,
  hmOf,
  intervalConflicts,
  intervalOf,
  mergeConflicts,
  nextFree,
  platformTimesOf,
  prefsOf,
  rangeOf,
  suggestTimes,
  timesConflicts,
  PREFS_VERSION,
  type BatchSummary,
  type CalEntry,
  type ConflictSummary,
  type EntryKind,
  type Frequency,
  type GridDay,
  type HM,
  type LimitScope,
  type Policy,
  type Proposal,
  type SchedulePrefs,
  type TimeRules,
  type TimesResult,
} from "./calendar-core";

/**
 * R1589: the server half of the shared calendar service (lib/schedule/calendar-core.ts is the pure half). Every
 * flow that books a time (batch uploader, Clipper series, Launch, the Calendar, the Agent, the planner, the queue)
 * reads the calendar here, checks it with the same rules, and writes under the same per-workspace lock.
 */

/* ---------- preferences ---------- */

const prefsKey = (ownerId: string) => `schedprefs:${ownerId}`;

export async function readSchedulePrefs(ownerId: string): Promise<SchedulePrefs> {
  const row = await db.setting.findUnique({ where: { key: prefsKey(ownerId) } }).catch(() => null);
  if (!row) return { ...DEFAULT_SCHEDULE_PREFS };
  try {
    return prefsOf(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_SCHEDULE_PREFS };
  }
}

/** Only the fields sent change; `limit: null` takes the limit off (R1601: the same for intervalMin, range, platformTimes). */
export async function saveSchedulePrefs(ownerId: string, patch: { limit?: unknown; scope?: unknown; time?: unknown; intervalMin?: unknown; range?: unknown; platformTimes?: unknown }): Promise<SchedulePrefs> {
  const cur = await readSchedulePrefs(ownerId);
  const next: SchedulePrefs = {
    limit: "limit" in patch ? frequencyOf(patch.limit) : cur.limit,
    scope: "scope" in patch ? (patch.scope === "workspace" ? "workspace" : "account") : cur.scope,
    time: "time" in patch ? hmOf(patch.time) : cur.time,
    intervalMin: "intervalMin" in patch ? intervalOf(patch.intervalMin) : cur.intervalMin,
    range: "range" in patch ? rangeOf(patch.range) : cur.range,
    platformTimes: "platformTimes" in patch ? platformTimesOf(patch.platformTimes) : cur.platformTimes,
  };
  // R1601: versioned, so an explicit "workspace" saved from now on is told apart from the old default.
  const value = JSON.stringify({ v: PREFS_VERSION, ...next });
  await db.setting.upsert({ where: { key: prefsKey(ownerId) }, create: { key: prefsKey(ownerId), value }, update: { value } });
  return next;
}

/* ---------- reservations ---------- */

const HOLD_PREFIX = "schedhold:";
/** A reservation lasts this long unless its flow books or lets it go first. */
export const HOLD_TTL_MS = 30 * 60_000;
export const HOLD_ITEMS_MAX = 120;
type HoldJson = { items: { at: string; accounts: string[]; title?: string | null }[]; until: number };
const holdKey = (ownerId: string, id: string) => `${HOLD_PREFIX}${ownerId}:${id}`;
const HOLD_ID = /^[A-Za-z0-9_-]{8,40}$/;
export const isHoldId = (v: unknown): v is string => typeof v === "string" && HOLD_ID.test(v);

/**
 * Times a flow is about to book (a batch on its preview, a Clipper series being reviewed). Other flows count them as
 * taken until they are booked, released or expire, so two tabs planning at once never pick the same free days.
 */
export async function createHold(ownerId: string, items: { at: Date; accounts: string[]; title?: string | null }[], o: { ttlMs?: number; replace?: string | null } = {}): Promise<string> {
  const id = o.replace && isHoldId(o.replace) ? o.replace : randomBytes(12).toString("base64url");
  const value: HoldJson = { items: items.slice(0, HOLD_ITEMS_MAX).map((i) => ({ at: i.at.toISOString(), accounts: i.accounts.slice(0, 20), title: i.title?.slice(0, 80) ?? null })), until: Date.now() + (o.ttlMs ?? HOLD_TTL_MS) };
  const key = holdKey(ownerId, id);
  await db.setting.upsert({ where: { key }, create: { key, value: JSON.stringify(value) }, update: { value: JSON.stringify(value) } });
  return id;
}

export async function releaseHold(ownerId: string, id: string | null | undefined) {
  if (!isHoldId(id)) return;
  await db.setting.deleteMany({ where: { key: holdKey(ownerId, id) } }).catch(() => {});
}

export async function readHolds(ownerId: string, now: Date, exclude: string | null | undefined): Promise<CalEntry[]> {
  const rows = await db.setting.findMany({ where: { key: { startsWith: `${HOLD_PREFIX}${ownerId}:` } }, take: 50 }).catch(() => []);
  const out: CalEntry[] = [];
  const stale: string[] = [];
  for (const r of rows) {
    const id = r.key.slice(`${HOLD_PREFIX}${ownerId}:`.length);
    let h: HoldJson | null = null;
    try {
      h = JSON.parse(r.value) as HoldJson;
    } catch {
      h = null;
    }
    if (!h || !Array.isArray(h.items) || !(h.until > now.getTime())) {
      stale.push(r.key);
      continue;
    }
    if (id === exclude) continue;
    h.items.forEach((it, i) => {
      const at = new Date(it.at);
      if (Number.isNaN(at.getTime()) || at.getTime() < now.getTime()) return;
      out.push({ id: `hold:${id}:${i}`, at, accounts: Array.isArray(it.accounts) ? it.accounts.filter((a) => typeof a === "string") : [], kind: "hold", title: it.title ?? null });
    });
  }
  if (stale.length) void db.setting.deleteMany({ where: { key: { in: stale } } }).catch(() => {});
  return out;
}

/* ---------- the calendar ---------- */

export type EntryInfo = { at: string; kind: EntryKind; title: string | null; platforms: string[]; posts: number };
export type CalendarSnapshot = {
  entries: CalEntry[];
  info: Map<string, EntryInfo>;
  /** Content key ("m:<mediaId>|<ms>") -> entry id, so a destination of a post that is already there joins it. */
  content: Map<string, string>;
};

/** The key a booking is counted on for one destination: its account, else the platform's account, else the platform. */
export const destKey = (t: { socialAccountId: string | null; platform: string }, fallback: Map<string, string>) => t.socialAccountId ?? fallback.get(t.platform) ?? `platform:${t.platform}`;
export const contentKey = (mediaId: string | null | undefined, at: Date) => (mediaId ? `m:${mediaId}|${Math.floor(at.getTime() / 60_000)}` : null);

export type LoadOpts = {
  tz: string;
  now?: Date;
  /** A team member limited to some accounts. Other posts still count toward a workspace limit, without their titles. */
  scope?: Scope;
  /** Posts being moved or booked in this request: they don't hold their old times. */
  excludePosts?: readonly string[];
  /** The caller's own reservation. */
  excludeHold?: string | null;
};

const defaultAccounts = async (ownerId: string) => {
  const a = await connectedAccounts(ownerId);
  return { all: a.all, byPlatform: new Map([...a.entries()].filter(([, v]) => v.status !== "disconnected").map(([p, v]) => [p as string, v.id])) };
};

/**
 * Everything that holds a time from the start of this week (so a weekly limit counts the days already gone) through
 * the planning horizon: scheduled posts, ones going out, ones out, drafts waiting for approval at a time, and other
 * flows' reservations. One video going to several accounts at the same minute is ONE entry, so a cross-post is one
 * content item; each destination is still a key of its own.
 */
export async function loadCalendar(ownerId: string, o: LoadOpts): Promise<CalendarSnapshot> {
  const now = o.now ?? new Date();
  const from = dayStart(addDays(civilAt(now, o.tz), -7), o.tz);
  const to = new Date(now.getTime() + (PLAN_HORIZON_DAYS + 8) * 86_400_000);
  const skip = [...new Set(o.excludePosts ?? [])];
  const [rows, accts, holds] = await Promise.all([
    db.post.findMany({
      where: {
        userId: ownerId,
        ...ACTIVE_WHERE,
        ...(skip.length ? { id: { notIn: skip } } : {}),
        OR: [
          { status: { in: ["scheduled", "publishing"] }, scheduledAt: { gte: from, lte: to } },
          { status: { in: ["published", "partial"] }, OR: [{ publishedAt: { gte: from, lte: to } }, { publishedAt: null, scheduledAt: { gte: from, lte: to } }] },
          { status: "draft", requireApproval: true, scheduledAt: { gte: now, lte: to } },
        ],
      },
      select: { id: true, status: true, title: true, hook: true, mediaId: true, scheduledAt: true, publishedAt: true, targets: { select: { platform: true, socialAccountId: true } } },
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
      take: 5000,
    }),
    defaultAccounts(ownerId),
    readHolds(ownerId, now, o.excludeHold),
  ]);
  const scope = o.scope ?? null;
  const entries: CalEntry[] = [];
  const info = new Map<string, EntryInfo>();
  const content = new Map<string, string>();
  const byId = new Map<string, CalEntry>();
  for (const r of rows) {
    const at = (r.status === "published" || r.status === "partial" ? r.publishedAt : null) ?? r.scheduledAt;
    if (!at) continue;
    const kind: EntryKind = r.status === "publishing" ? "publishing" : r.status === "published" || r.status === "partial" ? "published" : "scheduled";
    const all = [...new Set(r.targets.map((t) => destKey(t, accts.byPlatform)))];
    const mine = scope ? all.filter((k) => !k.startsWith("platform:") && inScope(scope, k)) : all;
    const visible = !scope || mine.length > 0;
    const title = visible ? (r.title || r.hook?.split("\n")[0] || "").trim().slice(0, 80) || "Untitled post" : null;
    const ck = contentKey(r.mediaId, at);
    const joined = ck ? content.get(ck) : undefined;
    if (joined) {
      const e = byId.get(joined)!;
      e.accounts = [...new Set([...e.accounts, ...mine])];
      const i = info.get(joined)!;
      i.platforms = [...new Set([...i.platforms, ...r.targets.map((t) => t.platform)])];
      i.posts++;
      continue;
    }
    const e: CalEntry = { id: r.id, at, accounts: mine, kind, title };
    entries.push(e);
    byId.set(r.id, e);
    info.set(r.id, { at: at.toISOString(), kind, title, platforms: visible ? [...new Set(r.targets.map((t) => t.platform))] : [], posts: 1 });
    if (ck) content.set(ck, r.id);
  }
  for (const h of holds) {
    entries.push(h);
    info.set(h.id, { at: h.at.toISOString(), kind: "hold", title: scope ? null : (h.title ?? "Being booked"), platforms: [], posts: 1 });
  }
  return { entries, info, content };
}

/**
 * The keys one booking is counted on: every account it goes to. A destination given only as a platform is counted
 * on the account it will go out on (as launch picks it), or on the platform when none is connected.
 */
export async function destinationKeys(ownerId: string, input: { platforms?: readonly string[]; accountIds?: readonly string[] | null; scope: Scope }): Promise<string[]> {
  const accts = await defaultAccounts(ownerId);
  if (input.accountIds?.length) return [...new Set(input.accountIds.filter((id) => accts.all.some((a) => a.id === id) && inScope(input.scope, id)))];
  return [...new Set((input.platforms ?? []).filter(isPlatform).map((p) => pickAccount(p, null, accts.all, input.scope)?.id ?? `platform:${p}`))];
}

/** Every destination key of a post that has not gone out yet (published destinations already used their time). */
export async function postKeys(ownerId: string, postId: string): Promise<{ keys: string[]; mediaId: string | null }> {
  const [post, accts] = await Promise.all([
    db.post.findFirst({ where: { id: postId, userId: ownerId }, select: { mediaId: true, targets: { select: { platform: true, socialAccountId: true, platformStatus: true } } } }),
    defaultAccounts(ownerId),
  ]);
  if (!post) return { keys: [], mediaId: null };
  return { keys: [...new Set(post.targets.filter((t) => t.platformStatus !== "published").map((t) => destKey(t, accts.byPlatform)))], mediaId: post.mediaId };
}

/* ---------- planning a batch ---------- */

/** The times of day a batch uses, first first: the creator's chosen time, then their best hours (the default when none). */
export function preferredTimes(time: HM | null | undefined, peakHours: readonly number[] = []): HM[] {
  const out: HM[] = time ? [time] : [];
  for (const h of peakHours) if (Number.isInteger(h) && h >= 0 && h < 24 && !out.some((t) => t.h === h && t.min === 0)) out.push({ h, min: 0 });
  return out;
}

export type PlanItem = { id: string; title?: string | null; at?: Date | null; accounts?: readonly string[]; platforms?: readonly string[] };
export type PlanInput = {
  ownerId: string;
  tz: string;
  scope: Scope;
  now?: Date;
  /** New items in publishing order (Part 01 first). */
  items: readonly PlanItem[];
  /** Where each item goes, when the items don't say. */
  accounts: readonly string[];
  /** The batch's rhythm. Null = one a day. */
  freq: Frequency | null;
  limitScope: LimitScope;
  /** Preferred times of day, first first. */
  times: readonly HM[];
  start?: Civil | null;
  /** "find": place the items on free days; "keep" / "custom": the times given on the items. */
  policy: Policy;
  excludeHold?: string | null;
  excludePosts?: readonly string[];
  gridDays?: number;
  /** R1601: the time rules "times" plans by (and checks at commit). */
  rules?: TimeRules | null;
  /** R1601: the creator's own minimum gap, when set: checked on kept and custom times too. */
  interval?: number | null;
  /** R1601: where the items go (for platform posting times); the batch's platforms when an item doesn't say. */
  platforms?: readonly string[];
};
/** R1601: "times" in words: what didn't fit, why, and the ways out. */
export type TimesView = Omit<TimesResult, "slots" | "days"> & { days: { day: string; asked: number; fit: number; blocks: string[] }[] };
export type PlanView = {
  tz: string;
  policy: Policy;
  frequency: Frequency | null;
  frequencyLabel: string;
  scope: LimitScope;
  slots: { id: string; at: string }[];
  noSlot: string[];
  conflicts: ConflictSummary;
  /** "keep" / "custom" when the items came with times: the conflicts of those times as they are. */
  requested: ConflictSummary | null;
  summary: BatchSummary;
  line: string;
  grid: GridDay[];
  gridFrom: string;
  entries: Record<string, EntryInfo>;
  /** R1601: set on a "times" plan. */
  times?: TimesView | null;
};

/** The items as proposals: each with its own accounts, or the batch's. */
const proposalsOf = (items: readonly PlanItem[], accounts: readonly string[], at: (it: PlanItem) => Date | null): Proposal[] =>
  items.flatMap((it) => {
    const when = at(it);
    return when ? [{ id: it.id, at: when, accounts: [...(it.accounts ?? accounts)], title: it.title ?? null }] : [];
  });

export async function planSchedule(input: PlanInput): Promise<PlanView> {
  const now = input.now ?? new Date();
  const cal = await loadCalendar(input.ownerId, { tz: input.tz, now, scope: input.scope, excludeHold: input.excludeHold, excludePosts: input.excludePosts });
  return planOn(cal, input, now);
}

/** planSchedule on a calendar already loaded (commit re-plans on the one it read inside the lock). */
export function planOn(cal: CalendarSnapshot, input: PlanInput, now: Date): PlanView {
  const o = { freq: input.freq, scope: input.limitScope, tz: input.tz };
  const withGap = (c: ConflictSummary, list: readonly Proposal[]) => (input.interval ? mergeConflicts(c, intervalConflicts(cal.entries, list, { minutes: input.interval, tz: input.tz })) : c);
  const given = proposalsOf(input.items, input.accounts, (it) => it.at ?? null);
  const requested = given.length ? withGap(batchConflicts(cal.entries, given, o), given) : null;
  let proposed: Proposal[];
  let noSlot: string[] = [];
  let times: TimesView | null = null;
  let conflicts: ConflictSummary;
  if (input.policy === "times" && input.rules) {
    // Keep each item's date (its own, else the batch's rhythm on an empty calendar: the dates asked for), new times that day.
    const wanted = wantedTimes(input.items.filter((it) => !it.at), { ...input, now });
    const dayOf = (it: PlanItem) => it.at ?? wanted.get(it.id) ?? null;
    const items = input.items.flatMap((it) => {
      const d = dayOf(it);
      return d ? [{ id: it.id, day: civilAt(d, input.tz), accounts: [...(it.accounts ?? input.accounts)], platforms: it.platforms ?? input.platforms ?? [] }] : [];
    });
    const r = suggestTimes({ existing: cal.entries, items, rules: input.rules, scope: input.limitScope, tz: input.tz, now });
    const at = new Map(r.slots.map((x) => [x.id, x.at]));
    proposed = proposalsOf(input.items, input.accounts, (it) => at.get(it.id) ?? dayOf(it));
    noSlot = input.items.filter((it) => !dayOf(it)).map((it) => it.id);
    times = { unfit: r.unfit, message: r.message, alternatives: r.alternatives, days: r.days.map((d) => ({ day: d.day, asked: d.asked, fit: d.fit, blocks: d.blocks })) };
    conflicts = timesConflicts(cal.entries, proposed, { rules: input.rules, scope: input.limitScope, tz: input.tz });
  } else if (input.policy === "find" || given.length < input.items.length) {
    const found = findAvailable({ existing: cal.entries, items: input.items.map((it) => ({ id: it.id, accounts: [...(it.accounts ?? input.accounts)] })), freq: input.freq, scope: input.limitScope, tz: input.tz, now, start: input.start ?? null, times: input.times });
    const at = new Map(found.slots.map((s) => [s.id, s.at]));
    noSlot = found.noSlot;
    proposed = input.policy === "find" ? proposalsOf(input.items, input.accounts, (it) => at.get(it.id) ?? null) : proposalsOf(input.items, input.accounts, (it) => it.at ?? at.get(it.id) ?? null);
    conflicts = withGap(batchConflicts(cal.entries, proposed, o), proposed);
  } else {
    proposed = given;
    conflicts = withGap(batchConflicts(cal.entries, proposed, o), proposed);
  }
  const days = proposed.map((p) => civilAt(p.at, input.tz));
  const today = civilAt(now, input.tz);
  const gridFrom = input.start && daysBetween(today, input.start) > 0 ? input.start : today;
  const lastDay = days.reduce<Civil>((a, b) => (daysBetween(a, b) > 0 ? b : a), gridFrom);
  const span = Math.max(input.gridDays ?? 28, Math.min(120, daysBetween(gridFrom, lastDay) + 7));
  const grid = calendarGrid({ existing: cal.entries, proposed, conflicts, freq: input.freq, scope: input.limitScope, tz: input.tz, from: gridFrom, days: span, accounts: input.accounts });
  const shown = new Set(grid.flatMap((g) => g.existing));
  const entries: Record<string, EntryInfo> = {};
  for (const id of shown) {
    const i = cal.info.get(id);
    if (i) entries[id] = i;
  }
  const time = input.times[0] ?? null;
  return {
    tz: input.tz,
    policy: input.policy,
    frequency: input.freq,
    frequencyLabel: frequencyLabel(input.freq, "post"),
    scope: input.limitScope,
    slots: proposed.map((p) => ({ id: p.id, at: p.at.toISOString() })),
    noSlot,
    conflicts,
    requested,
    summary: batchSummary(proposed, conflicts, { freq: input.freq, time, tz: input.tz }),
    line: conflictLine(conflicts, proposed.length, input.freq),
    grid,
    gridFrom: civilKey(gridFrom),
    entries,
    times,
  };
}

/**
 * R1601: the times a batch asks for before the calendar has a say: its rhythm from its first day at its preferred
 * times, on an empty calendar (never in the past). "Keep dates" keeps these dates; the conflicts are checked on them.
 */
export function wantedTimes(items: readonly PlanItem[], input: Pick<PlanInput, "accounts" | "freq" | "limitScope" | "tz" | "start" | "times"> & { now: Date }): Map<string, Date> {
  if (!items.length) return new Map();
  const r = findAvailable({ existing: [], items: items.map((it) => ({ id: it.id, accounts: [...(it.accounts ?? input.accounts)] })), freq: input.freq, scope: input.limitScope, tz: input.tz, now: input.now, start: input.start ?? null, times: input.times });
  return new Map(r.slots.map((x) => [x.id, x.at]));
}

/* ---------- the lock ---------- */

const LOCK_PREFIX = "schedlock:";
/** A lock not renewed for this long belongs to a request that died: the next one takes it over. */
export const LOCK_STALE_MS = 60_000;
export const LOCK_WAIT_MS = 8_000;
const LOCK_BEAT_MS = 15_000;
export const BUSY_MESSAGE = "Another scheduling change in this workspace is being saved. Try again in a moment.";
const held = new AsyncLocalStorage<Set<string>>();

/**
 * One scheduling write per workspace at a time, across every process (a row in Setting is the lease). Re-entrant
 * inside one request, so a batch that books through launch never waits for itself. Throws 409 SCHEDULE_BUSY when
 * another write holds it longer than `waitMs`.
 */
export async function withScheduleLock<T>(ownerId: string, fn: () => Promise<T>, o: { waitMs?: number } = {}): Promise<T> {
  const mine = held.getStore();
  if (mine?.has(ownerId)) return fn();
  const key = LOCK_PREFIX + ownerId;
  const token = randomBytes(9).toString("base64url");
  const deadline = Date.now() + (o.waitMs ?? LOCK_WAIT_MS);
  for (let wait = 60; ; wait = Math.min(500, wait * 2)) {
    // A plain insert that does nothing when the row is there (Postgres and SQLite alike): whoever inserts holds it.
    const got = await db.$executeRaw`INSERT INTO "Setting" ("key", "value", "updatedAt") VALUES (${key}, ${token}, ${new Date()}) ON CONFLICT ("key") DO NOTHING`;
    if (got === 1) break;
    const row = await db.setting.findUnique({ where: { key } }).catch(() => null);
    if (!row) continue;
    if (Date.now() - row.updatedAt.getTime() > LOCK_STALE_MS) {
      await db.setting.deleteMany({ where: { key, value: row.value } }).catch(() => {});
      if (Date.now() < deadline) continue;
    }
    if (Date.now() + wait > deadline) throw new HttpError(409, BUSY_MESSAGE, "SCHEDULE_BUSY");
    await new Promise((r) => setTimeout(r, wait));
  }
  const beat = setInterval(() => void db.setting.updateMany({ where: { key, value: token }, data: { value: token } }).catch(() => {}), LOCK_BEAT_MS);
  beat.unref?.();
  try {
    return await held.run(new Set([...(mine ?? []), ownerId]), fn);
  } finally {
    clearInterval(beat);
    await db.setting.deleteMany({ where: { key, value: token } }).catch(() => {});
  }
}

/* ---------- committing ---------- */

export type CommitInput = Omit<PlanInput, "policy" | "items"> & {
  policy: Policy;
  /** The times about to be written, in order. */
  items: readonly (PlanItem & { at: Date })[];
  confirmed?: readonly string[];
};

/**
 * Inside the lock, right before writing: the calendar is read again and the batch checked on it. A conflict the
 * creator didn't confirm (a day filled up since the preview, or "find" no longer finds those days free) is a 409
 * calendar_conflict with the conflicts and a fresh plan, and nothing is written.
 */
export async function assertCommit(input: CommitInput): Promise<{ conflicts: ConflictSummary; snapshot: CalendarSnapshot }> {
  const now = input.now ?? new Date();
  const snapshot = await loadCalendar(input.ownerId, { tz: input.tz, now, scope: input.scope, excludeHold: input.excludeHold, excludePosts: input.excludePosts });
  const proposed = proposalsOf(input.items, input.accounts, (it) => it.at ?? null);
  const r = commitCheck(snapshot.entries, proposed, { freq: input.freq, scope: input.limitScope, tz: input.tz, policy: input.policy, confirmed: input.confirmed, rules: input.rules, interval: input.interval });
  if (!r.ok) {
    // R1601: a "times" booking that met a change gets fresh times on the same dates; the rest get fresh free days.
    const keepDays = input.policy === "times" && !!input.rules;
    const fresh = planOn(snapshot, { ...input, policy: keepDays ? "times" : "find", items: input.items.map((it) => ({ ...it, at: keepDays ? it.at : null })) }, now);
    const changed = input.policy === "find" || input.policy === "times";
    throw new HttpError(
      409,
      changed ? "Your calendar changed while you were looking, so some of these days are no longer free. Check the new dates, then book again." : `${conflictLine(r.conflicts, proposed.length, input.freq)} Confirm those days, or pick free ones.`,
      "calendar_conflict",
      { conflicts: r.conflicts, unconfirmed: r.unconfirmed, plan: fresh },
    );
  }
  return { conflicts: r.conflicts, snapshot };
}

/* ---------- one post ---------- */

export type RoomCheck = { ok: true } | { ok: false; conflicts: ConflictSummary; next: Date | null; limit: Frequency; message: string };

/**
 * A single post at `at` under the creator's own limit (Settings > Scheduling). No limit set = always room, as before
 * R1589 (exact clashes and platform caps are guard-server's). The same content already going out at that minute
 * (another destination of a cross-post) is the same item and never a conflict.
 */
export async function postRoom(ownerId: string, postId: string, at: Date, o: { tz: string; scope?: Scope; prefs?: SchedulePrefs; now?: Date }): Promise<RoomCheck> {
  const prefs = o.prefs ?? (await readSchedulePrefs(ownerId));
  if (!prefs.limit) return { ok: true };
  const now = o.now ?? new Date();
  const [{ keys, mediaId }, cal] = await Promise.all([postKeys(ownerId, postId), loadCalendar(ownerId, { tz: o.tz, now, scope: o.scope, excludePosts: [postId] })]);
  if (!keys.length) return { ok: true };
  const ck = contentKey(mediaId, at);
  if (ck && cal.content.has(ck)) return { ok: true };
  const opts = { freq: prefs.limit, scope: prefs.scope, tz: o.tz };
  const conflicts = batchConflicts(cal.entries, [{ id: postId, at, accounts: keys }], opts);
  if (!conflicts.days.length) return { ok: true };
  const next = nextFree(cal.entries, { id: postId, accounts: keys, at }, { ...opts, now });
  const d = conflicts.days[0]!;
  const others = d.existing.length;
  const day = d.civil;
  const label = frequencyLabel(prefs.limit, "post");
  const msg = `${dayName(day)} already has ${others === 1 ? "a post" : `${others} posts`}, and your limit is ${label}.${next ? ` The next free day is ${dayName(civilAt(next, o.tz))}.` : ""} Pick another day, or schedule it anyway.`;
  return { ok: false, conflicts, next, limit: prefs.limit, message: msg };
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayName = (c: Civil) => `${WD[new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay()]}, ${MO[c.m - 1]} ${c.d}`;

/** postRoom as the 409 every single-post flow answers (calendar_conflict), unless the creator confirmed it. */
export async function assertPostRoom(ownerId: string, postId: string, at: Date, o: { tz: string; scope?: Scope; allowConflicts?: boolean }) {
  if (o.allowConflicts) return;
  const r = await postRoom(ownerId, postId, at, o);
  if (!r.ok) throw new HttpError(409, r.message, "calendar_conflict", { conflicts: r.conflicts, next: r.next?.toISOString() ?? null, limit: r.limit, single: true });
}

/* ---------- verifying ---------- */

export type Verified = { verified: string[]; problems: { postId: string; message: string }[] };

/**
 * After a write: each post's row says scheduled at the time asked, and its publishing job is waiting. A job that is
 * missing is added again (the job id makes that safe to repeat) and checked once more. A queue that can't be asked
 * (Redis down) leaves the sweeper as the safety net: the row is what counts then.
 */
export async function verifyScheduled(ownerId: string, expected: readonly { postId: string; at: Date }[]): Promise<Verified> {
  const out: Verified = { verified: [], problems: [] };
  if (!expected.length) return out;
  const rows = await db.post.findMany({ where: { userId: ownerId, id: { in: expected.map((e) => e.postId) } }, select: { id: true, status: true, scheduledAt: true } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const e of expected) {
    const r = byId.get(e.postId);
    if (!r || r.status !== "scheduled" || r.scheduledAt?.getTime() !== e.at.getTime()) {
      out.problems.push({ postId: e.postId, message: "Couldn't confirm this one was booked. Check it in the Calendar." });
      continue;
    }
    const jobId = `sched-${e.postId}-${e.at.getTime()}`;
    let state = await scheduledJobState(e.postId, jobId);
    if (state === false) {
      await enqueue("SCHEDULED_POST", { postId: e.postId }, { delayMs: Math.max(0, e.at.getTime() - Date.now()), jobId }).catch(() => {});
      state = await scheduledJobState(e.postId, jobId);
    }
    if (state === false) out.problems.push({ postId: e.postId, message: "It's booked, but its publishing job didn't start. Open it and schedule it again." });
    else out.verified.push(e.postId);
  }
  return out;
}

export { NO_CONFLICTS };
export type { Policy, Frequency, HM, LimitScope, SchedulePrefs };
