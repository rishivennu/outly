/**
 * R1565 Outlly Agent 2.0: the task a conversation is working on, as state. Pure. One chat message becomes a Turn
 * (intent-core); this file decides what the turn does to the open task: start one, merge a short answer into it
 * ("this week", "Instagram only", "the first five", "8 PM"), approve, cancel, undo, or leave the message to the
 * content planner. It also says what is still missing, with the one question to ask and its quick replies, so a task
 * that needs an answer is a clarification and never an empty plan.
 */
import { PLATFORM_META, type Platform } from "../domain";
import type { TargetOp } from "./caption-edit-core";
import { parseTags } from "./caption-edit-core";
import { timeLabel } from "./dates-core";
import { frequencyLabel, mergeFrequency } from "./schedule-core";
import { EMPTY, type Action, type Entities, type PrefKey, type Refs, type Turn } from "./intent-core";
import { isCaptionLanguage } from "./captions/caption-language-core";
import { languageOfWord, targetLanguageIn } from "./captions/rewrite-ask-core";
import type { AgentPrefs } from "./types";
import type { ScheduleSummary, ScheduleVerify } from "./views";
import { previewSummaryText, type PreviewCounts } from "./outcome/empty-core";

/** Spec section 10, in order. A task row always carries exactly one of these. */
export const TASK_STATUSES = [
  "understanding",
  "resolving",
  "retrieving",
  "planning",
  "awaiting_clarification",
  "awaiting_approval",
  /** R1574: some posts wait for access the creator (or a manager) can grant from the card; nothing else to approve yet. */
  "needs_permission",
  /** R1574: some posts wait for a decision (the requested time has passed on their date). */
  "needs_attention",
  "queued",
  "executing",
  "verifying",
  "completed",
  "partial",
  "failed",
  "paused",
  "cancelled",
  /** The agent understood the request and has no tool for it yet: it says so, and nothing runs. */
  "unsupported",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  understanding: "Understanding request",
  resolving: "Finding accounts",
  retrieving: "Finding posts",
  planning: "Generating changes",
  awaiting_clarification: "Waiting for your answer",
  awaiting_approval: "Waiting for approval",
  needs_permission: "Waiting for permissions",
  needs_attention: "Needs attention",
  queued: "Queued",
  executing: "Applying changes",
  verifying: "Verifying results",
  completed: "Completed",
  partial: "Partially completed",
  failed: "Failed",
  paused: "Paused",
  cancelled: "Cancelled",
  unsupported: "Not available yet",
};

/** Still in play: a short follow-up belongs to a task in one of these. */
export const OPEN_STATUSES: readonly TaskStatus[] = ["planning", "awaiting_clarification", "awaiting_approval", "needs_permission", "needs_attention", "queued", "executing", "verifying", "paused"];
/** R1574: a stored preview waits on the creator in these: a yes, access to grant, or a decision about some posts. */
export const PREVIEW_STATUSES: readonly TaskStatus[] = ["awaiting_approval", "needs_permission", "needs_attention"];
export const isPreviewStatus = (s: string): boolean => (PREVIEW_STATUSES as readonly string[]).includes(s);
export const NEEDS_PERMISSION_TEXT = "Some of these posts are on accounts the agent doesn't have permission to manage, so there is nothing to approve yet. Press Review permissions on the card to allow it, or say cancel.";
export const READY_TEXT = "The change is ready and waiting for you. Say yes to apply it, or cancel.";
export const NEEDS_DECISION_TEXT = "The time you asked for has already passed on some posts' dates. Choose on the card: keep the original time, move to the next day, or pick another time.";
export const isOpenStatus = (s: string): boolean => (OPEN_STATUSES as readonly string[]).includes(s);
export const isTaskStatus = (s: string): s is TaskStatus => (TASK_STATUSES as readonly string[]).includes(s);

export const CAPTION_ACTIONS: readonly Action[] = ["append_caption", "prepend_caption", "remove_caption", "replace_caption", "set_caption", "add_hashtags", "remove_hashtags", "set_title"];
/** R1568: generate_captions writes AI captions into posts that have none; repurpose_best makes one new draft. Both are previewed and approved like any change. */
export const WRITE_ACTIONS: readonly Action[] = [...CAPTION_ACTIONS, "reschedule", "unschedule", "retry_failed", "generate_captions", "repurpose_best", "redistribute", "generate_hashtags", "rewrite_captions"];
export const isWrite = (a: Action | null): boolean => !!a && WRITE_ACTIONS.includes(a);

export type Risk = "read" | "reversible" | "high";
/** How careful an action is. Sending a failed post out again and taking many posts off the schedule can't be taken back quietly. */
export function riskOf(action: Action, count = 0): Risk {
  if (action === "list" || action === "check_schedule") return "read";
  if (action === "retry_failed") return "high";
  if (action === "unschedule" && count > 10) return "high";
  return "reversible";
}

export type AskKey = "text" | "find" | "tags" | "title" | "to" | "ampm" | "scope" | "language";
export type Ask = { key: AskKey; question: string; chips: string[] };

const hasScope = (e: Entities) => !!(e.range || e.allDates || e.limit || e.batch || e.query || e.platforms?.length || e.accountNames?.length || e.fromOperationId || e.excludeOperationId || e.missingCaption);

/** The ONE thing to ask next, or null when the task can go on. What to change comes before which posts. */
export function missingOf(e: Entities): Ask | null {
  const a = e.action;
  if (!a) return null;
  // R1595: a described CTA ("add a website CTA") is asked for in those words; its text is never made up.
  if ((a === "append_caption" || a === "prepend_caption") && !e.text && e.brief) return { key: "text", question: `What should the ${e.brief} say? Type it exactly as it should appear, or say "remember this CTA: ..." to save one.`, chips: [] };
  if ((a === "append_caption" || a === "prepend_caption") && !e.text) return { key: "text", question: "What text should I add? Paste it exactly as it should appear.", chips: [] };
  if (a === "remove_caption" && !e.text) return { key: "text", question: "Which text should I remove? Paste it exactly as it appears in the captions.", chips: [] };
  if (a === "replace_caption" && !e.find) return { key: "find", question: "Which text should I replace? Paste it exactly as it appears in the captions.", chips: [] };
  if (a === "replace_caption" && !e.text) return { key: "text", question: "What should I replace it with?", chips: [] };
  if (a === "set_caption" && !e.text) return { key: "text", question: "What should the new caption say?", chips: [] };
  if ((a === "add_hashtags" || a === "remove_hashtags") && !e.tags?.length) return { key: "tags", question: a === "add_hashtags" ? "Which hashtags should I add?" : "Which hashtags should I remove?", chips: [] };
  if (a === "rewrite_captions" && !e.into && !e.style) return { key: "language", question: "Which language or style should I rewrite the captions in?", chips: ["Tenglish", "Telugu", "English", "Shorter"] };
  if (a === "set_title" && !e.title) return { key: "title", question: "What should the title be?", chips: [] };
  // R1588: a spread needs nothing more: one per day, from today, at the saved or each post's own time, unless said.
  if (a === "redistribute" && e.toTime?.ambiguous) {
    const h = e.toTime.h % 12 || 12;
    const m = e.toTime.min ? `:${String(e.toTime.min).padStart(2, "0")}` : "";
    return { key: "ampm", question: `Is that ${h}${m} in the morning or in the evening?`, chips: [`${h}${m} AM`, `${h}${m} PM`] };
  }
  if (a === "reschedule") {
    if (!e.toDay && !e.toTime) return { key: "to", question: "When should I move them to? For example: Saturday at 8 PM.", chips: ["Tomorrow", "Saturday", "8 PM"] };
    if (e.toTime?.ambiguous) {
      const h = e.toTime.h % 12 || 12;
      const m = e.toTime.min ? `:${String(e.toTime.min).padStart(2, "0")}` : "";
      return { key: "ampm", question: `Is that ${h}${m} in the morning or in the evening?`, chips: [`${h}${m} AM`, `${h}${m} PM`] };
    }
  }
  // A change to "all scheduled posts" with nothing to narrow it is asked about first: it could be every post there is.
  // Writing captions is already narrowed to posts with none; the best post is one post, found by its numbers.
  if (isWrite(a) && a !== "retry_failed" && a !== "generate_captions" && a !== "rewrite_captions" && a !== "generate_hashtags" && a !== "repurpose_best" && a !== "redistribute" && !hasScope(e)) {
    const all = e.statuses?.length === 1 && e.statuses[0] === "draft" ? "All drafts" : "All scheduled posts";
    return { key: "scope", question: "Which posts? Pick a date range, or say all of them.", chips: ["This week", "Next week", "Tomorrow", all] };
  }
  return null;
}

/** Statuses an action works on when the creator named none. Published posts are never edited. */
export function statusesFor(e: Entities): NonNullable<Entities["statuses"]> {
  // Only a post that went out has numbers to be the best by.
  if (e.action === "repurpose_best") return ["published"];
  if (e.statuses?.length) return e.statuses;
  switch (e.action) {
    case "retry_failed":
      return ["failed"];
    case "reschedule":
    case "unschedule":
    case "redistribute":
    case "check_schedule":
    case "rewrite_captions":
      return ["scheduled"];
    case "list":
      return ["scheduled", "draft", "published", "failed"];
    default:
      return ["scheduled", "draft"];
  }
}

const STATUS_WORDS: Record<string, string> = { scheduled: "scheduled posts", draft: "drafts", published: "published posts", failed: "failed posts" };
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Which posts, in the words shown before anything is changed. */
export function scopeLabel(e: Entities): string {
  const st = statusesFor(e);
  const words = st.length === 4 ? "posts" : list(st.map((s) => STATUS_WORDS[s] ?? s));
  const what = e.format === "video" ? words.replace(/\bposts\b/g, "videos") : words;
  const parts: string[] = [e.limit ? `The first ${e.limit} ${what}` : what[0]!.toUpperCase() + what.slice(1)];
  if (e.missingCaption) parts.push("with no caption");
  if (e.range) parts.push(e.range.label);
  else if (e.allDates) parts.push("all dates");
  // For "the best post as a draft somewhere else" the platform is where the draft goes, not which posts are looked at.
  if (e.platforms?.length && e.action !== "repurpose_best") parts.push(list(e.platforms.map((p) => PLATFORM_META[p].name)));
  if (e.accountNames?.length) parts.push(list(e.accountNames.map((n) => `@${n}`)));
  if (e.batch) parts.push(`batch "${e.batch}"`);
  if (e.query) parts.push(`matching "${e.query}"`);
  if (e.fromOperationId) parts.push("from the last change");
  if (e.excludeOperationId) parts.push("not covered by the last change");
  return parts.join(" · ");
}

/** The caption change an action makes, in caption-edit-core's terms. Null for actions that don't edit words. */
export function opOf(e: Entities): TargetOp | null {
  switch (e.action) {
    case "append_caption":
      return e.text ? { kind: "append", text: e.text } : null;
    case "prepend_caption":
      return e.text ? { kind: "prepend", text: e.text } : null;
    case "remove_caption":
      return e.text ? { kind: "remove", text: e.text } : null;
    case "replace_caption":
      return e.find && e.text ? { kind: "replace", find: e.find, with: e.text } : null;
    case "set_caption":
      return e.text ? { kind: "set", text: e.text } : null;
    case "add_hashtags":
      return e.tags?.length ? { kind: "add_hashtags", tags: e.tags } : null;
    case "remove_hashtags":
      return e.tags?.length ? { kind: "remove_hashtags", tags: e.tags } : null;
    case "set_title":
      return e.title ? { kind: "set_title", text: e.title } : null;
    default:
      return null;
  }
}

/** What a move does, in words: "Move to Sat 26 Dec at 8:00 PM", "Change the time to 7:00 PM (same day)". */
export function moveLabel(e: Entities): string {
  const day = e.toDay ? (e.toDay.name ?? `${e.toDay.d}/${e.toDay.m}/${e.toDay.y}`) : null;
  const time = e.toTime ? timeLabel(e.toTime) : null;
  if (day && time) return `Move to ${day} at ${time}`;
  if (day) return `Move to ${day}, keeping each post's time`;
  if (time) return `Change the time to ${time}, keeping each post's day`;
  return "Move";
}

/** R1588: what a spread does, in words: "Spread out: one video a day at 10:00 PM, from today". */
export function spreadLabel(e: Entities, time: { h: number; min: number } | null = e.keepTime ? null : e.toTime): string {
  const noun = e.format === "video" ? "reel" : "post";
  const rhythm = frequencyLabel(e.frequency, noun);
  const at = time ? ` at ${timeLabel(time)}` : ", each keeping its time of day";
  const from = e.toDay ? `, from ${e.toDay.name ?? `${e.toDay.d}/${e.toDay.m}/${e.toDay.y}`}` : "";
  return e.onlyConflicts ? `Move only the posts that break ${rhythm}${at}${from}` : `Spread out: ${rhythm}${at}${from}`;
}

/* ---------- merging a turn into what is known ---------- */

export type OpenTask = { id: string; status: TaskStatus; entities: Entities; operationId: string | null; /** R1628: it waits for access that was asked for on its card. */ access?: boolean };
/** The latest operation of this conversation that changed something (or tried to). */
export type LastOp = { id: string; entities: Entities; status: string; undoable: boolean; hasFailed: boolean; unfinished: boolean };
export type TaskCtx = {
  open: OpenTask | null;
  lastOp: LastOp | null;
  /** The latest finished "show me" task, so "Instagram only" can narrow it. */
  lastList: Entities | null;
  /** R1568: what the creator asked the agent to remember ("add my CTA" reads it). Absent = nothing saved. */
  prefs?: AgentPrefs | null;
};

export type Decision =
  /** `lead` is said before the first answer: why a saved preference could not be used. */
  | { do: "start"; entities: Entities; lead?: string }
  | { do: "update"; entities: Entities }
  | { do: "approve" }
  | { do: "reject" }
  | { do: "cancel" }
  | { do: "continue" }
  | { do: "retry" }
  | { do: "undo"; platforms: Platform[] | null }
  | { do: "show_changes" }
  /** Ask the open question again, after these words. */
  | { do: "reask"; lead: string }
  | { do: "say"; text: string }
  /** R1628: a typed yes to the access the task is waiting for (this task only). */
  | { do: "grant" }
  /** R1628: "check": run the waiting task again, or read the last change back. */
  | { do: "recheck" }
  /** R1628: why the last request did not go through. */
  | { do: "explain" }
  /** R1568: remember, forget or show a saved preference. `value` null on remember = there was nothing to save. */
  | { do: "memory"; op: "remember" | "forget" | "show"; pref: PrefKey | null; value: string | null }
  /** Not about a task: the content planner takes the message. */
  | { do: "pass" };

/** Lays a patch over what is known. A new date range replaces "all dates" and the other way round; [] clears a platform pick. */
export function mergeEntities(base: Entities, patch: Partial<Entities>): Entities {
  const out: Entities = { ...base };
  for (const [k, v] of Object.entries(patch) as [keyof Entities, unknown][]) {
    if (v === undefined) continue;
    (out as Record<string, unknown>)[k] = v;
  }
  if (patch.platforms && !patch.platforms.length) out.platforms = null;
  // R1602: a new single language ("Hindi") replaces an earlier pair ("Telugu and English").
  if (patch.language && patch.languages === undefined) out.languages = null;
  // R1628: a language said while existing captions are being rewritten is the one to rewrite them in.
  if (out.action === "rewrite_captions" && patch.language) {
    out.into = patch.language === "video" ? null : patch.language === "te-en" ? "te" : patch.language;
    if (patch.language === "te-en") out.style = "with everyday English words mixed in";
    out.language = null;
    out.languages = null;
  }
  if (patch.range) out.allDates = false;
  else if (patch.allDates) out.range = null;
  return out;
}

/** "the same CTA", "the remaining posts", "those posts": filled from stored state, never guessed. */
function withRefs(e: Entities, refs: Refs, ctx: TaskCtx, typedScope: boolean): Entities {
  const out = { ...e };
  const src = ctx.open?.entities.text || ctx.open?.entities.tags?.length ? ctx.open.entities : ctx.lastOp?.entities;
  if (refs.sameText && src) {
    if (!out.text && src.text && out.action !== "add_hashtags" && out.action !== "remove_hashtags") out.text = src.text;
    if (!out.tags?.length && src.tags?.length && (out.action === "add_hashtags" || out.action === "remove_hashtags")) out.tags = src.tags;
  }
  if (refs.remaining && ctx.lastOp) {
    out.excludeOperationId = ctx.lastOp.id;
    out.fromOperationId = null;
    if (!out.statuses) out.statuses = ctx.lastOp.entities.statuses;
    if (!out.range && !out.limit) out.allDates = true;
  } else if (refs.previousPosts && ctx.lastOp && !typedScope) {
    out.fromOperationId = ctx.lastOp.id;
    out.excludeOperationId = null;
  }
  return out;
}

/** R1568: "my CTA", "my hashtags", "my usual time": filled from what the creator asked the agent to remember, never guessed. */
function withPrefs(e: Entities, refs: Refs, prefs: AgentPrefs | null | undefined): { entities: Entities; lead?: string } {
  const out = { ...e };
  let lead: string | undefined;
  if (refs.myCta) {
    if (prefs?.cta) out.text = prefs.cta;
    else lead = "You haven't asked me to remember a CTA yet.";
  }
  if (refs.myTags) {
    const tags = parseTags(prefs?.hashtags ?? []);
    if (tags.length) out.tags = tags;
    else lead = "You haven't asked me to remember any hashtags yet.";
  }
  if (refs.myTime) {
    const t = /^(\d{2}):(\d{2})$/.exec(prefs?.times[0] ?? "");
    if (t) out.toTime = { h: Number(t[1]), min: Number(t[2]) };
    else lead = "You haven't asked me to remember a posting time yet.";
  }
  return lead ? { entities: out, lead } : { entities: out };
}

/** "Remember this CTA" with no words of its own: the text of the change being talked about. */
function recalled(pref: PrefKey, ctx: TaskCtx): string | null {
  for (const e of [ctx.open?.entities, ctx.lastOp?.entities]) {
    if (!e) continue;
    if (pref === "cta" && e.text && (e.action === "append_caption" || e.action === "prepend_caption")) return e.text;
    if (pref === "hashtags" && e.tags?.length) return e.tags.join(" ");
    if (pref === "times" && e.toTime && !e.toTime.ambiguous) return `${String(e.toTime.h).padStart(2, "0")}:${String(e.toTime.min).padStart(2, "0")}`;
    if (pref === "accounts" && e.accountNames?.length) return e.accountNames.join(", ");
    if (pref === "language" && e.language) return e.language;
  }
  return null;
}

const unquote = (s: string) => s.trim().replace(/^["“'‘`]+|["”'’`]+$/g, "").trim();
const scopeKeys = (p: Partial<Entities>) => (["range", "allDates", "platforms", "limit", "batch", "query", "statuses", "accountNames", "missingCaption"] as const).filter((k) => p[k] !== undefined);

/**
 * What a chat message does, given the task state of its conversation. `raw` is the message as typed: it is the
 * answer itself when the open question asked for text.
 */
export function decide(turn: Turn, ctx: TaskCtx, raw: string): Decision {
  const open = ctx.open;
  const ask = open?.status === "awaiting_clarification" ? missingOf(open.entities) : null;
  const words = raw.trim().split(/\s+/).filter(Boolean).length;

  if (turn.kind === "request") {
    const typed = { ...EMPTY, ...turn.entities, action: turn.action };
    if (turn.action === "redistribute") {
      // R1588: a new rhythm or time for the spread in play adjusts that plan; it never starts the task over.
      if (open?.entities.action === "redistribute" && (open.status === "awaiting_clarification" || isPreviewStatus(open.status))) {
        const said: Partial<Entities> = { ...turn.entities };
        delete said.allDates;
        delete said.statuses;
        if (said.frequency !== undefined) said.frequency = mergeFrequency(open.entities.frequency, said.frequency ?? null, raw);
        return { do: "update", entities: mergeEntities(open.entities, { ...said, ...(said.toTime ? { keepTime: false } : {}) }) };
      }
      // "Spread them out" right after a list or a calendar check: the posts it showed.
      const l = ctx.lastList;
      const narrowed = turn.entities.range || turn.entities.platforms?.length || turn.entities.accountNames?.length || turn.entities.batch || turn.entities.query;
      if (turn.refs.previousPosts && l && !narrowed && (!l.statuses || l.statuses.includes("scheduled"))) {
        const base: Entities = { ...typed, platforms: l.platforms, accountNames: l.accountNames, batch: l.batch, query: l.query, format: typed.format ?? l.format };
        return { do: "start", entities: l.range ? mergeEntities(base, { range: l.range }) : base };
      }
      return { do: "start", ...withPrefs(typed, turn.refs, ctx.prefs) };
    }
    if (turn.action === "rewrite_captions") {
      const busy = open && (open.status === "awaiting_clarification" || open.status === "planning" || isPreviewStatus(open.status)) ? open : null;
      const narrowed = !!(typed.range || typed.platforms?.length || typed.accountNames?.length || typed.batch || typed.query || typed.limit);
      // "Change the captions to Telugu" with written captions on the card: those are the captions meant.
      if (busy?.entities.action === "generate_captions" && isPreviewStatus(busy.status) && typed.into && isCaptionLanguage(typed.into) && !narrowed && !typed.statuses && !typed.allDates) return { do: "update", entities: mergeEntities(busy.entities, { language: typed.into }) };
      // Said again, or with another language: the same posts and accounts, never a task started over.
      if (busy?.entities.action === "rewrite_captions") {
        const said: Partial<Entities> = { ...turn.entities };
        if (!said.into) delete said.into;
        if (!said.style) delete said.style;
        if (!said.withTags) delete said.withTags;
        if (typed.allDates && !narrowed) Object.assign(said, { platforms: null, accountNames: null, batch: null, query: null, limit: null });
        return { do: "update", entities: mergeEntities(busy.entities, said) };
      }
      return { do: "start", entities: withRefs(typed, turn.refs, ctx, narrowed || typed.allDates || !!typed.statuses) };
    }
    const typedScope = !!(typed.range || typed.allDates || typed.statuses || typed.limit || typed.batch || typed.query);
    return { do: "start", ...withPrefs(withRefs(typed, turn.refs, ctx, typedScope), turn.refs, ctx.prefs) };
  }

  if (turn.kind === "memory") {
    const value = turn.op === "remember" && !turn.value && turn.pref ? recalled(turn.pref, ctx) : turn.value;
    return { do: "memory", op: turn.op, pref: turn.pref, value };
  }

  if (turn.kind === "control") {
    switch (turn.control) {
      case "approve":
        if (open?.status === "awaiting_approval") return { do: "approve" };
        if (open?.status === "needs_permission" && open.access) return { do: "grant" };
        if (open?.status === "needs_permission") return { do: "say", text: NEEDS_PERMISSION_TEXT };
        if (open?.status === "needs_attention") return { do: "say", text: NEEDS_DECISION_TEXT };
        if (ask) return { do: "reask", lead: "I still need one thing before I can start." };
        if (open?.status === "planning") return { do: "recheck" };
        if (open) return { do: "say", text: "That is already under way. I will tell you when it is done." };
        return { do: "pass" };
      case "reject":
        if (open && (isPreviewStatus(open.status) || open.status === "planning")) return { do: "reject" };
        // "No" to something else while a question is open: back to the open objective.
        if (ask) return { do: "reask", lead: "No problem." };
        return { do: "pass" };
      case "cancel":
        if (open) return { do: "cancel" };
        if (ctx.lastOp?.unfinished) return { do: "cancel" };
        return { do: "say", text: "Nothing is running right now, so there is nothing to cancel." };
      case "continue":
        if (open?.status === "awaiting_approval") return { do: "say", text: READY_TEXT };
        if (open?.status === "needs_permission" && open.access) return { do: "recheck" };
        if (open?.status === "needs_permission") return { do: "say", text: NEEDS_PERMISSION_TEXT };
        if (open?.status === "needs_attention") return { do: "say", text: NEEDS_DECISION_TEXT };
        if (ask) return { do: "reask", lead: "Happy to. I still need one thing." };
        if (open?.status === "planning") return { do: "recheck" };
        if (open || ctx.lastOp?.unfinished) return { do: "continue" };
        return { do: "say", text: "There is no unfinished task to continue. Tell me what you'd like to do." };
      case "retry":
        if (open?.status === "planning" || (open?.status === "needs_permission" && open.access) || (open?.status === "awaiting_approval" && open.entities.action === "rewrite_captions")) return { do: "recheck" };
        if (ctx.lastOp?.hasFailed || ctx.lastOp?.unfinished) return { do: "retry" };
        if (ask) return { do: "reask", lead: "Nothing has run yet." };
        if (ctx.lastOp) return { do: "say", text: "Nothing failed in the last change, so there is nothing to try again." };
        return { do: "pass" };
      case "undo":
        if (!ctx.lastOp) return { do: "say", text: "I haven't changed anything in this chat, so there is nothing to undo." };
        if (!ctx.lastOp.undoable) return { do: "say", text: "The last change can't be undone: it was already undone, or it changed nothing." };
        return { do: "undo", platforms: turn.patch.platforms?.length ? turn.patch.platforms : null };
      case "show_changes":
        if (!ctx.lastOp) return { do: "say", text: "I haven't changed any posts in this chat yet." };
        return { do: "show_changes" };
      case "grant_access":
        if (open?.status === "needs_permission" && open.access) return { do: "grant" };
        if (open?.status === "needs_permission") return { do: "say", text: NEEDS_PERMISSION_TEXT };
        return { do: "say", text: "Nothing is waiting for access right now. Tell me what you'd like to change and I'll ask for the accounts it needs." };
      case "recheck":
        if (open?.status === "needs_permission" || open?.status === "planning") return { do: "recheck" };
        if (open?.status === "awaiting_approval") return { do: "say", text: READY_TEXT };
        if (open?.status === "needs_attention") return { do: "say", text: NEEDS_DECISION_TEXT };
        if (ask) return { do: "reask", lead: "Nothing has run yet: I still need one thing." };
        if (open) return { do: "say", text: "It is still running. I'll tell you when it is done." };
        if (ctx.lastOp) return { do: "recheck" };
        return { do: "pass" };
      case "explain":
        return { do: "explain" };
    }
  }

  if (turn.kind === "patch") {
    const p0 = turn.patch;
    // R1588: a rhythm follow-up is laid over the rhythm it changes ("weekdays only" keeps "two a day").
    const rhythmBase = open?.entities.action === "redistribute" ? open.entities.frequency : ctx.lastOp?.entities.action === "redistribute" ? ctx.lastOp.entities.frequency : null;
    const p: Partial<Entities> = p0.frequency !== undefined ? { ...p0, frequency: mergeFrequency(rhythmBase, p0.frequency ?? null, raw) } : p0;
    const moves = p.toDay !== undefined || p.toTime !== undefined;
    // R1588: "two per day instead", "weekdays only", "keep their times".
    const rhythm = p.frequency !== undefined || p.onlyConflicts !== undefined || p.keepTime !== undefined;
    if (open && (open.status === "awaiting_clarification" || open.status === "planning" || isPreviewStatus(open.status))) {
      if (open.entities.action === "redistribute" && (moves || rhythm) && !(ask && (ask.key === "text" || ask.key === "find" || ask.key === "title"))) {
        // "At 10 PM", "make it 8 AM instead", "two per day": the same posts, a new plan.
        return { do: "update", entities: mergeEntities(open.entities, { ...p, ...(p.toTime ? { keepTime: false } : {}) }) };
      }
      if (rhythm && open.entities.action !== "redistribute") {
        const scope = ctx.lastOp ? { ...EMPTY, fromOperationId: ctx.lastOp.id } : { ...open.entities, text: null, find: null, tags: null, title: null, toDay: null, toTime: null };
        return { do: "start", entities: mergeEntities({ ...scope, action: "redistribute", statuses: ["scheduled"] }, p) };
      }
      // A long unquoted answer to "what text?" is the text, even if it happens to contain a date word.
      if (ask && (ask.key === "text" || ask.key === "find" || ask.key === "title") && p.text === undefined && words > 3 && !turn.negated) {
        return { do: "update", entities: mergeEntities(open.entities, ask.key === "title" ? { title: unquote(raw) } : ask.key === "find" ? { find: unquote(raw) } : { text: unquote(raw) }) };
      }
      if (moves && open.entities.action !== "reschedule") {
        // "Change it to 8 PM" while something else is open: a move of the posts that task is about.
        const scope = ctx.lastOp ? { ...EMPTY, fromOperationId: ctx.lastOp.id } : { ...open.entities, text: null, find: null, tags: null, title: null };
        return { do: "start", entities: mergeEntities({ ...scope, action: "reschedule" }, p) };
      }
      let next = mergeEntities(open.entities, p);
      if (p.text !== undefined && ask?.key === "find") next = { ...next, text: open.entities.text, find: p.text ?? null };
      if (p.text !== undefined && ask?.key === "title") next = { ...next, text: open.entities.text, title: p.text ?? null };
      if (turn.refs.sameText || turn.refs.remaining) next = withRefs(next, { sameText: turn.refs.sameText, remaining: turn.refs.remaining }, ctx, false);
      if (turn.negated && turn.refs.previousPosts && !scopeKeys(p).length) {
        // "Not those posts": the selection is wrong, so ask which ones instead of guessing.
        next = { ...next, range: null, allDates: false, limit: null, batch: null, query: null, platforms: null, accountNames: null, fromOperationId: null, excludeOperationId: null, missingCaption: false };
      }
      return { do: "update", entities: next };
    }
    // R1588: a new rhythm right after a spread (or a list) plans the same posts again. With nothing to point at, it is not a task.
    if (rhythm && ctx.lastOp) {
      const was = ctx.lastOp.entities;
      const base: Entities = was.action === "redistribute" ? { ...was, fromOperationId: ctx.lastOp.id, excludeOperationId: null } : { ...EMPTY, action: "redistribute", statuses: ["scheduled"], fromOperationId: ctx.lastOp.id };
      return { do: "start", entities: mergeEntities({ ...base, action: "redistribute", statuses: ["scheduled"] }, p) };
    }
    if (rhythm && ctx.lastList) return { do: "start", entities: mergeEntities({ ...ctx.lastList, action: "redistribute", statuses: ["scheduled"], limit: null }, p) };
    if (moves && ctx.lastOp) return { do: "start", entities: mergeEntities({ ...EMPTY, action: "reschedule", fromOperationId: ctx.lastOp.id }, p) };
    if ((turn.refs.remaining || turn.refs.sameText) && ctx.lastOp?.entities.action) {
      const base: Entities = { ...EMPTY, action: ctx.lastOp.entities.action, text: ctx.lastOp.entities.text, find: ctx.lastOp.entities.find, tags: ctx.lastOp.entities.tags, title: ctx.lastOp.entities.title, toDay: ctx.lastOp.entities.toDay, toTime: ctx.lastOp.entities.toTime };
      return { do: "start", entities: withRefs(mergeEntities(base, p), turn.refs, ctx, scopeKeys(p).length > 0) };
    }
    if (ctx.lastList && scopeKeys(p).length && !open) return { do: "start", entities: mergeEntities(ctx.lastList, p) };
    return { do: "pass" };
  }

  // Not recognised by the rules or the model. While a question for text is open, the message IS the answer.
  if (ask && raw.trim() && raw.length <= 2000) {
    if (ask.key === "language") {
      const into = targetLanguageIn(raw) ?? raw.split(/\s+/).map(languageOfWord).find((c) => !!c) ?? null;
      if (into || words <= 6) return { do: "update", entities: mergeEntities(open!.entities, into ? { into } : { style: unquote(raw).slice(0, 200) }) };
    }
    if (ask.key === "text") return { do: "update", entities: mergeEntities(open!.entities, { text: unquote(raw) }) };
    if (ask.key === "find") return { do: "update", entities: mergeEntities(open!.entities, { find: unquote(raw) }) };
    if (ask.key === "title") return { do: "update", entities: mergeEntities(open!.entities, { title: unquote(raw) }) };
    if (ask.key === "tags") {
      const tags = parseTags(raw.split(/[\s,]+/).map((t) => (t.startsWith("#") ? t : `#${t}`)));
      if (tags.length && words <= 12) return { do: "update", entities: mergeEntities(open!.entities, { tags }) };
    }
    if (ask.key === "ampm" && open!.entities.toTime) {
      const s = raw.trim().toLowerCase().replace(/[.!]/g, "");
      const h = open!.entities.toTime.h % 12;
      if (/^(?:am|a m|morning|in the morning)$/.test(s)) return { do: "update", entities: mergeEntities(open!.entities, { toTime: { h, min: open!.entities.toTime.min } }) };
      if (/^(?:pm|p m|evening|night|afternoon|in the evening|at night)$/.test(s)) return { do: "update", entities: mergeEntities(open!.entities, { toTime: { h: h + 12, min: open!.entities.toTime.min } }) };
    }
  }
  return { do: "pass" };
}

/** Did the selection or the change itself move? A task that was approved or previewed needs a fresh preview then. */
export function materiallyChanged(a: Entities, b: Entities): boolean {
  const key = (e: Entities) =>
    JSON.stringify([e.action, e.statuses, e.range?.from, e.range?.to, e.allDates, e.platforms, e.accountNames, e.batch, e.query, e.limit, e.missingCaption, e.format, e.excludeOperationId, e.fromOperationId, e.text, e.find, e.tags, e.title, e.toDay && [e.toDay.y, e.toDay.m, e.toDay.d], e.toTime && [e.toTime.h, e.toTime.min], e.frequency, e.onlyConflicts, e.keepTime, e.language ?? null, !!e.rewrite, e.note ?? null, e.languages ?? null, e.into ?? null, e.style ?? null, !!e.withTags]);
  return key(a) !== key(b);
}

/** Entities as stored JSON, read back defensively (a row from an older build may lack a key). */
export function readEntities(v: unknown): Entities {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ...EMPTY };
  const o = v as Partial<Entities>;
  const out: Entities = { ...EMPTY };
  for (const k of Object.keys(EMPTY) as (keyof Entities)[]) if (o[k] !== undefined) (out as Record<string, unknown>)[k] = o[k];
  return out;
}

/* ---------- what the agent says ---------- */

/** `blocked` and `needsInput` (R1574) are counted inside `skipped` and `flagged` on the stored row; they are told apart here. */
export type Counts = { matched: number; total: number; changed: number; already: number; skipped: number; failed: number; flagged: number; blocked?: number; needsInput?: number };
const n = (c: number, one: string, many = `${one}s`) => `${c} ${c === 1 ? one : many}`;

/** The chat line under a finished operation. Counts only: never caption text. */
export function doneText(what: string, c: Counts, cancelled = false): string {
  const bits: string[] = [];
  const blocked = c.blocked ?? 0;
  const deciding = c.needsInput ?? 0;
  const flagged = Math.max(0, c.flagged - deciding);
  const skipped = Math.max(0, c.skipped - blocked);
  if (c.changed) bits.push(`${n(c.changed, "post")} updated`);
  if (c.already) bits.push(`${c.already} already had it`);
  if (blocked) bits.push(`${blocked} blocked because the agent needs permission`);
  if (deciding) bits.push(`${deciding} waiting for your decision`);
  if (flagged) bits.push(`${flagged} left alone because of a platform limit`);
  if (skipped) bits.push(`${skipped} skipped`);
  if (c.failed) bits.push(`${c.failed} failed`);
  // Spec section 32: "Nothing needed changing" only when every post really holds the value and nothing is blocked.
  const tail = bits.length ? `${bits.join(", ")}.` : "Nothing needed changing.";
  if (cancelled) return `Stopped. ${tail}`;
  if (c.failed && !c.changed) return `That didn't work. ${tail} You can try the failed ones again.`;
  if (blocked && !c.changed) return `Nothing was changed. ${tail} Review permissions on the card to let the agent manage them.`;
  return `Done: ${what.charAt(0).toLowerCase()}${what.slice(1)}. ${tail}`;
}

/**
 * `blocked`: posts the agent may not change yet (access). `needsInput`: posts waiting for a decision (a time that has
 * passed). Neither is ever "none of them needs this change" (spec section 32).
 */
/**
 * R1588: the chat line for a spread, from the stored summary: what was found, which days break the rhythm now, what
 * moves where and when, what is held back and why. Counts and labels only, never captions.
 */
export function spreadText(s: ScheduleSummary, o: { auto?: boolean } = {}): string {
  const noun = /\breels?\b/.test(s.frequency) ? "reel" : "post";
  const on = s.accounts.length ? ` on ${s.accounts.slice(0, 4).join(", ")}${s.accounts.length > 4 ? ` and ${s.accounts.length - 4} more` : ""}` : "";
  const bits: string[] = [];
  if (!s.total) return `I looked at your calendar and found no upcoming scheduled ${noun}s to spread out.`;
  bits.push(`I found ${n(s.total, `upcoming ${noun}`)}${on}${s.destinations > s.total ? ` (${s.destinations} destinations: a ${noun} that goes to several accounts counts once)` : ""}.`);
  bits.push(s.conflictDays ? `${n(s.conflictDays, "day")} ${s.conflictDays === 1 ? "goes" : "go"} over ${s.frequency} right now.` : `No day goes over ${s.frequency} right now.`);
  if (s.moving) {
    const at = s.time ? ` at ${s.time} (${s.tz})` : ", each keeping its time of day";
    const start = s.start === "today" ? "starting today" : `starting ${s.start}`;
    const keep = s.order === "only_conflicts" ? "and every other one stays where it is" : "in their original order";
    bits.push(`${o.auto ? "I moved" : "I'll move"} ${s.moving === s.total ? (s.total === 1 ? "it" : `all ${s.moving}`) : `${s.moving} of them`} to ${s.frequency}${at}, ${start}${s.range ? ` (${s.range})` : ""}, ${keep}.`);
  }
  if (s.already) bits.push(`${n(s.already, noun)} already ${s.already === 1 ? "sits" : "sit"} on the right day.`);
  if (s.blocked) bits.push(`${n(s.blocked, noun)} can't be moved yet: ${s.blocked === 1 ? "it goes" : "they go"} to an account the agent may not manage, or one that needs reconnecting, so ${s.blocked === 1 ? "it keeps its" : "they keep their"} date. Allow access on the card and I'll include ${s.blocked === 1 ? "it" : "them"}.`);
  if (s.noSlot) bits.push(`${n(s.noSlot, noun)} ${s.noSlot === 1 ? "has" : "have"} no free day under this rhythm in the next two years, so ${s.noSlot === 1 ? "it stays" : "they stay"} where ${s.noSlot === 1 ? "it is" : "they are"}.`);
  const other = Math.max(0, s.total - s.moving - s.already - s.blocked - s.noSlot);
  if (other) bits.push(`${n(other, noun)} ${other === 1 ? "stays" : "stay"} where ${other === 1 ? "it is" : "they are"} (about to go out, or it can't move as asked); the card says why.`);
  if (s.moving) bits.push(o.auto ? "Only the dates changed." : "Only the dates change: captions, media, settings and destinations stay as they are, and nothing is published, copied or deleted. Nothing moves until you approve.");
  else if (!s.blocked && !s.noSlot && !other) bits.push(`Every ${noun} already fits ${s.frequency}, so nothing needs to move.`);
  return bits.join(" ");
}

/**
 * R1588: after a spread ran, what the calendar shows: moved and confirmed, already right, blocked, failed, and whether
 * any day still goes over the rhythm. Never "nothing needed changing" while posts are blocked or still clash.
 */
export function verifyText(v: ScheduleVerify, frequency: string): string {
  const rhythm = frequency || "the rhythm";
  const parts = [`${n(v.rescheduled, "post")} moved and confirmed on the calendar`];
  if (v.already) parts.push(`${v.already} already right`);
  if (v.blocked) parts.push(`${v.blocked} blocked by permissions`);
  if (v.failed) parts.push(`${v.failed} failed to update`);
  const bits = [`I checked the calendar: ${parts.join(", ")}.`];
  bits.push(v.remainingConflicts ? `${n(v.remainingConflicts, "day")} still ${v.remainingConflicts === 1 ? "goes" : "go"} over ${rhythm}; say "spread them out again" and I'll fix ${v.remainingConflicts === 1 ? "it" : "them"}.` : `No day goes over ${rhythm} on these accounts.`);
  if (v.lost) bits.push(`${n(v.lost, "post")} from this change ${v.lost === 1 ? "is" : "are"} no longer on the calendar.`);
  if (v.duplicated) bits.push(`${n(v.duplicated, "new post")} ${v.duplicated === 1 ? "uses" : "use"} the same file as a moved one; I made no copies, so check the Calendar.`);
  return bits.join(" ");
}

/** R1588: what a follow-up changed in a spread plan ("At 8 AM instead"), said before the new plan. Empty when nothing did. */
export function planChange(a: Entities, b: Entities): string {
  const noun = b.format === "video" ? "reel" : "post";
  const bits: string[] = [];
  if (b.toTime && !b.keepTime && (!a.toTime || a.keepTime || a.toTime.h !== b.toTime.h || a.toTime.min !== b.toTime.min)) bits.push(`${timeLabel(b.toTime)}${a.toTime && !a.keepTime ? ` instead of ${timeLabel(a.toTime)}` : ""}`);
  if (b.keepTime && !a.keepTime) bits.push("each post keeping its time of day");
  if (JSON.stringify(a.frequency) !== JSON.stringify(b.frequency)) bits.push(frequencyLabel(b.frequency, noun));
  if (a.onlyConflicts !== b.onlyConflicts) bits.push(b.onlyConflicts ? "only the posts that clash move" : "every post is spread out");
  if (JSON.stringify(a.platforms ?? []) !== JSON.stringify(b.platforms ?? []) && b.platforms?.length) bits.push(`${b.platforms.map((p) => PLATFORM_META[p].name).join(" and ")} only`);
  if (JSON.stringify(a.accountNames ?? []) !== JSON.stringify(b.accountNames ?? []) && b.accountNames?.length) bits.push(`${b.accountNames.map((x) => `@${x.replace(/^@/, "")}`).join(", ")} only`);
  if ((a.toDay ? `${a.toDay.y}-${a.toDay.m}-${a.toDay.d}` : "") !== (b.toDay ? `${b.toDay.y}-${b.toDay.m}-${b.toDay.d}` : "") && b.toDay) bits.push(`starting ${b.toDay.name ?? `${b.toDay.d}/${b.toDay.m}`}`);
  return bits.length ? `Updated the plan: ${bits.join(", ")}.` : "";
}

// R1595: the counting lives in outcome/empty-core; this keeps the old signature for existing callers.
export function previewText(what: string, scope: string, posts: number, toChange: number, x: Omit<PreviewCounts, "posts" | "toChange"> = {}): string {
  return previewSummaryText(what, scope, { posts, toChange, ...x });
}
