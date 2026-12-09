import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { HttpError } from "./http";
import { postFilter } from "./profiles";
import { safeTz } from "./pip/range";
import { LOOKAHEAD_DAYS, MAX_SLOTS, nextOpenSlot, normaliseSlots, TAKEN_WITHIN_MS, toTime, type Slot } from "./slots";
import type { SessionUser } from "./auth";

type U = Pick<SessionUser, "id" | "scope"> & { timezone: string };

/** A studio's slots, sorted. They belong to the owner (a member works on the owner's), like every other studio setting. */
export async function loadSlots(ownerId: string): Promise<Slot[]> {
  const rows = await db.queueSlot.findMany({ where: { userId: ownerId }, select: { day: true, minute: true }, orderBy: [{ day: "asc" }, { minute: "asc" }] });
  return rows.map((r) => ({ day: r.day, time: toTime(r.minute) }));
}

const minuteOf = (s: Slot) => Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3));
const keyOf = (s: { day: number; minute: number }) => s.day * 1440 + s.minute;

function checked(input: unknown): Slot[] {
  const r = normaliseSlots(input);
  if (!r.ok) throw new HttpError(400, r.error, "VALIDATION");
  return r.slots;
}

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
        const wantKeys = new Set(want.map((s) => keyOf({ day: s.day, minute: minuteOf(s) })));
        const fromKeys = from ? new Set(from.map((s) => keyOf({ day: s.day, minute: minuteOf(s) }))) : null;
        const drop = fromKeys ? cur.filter((r) => fromKeys.has(keyOf(r)) && !wantKeys.has(keyOf(r))) : cur.filter((r) => !wantKeys.has(keyOf(r)));
        const have = new Set(cur.map(keyOf));
        const add = want.map((s) => ({ day: s.day, minute: minuteOf(s) })).filter((r) => !have.has(keyOf(r)) && (!fromKeys || !fromKeys.has(keyOf(r))));
        if (cur.length - drop.length + add.length > MAX_SLOTS) throw new HttpError(400, `You can keep up to ${MAX_SLOTS} slots. Remove some first.`, "LIMIT");
        if (drop.length) await tx.queueSlot.deleteMany({ where: { userId: ownerId, OR: drop.map((r) => ({ day: r.day, minute: r.minute })) } });
        for (const r of add) await tx.queueSlot.create({ data: { userId: ownerId, ...r } });
        return tx.queueSlot.findMany({ where: { userId: ownerId }, select: { day: true, minute: true }, orderBy: [{ day: "asc" }, { minute: "asc" }] });
      });
      return rows.map((r) => ({ day: r.day, time: toTime(r.minute) }));
    } catch (e) {
      // Two saves at once added the same slot: the second reads the first one's row and has nothing left to add.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        if (attempt < 2) continue;
        throw new HttpError(409, "Your slots were changed somewhere else just now. Reload the page and try again.", "CONFLICT");
      }
      throw e;
    }
  }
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
export async function takenTimes(user: U, now: Date, exclude?: string | null): Promise<Date[]> {
  const { where } = await postFilter(user);
  const rows = await db.post.findMany({
    where: {
      AND: [
        { userId: user.id, archivedAt: null, scheduledAt: { gte: new Date(now.getTime() - TAKEN_WITHIN_MS), lte: new Date(now.getTime() + (LOOKAHEAD_DAYS + 1) * 86_400_000) } },
        holdsTime(now),
        where,
        exclude ? { id: { not: exclude } } : {},
      ],
    },
    select: { scheduledAt: true },
  });
  return rows.flatMap((r) => (r.scheduledAt ? [r.scheduledAt] : []));
}

/** nextSlotFor with the plain-words reason when at is null: no queue times set, or every one in the window taken. */
export async function nextSlotWithReason(user: U, now = new Date(), exclude?: string | null) {
  const slot = await nextSlotFor(user, now, exclude);
  const reason = slot.at
    ? null
    : slot.slots
      ? `Every queue time in the next ${LOOKAHEAD_DAYS / 7} weeks is taken. Add more in Settings > Queue slots.`
      : "No queue times are set. Add them in Settings > Queue slots.";
  return { ...slot, reason };
}

export async function nextSlotFor(user: U, now = new Date(), exclude?: string | null) {
  const timezone = safeTz(user.timezone);
  const slots = await loadSlots(user.id);
  if (!slots.length) return { at: null, slots: 0, timezone };
  const at = nextOpenSlot(slots, timezone, now, await takenTimes(user, now, exclude));
  return { at: at?.toISOString() ?? null, slots: slots.length, timezone };
}
