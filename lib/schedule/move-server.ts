import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "../db";
import { HttpError } from "../http";
import { enqueue } from "../queue";
import { ACTIVE_WHERE } from "../posts/library";
import { assertPostSchedulable } from "../posts/guard-server";
import { noticeScheduleChange } from "../notify-events";
import { postInScope, type Scope } from "../profiles-core";
import { NO_CONFLICTS, batchConflicts, conflictLine, intervalConflicts, mergeConflicts, type ConflictSummary, type Proposal } from "./calendar-core";
import { loadCalendar, postKeys, readSchedulePrefs, verifyScheduled, withScheduleLock } from "./calendar-server";

/**
 * R1601: moving booked posts to new times, together (Calendar drag and drop, several selected posts, a batch's board).
 * Only the posts named move. Inside the workspace's scheduling lock: each post read again (still booked or a draft,
 * not changed since the screen saw it), the same checks as booking one post, the creator's posting limit and gap on
 * the calendar without the moving posts, then one transaction that writes every new time and its audit row, or none.
 * The publishing queue gets a job for each new time right after; an undo token restores the old times for a day.
 */

export type MoveRequest = { postId: string; at: Date; expectedUpdatedAt?: Date | null };
export type MoveActor = { userId: string; role?: string | null; name?: string | null; member?: boolean };
export type Moved = { postId: string; from: string | null; to: string };
export type MoveResult = { moved: Moved[]; unchanged: string[]; token: string | null; conflicts: ConflictSummary; problems: { postId: string; message: string }[]; dryRun?: boolean; unconfirmed?: string[] };
export type UndoResult = { restored: Moved[]; skipped: { postId: string; reason: string }[]; problems: { postId: string; message: string }[] };

export const UNDO_TTL_MS = 24 * 3_600_000;
const UNDO_PREFIX = "schedundo:";
const undoKey = (ownerId: string, token: string) => `${UNDO_PREFIX}${ownerId}:${token}`;
const MOVABLE = new Set(["scheduled", "draft"]);
const LEAD_MS = 60_000;

type Row = { id: string; userId: string; status: string; scheduledAt: Date | null; updatedAt: Date; title: string | null; hook: string | null; targets: { socialAccountId: string | null }[] };
type Step = { row: Row; to: Date };

const nameOf = (r: Pick<Row, "title" | "hook">) => (r.title || r.hook?.split("\n")[0] || "This post").trim().slice(0, 60);

async function readRows(ownerId: string, ids: readonly string[]): Promise<Map<string, Row>> {
  const rows = await db.post.findMany({ where: { id: { in: [...ids] }, userId: ownerId, ...ACTIVE_WHERE }, select: { id: true, userId: true, status: true, scheduledAt: true, updatedAt: true, title: true, hook: true, targets: { select: { socialAccountId: true } } } });
  return new Map(rows.map((r) => [r.id, r]));
}

/** Every new time and its audit row in one transaction; a post that changed under us undoes the lot. */
async function writeSteps(steps: readonly Step[], actor: MoveActor, action: string, tz: string): Promise<{ moved: Moved[]; problems: MoveResult["problems"] }> {
  await db.$transaction(async (tx) => {
    for (const s of steps) {
      const n = await tx.post.updateMany({ where: { id: s.row.id, userId: s.row.userId, status: s.row.status, scheduledAt: s.row.scheduledAt }, data: { scheduledAt: s.to } });
      if (n.count !== 1) throw new HttpError(409, `${nameOf(s.row)} changed while this was saving, so nothing was moved. Check the Calendar and try again.`, "post_changed", { postId: s.row.id });
      await tx.auditLog.create({
        data: {
          actor: actor.userId.slice(0, 120),
          actorRole: actor.role ?? null,
          action,
          targetType: "post",
          targetId: s.row.id,
          before: JSON.stringify({ scheduledAt: s.row.scheduledAt?.toISOString() ?? null, status: s.row.status }),
          after: JSON.stringify({ scheduledAt: s.to.toISOString(), status: s.row.status }),
          note: action === "schedule.undo" ? "Undo" : "Moved",
        },
      });
    }
  });
  const booked = steps.filter((s) => s.row.status === "scheduled");
  for (const s of booked) {
    // The job for the old time bows out when it wakes and finds the post isn't due (same as a PATCH).
    await enqueue("SCHEDULED_POST", { postId: s.row.id }, { delayMs: Math.max(0, s.to.getTime() - Date.now()), jobId: `sched-${s.row.id}-${s.to.getTime()}` }).catch((e) => console.error("[move] enqueue", e));
    if (actor.member && actor.name) await noticeScheduleChange(s.row, actor.name, s.to, tz).catch(() => {});
  }
  const v = await verifyScheduled(steps[0]?.row.userId ?? "", booked.map((s) => ({ postId: s.row.id, at: s.to })));
  return { moved: steps.map((s) => ({ postId: s.row.id, from: s.row.scheduledAt?.toISOString() ?? null, to: s.to.toISOString() })), problems: v.problems };
}

/** The creator's own limit and gap, for the moving posts on the calendar without them. Off when neither is set. */
async function calendarCheck(ownerId: string, steps: readonly Step[], o: { tz: string; scope: Scope; now: Date }): Promise<ConflictSummary> {
  const prefs = await readSchedulePrefs(ownerId);
  if (!prefs.limit && !prefs.intervalMin) return NO_CONFLICTS;
  const ids = steps.map((s) => s.row.id);
  const [cal, keys] = await Promise.all([loadCalendar(ownerId, { tz: o.tz, now: o.now, scope: o.scope, excludePosts: ids }), Promise.all(ids.map((id) => postKeys(ownerId, id)))]);
  const proposed: Proposal[] = steps.map((s, i) => ({ id: s.row.id, at: s.to, accounts: keys[i]!.keys, title: s.row.title }));
  const day = prefs.limit ? batchConflicts(cal.entries, proposed, { freq: prefs.limit, scope: prefs.scope, tz: o.tz }) : NO_CONFLICTS;
  return prefs.intervalMin ? mergeConflicts(day, intervalConflicts(cal.entries, proposed, { minutes: prefs.intervalMin, tz: o.tz })) : day;
}

/**
 * Move posts to new times. A conflict with the creator's limit or gap is a 409 calendar_conflict listing the days,
 * unless those days are in `confirmedDays` (the person saw the proposed times and said yes).
 */
export async function rescheduleMany(ownerId: string, moves: readonly MoveRequest[], o: { tz: string; scope: Scope; actor: MoveActor; confirmedDays?: readonly string[]; now?: Date; dryRun?: boolean }): Promise<MoveResult> {
  const ids = moves.map((m) => m.postId);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "The same post is in the list twice.");
  const now = o.now ?? new Date();
  for (const m of moves) if (m.at.getTime() < now.getTime() + LEAD_MS) throw new HttpError(400, "Pick a time at least a minute from now.", "too_soon", { postId: m.postId });
  return withScheduleLock(ownerId, async () => {
    const rows = await readRows(ownerId, ids);
    const steps: Step[] = [];
    const unchanged: string[] = [];
    for (const m of moves) {
      const row = rows.get(m.postId);
      // A team member limited to some accounts learns nothing (title, status) about a post outside them.
      if (!row || !postInScope(row.targets, o.scope)) throw new HttpError(404, "One of these posts isn't here any more. Refresh and try again.", "not_found", { postId: m.postId });
      if (!MOVABLE.has(row.status)) throw new HttpError(409, `${nameOf(row)} has already started going out, so it stays where it is.`, "already_sent", { postId: row.id });
      if (m.expectedUpdatedAt && row.updatedAt.getTime() !== m.expectedUpdatedAt.getTime())
        throw new HttpError(409, `${nameOf(row)} was changed somewhere else since you opened this. Refresh to see it, then move it again.`, "post_changed", { postId: row.id });
      if (row.scheduledAt?.getTime() === m.at.getTime()) unchanged.push(row.id);
      else steps.push({ row, to: m.at });
    }
    if (!steps.length) return { moved: [], unchanged, token: null, conflicts: NO_CONFLICTS, problems: [], ...(o.dryRun ? { dryRun: true, unconfirmed: [] } : {}) };
    // The same checks as booking one post (reach, connections, same file on the same account within 10 minutes,
    // platform caps, platforms switched off). The limit is checked once below, for all of them together.
    for (const s of steps) {
      await assertPostSchedulable(ownerId, s.row.id, s.to, undefined, { allowConflicts: true }).catch((e: unknown) => {
        if (e instanceof HttpError) throw new HttpError(e.status, `${nameOf(s.row)}: ${e.message}`, e.code, { ...e.extra, postId: s.row.id });
        throw e;
      });
    }
    const conflicts = await calendarCheck(ownerId, steps, { tz: o.tz, scope: o.scope, now });
    const ok = new Set(o.confirmedDays ?? []);
    const unconfirmed = conflicts.days.map((d) => d.day).filter((d) => !ok.has(d));
    // R1603: a dry run (the Calendar's proposal before a drop is saved) answers what the real call would, writes nothing.
    if (o.dryRun) return { moved: steps.map((s) => ({ postId: s.row.id, from: s.row.scheduledAt?.toISOString() ?? null, to: s.to.toISOString() })), unchanged, token: null, conflicts, problems: [], dryRun: true, unconfirmed };
    if (unconfirmed.length) throw new HttpError(409, `${conflictLine(conflicts, steps.length, null)} Confirm those days to move them anyway.`, "calendar_conflict", { conflicts, unconfirmed });
    const { moved, problems } = await writeSteps(steps, o.actor, "schedule.move", o.tz);
    const token = randomBytes(12).toString("base64url");
    await db.setting.create({ data: { key: undoKey(ownerId, token), value: JSON.stringify({ exp: now.getTime() + UNDO_TTL_MS, moves: moved }) } });
    await sweepUndo(ownerId, now).catch(() => 0);
    return { moved, unchanged, token, conflicts, problems };
  });
}

/**
 * Undo a move: each post goes back to its old time only if it is still at the time it was moved to and still booked
 * or a draft. A post moved again since, gone out, or deleted is left alone and reported; so is one whose old time
 * has passed. The old times were the creator's before, so they are not held to the limit again.
 */
export async function undoMove(ownerId: string, token: string, o: { tz: string; actor: MoveActor; now?: Date }): Promise<UndoResult> {
  const key = undoKey(ownerId, token);
  const now = o.now ?? new Date();
  return withScheduleLock(ownerId, async () => {
    const row = await db.setting.findUnique({ where: { key } });
    const saved = row ? (JSON.parse(row.value) as { exp: number; moves: Moved[] }) : null;
    if (!saved || saved.exp < now.getTime()) {
      if (row) await db.setting.deleteMany({ where: { key } });
      throw new HttpError(410, "That change can't be undone any more.", "undo_expired");
    }
    const rows = await readRows(ownerId, saved.moves.map((m) => m.postId));
    const steps: Step[] = [];
    const skipped: UndoResult["skipped"] = [];
    for (const m of saved.moves) {
      const r = rows.get(m.postId);
      const from = m.from ? new Date(m.from) : null;
      if (!r) skipped.push({ postId: m.postId, reason: "It was deleted." });
      else if (!MOVABLE.has(r.status)) skipped.push({ postId: m.postId, reason: `${nameOf(r)} has started going out, so it stays where it is.` });
      else if (r.scheduledAt?.toISOString() !== m.to) skipped.push({ postId: m.postId, reason: `${nameOf(r)} was moved again since, so it stays where it is.` });
      else if (!from) skipped.push({ postId: m.postId, reason: `${nameOf(r)} had no time before.` });
      else if (from.getTime() < now.getTime() + LEAD_MS) skipped.push({ postId: m.postId, reason: `${nameOf(r)}'s old time has passed. Pick a new one.` });
      else steps.push({ row: r, to: from });
    }
    const ready: Step[] = [];
    for (const s of steps) {
      const fine = await assertPostSchedulable(ownerId, s.row.id, s.to, undefined, { allowConflicts: true }).then(
        () => true,
        (e: unknown) => {
          skipped.push({ postId: s.row.id, reason: `${nameOf(s.row)}: ${e instanceof HttpError ? e.message : "couldn't go back."}` });
          return false;
        },
      );
      if (fine) ready.push(s);
    }
    const out = ready.length ? await writeSteps(ready, o.actor, "schedule.undo", o.tz) : { moved: [], problems: [] };
    await db.setting.deleteMany({ where: { key } });
    return { restored: out.moved, skipped, problems: out.problems };
  });
}

/** Undo tokens past their day, cleared by whoever asks next. */
export async function sweepUndo(ownerId: string, now = new Date()) {
  const rows = await db.setting.findMany({ where: { key: { startsWith: `${UNDO_PREFIX}${ownerId}:` } }, select: { key: true, value: true } });
  const old = rows.filter((r) => {
    try {
      return (JSON.parse(r.value) as { exp: number }).exp < now.getTime();
    } catch {
      return true;
    }
  });
  if (old.length) await db.setting.deleteMany({ where: { key: { in: old.map((r) => r.key) } } });
  return old.length;
}
