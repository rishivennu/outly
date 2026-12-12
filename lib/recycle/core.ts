import { z } from "zod";

/**
 * R1447 automatic reposting: the rules every part agrees on (the routes, the sweep, the sheet and the tests).
 * Pure, so the browser bundle and the tests can read it.
 */
export const RECYCLE_MIN_WEEKS = 2;
export const RECYCLE_MAX_WEEKS = 26;
export const RECYCLE_MAX_RUNS = 12;
export const RECYCLE_DEFAULTS = { everyWeeks: 4, maxRuns: 3 } as const;
export const WEEK_MS = 7 * 86_400_000;
/** Stopped and finished rules leave the list this long after their last change. */
export const RECYCLE_KEEP_DAYS = 90;
/** How long one sweep holds a rule while it makes a repeat. */
export const RECYCLE_LOCK_MS = 5 * 60_000;

/**
 * Where a repeat may go in this version. LinkedIn's community policies only forbid "gratuitously repetitive" content,
 * and a repeat is at least two weeks apart. The rest stay closed until their rules are read and a real account test passes.
 */
export const RECYCLE_PLATFORMS: readonly string[] = ["linkedin"];
/** The platforms a creator sees but can't pick yet, and why (shown in the sheet). */
export const RECYCLE_CLOSED: Record<string, string> = {
  instagram: "Not yet. We're still checking Instagram's rules on repeats.",
  facebook: "Not yet. We're still checking Facebook's rules on repeats.",
  threads: "Not yet. We're still checking Threads' rules on repeats.",
  x: "X doesn't allow posting the same thing again.",
  youtube: "YouTube can flag a video uploaded again.",
  tiktok: "TikTok can flag a video uploaded again.",
};

export type RecycleStatus = "active" | "paused" | "done" | "stopped";
export const RECYCLE_STATUS_LABEL: Record<RecycleStatus, string> = { active: "Active", paused: "Paused", done: "Done", stopped: "Stopped" };

const weeks = z
  .number({ message: `Repeat every ${RECYCLE_MIN_WEEKS} to ${RECYCLE_MAX_WEEKS} weeks.` })
  .int({ message: `Repeat every ${RECYCLE_MIN_WEEKS} to ${RECYCLE_MAX_WEEKS} weeks.` })
  .min(RECYCLE_MIN_WEEKS, { message: `Repeat every ${RECYCLE_MIN_WEEKS} to ${RECYCLE_MAX_WEEKS} weeks.` })
  .max(RECYCLE_MAX_WEEKS, { message: `Repeat every ${RECYCLE_MIN_WEEKS} to ${RECYCLE_MAX_WEEKS} weeks.` });
const runs = z
  .number({ message: `Repeat 1 to ${RECYCLE_MAX_RUNS} times.` })
  .int({ message: `Repeat 1 to ${RECYCLE_MAX_RUNS} times.` })
  .min(1, { message: `Repeat 1 to ${RECYCLE_MAX_RUNS} times.` })
  .max(RECYCLE_MAX_RUNS, { message: `Repeat 1 to ${RECYCLE_MAX_RUNS} times.` });

export const RuleInput = z.object({
  postId: z.string().min(1).max(64),
  everyWeeks: weeks,
  maxRuns: runs,
  platforms: z.array(z.string().max(20)).max(8).optional(),
});
/** No defaults here on purpose: a field left out stays as it is (a Zod default would reset it). */
export const RulePatch = z.object({
  status: z.enum(["active", "paused", "stopped"]).optional(),
  everyWeeks: weeks.optional(),
  maxRuns: runs.optional(),
});

const SUFFIX = / \((?:copy|repeat \d+ of \d+)\)$/;
/** "Launch day (repeat 2 of 6)". A source that is itself a copy or a repeat loses its old suffix first. */
export function repeatTitle(title: string | null | undefined, n: number, of: number) {
  const base = (title ?? "").trim().replace(SUFFIX, "").trim() || "Post";
  return `${base} (repeat ${n} of ${of})`;
}

/** The first repeat: everyWeeks after the post last went out, and never in the past. */
export function firstRepeatAt(now: Date, lastOut: Date | null, everyWeeks: number) {
  const due = lastOut ? lastOut.getTime() + everyWeeks * WEEK_MS : now.getTime();
  return new Date(Math.max(now.getTime(), due));
}

/** After a repeat is booked: counted from the run, not from the slot it got, so the gap never drifts short. */
export const nextRepeatAt = (ranAt: Date, everyWeeks: number) => new Date(ranAt.getTime() + everyWeeks * WEEK_MS);

/** Resuming never makes up for the weeks it was paused: the next repeat is due now at the earliest. */
export const resumeAt = (nextAt: Date, now: Date) => new Date(Math.max(nextAt.getTime(), now.getTime()));

/** The sentence shown under a rule in the list. */
export function ruleLine(r: { status: RecycleStatus; everyWeeks: number; maxRuns: number; runs: number }) {
  const every = `Every ${r.everyWeeks} weeks`;
  const done = `${r.runs} of ${r.maxRuns} done`;
  return `${every}, ${done}`;
}

export const parsePlatforms = (raw: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
