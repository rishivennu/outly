/**
 * R1566: the rules behind the Agent workspace, with no React in them (the tests read these directly). Which panels
 * are open, what counts as work in progress, how a card is drawn on a phone, the suggested actions the creator's
 * accounts, plan and tools can really do, "@" mentions and the plain words they send, and where voice input exists.
 */
import { parseTurn } from "@/lib/agent/intent-core";
import { isRunFinal, RUN_LABEL } from "@/lib/agent/state-core";
import { PLATFORMS } from "@/lib/domain";
import type { RunStatus } from "@/lib/agent/types";
import type { AccessView, AccountCapsView, Capability, MessageView, RunListItem, RunView, TaskView } from "@/lib/agent/views";
import { platformName, RUN_TONE, type QuickAction, type Tone } from "./agent-core";
import { cardKind, progressOf, taskTone, writingOf, type CardKind } from "./task-card-core";

/* ------------------------------------------------------------------ layout */

/** Under this width the page is a phone: one column, cards that fold, approvals in a bottom sheet. */
export const PHONE = "(max-width: 767.98px)";
export type Layout = "desktop" | "tablet" | "phone";

/**
 * `wide` is 1280px and up (three panels), `phone` is under 768px. Both are null on the server, where CSS alone hides
 * the side panels and every card is drawn in full.
 */
export function layoutOf(wide: boolean | null, phone: boolean | null): Layout {
  if (wide) return "desktop";
  if (phone) return "phone";
  return wide === false ? "tablet" : "desktop";
}

export type PanelPrefs = { history: boolean; side: boolean };

/** The saved panel choice. Anything unreadable keeps both panels available. */
export function readPanels(raw: string | null | undefined): PanelPrefs {
  try {
    const p = JSON.parse(raw ?? "null") as { history?: unknown; side?: unknown } | null;
    if (p && typeof p === "object") return { history: p.history !== false, side: p.side !== false };
  } catch {
    /* a bad saved value keeps both panels */
  }
  return { history: true, side: true };
}

type TaskLite = Pick<TaskView, "status" | "operation" | "list" | "replies" | "error"> & Partial<Pick<TaskView, "outcome" | "note" | "access">>;
const EXECUTING: CardKind[] = ["access", "writing", "preview", "confirm", "progress", "paused"];

/** Work the right panel is for: a task that is running, a change waiting for a yes or held, an approval waiting. */
export function workActive(o: { run: Pick<RunView, "status"> | null; tasks?: TaskLite[] | null; pending: number }): boolean {
  if (o.pending > 0) return true;
  if (o.run && !isRunFinal(o.run.status)) return true;
  return (o.tasks ?? []).some((t) => {
    const k = cardKind(t);
    return !!k && EXECUTING.includes(k);
  });
}

/** What the creator did to the right panel by hand on this visit; null until they touch it. */
export type Hand = "open" | "closed" | null;

/**
 * The right panel collapses itself when nothing is active and comes back when something is, as long as the creator
 * keeps it available (`saved`). A panel opened or closed by hand stays that way for the visit.
 */
export function sideOpen(saved: boolean, active: boolean, hand: Hand): boolean {
  if (hand) return hand === "open";
  return saved && active;
}

/** A tap on the panel's own button: the opposite of what is on screen, remembered as the saved choice. */
export function toggleSide(open: boolean): { hand: Exclude<Hand, null>; saved: boolean } {
  return open ? { hand: "closed", saved: false } : { hand: "open", saved: true };
}

/* ------------------------------------------------------------------ cards */

/** A run's card is drawn when it has a plan, still needs something, or failed. A plain answer has none of these. */
export const hasPlan = (r: Pick<RunListItem, "status" | "stepsTotal">): boolean => r.stepsTotal > 0 || !isRunFinal(r.status) || r.status === "failed";

/** full: the whole card. fold: one line that opens. sheet: one line whose review opens in a bottom sheet. */
export type CardShape = "full" | "fold" | "sheet";

/**
 * Phones fold execution cards; a change waiting for approval opens in a bottom sheet. Questions are never folded,
 * and neither is the short card that asks for a yes with nothing to review, or the one line that says what happened.
 */
export function taskShape(layout: Layout, kind: CardKind | null): CardShape | null {
  if (!kind) return null;
  if (layout !== "phone" || kind === "ask" || kind === "note" || kind === "confirm" || kind === "outcome" || kind === "access" || kind === "writing") return "full";
  return kind === "preview" ? "sheet" : "fold";
}

export function runShape(layout: Layout, status: RunStatus): CardShape {
  if (layout !== "phone" || status === "awaiting_info") return "full";
  return status === "awaiting_approval" ? "sheet" : "fold";
}

export type CardSummary = { tone: Tone; label: string; line: string };

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** The one line of a folded task card: the server's status word and what the card holds. */
export function taskSummary(t: Pick<TaskView, "status" | "statusLabel" | "operation" | "list" | "replies" | "error" | "scope"> & Partial<Pick<TaskView, "outcome" | "note" | "access">>): CardSummary {
  const base = { tone: taskTone(t.status), label: t.statusLabel };
  const kind = cardKind(t);
  const op = t.operation;
  if (kind === "list" && t.list) return { ...base, line: plural(t.list.total, "post", "posts") };
  if (kind === "confirm") return { ...base, line: t.note ?? "" };
  if (kind === "outcome") return { ...base, line: t.outcome ?? "" };
  if (kind === "access") return { ...base, line: t.access?.what ?? "" };
  if (!op) return { ...base, line: t.scope ?? "" };
  if (kind === "writing") {
    const w = writingOf(op.counts);
    return { tone: "busy", label: "Writing captions", line: w ? `${w.done} of ${w.total} posts ready` : op.what };
  }
  if (kind === "progress" || kind === "paused") {
    const bar = progressOf(op.counts);
    return { ...base, line: bar ? `${bar.done} of ${bar.total} changes done` : op.what };
  }
  if (kind === "result") {
    const c = op.counts;
    const parts = [c.changed > 0 ? `${c.changed} updated` : "", c.failed > 0 ? `${c.failed} failed` : "", c.pending > 0 ? `${c.pending} not done` : ""].filter(Boolean);
    return { ...base, line: parts.length ? parts.join(", ") : op.what };
  }
  return { ...base, line: op.what };
}

export function runSummary(r: Pick<RunListItem, "status" | "stepsDone" | "stepsTotal" | "instruction">): CardSummary {
  return { tone: RUN_TONE[r.status], label: RUN_LABEL[r.status], line: r.stepsTotal > 0 ? `${r.stepsDone} of ${r.stepsTotal} steps done` : r.instruction };
}

/* ------------------------------------------------------------------ the active task */

export type ActiveWork = { kind: "task" | "run"; id: string; tone: Tone; label: string; line: string | null; needsYou: boolean };
type ActiveTask = Pick<TaskView, "id" | "status" | "statusLabel" | "operation" | "list" | "replies" | "error" | "question"> & Partial<Pick<TaskView, "outcome" | "note" | "access">>;

/**
 * What this chat is in the middle of, for the line above the composer: the newest task that is asking, waiting for
 * a yes, running or held, otherwise this chat's run that has not finished. null when the chat is at rest.
 */
export function activeWork(o: { run: Pick<RunView, "id" | "status" | "conversationId" | "question" | "stepsDone" | "stepsTotal"> | null; conversationId: string | null; tasks?: ActiveTask[] | null }): ActiveWork | null {
  const tasks = o.tasks ?? [];
  for (let i = tasks.length - 1; i >= 0; i--) {
    const t = tasks[i]!;
    const kind = cardKind(t);
    const base = { kind: "task" as const, id: t.id, tone: taskTone(t.status) };
    if (kind === "ask") return { ...base, label: "Waiting for your answer", line: t.question, needsYou: true };
    // R1575: a preview held for access or a decision says so, the same words as its card ("Needs permission").
    if (kind === "preview") return { ...base, label: t.status === "needs_permission" || t.status === "needs_attention" ? t.statusLabel : "Waiting for your approval", line: t.operation?.what ?? null, needsYou: true };
    if (kind === "access") return { ...base, label: t.statusLabel, line: t.access?.what ?? null, needsYou: true };
    if (kind === "writing") {
      const w = t.operation ? writingOf(t.operation.counts) : null;
      return { ...base, tone: "busy", label: "Writing captions", line: w ? `${w.done} of ${w.total} posts ready` : null, needsYou: false };
    }
    if (kind === "confirm") return { ...base, label: "Waiting for your approval", line: t.note ?? null, needsYou: true };
    if (kind === "paused") return { ...base, label: t.statusLabel, line: "Turn the agent back on, then continue.", needsYou: true };
    if (kind === "progress") {
      const bar = t.operation ? progressOf(t.operation.counts) : null;
      return { ...base, label: t.statusLabel, line: bar ? `${bar.done} of ${bar.total} changes done` : null, needsYou: false };
    }
  }
  const r = o.run;
  if (!r || !o.conversationId || r.conversationId !== o.conversationId || isRunFinal(r.status)) return null;
  const needsYou = r.status === "awaiting_info" || r.status === "awaiting_approval";
  const line = r.status === "awaiting_info" && r.question ? r.question : r.stepsTotal > 0 ? `${r.stepsDone} of ${r.stepsTotal} steps done` : null;
  return { kind: "run", id: r.id, tone: RUN_TONE[r.status], label: RUN_LABEL[r.status], line, needsYou };
}

/** The change the composer's Stop applies to: the newest one that is running or held (the card offers Stop there too). */
export function stoppableTask<T extends TaskLite>(tasks: T[] | null | undefined): T | null {
  const list = tasks ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const k = cardKind(list[i]!);
    if (k === "progress" || k === "paused" || k === "writing") return list[i]!;
  }
  return null;
}

/* ------------------------------------------------------------------ suggested actions */

export type WorkspaceCounts = { scheduled: number; drafts: number; failed: number; noCaption: number };
/** What /api/agent/workspace answers: the tools the agent has, real post counts, and the batches that have posts. */
export type WorkspaceContext = { tools: string[]; counts: WorkspaceCounts; batches: { name: string }[] };

export const NO_COUNTS: WorkspaceCounts = { scheduled: 0, drafts: 0, failed: 0, noCaption: 0 };

export type Suggestion = { id: string; label: string; prompt: string };
type Rule = {
  id: string;
  /** Every one of these must be a tool the agent has (a name, or a pattern for a tool another round names). */
  tools: (string | RegExp)[];
  /** Any-of: one connected account must be able to do one of these. Empty = no account needed. */
  caps: Capability[];
  /** The count that must be above zero, when the action is about posts that exist. */
  count: keyof WorkspaceCounts | null;
  label: (n: number) => string;
  prompt: string;
};

const PUBLISH: Capability[] = ["publish_video", "publish_image", "publish_text"];

/** In the order they are offered: what needs the creator first. A prompt only fills the composer; it never sends. */
const RULES: Rule[] = [
  { id: "retry-failed", tools: ["bulk_retry_failed_publish"], caps: PUBLISH, count: "failed", label: (n) => `Retry ${plural(n, "failed post", "failed posts")}`, prompt: "Retry my failed posts from the last 30 days" },
  { id: "missing-captions", tools: [/^bulk_generate_(missing_)?captions?$/], caps: [], count: "noCaption", label: (n) => `Write ${plural(n, "missing caption", "missing captions")}`, prompt: "Write captions for my scheduled posts that have no caption" },
  { id: "scheduled", tools: ["list_scheduled_posts"], caps: [], count: "scheduled", label: (n) => `Review ${plural(n, "scheduled post", "scheduled posts")}`, prompt: "Show my upcoming scheduled posts" },
  { id: "hashtags", tools: ["bulk_add_hashtags"], caps: [], count: "scheduled", label: () => "Add hashtags to scheduled posts", prompt: "To my scheduled posts this week, add the hashtags " },
  { id: "reschedule", tools: ["bulk_reschedule_posts"], caps: ["schedule"], count: "scheduled", label: () => "Move scheduled posts", prompt: "Move my scheduled posts for tomorrow to " },
  { id: "drafts", tools: ["list_drafts"], caps: [], count: "drafts", label: (n) => `Review ${plural(n, "draft", "drafts")}`, prompt: "Show my drafts" },
  { id: "reply", tools: ["reply_to_comments"], caps: ["reply_comments"], count: null, label: () => "Reply to new comments", prompt: "Draft replies to the new comments on my latest posts." },
  { id: "analyze", tools: ["retrieve_post_analytics"], caps: ["analytics"], count: null, label: () => "See what worked", prompt: "How did my posts do over the last 30 days, and what should I change?" },
];

const hasTool = (tools: string[], want: string | RegExp) => (typeof want === "string" ? tools.includes(want) : tools.some((t) => want.test(t)));
const canDo = (accounts: Pick<AccountCapsView, "caps">[], caps: Capability[]) => caps.length === 0 || accounts.some((a) => caps.some((c) => a.caps[c]?.state === "enabled"));

/**
 * The chips above the composer. One is offered only when the agent has the tool for it, a connected account can do
 * it, the plan lets the agent run, and (for work on existing posts) there really are such posts. Nothing is offered
 * before the server has answered.
 */
export function suggestions(ctx: WorkspaceContext | null, accounts: Pick<AccountCapsView, "caps">[], access: Pick<AccessView, "ok">, max = 4): Suggestion[] {
  if (!ctx || !access.ok) return [];
  const out: Suggestion[] = [];
  for (const r of RULES) {
    if (out.length >= max) break;
    const n = r.count ? ctx.counts[r.count] : 0;
    if (r.count && n < 1) continue;
    if (!r.tools.every((t) => hasTool(ctx.tools, t)) || !canDo(accounts, r.caps)) continue;
    out.push({ id: r.id, label: r.label(n), prompt: r.prompt });
  }
  return out;
}

/** R1574: the follow ups the newest agent answer offers, which replace the general chips while it is the latest. */
export function messageSuggestions(messages: Pick<MessageView, "role" | "data">[] | null | undefined, max = 4): Suggestion[] | null {
  const last = messages?.length ? messages[messages.length - 1] : null;
  if (!last || last.role !== "agent") return null;
  const list = (last.data?.suggestions ?? []).filter((s) => s && s.label && s.prompt).slice(0, max);
  return list.length ? list.map((s, i) => ({ id: `follow-${i}`, label: s.label, prompt: s.prompt })) : null;
}

/** The tool each welcome card stands on. A card whose tool the agent does not have is left out. */
const QUICK_TOOL: Record<string, string> = {
  "plan-week": "schedule_post",
  captions: "generate_caption",
  publish: "create_post_draft",
  reply: "reply_to_comments",
  inbox: "retrieve_inbox_messages",
  analyze: "retrieve_post_analytics",
  best: "compare_content_performance",
  repurpose: "generate_short_clips",
};

/** The welcome cards the agent's tools can do. Before the server has answered (`tools` null) they stay as they are. */
export function welcomeActions(actions: QuickAction[], tools: string[] | null | undefined): QuickAction[] {
  if (!tools) return actions;
  return actions.filter((a) => !QUICK_TOOL[a.id] || tools.includes(QUICK_TOOL[a.id]!));
}

/* ------------------------------------------------------------------ mentions */

export type MentionKind = "posts" | "library" | "platform" | "batch";
/**
 * `token` is what sits in the box ("@scheduled-posts"); `words` is what is sent, in words the agent already reads.
 * For a batch `words` is its name, and it is sent in quotes (batchSent).
 */
export type Mention = { token: string; label: string; hint: string; kind: MentionKind; words: string };

const NAME = "[\\p{L}\\p{N}_-]";
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/** A fixed clock for the check below: whether a name reads as a date does not depend on the day it is read. */
const READ_AT = { tz: "UTC", now: new Date(Date.UTC(2026, 0, 5, 12)) };
const read = new Map<string, string | null>();

const tidyName = (name: string) => name.trim().replace(/\s+/g, " ");
/** The quotes the agent's reader takes a name in whole: straight ones, or curly ones when the name has a straight one. */
function quoted(w: string): string | null {
  if (!w.includes('"')) return `"${w}"`;
  if (!w.includes("”")) return `“${w}”`;
  if (!w.includes("’")) return `‘${w}’`;
  return null;
}

/**
 * R1569: a batch's name the way it is sent, in quotes, or null when it cannot be mentioned. The agent's reader takes
 * a quoted name out of the message before it reads anything else (lib/agent/intent-core.ts holdBatchNames), so a
 * name with a date, a count, a comma, a platform or a word like "next" in it is that batch and adds no filter. A
 * batch is offered only when the reader does take `batch "<name>" posts` as that batch and nothing else: a name
 * longer than the reader allows (80 characters) or with every kind of quote in it is left out, never cut short.
 */
export function batchSent(name: string): string | null {
  const w = tidyName(name);
  if (w.length < 2 || w.length > 80) return null;
  const known = read.get(w);
  if (known !== undefined) return known;
  let out: string | null = null;
  try {
    const q = quoted(w);
    const t = q ? parseTurn(`Show batch ${q} posts`, READ_AT) : null;
    if (q && t && t.kind === "request" && t.action === "list" && Object.keys(t.entities).length === 1 && t.entities.batch === w) out = q;
  } catch {
    out = null;
  }
  if (read.size > 200) read.clear();
  read.set(w, out);
  return out;
}

/** The name a batch is listed under in the "@" menu, or null when it cannot be mentioned (batchSent). */
export function batchWords(name: string): string | null {
  return batchSent(name) ? tidyName(name) : null;
}

/** Everything "@" can name here: kinds of posts, the Media Library, each connected platform, each batch with posts. */
export function mentionOptions(o: { accounts: Pick<AccountCapsView, "platform">[]; batches?: { name: string }[] | null; counts?: WorkspaceCounts | null }): Mention[] {
  const c = o.counts ?? null;
  const n = (v: number | undefined) => (c && v !== undefined ? plural(v, "post", "posts") : "Posts");
  const out: Mention[] = [
    { token: "@scheduled-posts", label: "Scheduled posts", hint: n(c?.scheduled), kind: "posts", words: "scheduled posts" },
    { token: "@drafts", label: "Drafts", hint: n(c?.drafts), kind: "posts", words: "drafts" },
    { token: "@failed-posts", label: "Failed posts", hint: n(c?.failed), kind: "posts", words: "failed posts" },
    { token: "@published-posts", label: "Published posts", hint: "Posts", kind: "posts", words: "published posts" },
    { token: "@media-library", label: "Media Library", hint: "Attach a file", kind: "library", words: "my Media Library" },
  ];
  for (const p of PLATFORMS) {
    if (o.accounts.some((a) => a.platform === p)) out.push({ token: `@${p}`, label: platformName(p), hint: "Platform", kind: "platform", words: platformName(p) });
  }
  const taken = new Set(out.map((m) => m.token));
  for (const b of o.batches ?? []) {
    const token = `@${slug(b.name)}`;
    const words = batchWords(b.name);
    if (token === "@" || taken.has(token) || !words) continue;
    taken.add(token);
    out.push({ token, label: b.name, hint: "Batch", kind: "batch", words });
  }
  return out;
}

export type MentionRange = { from: number; to: number; query: string };

/** The "@word" the caret is in or right after, when it starts a word. null anywhere else (an email is not one). */
export function mentionAt(text: string, caret: number): MentionRange | null {
  const m = text.slice(0, caret).match(new RegExp(`(?:^|[\\s(])@(${NAME}{0,40})$`, "u"));
  if (!m) return null;
  const rest = text.slice(caret).match(new RegExp(`^${NAME}*`, "u"))?.[0] ?? "";
  return { from: caret - m[1]!.length - 1, to: caret + rest.length, query: m[1]!.toLowerCase() };
}

/** The options for what was typed after "@": names that start with it first, then names that contain it. */
export function mentionMatches(options: Mention[], query: string, max = 8): Mention[] {
  const q = query.toLowerCase();
  if (!q) return options.slice(0, max);
  const starts = (m: Mention) => m.token.slice(1).startsWith(q) || m.label.toLowerCase().startsWith(q);
  const has = (m: Mention) => m.token.slice(1).includes(q) || m.label.toLowerCase().includes(q);
  return [...options.filter(starts), ...options.filter((m) => !starts(m) && has(m))].slice(0, max);
}

/**
 * The box after a pick: the typed "@word" becomes the mention's token with a space after it. The Media Library is
 * not something to send: its "@word" is taken out and the caller opens the picker.
 */
export function pickMention(text: string, r: MentionRange, m: Mention): { text: string; caret: number; library: boolean } {
  const before = text.slice(0, r.from);
  const after = text.slice(r.to);
  if (m.kind === "library") return { text: before + after.replace(/^ /, ""), caret: before.length, library: true };
  const gap = after.startsWith(" ") ? "" : " ";
  return { text: `${before}${m.token}${gap}${after}`, caret: before.length + m.token.length + 1, library: false };
}

/** The "@" button: an "@" at the caret (after a space when it would touch a word), ready for a name to be typed. */
export function startMention(text: string, caret: number, max: number): { text: string; caret: number } {
  const before = text.slice(0, caret);
  const lead = before && !/[\s(]$/.test(before) ? " " : "";
  const next = `${before}${lead}@${text.slice(caret)}`.slice(0, max);
  return { text: next, caret: Math.min(before.length + lead.length + 1, next.length) };
}

const LEAD = new Set(["on", "for", "to", "from", "my", "only", "and", "the", "in", "of"]);

/**
 * What is sent: every known mention as the plain words the agent's reader already understands, so a mention is the
 * same filter as typing it out ("@instagram" as "on Instagram", a batch as `batch "Its name" posts`, with the name
 * in quotes so no word in it is read as a date, a count or a platform). An "@word" that is not a mention here (an
 * account handle, say) is left exactly as typed.
 */
export function expandMentions(text: string, options: Mention[]): string {
  const by = new Map(options.map((m) => [m.token.toLowerCase(), m]));
  return text.replace(new RegExp(`(^|[\\s(])@(${NAME}{1,40})`, "gu"), (all: string, lead: string, name: string, at: number, whole: string) => {
    const m = by.get(`@${name.toLowerCase()}`);
    if (!m) return all;
    const prev = whole.slice(0, at + lead.length).match(/(\p{L}+)\s*$/u)?.[1]?.toLowerCase() ?? "";
    const next = whole.slice(at + all.length);
    if (m.kind === "platform") return `${lead}${LEAD.has(prev) ? "" : "on "}${m.words}`;
    if (m.kind === "batch") return `${lead}${prev === "batch" || prev === "campaign" ? "" : "batch "}${batchSent(m.words) ?? m.words}${/^\s*posts?\b/i.test(next) ? "" : " posts"}`;
    return `${lead}${m.words}`;
  });
}

/* ------------------------------------------------------------------ voice */

export type SpeechEventLike = { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> };
export type SpeechLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
export type SpeechCtor = new () => SpeechLike;

/** The browser's speech recognition, or null where it does not exist (then the microphone button is not drawn). */
export function speechCtor(w: unknown): SpeechCtor | null {
  if (!w || typeof w !== "object") return null;
  const o = w as Record<string, unknown>;
  const c = o.SpeechRecognition ?? o.webkitSpeechRecognition;
  return typeof c === "function" ? (c as SpeechCtor) : null;
}

/** The words that are final in one recognition answer. */
export function finalWords(e: SpeechEventLike): string {
  let out = "";
  for (let i = e.resultIndex; i < e.results.length; i++) {
    const r = e.results[i];
    if (r?.isFinal && r[0]) out += r[0].transcript;
  }
  return out.trim();
}

/** Spoken words added to what is in the box, with one space between them and never past the limit. */
export function addDictation(base: string, said: string, max: number): string {
  const s = said.trim();
  if (!s) return base;
  return `${base}${base && !/\s$/.test(base) ? " " : ""}${s}`.slice(0, max);
}

/** What to tell the creator when dictation stops with an error. null: they stopped it themselves. */
export function speechProblem(code: string): string | null {
  if (code === "aborted") return null;
  if (code === "not-allowed" || code === "service-not-allowed") return "The microphone is blocked. Allow it for this site in your browser settings, then try again.";
  if (code === "no-speech") return "Nothing was heard. Tap the microphone and try again.";
  if (code === "audio-capture") return "No microphone was found. Check your device settings, or type instead.";
  if (code === "network") return "Voice input needs a connection. Check yours and try again.";
  return "Voice input stopped. Try again, or type instead.";
}
