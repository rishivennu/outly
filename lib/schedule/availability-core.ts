/**
 * R1605: the batch screens' view of the calendar per SELECTED account, pure and client-safe. The server reads the
 * posts on those accounts for a bounded window (lib/schedule/availability-server.ts) and works out each day here; the
 * screens merge it with the batch's own plan (GET /api/posts/bulk, POST /api/schedule/preview) to draw the cells.
 *
 *  - A content item is one piece of content: a split item (own time per place), or one video going to several
 *    accounts at the same minute, counts once. Destinations (one post on one account) are counted apart.
 *  - Room is per account: Instagram full on a day leaves YouTube open that day ("partial").
 *  - Nothing here books or moves anything. Booking is re-checked inside the scheduling lock (assertCommit).
 */
import { Ledger, ONE_PER_DAY, WORKSPACE_KEY, effective, weekPattern, type Frequency } from "../agent/schedule-core";
import { addDays, atLocal, civilAt, civilKey, daysBetween, weekdayOf, type Civil } from "../agent/dates-core";
import { EXACT_MS, PROPOSE_LEAD_MS, findAvailable, hmOf, type CalEntry, type ConflictSummary, type GridDay, type HM, type LimitScope } from "./calendar-core";
import { moveToDay } from "./preview-core";

export const AV_SPAN_DEFAULT = 42;
export const AV_SPAN_MIN = 7;
export const AV_SPAN_MAX = 62;
export const AV_ACCOUNTS_MAX = 10;
export const AV_FIND_MAX = 30;
/** Most posts one window returns; a window busier than this says so (`truncated`). */
export const AV_ITEMS_CAP = 600;
/** The furthest first day a read may ask for, in days from today. */
export const AV_FROM_MAX_DAYS = 365;
/** Candidate times on a day are this far apart (plus the creator's own posting times per platform). */
export const SLOT_STEP_MIN = 30;

export type AvState = "free" | "room" | "partial" | "full" | "off";
export type CellState = AvState | "conflict";
export type AvDest = { account: string; platform: string };
export type AvItem = {
  id: string;
  /** Same value = same content item (split parts, one video at one minute on several accounts). */
  content: string;
  title: string;
  thumb: string | null;
  at: string;
  status: string;
  format: string | null;
  /** Destinations on the selected accounts only. */
  dest: AvDest[];
};
export type AvAccountDay = { posts: number; destinations: number; left: number; room: boolean };
export type AvDay = {
  key: string;
  /** Content items on any selected account that day. */
  posts: number;
  destinations: number;
  state: AvState;
  accounts: Record<string, AvAccountDay>;
  /** Room left on the workspace-wide limit, when the limit is workspace-wide. */
  workspaceLeft: number | null;
  items: string[];
};
export type AvAccount = {
  id: string;
  platform: string;
  handle: string;
  name: string | null;
  avatar: string | null;
  status: string;
  /** Content items scheduled from now on (no end), and their destinations on this account. */
  upcoming: number;
  /** Days in the window with something on this account. */
  busyDays: number;
  next: { at: string; title: string } | null;
};
export type AvRules = { intervalMin: number; range: { from: string; to: string }; maxPerDay: number | null; platformTimes: Record<string, string[]> };
export type FoundDate = { day: string; at: string; state: AvState };
export type AvailabilityJson = {
  tz: string;
  now: string;
  from: string;
  span: number;
  nextFrom: string;
  truncated: boolean;
  rhythm: Frequency | null;
  perDay: number;
  scope: LimitScope;
  rules: AvRules;
  accounts: AvAccount[];
  items: AvItem[];
  days: AvDay[];
  /** ?find=N: the next dates with room for the batch's rhythm in this window; `more` = the window ran out first. */
  found?: { dates: FoundDate[]; more: boolean } | null;
};

/** What each state is called, and the mark it carries (never colour alone). */
export const AV_STATE: Record<CellState, { label: string; mark: string }> = {
  conflict: { label: "Conflict", mark: "!" },
  free: { label: "Free", mark: "" },
  room: { label: "Room left", mark: "○" },
  partial: { label: "Partly full", mark: "◐" },
  full: { label: "Full", mark: "×" },
  off: { label: "Rest day", mark: "–" },
};

const rhythmOff = (f: Frequency, pattern: Set<number> | null, c: Civil) => {
  const w = weekdayOf(c);
  return (f.days === "weekdays" && (w === 0 || w === 6)) || (f.days === "weekends" && w !== 0 && w !== 6) || (!!pattern && !pattern.has(w));
};

/** Per account and day: the content items there (unique), its destinations, and whether the rhythm still has room. */
export function availabilityDays(input: { items: readonly AvItem[]; accounts: readonly string[]; freq: Frequency | null; scope: LimitScope; tz: string; from: Civil; span: number; workspaceOnly?: readonly { at: string; content: string }[] }): AvDay[] {
  const f = effective(input.freq ?? ONE_PER_DAY);
  const per = f.perDay ?? 1;
  const pattern = weekPattern(f);
  const origin = addDays(input.from, -7);
  const ledger = new Ledger(f, origin);
  const ws = input.scope === "workspace";
  const selected = new Set(input.accounts);
  // One content item per day: its accounts joined, counted once on each.
  type Group = { day: number; key: string; accounts: Set<string>; ms: number; posts: string[]; dests: number };
  const groups = new Map<string, Group>();
  const add = (content: string, at: string, accounts: string[], id: string | null) => {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) return;
    const c = civilAt(new Date(ms), input.tz);
    const key = civilKey(c);
    const g = groups.get(`${content}|${key}`) ?? { day: daysBetween(origin, c), key, accounts: new Set<string>(), ms, posts: [], dests: 0 };
    for (const a of accounts) if (selected.has(a)) g.accounts.add(a);
    if (id) g.posts.push(id);
    groups.set(`${content}|${key}`, g);
  };
  for (const it of input.items) add(it.content, it.at, it.dest.map((d) => d.account), it.id);
  for (const w of input.workspaceOnly ?? []) add(w.content, w.at, [], null);
  const count = new Map<string, number>();
  const dests = new Map<string, number>();
  for (const it of input.items) {
    const ms = Date.parse(it.at);
    if (!Number.isFinite(ms)) continue;
    const key = civilKey(civilAt(new Date(ms), input.tz));
    for (const d of it.dest) if (selected.has(d.account)) dests.set(`${d.account}|${key}`, (dests.get(`${d.account}|${key}`) ?? 0) + 1);
  }
  for (const g of groups.values()) {
    const keys = [...g.accounts, ...(ws ? [WORKSPACE_KEY] : [])];
    if (!keys.length) continue;
    ledger.add(keys, g.day, g.ms);
    for (const k of keys) count.set(`${k}|${g.key}`, (count.get(`${k}|${g.key}`) ?? 0) + 1);
  }
  const byDay = new Map<string, AvItem[]>();
  for (const it of input.items) {
    const ms = Date.parse(it.at);
    if (!Number.isFinite(ms)) continue;
    const key = civilKey(civilAt(new Date(ms), input.tz));
    byDay.set(key, [...(byDay.get(key) ?? []), it]);
  }
  const out: AvDay[] = [];
  for (let i = 0; i < Math.max(1, Math.min(AV_SPAN_MAX, input.span)); i++) {
    const c = addDays(input.from, i);
    const key = civilKey(c);
    const d = daysBetween(origin, c);
    const wsLeft = ws ? (ledger.fits([WORKSPACE_KEY], d, NaN) ? Math.max(0, per - (count.get(`${WORKSPACE_KEY}|${key}`) ?? 0)) : 0) : null;
    const accounts: Record<string, AvAccountDay> = {};
    for (const a of input.accounts) {
      const posts = count.get(`${a}|${key}`) ?? 0;
      const fits = ledger.fits([a], d, NaN);
      const left = Math.min(fits ? Math.max(0, per - posts) : 0, wsLeft ?? Infinity);
      accounts[a] = { posts, destinations: dests.get(`${a}|${key}`) ?? 0, left, room: left > 0 };
    }
    const list = (byDay.get(key) ?? []).sort((x, y) => Date.parse(x.at) - Date.parse(y.at) || x.id.localeCompare(y.id));
    const contents = new Set(list.filter((it) => it.dest.length).map((it) => it.content));
    const destinations = list.reduce((n, it) => n + it.dest.length, 0);
    const accts = Object.values(accounts);
    const state: AvState = rhythmOff(f, pattern, c) ? "off" : accts.length && accts.every((x) => !x.room) ? "full" : accts.some((x) => !x.room) ? "partial" : contents.size ? "room" : "free";
    out.push({ key, posts: contents.size, destinations, state, accounts, workspaceLeft: wsLeft, items: list.map((it) => it.id) });
  }
  return out;
}

/** "Free" / "Room left" for a day the rhythm can still use, from its per-account room. */
export const dayHasRoom = (d: AvDay, accounts: readonly string[]) => d.state !== "off" && accounts.every((a) => d.accounts[a]?.room ?? true);

/**
 * "Find free dates": the next dates in the window where `count` new items fit on every selected account under the
 * batch's rhythm (the same planner as booking with "find"), each told apart as completely free or with room left.
 * `more` = the window ended before all were found (the screen offers the next window, never guesses beyond it).
 */
export function findFreeDates(input: { av: Pick<AvailabilityJson, "items" | "days" | "tz">; accounts: readonly string[]; freq: Frequency | null; scope: LimitScope; now: Date; start: Civil; span: number; count: number; time?: HM | null; workspaceOnly?: readonly { at: string; content: string }[] }): { dates: FoundDate[]; more: boolean } {
  const n = Math.max(1, Math.min(AV_FIND_MAX, Math.floor(input.count) || 1));
  const existing: CalEntry[] = input.av.items.flatMap((it) => (it.dest.length ? [{ id: it.id, at: new Date(it.at), accounts: it.dest.map((d) => d.account), kind: "scheduled" as const }] : []));
  if (input.scope === "workspace") (input.workspaceOnly ?? []).forEach((w, i) => existing.push({ id: `ws-${i}`, at: new Date(w.at), accounts: [], kind: "scheduled" }));
  const r = findAvailable({ existing, items: Array.from({ length: n }, (_, i) => ({ id: `free-${i}`, accounts: [...input.accounts] })), freq: input.freq, scope: input.scope, tz: input.av.tz, now: input.now, start: input.start, times: input.time ? [input.time] : [], horizonDays: Math.max(0, input.span - 1) });
  const byKey = new Map(input.av.days.map((d) => [d.key, d]));
  const dates = r.slots.map((s) => {
    const day = civilKey(civilAt(s.at, input.av.tz));
    const d = byKey.get(day);
    return { day, at: s.at.toISOString(), state: (d && d.posts > 0 ? "room" : "free") as AvState };
  });
  return { dates, more: r.noSlot.length > 0 };
}

/* ---------- the screens: cells, inspection, moves ---------- */

/** A new post of the batch as the calendar holds it. `accounts` = where it goes (the selected accounts when not split). */
export type AvProposal = { id: string; at: string | null; accounts: readonly string[] };
export type CellInfo = { key: string; civil: Civil; booked: number; destinations: number; proposed: number; conflicts: number; state: CellState; aria: string };

const MO = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const longDay = (c: Civil) => `${WD[weekdayOf(c)]} ${c.d} ${MO[c.m - 1]}`;
const civilOfKey = (key: string): Civil => {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return { y, m, d };
};

/** A cell's spoken name: "Tuesday 29 December: 2 booked, 1 new, 1 conflict, partly full". */
export function cellAria(c: Pick<CellInfo, "civil" | "booked" | "proposed" | "conflicts" | "state">): string {
  const bits: string[] = [];
  if (c.booked) bits.push(`${c.booked} booked`);
  if (c.proposed) bits.push(`${c.proposed} new`);
  if (c.conflicts) bits.push(`${c.conflicts} conflict${c.conflicts === 1 ? "" : "s"}`);
  if (c.state !== "conflict") bits.push(AV_STATE[c.state].label.toLowerCase());
  return `${longDay(c.civil)}: ${bits.join(", ")}`;
}

const GRID_STATE: Record<GridDay["state"], CellState> = { conflict: "conflict", proposed: "room", existing: "room", full: "full", available: "free", off: "off" };

/** New posts per account on each day (the batch's own use of the room). */
function proposedUse(proposals: readonly AvProposal[], tz: string) {
  const use = new Map<string, number>();
  const perDay = new Map<string, number>();
  for (const p of proposals) {
    if (!p.at) continue;
    const key = civilKey(civilAt(new Date(p.at), tz));
    perDay.set(key, (perDay.get(key) ?? 0) + 1);
    for (const a of new Set(p.accounts)) use.set(`${a}|${key}`, (use.get(`${a}|${key}`) ?? 0) + 1);
  }
  return { use, perDay };
}

/**
 * Every grid day as a cell: booked (content items on the selected accounts), new and conflicting counts apart, and
 * the room left once the batch's own new posts are in. Without availability (an older flow) the grid alone says it.
 */
export function dayCells(o: { grid: readonly GridDay[]; conflicts: ConflictSummary | null | undefined; av?: Pick<AvailabilityJson, "days" | "accounts" | "tz"> | null; proposals?: readonly AvProposal[]; tz: string }): Map<string, CellInfo> {
  const avDays = new Map((o.av?.days ?? []).map((d) => [d.key, d]));
  const clash = new Map((o.conflicts?.days ?? []).map((d) => [d.day, d.proposed.length]));
  const { use } = proposedUse(o.proposals ?? [], o.tz);
  const out = new Map<string, CellInfo>();
  for (const g of o.grid) {
    const d = avDays.get(g.key);
    const conflicts = clash.get(g.key) ?? 0;
    const proposed = g.proposed.length;
    let state: CellState;
    let booked = g.existing.length;
    let destinations = booked;
    if (d) {
      booked = d.posts;
      destinations = d.destinations;
      // A day is judged by what is booked plus the batch's OTHER new posts there: a post never fills its own day.
      const rooms = Object.entries(d.accounts).map(([a, x]) => x.left - Math.max(0, (use.get(`${a}|${g.key}`) ?? 0) - 1) > 0);
      state = conflicts ? "conflict" : d.state === "off" ? "off" : rooms.length && rooms.every((r) => !r) ? "full" : rooms.some((r) => !r) ? "partial" : booked ? "room" : "free";
    } else state = conflicts ? "conflict" : GRID_STATE[g.state];
    const cell = { key: g.key, civil: g.civil, booked, destinations, proposed, conflicts, state };
    out.set(g.key, { ...cell, aria: cellAria(cell) });
  }
  return out;
}

/** The day the inspector shows: the one tapped, else the FIRST conflicting day (never an unrelated free one). */
export const focusDayOf = (conflicts: ConflictSummary | null | undefined, picked: string | null | undefined): string | null => picked ?? conflicts?.days[0]?.day ?? null;

/**
 * The next day after `after` in the window where a post going to `accounts` still has room on each of them, counting
 * the batch's other new posts. Null when the window has none (the screen then says so; nothing moves).
 */
export function nextOpenDay(o: { av: Pick<AvailabilityJson, "days">; accounts: readonly string[]; after: string; proposals: readonly AvProposal[]; skip?: string; tz: string }): string | null {
  const others = o.proposals.filter((p) => p.id !== o.skip);
  const { use } = proposedUse(others, o.tz);
  for (const d of o.av.days) {
    if (d.key <= o.after || d.state === "off") continue;
    if (o.accounts.every((a) => (d.accounts[a]?.left ?? 1) - (use.get(`${a}|${d.key}`) ?? 0) > 0)) return d.key;
  }
  return null;
}

/**
 * Free times on one day for a post going to `accounts`: candidate times (each platform's own posting times, then every
 * SLOT_STEP_MIN inside the creator's hours), at least the creator's gap from every post on each of those accounts
 * (booked and the batch's other new ones), not about to pass, on that calendar day in the creator's zone.
 */
export function freeSlots(o: { day: string; accounts: readonly AvDest[]; items: readonly AvItem[]; proposals?: readonly AvProposal[]; skip?: string; rules: AvRules; tz: string; now: Date }): string[] {
  const c = civilOfKey(o.day);
  const from = hmOf(o.rules.range.from) ?? { h: 10, min: 0 };
  const to = hmOf(o.rules.range.to) ?? { h: 22, min: 0 };
  const cands = new Map<number, HM>();
  for (const a of o.accounts) for (const t of o.rules.platformTimes[a.platform] ?? []) {
    const hm = hmOf(t);
    if (hm) cands.set(hm.h * 60 + hm.min, hm);
  }
  for (let m = from.h * 60 + from.min; m <= to.h * 60 + to.min; m += SLOT_STEP_MIN) cands.set(m, { h: Math.floor(m / 60), min: m % 60 });
  const free = freeAt(o);
  const out: string[] = [];
  for (const [, t] of [...cands].sort((a, b) => a[0] - b[0])) {
    const at = atLocal(c, t, o.tz);
    if (civilKey(civilAt(at, o.tz)) !== o.day || !free(at.getTime())) continue;
    out.push(at.toISOString());
  }
  return out;
}

type SlotInput = Parameters<typeof freeSlots>[0];
function freeAt(o: Omit<SlotInput, "day">) {
  const gap = Math.max(o.rules.intervalMin * 60_000, EXACT_MS);
  const ids = new Set(o.accounts.map((a) => a.account));
  const taken: number[] = [];
  for (const it of o.items) if (it.dest.some((d) => ids.has(d.account))) taken.push(Date.parse(it.at));
  for (const p of o.proposals ?? []) if (p.at && p.id !== o.skip && p.accounts.some((a) => ids.has(a))) taken.push(Date.parse(p.at));
  const lead = o.now.getTime() + PROPOSE_LEAD_MS;
  return (t: number) => t > lead && !taken.some((x) => Math.abs(x - t) < gap);
}

/**
 * Where a new post lands when the creator moves it to `day`: its own clock on that day when that time is free on
 * every account it goes to, else the day's first free time, else its own clock anyway (the booking check then asks).
 */
export function slotOn(o: SlotInput & { keep: string }): string {
  const same = Date.parse(o.keep);
  if (civilKey(civilAt(new Date(same), o.tz)) === o.day && freeAt(o)(same)) return o.keep;
  return freeSlots(o)[0] ?? o.keep;
}

/**
 * A batch row moved by the creator (inspector, tap a date): only that row changes, it becomes hand-picked, and a
 * part with its own time per place ("2:instagram_youtube") changes only those places. Booked posts are never rows.
 */
export function moveRowTo<R extends { at: string | null; pinned: boolean; times?: Partial<Record<string, string>> }>(rows: readonly R[], unitId: string, iso: string): R[] {
  const [base, places] = unitId.split(":");
  const index = Number(base) - 1;
  return rows.map((r, i) => {
    if (i !== index) return r;
    if (places) {
      const times = { ...(r.times ?? {}) } as Record<string, string>;
      for (const p of places.split("_")) times[p] = iso;
      return { ...r, times, pinned: true };
    }
    const times = r.times ? (Object.fromEntries(Object.entries(r.times).map(([p, t]) => [p, t === r.at ? iso : t])) as R["times"]) : r.times;
    return { ...r, at: iso, pinned: true, ...(r.times ? { times } : {}) };
  });
}

/** The accounts one batch unit goes to: its own places (own time per place), else every selected account. */
export const unitAccounts = (accounts: readonly Pick<AvAccount, "id" | "platform">[], platforms?: readonly string[] | null) => (platforms?.length ? accounts.filter((a) => platforms.includes(a.platform)) : accounts).map((a) => a.id);

/** "3 posts · 6 destinations" (destinations only when they differ). */
export function contentLine(posts: number, destinations: number): string {
  const p = `${posts} post${posts === 1 ? "" : "s"}`;
  return destinations > posts ? `${p} · ${destinations} destinations` : p;
}

/** Where one new post lands on `day` (Schedule on this date, a tap or drop while moving, Find next available date). */
export function landingFor(o: { av: Pick<AvailabilityJson, "accounts" | "items" | "rules">; unit: AvProposal; day: string; proposals: readonly AvProposal[]; tz: string; now: Date }): string | null {
  const input = { day: o.day, accounts: o.av.accounts.filter((a) => o.unit.accounts.includes(a.id)).map((a) => ({ account: a.id, platform: a.platform })), items: o.av.items, proposals: o.proposals, skip: o.unit.id, rules: o.av.rules, tz: o.tz, now: o.now };
  return o.unit.at ? slotOn({ ...input, keep: moveToDay(o.unit.at, o.day, o.tz) }) : (freeSlots(input)[0] ?? null);
}

/** "2027-01-05" as a civil date; null for anything that is not a real calendar day (2026-13-45, 2027-02-30). */
export function dayKeyCivil(v: string | null | undefined): Civil | null {
  const m = v && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null;
  return { y, m: mo, d };
}

/** Which selection an answer belongs to: an answer for other accounts is never shown for these. */
export const selectionKey = (accountIds: readonly string[] | null, platforms: readonly string[]) => `${accountIds?.join(",") ?? ""}|${platforms.join(",")}`;

/** The answer's accounts that are still selected (by id, or by platform when no ids are given). */
export function stillSelected<A extends { id: string; platform: string }>(accounts: readonly A[], accountIds: readonly string[] | null, platforms: readonly string[]): A[] {
  return accounts.filter((a) => (accountIds?.length ? accountIds.includes(a.id) : platforms.includes(a.platform)));
}
