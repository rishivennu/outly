import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { HttpError } from "./http";
import { postFilter } from "./profiles";
import { safeTz } from "./pip/range";
import { LOOKAHEAD_DAYS, MAX_SLOTS, nextOpenSlot, normaliseSlots, QUEUE_KEEP_MS, slotOpenAt, TAKEN_WITHIN_MS, toTime, type Slot } from "./slots";
import { launchPost, ownedPost } from "./services";
import { assertPostSchedulable } from "./posts/guard-server";
import { postRoom, readSchedulePrefs } from "./schedule/calendar-server";
import { retryable } from "./clipper/allowance";
import type { SessionUser } from "./auth";
import type { SimulationMode } from "./social/types";

/** `ws` is the workspace the request is in (lib/auth inWorkspace, already checked there); none = the studio's queue. */
type U = Pick<SessionUser, "id" | "scope"> & { timezone: string; ws?: { key: string } | null };

/** A studio's slots, sorted. They belong to the owner (a member works on the owner's), like every other studio setting. */
export async function loadSlots(ownerId: string): Promise<Slot[]> {
  const rows = await db.queueSlot.findMany({ where: { userId: ownerId }, select: { day: true, minute: true }, orderBy: [{ day: "asc" }, { minute: "asc" }] });
  return rows.map((r) => ({ day: r.day, time: toTime(r.minute) }));
}

type Row = { day: number; minute: number };
const minuteOf = (s: Slot) => Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3));
const keyOf = (s: Row) => s.day * 1440 + s.minute;
const rowOf = (s: Slot): Row => ({ day: s.day, minute: minuteOf(s) });
const slotOf = (r: Row): Slot => ({ day: r.day, time: toTime(r.minute) });

function checked(input: unknown): Slot[] {
  const r = normaliseSlots(input);
  if (!r.ok) throw new HttpError(400, r.error, "VALIDATION");
  return r.slots;
}

/** The change a save makes to `cur` (see saveSlots): with `from` a merge, without it a replace. */
function diff(cur: Row[], want: Slot[], from: Slot[] | null) {
  const wantKeys = new Set(want.map((s) => keyOf(rowOf(s))));
  const fromKeys = from ? new Set(from.map((s) => keyOf(rowOf(s)))) : null;
  const drop = fromKeys ? cur.filter((r) => fromKeys.has(keyOf(r)) && !wantKeys.has(keyOf(r))) : cur.filter((r) => !wantKeys.has(keyOf(r)));
  const have = new Set(cur.map(keyOf));
  const add = want.map(rowOf).filter((r) => !have.has(keyOf(r)) && (!fromKeys || !fromKeys.has(keyOf(r))));
  if (cur.length - drop.length + add.length > MAX_SLOTS) throw new HttpError(400, `You can keep up to ${MAX_SLOTS} slots. Remove some first.`, "LIMIT");
  return { drop, add };
}

const CONFLICT_MESSAGE = "Your slots were changed somewhere else just now. Reload the page and try again.";

/**
 * Saves a change to the list. With `base` (the list the client loaded) only the difference is applied to the rows
 * as they are now: slots added since `base` are added, slots dropped from it are removed, and whatever another tab
 * changed meanwhile stays. Without `base` (an older client) the list replaces what is stored. Returns the stored list.
 */
export async function saveSlots(ownerId: string, input: unknown, base?: unknown): Promise<Slot[]> {
  const want = checked(input);
  const from = base === undefined ? null : checked(base);
  for (let attempt = 0; ; attempt++) {
    try {
      const rows = await db.$transaction(async (tx) => {
        const cur = await tx.queueSlot.findMany({ where: { userId: ownerId }, select: { day: true, minute: true } });
        const { drop, add } = diff(cur, want, from);
        if (drop.length) await tx.queueSlot.deleteMany({ where: { userId: ownerId, OR: drop.map((r) => ({ day: r.day, minute: r.minute })) } });
        for (const r of add) await tx.queueSlot.create({ data: { userId: ownerId, ...r } });
        return tx.queueSlot.findMany({ where: { userId: ownerId }, select: { day: true, minute: true }, orderBy: [{ day: "asc" }, { minute: "asc" }] });
      });
      return rows.map((r) => ({ day: r.day, time: toTime(r.minute) }));
    } catch (e) {
      // Two saves at once added the same slot: the second reads the first one's row and has nothing left to add.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        if (attempt < 2) continue;
        throw new HttpError(409, CONFLICT_MESSAGE, "CONFLICT");
      }
      throw e;
    }
  }
}

/*
 * A workspace's own queue (one client or brand, lib/workspaces.ts) is one Setting row, so no table changes. It is keyed
 * by the workspace row's id, not its key: a workspace deleted and made again under the same key starts on the studio's
 * times instead of reviving old ones. A workspace with no own list uses the studio's, as every workspace did before.
 */
const ownKey = (workspaceId: string) => `queue-slots:${workspaceId}`;
const encode = (rows: Row[]) => JSON.stringify({ v: 1, slots: rows.map(slotOf) });

function decode(value: string | null | undefined): Row[] | null {
  if (!value) return null;
  try {
    const r = normaliseSlots((JSON.parse(value) as { slots?: unknown })?.slots);
    return r.ok && r.slots.length ? r.slots.map(rowOf) : null;
  } catch {
    return null;
  }
}

const sorted = (rows: Row[]) => [...rows].sort((a, b) => keyOf(a) - keyOf(b));

async function ownSlots(workspaceId: string): Promise<Slot[] | null> {
  const rows = decode((await db.setting.findUnique({ where: { key: ownKey(workspaceId) } }))?.value);
  return rows ? sorted(rows).map(slotOf) : null;
}

const workspaceId = async (ownerId: string, key: string) =>
  (await db.brandProfile.findUnique({ where: { ownerId_scopeKey: { ownerId, scopeKey: key } }, select: { id: true } }))?.id ?? null;

export type QueueTarget = { id: string; key: string; name: string } | null;

/**
 * The queue a request runs on: inside a workspace with its own list that one, else the studio's. Preview (next slot)
 * and booking both read it from the same `ws`, so they always agree; an API key carries no workspace, so the public
 * API and MCP stay on the studio's queue.
 */
export async function effectiveQueue(user: Pick<U, "id" | "ws">): Promise<{ slots: Slot[]; target: QueueTarget }> {
  const key = user.ws?.key;
  if (key) {
    const id = await workspaceId(user.id, key);
    const own = id ? await ownSlots(id) : null;
    if (id && own) return { slots: own, target: { id, key, name: key } };
  }
  return { slots: await loadSlots(user.id), target: null };
}

export const queueSlotsFor = async (user: Pick<U, "id" | "ws">) => (await effectiveQueue(user)).slots;

const NO_WORKSPACE = () => new HttpError(404, "We couldn't find that workspace.", "NO_WORKSPACE");

/**
 * Which queue Settings may read or change, named by the client: null or "" is the studio's; a key must be one of this
 * owner's workspaces, on a plan that has them, that this person can see (a member limited to some accounts only
 * reaches workspaces that hold one of theirs). Anything else is the same 404, so keys can't be probed.
 */
export async function queueTarget(user: Pick<SessionUser, "id" | "scope"> & { baseScope?: SessionUser["baseScope"] }, key: string | null | undefined): Promise<QueueTarget> {
  if (key === null || key === undefined || key === "") return null;
  const { resolveWorkspace } = await import("./workspaces");
  const { visibleWorkspaces } = await import("./workspaces-core");
  const w = await resolveWorkspace(user.id, key);
  const base = user.baseScope === undefined ? user.scope : user.baseScope;
  if (!w || !visibleWorkspaces([w], base).length) throw NO_WORKSPACE();
  const id = await workspaceId(user.id, w.key);
  if (!id) throw NO_WORKSPACE();
  return { id, key: w.key, name: w.name };
}

/** What Settings shows for one queue. `inherited`: a workspace on the studio's times (the list shown is the studio's). */
export async function loadQueue(ownerId: string, target: QueueTarget): Promise<{ slots: Slot[]; inherited: boolean }> {
  if (!target) return { slots: await loadSlots(ownerId), inherited: false };
  const own = await ownSlots(target.id);
  return own ? { slots: own, inherited: false } : { slots: await loadSlots(ownerId), inherited: true };
}

/**
 * saveSlots for a workspace's own list, with the same merge. The row is written only if it still holds what was read
 * (compare and swap), so two saves at once never lose one another's change: the loser reads again and re-applies.
 * An empty result removes the row, and the workspace is back on the studio's times. While a workspace is on the studio's
 * times the client was shown the studio's list, so `base` is ignored and `input` becomes its own list as sent. Like the
 * studio's merge, a time another tab added meanwhile survives a save that removes everything, so the answer's
 * `inherited` is what really happened.
 */
export async function saveWorkspaceSlots(ownerId: string, target: NonNullable<QueueTarget>, input: unknown, base?: unknown): Promise<{ slots: Slot[]; inherited: boolean }> {
  const want = checked(input);
  const from = base === undefined ? null : checked(base);
  const key = ownKey(target.id);
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await db.setting.findUnique({ where: { key } });
    // A damaged or empty row reads as the studio's times, so it is saved the same way as no row at all.
    const own = decode(row?.value);
    const cur = own ?? [];
    const { drop, add } = diff(cur, want, own ? from : null);
    const gone = new Set(drop.map(keyOf));
    const next = sorted([...cur.filter((r) => !gone.has(keyOf(r))), ...add]);
    const value = encode(next);
    let wrote: boolean;
    if (!row) {
      if (!next.length) return loadQueue(ownerId, target);
      wrote = await db.setting.create({ data: { key, value } }).then(
        () => true,
        (e) => {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return false;
          throw e;
        },
      );
    } else if (!next.length) wrote = (await db.setting.deleteMany({ where: { key, value: row.value } })).count === 1;
    else if (value === row.value) wrote = true;
    else wrote = (await db.setting.updateMany({ where: { key, value: row.value }, data: { value } })).count === 1;
    if (wrote) return next.length ? { slots: next.map(slotOf), inherited: false } : loadQueue(ownerId, target);
  }
  throw new HttpError(409, CONFLICT_MESSAGE, "CONFLICT");
}

/**
 * Which posts hold their time: booked (status "scheduled", including one the approval gate is holding, see
 * scheduledPost), going out right now ("publishing"), and a draft with a time that is waiting for approval (the
 * Approvals board's "needs" and "waiting" lanes: approval required, or a review link out that hasn't expired).
 */
const holdsTime = (now: Date): Prisma.PostWhereInput => ({
  OR: [
    { status: { in: ["scheduled", "publishing"] } },
    { status: "draft", OR: [{ requireApproval: true }, { reviews: { some: { status: "pending", expiresAt: { gt: now } } } }] },
  ],
});

/**
 * The times already taken in the window a next slot can fall in: posts that hold their time (holdsTime) and that this
 * person sees on the calendar (same scope and profile pick). `exclude` is the post being booked, so moving it never
 * counts its own time.
 */
export { takenWhere };

export async function takenTimes(user: U, now: Date, exclude?: string | null): Promise<Date[]> {
  return timesIn(db, await takenWhere(user, now, exclude));
}

/** R1534: how far ahead Launch's picker shows booked posts (its day strip is three weeks), and how many at most. */
export const BOOKED_DAYS = 22;
export const BOOKED_CAP = 200;

export type BookedPost = { id: string; at: string; title: string; status: string; platforms: string[] };

/**
 * R1534: what already goes out from now on, for Launch's picker, so a creator sees the busy days before picking one.
 * The same posts that hold their time for the queue (holdsTime), the same scope and profile pick as the calendar, and
 * never the post being booked. Only what the picker shows: the time, a short title and the platforms.
 */
export async function bookedPosts(user: U, now = new Date(), exclude?: string | null): Promise<BookedPost[]> {
  const { where } = await postFilter(user);
  const rows = await db.post.findMany({
    where: {
      AND: [
        { userId: user.id, archivedAt: null, scheduledAt: { gte: now, lt: new Date(now.getTime() + BOOKED_DAYS * 86_400_000) } },
        holdsTime(now),
        where,
        exclude ? { id: { not: exclude } } : {},
      ],
    },
    select: { id: true, title: true, hook: true, status: true, scheduledAt: true, targets: { select: { platform: true } } },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    take: BOOKED_CAP,
  });
  return rows.flatMap((r) =>
    r.scheduledAt
      ? [{ id: r.id, at: r.scheduledAt.toISOString(), title: (r.title || r.hook?.split("\n")[0] || "").trim().slice(0, 80) || "Untitled post", status: r.status, platforms: [...new Set(r.targets.map((t) => t.platform))] }]
      : [],
  );
}

async function takenWhere(user: U, now: Date, exclude?: string | null): Promise<Prisma.PostWhereInput> {
  const { where } = await postFilter(user);
  return {
    AND: [
      { userId: user.id, archivedAt: null, scheduledAt: { gte: new Date(now.getTime() - TAKEN_WITHIN_MS), lte: new Date(now.getTime() + (LOOKAHEAD_DAYS + 1) * 86_400_000) } },
      holdsTime(now),
      where,
      exclude ? { id: { not: exclude } } : {},
    ],
  };
}

const timesIn = async (client: Pick<Prisma.TransactionClient, "post">, where: Prisma.PostWhereInput) =>
  (await client.post.findMany({ where, select: { scheduledAt: true } })).flatMap((r) => (r.scheduledAt ? [r.scheduledAt] : []));

export const NO_SLOTS_REASON = "No queue times are set. Add them in Settings > Queue slots.";
export const QUEUE_FULL_REASON = `Every queue time in the next ${LOOKAHEAD_DAYS / 7} weeks is taken. Add more in Settings > Queue slots.`;

/** nextSlotFor with the plain-words reason when at is null: no queue times set, or every one in the window taken. */
export async function nextSlotWithReason(user: U, now = new Date(), exclude?: string | null) {
  const slot = await nextSlotFor(user, now, exclude);
  const reason = slot.at ? null : slot.slots ? QUEUE_FULL_REASON : NO_SLOTS_REASON;
  return { ...slot, reason };
}

export async function nextSlotFor(user: U, now = new Date(), exclude?: string | null) {
  const timezone = safeTz(user.timezone);
  const slots = await queueSlotsFor(user);
  if (!slots.length) return { at: null, slots: 0, timezone };
  const at = nextOpenSlot(slots, timezone, now, await takenTimes(user, now, exclude));
  return { at: at?.toISOString() ?? null, slots: slots.length, timezone };
}

export type QueueBooking = { at: string; timezone: string; requested: string | null; moved: boolean };

type SettleBudget = { tries: number; maxWait: number; timeout: number };
const SETTLE_BUDGET: SettleBudget = { tries: 8, maxWait: 10_000, timeout: 15_000 };
const LONG_SETTLE_BUDGET: SettleBudget = { tries: 6, maxWait: 10_000, timeout: 15_000 };
/**
 * No settle attempt starts later than this after the first one began, so a stalled database ends the call with
 * QUEUE_BUSY instead of holding a pooled connection for minutes: the last attempt ends by 60 + 10 (maxWait) + 15
 * (timeout) = 85 s, inside Cloudflare's 100 s and the 2 minute Idempotency-Key claim.
 */
export const SETTLE_DEADLINE_MS = 60_000;
const CHANGED_MESSAGE = "This post changed somewhere else while it was being queued. Open it and try again.";
export const QUEUE_BUSY_REASON = "The queue is busy. Try again in a moment.";

/** Settings, so a test can shorten them: how long one booking may hold a studio's turn in this process, and the settle deadline. */
export const queueLimits = { turnCeilingMs: 60_000, settleDeadlineMs: SETTLE_DEADLINE_MS };

/**
 * R1431: "queue it". Books `postId` into the earliest open queue slot, or into `prefer` (the slot the studio showed)
 * while that one is still open, and makes sure no other post on this calendar ends up holding the same slot.
 *
 * 0. Before the post is touched: there must be queue times and an open one, or it is refused and stays as it was.
 * 1. Pick a slot from the taken times and book the post there with the composer's own checks and launch (plan
 *    slot, X allowance, platform rules, the job).
 * 2. Settle, in a Serializable transaction that first writes the post's row and then reads every other post that
 *    holds a time: if another one sits on this slot, move this post to the next open one. Two settles that each see
 *    the other cannot both commit (Postgres aborts one with P2034; SQLite lets only one writer in and the other waits
 *    or gets a lock error), and the loser retries and reads the winner's result. Every queued post is settled after
 *    its booking lands, so whichever settles later always sees the earlier one.
 * 3. A move books the new time through launch again (job, X allowance month, checks).
 * 4. If a step after 0 fails (launch refused, nothing left after a move, the settle never got through), the post is put
 *    back: on its earlier time if it had one that can still be booked, otherwise as a draft, and the error says which.
 */
export function bookNextSlot(user: SessionUser, postId: string, opts: { prefer?: Date | null; now?: Date; simulate?: SimulationMode } = {}): Promise<QueueBooking> {
  // One booking per studio at a time in this process: the common case (two tabs, an API loop on one server) then
  // never races at all. Bookings in other processes, and one that outlives its turn, are kept apart by the settle.
  const prev = studioTurns.get(user.id) ?? Promise.resolve();
  const run = prev.then(() => book(user, postId, opts));
  // The ceiling counts from when this booking's turn starts, not from when it was queued behind others.
  const turn = prev.then(
    () =>
      new Promise<void>((done) => {
        const ceiling = setTimeout(done, queueLimits.turnCeilingMs);
        ceiling.unref?.();
        void run.then(
          () => (clearTimeout(ceiling), done()),
          () => (clearTimeout(ceiling), done()),
        );
      }),
  );
  studioTurns.set(user.id, turn);
  void turn.then(() => studioTurns.get(user.id) === turn && studioTurns.delete(user.id));
  return run;
}
const studioTurns = new Map<string, Promise<void>>();

async function book(user: SessionUser, postId: string, opts: { prefer?: Date | null; now?: Date; simulate?: SimulationMode }): Promise<QueueBooking> {
  const before = await ownedPost(user.id, postId);
  const was = before.status === "scheduled" && before.scheduledAt ? before.scheduledAt : null;
  const now = opts.now ?? new Date();
  const timezone = safeTz(user.timezone);
  const slots = await queueSlotsFor(user);
  if (!slots.length) throw new HttpError(409, NO_SLOTS_REASON, "NO_QUEUE_SLOTS");
  const where = await takenWhere(user, now, postId);
  const taken = await timesIn(db, where);
  let first = opts.prefer && slotOpenAt(slots, timezone, now, opts.prefer, taken) ? opts.prefer : nextOpenSlot(slots, timezone, now, taken);
  // R1589: a queue time on a day already at the creator's posting limit is skipped, the way a taken one is.
  const prefs = await readSchedulePrefs(user.id);
  for (let i = 0; first && prefs.limit && i < 60; i++) {
    if ((await postRoom(user.id, postId, first, { tz: timezone, prefs, now })).ok) break;
    taken.push(first);
    first = nextOpenSlot(slots, timezone, now, taken);
  }
  if (!first) throw new HttpError(409, QUEUE_FULL_REASON, "QUEUE_FULL");
  const simulate = opts.simulate ?? "realistic";
  await assertPostSchedulable(user.id, postId, first, undefined, { tz: timezone });
  try {
    await launchPost(user.id, postId, "schedule", first, simulate);
  } catch (e) {
    return putBack(user, postId, was, simulate, e);
  }
  let settled: { at: Date | null; moved: boolean };
  const deadline = Date.now() + queueLimits.settleDeadlineMs;
  const wrote: number[] = [];
  try {
    settled = await settleQueueSlot(user.id, postId, slots, timezone, now, where, first, { deadline, wrote });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    try {
      if (Date.now() >= deadline) throw e;
      settled = await settleQueueSlot(user.id, postId, slots, timezone, now, where, first, { budget: LONG_SETTLE_BUDGET, deadline, wrote });
    } catch (again) {
      if (again instanceof HttpError) throw again;
      console.error("[queue] settle", again);
      return putBack(user, postId, was, simulate, busy());
    }
  }
  if (settled.moved) {
    try {
      if (!settled.at) throw new HttpError(409, QUEUE_FULL_REASON, "QUEUE_FULL");
      await assertPostSchedulable(user.id, postId, settled.at, undefined, { tz: timezone });
      await launchPost(user.id, postId, "schedule", settled.at, simulate);
    } catch (e) {
      return putBack(user, postId, was, simulate, e);
    }
  }
  const at = (settled.at ?? first).toISOString();
  const requested = opts.prefer?.toISOString() ?? null;
  return { at, timezone, requested, moved: !!requested && requested !== at };
}

/**
 * Step 4 of bookNextSlot, then throws `e`. A post that was booked before goes back to its earlier time through the
 * normal launch, while that time is still ahead and still passes the checks; failing that, and for a post that was a
 * draft, it is a draft again (a booked one is told so in the error).
 */
async function putBack(user: SessionUser, postId: string, was: Date | null, simulate: SimulationMode, e: unknown): Promise<never> {
  const cur = await db.post.findUnique({ where: { id: postId }, select: { status: true, scheduledAt: true } });
  if (was && cur?.status === "scheduled" && cur.scheduledAt?.getTime() === was.getTime()) throw e;
  if (was && was.getTime() >= Date.now() + QUEUE_KEEP_MS) {
    // No settle after this on purpose: keeping the creator's earlier booking matters more than a shared time in this
    // rare failure path, and a post on a time picked by hand may sit on a queue time anyway (docs/api.md, Queue).
    const back = await assertPostSchedulable(user.id, postId, was, undefined, { allowConflicts: true })
      .then(() => launchPost(user.id, postId, "schedule", was, simulate))
      .then(() => true, (err) => (console.error("[queue] put back", err), false));
    if (back) throw e;
  }
  if (cur?.status === "scheduled") {
    const { unschedulePost } = await import("./posts/compose");
    await unschedulePost(user, postId).catch((err) => console.error("[queue] unschedule", err));
  }
  // Say what the post really is now: only a draft is "a draft now"; one still booked or taken by a worker is busy.
  const after = (await db.post.findUnique({ where: { id: postId }, select: { status: true } }))?.status;
  if (after === "partial") throw e;
  if (after !== "draft") throw busy();
  if (!was) throw e;
  if (e instanceof HttpError) throw new HttpError(e.status, `${e.message} It is a draft now.`, e.code, e.extra);
  console.error("[queue] book", e);
  throw new HttpError(500, "Something went wrong while queueing this post. It is a draft now.", "QUEUE_FAILED");
}

/**
 * Step 2 of bookNextSlot, on its own so a test can run it from many "processes" at once. `where` = takenWhere(..., postId),
 * `asked` the time step 1 booked. The answer comes from the row: still on `asked` and free, kept; on a time this settle
 * wrote itself (`wrote`, kept across attempts and calls) in an attempt whose answer was lost, a move; on any other time,
 * someone changed it by hand meanwhile, so it is left alone. No attempt starts after `deadline`.
 */
export async function settleQueueSlot(
  userId: string,
  postId: string,
  slots: Slot[],
  timezone: string,
  now: Date,
  where: Prisma.PostWhereInput,
  asked: Date,
  opts: { budget?: SettleBudget; deadline?: number; wrote?: number[] } = {},
): Promise<{ at: Date | null; moved: boolean }> {
  const budget = opts.budget ?? SETTLE_BUDGET;
  const deadline = opts.deadline ?? Date.now() + queueLimits.settleDeadlineMs;
  const wrote = opts.wrote ?? [];
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(
        async (tx) => {
          // A write first, so SQLite's write lock is taken before the read below (see bookNextSlot).
          const mine = await tx.post.updateMany({ where: { id: postId, userId, status: "scheduled" }, data: { status: "scheduled" } });
          if (!mine.count) throw new HttpError(409, CHANGED_MESSAGE, "CONFLICT");
          const cur = (await tx.post.findUnique({ where: { id: postId }, select: { scheduledAt: true } }))?.scheduledAt ?? null;
          if (cur && cur.getTime() !== asked.getTime()) {
            if (!wrote.includes(cur.getTime())) return { at: cur, moved: false };
            return { at: cur, moved: true };
          }
          const taken = await timesIn(tx, where);
          const free = (t: Date) => !taken.some((b) => Math.abs(b.getTime() - t.getTime()) < TAKEN_WITHIN_MS);
          if (cur && cur.getTime() >= now.getTime() + QUEUE_KEEP_MS && free(cur)) return { at: cur, moved: false };
          const at = nextOpenSlot(slots, timezone, now, taken);
          if (at) {
            wrote.push(at.getTime());
            await tx.post.update({ where: { id: postId }, data: { scheduledAt: at } });
          }
          return { at, moved: true };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: budget.maxWait, timeout: budget.timeout },
      );
    } catch (e) {
      if (attempt < budget.tries && retryable(e) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 60 * (attempt + 1)));
        if (Date.now() < deadline) continue;
      }
      throw e;
    }
  }
}

const busy = () => new HttpError(503, QUEUE_BUSY_REASON, "QUEUE_BUSY");
