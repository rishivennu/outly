import "server-only";
import { z } from "zod";
import { db } from "../../db";
import { PLATFORM_META, isPlatform } from "../../domain";
import { HttpError } from "../../http";
import { ACTIVE_WHERE } from "../../posts/library";
import { checkSpread, planSpread, spreadResult, undoOperation } from "../bulk";
import { addDays, atLocal, civilAt, civilKey, dayStart, weekdayOf } from "../dates-core";
import type { Entities } from "../intent-core";
import { agentMayUse } from "../policy-core";
import { accountNames, findPosts, lineOf, queryOf, resolveAccounts, targetsInScope, titleOf, type FoundPost, type Who } from "../posts";
import { answerSchedule, dayLabel, detectConflicts, effective, EXACT_MS, LEAD_MS, type CalendarPost } from "../schedule-core";
import { changer, entitiesOf, Line, opsToolFor, Scope, type OpsTool } from "./posts";

/**
 * R1588: the scheduling tools. Every date here comes from lib/agent/schedule-core.ts (pure rules in the creator's
 * timezone), every post from Outlly's own database (never a platform's API), inside the workspace, the member's
 * accounts and the agent's settings. The creator never gives an id: the task layer fills the input from their words.
 *
 *  read     list, availability, conflicts, account scope, a dry plan, a plan checked against the calendar, the
 *           calendar read back after a run. Nothing changes; no approval.
 *  write    execute_bulk_reschedule stores the spread as ONE preview the creator approves (or Autopilot applies);
 *           rollback_schedule_changes puts the old dates back, only when called with confirm: true.
 */

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const read = { permission: "posts:read" as const, plan: "agent" as const, risk: "read" as const, confirmation: "none" as const, idempotent: true };
const Day = z.object({ y: z.number().int(), m: z.number().int().min(1).max(12), d: z.number().int().min(1).max(31), name: z.string().nullable() });
const Time = z.object({ h: z.number().int().min(0).max(23), min: z.number().int().min(0).max(59) });
export const Freq = z.object({
  perDay: z.number().int().min(1).max(12).nullable(),
  everyDays: z.number().int().min(1).max(99).nullable(),
  perWeek: z.number().int().min(1).max(14).nullable(),
  days: z.enum(["weekdays", "weekends"]).nullable(),
});
const Spread = { toDay: Day.nullish(), toTime: Time.nullish(), frequency: Freq.nullish(), onlyConflicts: z.boolean().nullish(), keepTime: z.boolean().nullish() };
const SpreadIn = Scope.extend(Spread);
const OpIn = z.object({ operationId: id });

const Summary = z.object({
  total: z.number(), destinations: z.number(), conflictDays: z.number(), conflictPosts: z.number(), moving: z.number(), already: z.number(), blocked: z.number(), noSlot: z.number(),
  range: z.string().nullable(), first: z.string().nullable(), last: z.string().nullable(), frequency: z.string(), time: z.string().nullable(), timeSource: z.enum(["asked", "saved", "kept"]), tz: z.string(),
  start: z.string(), order: z.enum(["original", "only_conflicts"]), fixed: z.number(), accounts: z.array(z.string()),
});
const Verify = z.object({ rescheduled: z.number(), already: z.number(), blocked: z.number(), failed: z.number(), remainingConflicts: z.number(), lost: z.number(), duplicated: z.number(), queued: z.number(), checkedAt: z.string() });

/* ---------- the calendar as the agent reads it ---------- */

const platformName = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);

/** "for Mon 28 Dec to Sun 3 Jan", "today (Sat 26 Dec)", "from now on". */
export function windowLabel(e: Pick<Entities, "range">): string {
  if (!e.range) return "from now on";
  return /^(today|tomorrow|tonight|this|next|last)\b/i.test(e.range.label) ? e.range.label : `for ${e.range.label}`;
}

/**
 * Scheduled posts as calendar entries: one entry per content item, with the accounts it goes to in the asked scope.
 * A destination without an account id (a post made before accounts had ids) stands for its platform.
 */
export async function calendarOf(who: Who, e: Entities): Promise<{ posts: FoundPost[]; calendar: CalendarPost[]; notAllowed: number; truncated: boolean }> {
  const ask: Entities = { ...e, action: "check_schedule", statuses: ["scheduled"], limit: null };
  const { query } = await queryOf(who, ask);
  const found = await findPosts(who, query);
  const posts = found.posts.filter((p) => !!p.scheduledAt);
  const names = await accountNames(who.ownerId, posts.flatMap((p) => p.targets.map((t) => t.socialAccountId)));
  const calendar = posts.map((p) => {
    const seen = new Map<string, string>();
    for (const t of targetsInScope(who, p, query)) {
      const key = t.socialAccountId ?? `platform:${t.platform}`;
      const name = t.socialAccountId ? names.get(t.socialAccountId) : "";
      seen.set(key, name ? `${platformName(t.platform)} ${name}` : platformName(t.platform));
    }
    return { id: p.id, title: titleOf(p), at: p.scheduledAt!, accounts: [...seen].map(([k, label]) => ({ id: k, label })) };
  });
  return { posts, calendar, notAllowed: found.notAllowed, truncated: found.truncated };
}

/** The read-only answer to "do I have two posts today?", "is my calendar overcrowded?". */
/** R1595: lines per page of a calendar answer; `next` is the offset of the following page (null on the last). */
export const ANSWER_LINES = 30;
export async function scheduleAnswer(who: Who, e: Entities, offset = 0): Promise<{ say: string; lines: z.infer<typeof Line>[]; total: number; conflictIds: string[]; conflictDays: number; next: number | null }> {
  const { posts, calendar } = await calendarOf(who, e);
  const a = answerSchedule(calendar, { tz: who.tz, label: windowLabel(e), limit: e.frequency, video: e.format === "video" });
  const clash = new Set(a.conflictIds);
  // Posts on a day that breaks the rhythm first, then the rest, soonest first.
  const ordered = [...posts.filter((p) => clash.has(p.id)), ...posts.filter((p) => !clash.has(p.id))];
  const end = offset + ANSWER_LINES;
  return { say: a.say, lines: ordered.slice(offset, end).map(lineOf), total: posts.length, conflictIds: a.conflictIds.slice(0, 500), conflictDays: a.days, next: end < ordered.length ? end : null };
}

const ConflictIn = Scope.pick({ range: true, allDates: true, platforms: true, accountNames: true, batch: true, query: true, format: true }).extend({ frequency: Freq.nullish(), offset: z.number().int().min(0).max(5000).nullish() });
const detectConflictsTool: OpsTool<z.infer<typeof ConflictIn>, { say: string; lines: z.infer<typeof Line>[]; total: number; conflictIds: string[]; conflictDays: number; exact: number; next: number | null }> = {
  name: "detect_scheduling_conflicts",
  description:
    "Reads the scheduled posts (from now on, or in a date range) and finds the days that break a posting rhythm (one a day unless another is given) and posts on one account within 10 minutes of each other. One post that goes to several accounts is one post on each account, never a clash with itself. Answers with the days, titles, times and accounts.",
  input: ConflictIn,
  output: z.object({ say: z.string(), lines: z.array(Line), total: z.number().int(), conflictIds: z.array(z.string()), conflictDays: z.number().int(), exact: z.number().int(), next: z.number().int().nullable() }),
  ...read,
  errors: [],
  run: async (who, { offset, ...input }) => {
    const e = entitiesOf("check_schedule", input);
    const r = await scheduleAnswer(who, e, offset ?? 0);
    const { calendar } = await calendarOf(who, e);
    const report = detectConflicts(calendar.map((p) => ({ id: p.id, at: p.at, accounts: p.accounts.map((x) => x.id) })), e.frequency, who.tz);
    return { ...r, exact: report.exact };
  },
};

/* ---------- accounts ---------- */

const AccountOut = z.object({ id: z.string(), platform: z.string(), name: z.string(), connected: z.boolean(), agentMayManage: z.boolean() });
const resolveScope: OpsTool<{ platforms?: string[] | null; accountNames?: string[] | null }, { accounts: z.infer<typeof AccountOut>[]; unknown: string[]; narrowed: boolean }> = {
  name: "resolve_account_scope",
  description: "The connected accounts a scheduling ask is about: the ones named, else the ones this chat is scoped to, else all of them, narrowed by platform. Says which need reconnecting and which the agent may not manage.",
  input: Scope.pick({ platforms: true, accountNames: true }) as unknown as z.ZodType<{ platforms?: string[] | null; accountNames?: string[] | null }>,
  output: z.object({ accounts: z.array(AccountOut), unknown: z.array(z.string()), narrowed: z.boolean() }),
  ...read,
  errors: [],
  run: async (who, input) => {
    const rows = await db.socialAccount.findMany({ where: { userId: who.ownerId, status: { not: "disconnected" } }, select: { id: true, platform: true, username: true, displayName: true, status: true }, orderBy: { createdAt: "asc" } });
    const reach = rows.filter((a) => agentMayUse(who.scope, null, a));
    let pick: Set<string> | null = null;
    let unknown: string[] = [];
    if (input.accountNames?.length) {
      const r = await resolveAccounts(who, input.accountNames);
      pick = new Set(r.ids);
      unknown = r.unknown;
    } else if (who.pick?.length) pick = new Set(who.pick);
    const plats = input.platforms?.length ? new Set(input.platforms) : null;
    const accounts = reach
      .filter((a) => (!pick || pick.has(a.id)) && (!plats || plats.has(a.platform)))
      .map((a) => ({ id: a.id, platform: a.platform, name: a.username ? `@${a.username.replace(/^@/, "")}` : a.displayName || platformName(a.platform), connected: a.status === "connected", agentMayManage: agentMayUse(who.scope, who.settings.permissions, a) }));
    return { accounts, unknown, narrowed: !!pick || !!plats };
  },
};

/* ---------- availability ---------- */

const AvailIn = Scope.pick({ platforms: true, accountNames: true, format: true }).extend({ frequency: Freq.nullish(), toTime: Time.nullish(), days: z.number().int().min(1).max(90).nullish() });
type AvailIn = z.infer<typeof AvailIn>;
const DayOut = z.object({ date: z.string(), label: z.string(), posts: z.number().int(), busiest: z.number().int(), free: z.boolean() });
const availability: OpsTool<AvailIn, { tz: string; accounts: string[]; days: z.infer<typeof DayOut>[]; firstFree: string | null }> = {
  name: "get_calendar_availability",
  description: "Day by day from today (14 days unless told), how many posts each picked account already has, and whether a day still has room under a rhythm (one a day unless another is given; weekdays or weekends only; a time that is still ahead today). Published, publishing and scheduled posts all use up their day.",
  input: AvailIn,
  output: z.object({ tz: z.string(), accounts: z.array(z.string()), days: z.array(DayOut), firstFree: z.string().nullable() }),
  ...read,
  errors: [],
  run: async (who, input) => {
    const scope = await resolveScope.run(who, { platforms: input.platforms ?? null, accountNames: input.accountNames ?? null }, { taskId: null, conversationId: null });
    const ids = scope.accounts.map((a) => a.id);
    const f = effective(input.frequency ?? null);
    const n = input.days ?? 14;
    const today = civilAt(who.now, who.tz);
    const from = dayStart(today, who.tz);
    const to = dayStart(addDays(today, n), who.tz);
    const booked = ids.length
      ? await db.post.findMany({
          where: { userId: who.ownerId, ...ACTIVE_WHERE, status: { in: ["scheduled", "publishing", "published", "partial"] }, OR: [{ scheduledAt: { gte: from, lt: to } }, { publishedAt: { gte: from, lt: to } }], targets: { some: { socialAccountId: { in: ids } } }, ...(input.format ? { format: input.format } : {}) },
          select: { id: true, scheduledAt: true, publishedAt: true, targets: { select: { socialAccountId: true } } },
          take: 5000,
        })
      : [];
    const want = new Set(ids);
    const days: z.infer<typeof DayOut>[] = [];
    for (let i = 0; i < n; i++) {
      const c = addDays(today, i);
      const key = civilKey(c);
      const on = booked.filter((b) => {
        const at = b.publishedAt ?? b.scheduledAt;
        return at && civilKey(civilAt(at, who.tz)) === key;
      });
      const per = new Map<string, number>();
      for (const b of on) for (const a of new Set(b.targets.flatMap((t) => (t.socialAccountId && want.has(t.socialAccountId) ? [t.socialAccountId] : [])))) per.set(a, (per.get(a) ?? 0) + 1);
      const busiest = Math.max(0, ...per.values());
      const wd = weekdayOf(c);
      const dayOk = f.days === "weekdays" ? wd >= 1 && wd <= 5 : f.days === "weekends" ? wd === 0 || wd === 6 : true;
      const slot = input.toTime ? atLocal(c, input.toTime, who.tz) : null;
      const ahead = !slot || slot.getTime() > who.now.getTime() + LEAD_MS;
      const clash = !!slot && on.some((b) => Math.abs((b.publishedAt ?? b.scheduledAt)!.getTime() - slot.getTime()) < EXACT_MS);
      days.push({ date: key, label: i === 0 ? "Today" : i === 1 ? "Tomorrow" : dayLabel(c), posts: on.length, busiest, free: !!ids.length && dayOk && ahead && !clash && busiest < (f.perDay ?? 1) });
    }
    return { tz: who.tz, accounts: scope.accounts.map((a) => `${platformName(a.platform)} ${a.name}`), days, firstFree: days.find((d) => d.free)?.label ?? null };
  },
};

/* ---------- plans ---------- */

const PlanOut = z.object({
  schedule: Summary.nullable(),
  note: z.string().nullable(),
  moves: z.array(z.object({ title: z.string(), from: z.string().nullable(), to: z.string().nullable(), status: z.string(), reason: z.string().nullable() })),
  total: z.number().int(),
});
const generatePlan: OpsTool<z.infer<typeof SpreadIn>, z.infer<typeof PlanOut>> = {
  name: "generate_redistribution_plan",
  description: "Works out new dates for the matching scheduled posts under a rhythm (one a day, two a day, every other day, three a week, weekdays or weekends only) at one time of day, in the original order, around everything else already booked on the same accounts. A dry run: nothing is stored or changed.",
  input: SpreadIn as unknown as z.ZodType<z.infer<typeof SpreadIn>>,
  output: PlanOut,
  ...read,
  errors: [],
  run: (who, input) => planSpread(who, entitiesOf("redistribute", input)),
};

const validatePlanTool: OpsTool<{ operationId: string }, { ok: boolean; stale: boolean; problems: string[]; pending: number; conflicts: number }> = {
  name: "validate_scheduling_plan",
  description: "Holds a stored schedule plan against the calendar as it is now: each post still where the plan found it, each new time still ahead, and no day over the rhythm with what else is booked. Changes nothing.",
  input: OpIn,
  output: z.object({ ok: z.boolean(), stale: z.boolean(), problems: z.array(z.string()), pending: z.number().int(), conflicts: z.number().int() }),
  ...read,
  errors: ["NOT_FOUND", "NOT_A_PLAN"],
  run: (who, input) => checkSpread(who, input.operationId),
};

const verifyTool: OpsTool<{ operationId: string }, { status: string; verify: z.infer<typeof Verify> | null }> = {
  name: "verify_schedule_changes",
  description: "Reads the calendar back after a schedule plan ran: posts moved and confirmed at their new time, already right, blocked, failed, still over the rhythm, lost or copied. Changes nothing.",
  input: OpIn,
  output: z.object({ status: z.string(), verify: Verify.nullable() }),
  ...read,
  errors: ["NOT_FOUND", "NOT_A_PLAN"],
  run: (who, input) => spreadResult(who.ownerId, input.operationId),
};

const RollbackIn = z.object({ operationId: id, confirm: z.boolean().optional() });
const rollback: OpsTool<z.infer<typeof RollbackIn>, { needsConfirmation: boolean; undone: number; conflicts: number; skipped: number; posts: number }> = {
  name: "rollback_schedule_changes",
  description: "Puts the posts of a schedule change (a spread or a move) back on the dates they had, only where they still hold the date the change gave them and have not gone out. Changes nothing unless called with confirm: true.",
  input: RollbackIn,
  output: z.object({ needsConfirmation: z.boolean(), undone: z.number().int(), conflicts: z.number().int(), skipped: z.number().int(), posts: z.number().int() }),
  permission: "posts:write",
  plan: "agent",
  risk: "reversible",
  confirmation: "ask",
  idempotent: true,
  errors: ["NOT_FOUND", "NOT_A_PLAN"],
  run: async (who, input) => {
    const op = await db.agentOperation.findFirst({ where: { id: input.operationId, ownerId: who.ownerId }, select: { kind: true } });
    if (!op) throw new HttpError(404, "That change isn't there any more.", "NOT_FOUND");
    if (op.kind !== "redistribute" && op.kind !== "reschedule") throw new HttpError(422, "That change didn't move any posts.", "NOT_A_PLAN");
    if (!input.confirm) {
      const posts = new Set((await db.agentOperationChange.findMany({ where: { operationId: input.operationId, status: "applied" }, select: { postId: true } })).map((r) => r.postId)).size;
      return { needsConfirmation: true, undone: 0, conflicts: 0, skipped: 0, posts };
    }
    return { needsConfirmation: false, ...(await undoOperation(who, input.operationId)) };
  },
};

export const scheduleTools: OpsTool<any, any>[] = [
  availability,
  detectConflictsTool,
  resolveScope,
  generatePlan,
  validatePlanTool,
  changer(
    "execute_bulk_reschedule",
    "redistribute",
    "Spreads the matching scheduled posts over days under a rhythm (one a day unless another is given) at one time of day, keeping their order, captions, media, settings and destinations; a post that goes to several accounts keeps going out together. Only the publishing dates change, after the Calendar's own checks, and the calendar is read back afterwards.",
    Spread,
  ),
  verifyTool,
  rollback,
];

const BY_NAME = new Map(scheduleTools.map((t) => [t.name, t]));
export const getScheduleTool = (name: string): OpsTool<any, any> | null => BY_NAME.get(name) ?? null;

/** The tool a task runs: the scheduling ones for a spread and a calendar question, else the posts tools (opsToolFor). */
export function taskToolFor(e: Entities): OpsTool<any, any> | null {
  if (e.action === "redistribute") return getScheduleTool("execute_bulk_reschedule");
  if (e.action === "check_schedule") return getScheduleTool("detect_scheduling_conflicts");
  return opsToolFor(e);
}
