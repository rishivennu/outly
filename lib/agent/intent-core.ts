/**
 * R1565 Outlly Agent 2.0: what a chat message asks for, as structure. Pure. Two readers produce the same shape:
 *  - parseTurn: a deterministic pre-parser for the common edit, schedule and follow-up patterns, so "add X to the
 *    captions of all scheduled posts this week" or "this week" can never become a content-creation request;
 *  - IntentModel: the zod schema a model's answer is held to when the rules don't recognise the message. The model
 *    returns WORDS ("next week", "8 PM"), never dates or ids; dates-core turns the words into bounds.
 * Resources (posts, accounts, batches) are never named by id here: they come from tool results only.
 */
import { z } from "zod";
import { PLATFORMS, type Platform } from "../domain";
import { atLocal, civilAt, parseTime, resolveDay, resolveRange, timeLabel, type Civil, type DateOpts, type TimeOfDay } from "./dates-core";
import { parseTags } from "./caption-edit-core";
import { languageIn, type CaptionLanguage } from "./captions/caption-language-core";
import { LANG_WORDS, languagesIn } from "../captions/post-captions-core";
import { langKey, languageName } from "../captions/languages";
import { fixAskWords, languageOfWord, rewriteAsk, targetLanguageIn } from "./captions/rewrite-ask-core";
import { anyDayAsk, keepTimeAsk, normalizeAsk, onlyConflictsAsk, parseFrequency, scheduleQuestion, wantsRedistribute, type Frequency } from "./schedule-core";

export const ACTIONS = [
  "list",
  "append_caption",
  "prepend_caption",
  "remove_caption",
  "replace_caption",
  "set_caption",
  "add_hashtags",
  "remove_hashtags",
  "set_title",
  "reschedule",
  "unschedule",
  "retry_failed",
  "generate_captions",
  /** R1628: the captions the matching posts already have, in another language or style ("change scheduled captions to Tenglish"). */
  "rewrite_captions",
  /** R1568: the best-performing post, prepared as a draft for a platform it has not gone to. */
  "repurpose_best",
  /** R1595: new hashtags written for the matching posts (none typed); lib/agent/bulk.ts writes them per destination. */
  "generate_hashtags",
  /** R1588: spread scheduled content over days under a rhythm ("one reel per day at 10 PM"): new DATES, worked out by schedule-core. */
  "redistribute",
  /** R1588: a read-only question about the calendar ("do I have two posts today?"): answered from the posts, no approval. */
  "check_schedule",
] as const;
export type Action = (typeof ACTIONS)[number];
export const CONTROLS = ["approve", "reject", "cancel", "continue", "retry", "undo", "show_changes", "grant_access", "recheck", "explain"] as const;
export type Control = (typeof CONTROLS)[number];
export const POST_STATUSES = ["scheduled", "draft", "published", "failed"] as const;
export type StatusFilter = (typeof POST_STATUSES)[number];

/** What is known about a task so far. Every field is words or a rule's output; ids appear only after discovery. */
export type Entities = {
  action: Action | null;
  statuses: StatusFilter[] | null;
  /** UTC bounds on the SCHEDULED time (ISO), with the label shown to the creator. */
  range: { from: string; to: string; label: string } | null;
  /** The creator said "all" on purpose: no date range is needed. */
  allDates: boolean;
  platforms: Platform[] | null;
  /** Account names as typed; discovery matches them to connected accounts. */
  accountNames: string[] | null;
  batch: string | null;
  query: string | null;
  limit: number | null;
  missingCaption: boolean;
  /** R1598: "rewrite the caption": replace the captions there are, not only fill the empty ones. */
  rewrite: boolean;
  /** R1598: what the creator says about the video ("the video is actually a skit about …"), for the writer. */
  note: string | null;
  /** "the remaining posts": leave out what this earlier operation already covered. */
  excludeOperationId: string | null;
  /** "those posts", "the first five of them": the posts of this earlier operation. */
  fromOperationId: string | null;
  text: string | null;
  find: string | null;
  tags: string[] | null;
  title: string | null;
  toDay: (Civil & { name: string | null }) | null;
  toTime: TimeOfDay | null;
  /** R1568: only posts of this format ("my best-performing video"). */
  format: "video" | null;
  /** R1588: the posting rhythm for redistribute ("two per day", "weekdays only"); null = one per day. */
  frequency: Frequency | null;
  /** R1588: move only the posts that break the rhythm; the rest stay where they are. */
  onlyConflicts: boolean;
  /** R1588: each post keeps its own time of day on its new date. */
  keepTime: boolean;
  /** R1595: what the creator described instead of typing it ("a website CTA"). Never used as the text itself. */
  brief?: string | null;
  /** R1598: the language to write captions in, as asked in this chat; null = the saved default (AgentPrefs.captionLanguage). */
  language?: CaptionLanguage | null;
  /** R1602: captions in these languages, one version each, combined per platform ("Telugu and English captions"); "video" = the video's own. */
  languages?: string[] | null;
  /** R1628: the language rewrite_captions writes in, as a caption-version key ("te-Latn"); null = keep each caption's own. */
  into?: string | null;
  /** R1628: how the rewritten captions should read ("funnier", "shorter"), in the creator's words. */
  style?: string | null;
  /** R1628: hashtags were asked for along with the rewrite; otherwise they are left as they are. */
  withTags?: boolean;
};

export const EMPTY: Entities = {
  action: null,
  statuses: null,
  range: null,
  allDates: false,
  platforms: null,
  accountNames: null,
  batch: null,
  query: null,
  limit: null,
  missingCaption: false,
  rewrite: false,
  note: null,
  excludeOperationId: null,
  fromOperationId: null,
  text: null,
  find: null,
  tags: null,
  title: null,
  toDay: null,
  toTime: null,
  format: null,
  frequency: null,
  onlyConflicts: false,
  keepTime: false,
  brief: null,
  language: null,
  languages: null,
  into: null,
  style: null,
  withTags: false,
};

/**
 * Words that point at something said or done earlier in the chat; the task layer fills them from stored state.
 * R1568: myCta, myTags and myTime point at what the creator asked the agent to remember ("add my CTA").
 */
export type Refs = { sameText?: boolean; remaining?: boolean; previousPosts?: boolean; myCta?: boolean; myTags?: boolean; myTime?: boolean };

/** R1568: the things the agent can remember for a creator (AgentPrefs keys). */
export const PREF_KEYS = ["cta", "hashtags", "times", "accounts", "language"] as const;
export type PrefKey = (typeof PREF_KEYS)[number];
/** R1568: "remember this CTA: ...", "forget my hashtags", "what do you remember". `value` is the words as typed, null when the message points at something earlier ("remember this CTA"). */
export type MemoryTurn = { kind: "memory"; op: "remember" | "forget" | "show"; pref: PrefKey | null; value: string | null };

export type Turn =
  | { kind: "request"; action: Action; entities: Partial<Entities>; refs: Refs }
  | { kind: "control"; control: Control; patch: Partial<Entities> }
  /** A short follow-up that only narrows or corrects: "this week", "Instagram only", "the first five", "8 PM". */
  | { kind: "patch"; patch: Partial<Entities>; refs: Refs; negated: boolean }
  | MemoryTurn
  | { kind: "none" };

const ALIASES: [RegExp, Platform][] = [
  [/\b(instagram|insta|ig|reels?)\b/, "instagram"],
  [/\b(youtube|yt|shorts)\b/, "youtube"],
  [/\b(tiktok|tik tok)\b/, "tiktok"],
  [/\b(facebook|fb)\b/, "facebook"],
  [/\b(linkedin)\b/, "linkedin"],
  [/\b(threads)\b/, "threads"],
  [/\b(bluesky|bsky)\b/, "bluesky"],
  [/\b(telegram)\b/, "telegram"],
  [/\b(twitter)\b|(?:\b(?:on|for|to|from|my|only|and|the) x\b)|^x(?: only)?$|\bx (?:posts?|only|account)\b/, "x"],
];

export function platformsIn(text: string): Platform[] {
  const s = text.toLowerCase();
  const out: Platform[] = [];
  for (const [re, p] of ALIASES) if (re.test(s) && !out.includes(p)) out.push(p);
  return PLATFORMS.filter((p) => out.includes(p));
}

const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20 };
const N = "(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty)";
const toNum = (s: string) => (/^\d+$/.test(s) ? Number(s) : (NUM[s] ?? NaN));

function limitIn(s: string): number | null {
  const m = s.match(new RegExp(`\\b(?:first|next|top|last|only|just) ${N}\\b(?! (?:days?|weeks?|months?|hours?))`)) ?? s.match(new RegExp(`\\b${N} (?:scheduled |upcoming |draft )?posts?\\b`));
  if (!m) return /\b(?:the )?(?:next|first) (?:scheduled |upcoming )?post\b/.test(s) ? 1 : null;
  const n = toNum(m[1]!);
  return Number.isFinite(n) && n > 0 && n <= 500 ? n : null;
}

function statusesIn(s: string): StatusFilter[] | null {
  const out: StatusFilter[] = [];
  if (/\b(scheduled|upcoming|queued|booked|planned)\b/.test(s)) out.push("scheduled");
  if (/\bdrafts?\b/.test(s) && !/\b(?:to|into|as) (?:a )?drafts?\b/.test(s)) out.push("draft");
  if (/\b(published|posted|live|sent|went out)\b/.test(s)) out.push("published");
  if (/\b(failed|failures?|errored|didn'?t (?:go out|publish|post))\b/.test(s)) out.push("failed");
  return out.length ? out : null;
}

const QUOTE = /"([^"]{1,2000})"|“([^”]{1,2000})”|(?<![\p{L}\p{N}])'([^']{2,2000})'(?![\p{L}\p{N}])|‘([^’]{2,2000})’|`([^`]{1,2000})`/gu;
export function quotedIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(QUOTE)) {
    const q = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").trim();
    if (q) out.push(q);
  }
  return out;
}

const POSTS = "(?:posts?|captions?|descriptions?|drafts?|videos?|reels?|shorts|uploads?|content|them|those|ones)";
const SCOPE_START = `(?:the |all |all of |my |each |every |of |our )*(?:end of |bottom of |start of |beginning of |top of )?(?:the |all |my |each |every )*(?:${POSTS}|scheduled|upcoming|queued|remaining|rest|other|today|tomorrow|tonight|this|next|friday|monday|tuesday|wednesday|thursday|saturday|sunday|instagram|insta|ig|youtube|yt|tiktok|facebook|linkedin|threads|bluesky|telegram|twitter|x\\b|first|\\d+|one|two|three|four|five|six|seven|eight|nine|ten)`;
const SAME = /\b(?:the )?same (?:cta|text|line|caption|thing|link|hashtags?|words?|message)\b|^\s*(?:add|append|put|do) (?:it|that|this) (?:to|on|in|for)\b|\b(?:that|this|the) (?:same )?cta\b|\bthe cta\b/;
const REMAINING = /\b(?:remaining|the rest|the others?|other posts|rest of (?:the|my) posts|everything else|all the other)\b/;
const PREVIOUS = /\b(?:those|these|them|that one|the same posts|not those)\b/;

/** The text to add, from the words after the verb up to where the scope starts ("... in captions of all ..."). */
function textAfterVerb(raw: string, verbs: string): string | null {
  const m = raw.match(new RegExp(`^\\s*(?:please |can you |could you |pls )?(?:${verbs})\\s+(?:the text |the line |the words? |this |the following )?(.+?)\\s+(?:in|to|into|on|onto|at|for|from|across)\\s+${SCOPE_START}`, "iu"));
  const got = m?.[1]?.trim().replace(/^[:\-–]\s*/, "").replace(/[\s,:]+$/, "");
  if (!got || got.length > 2000) return null;
  if (/^(?:a|an|the|this|that|it|some|new|another)$/i.test(got)) return null;
  return got;
}

/**
 * Takes a label off the front of the text ("the CTA: Try it free" is the text "Try it free"). Words that only NAME
 * a text ("a line", "the CTA") give "", so the agent asks for it. A text that happens to start with such a word
 * ("Link in bio") is kept whole.
 */
const stripRef = (t: string) => {
  const s = t.trim();
  if (/^(?:the |a |an |some |this |that |my |our )?(?:new |short |quick )?(?:cta|call to action|text|line|link|words?|sentence|message|note)$/i.test(s)) return "";
  return s
    .replace(/^(?:the |a |an )?(?:cta|text|line|link|words?)\s*[:\-–]\s*/i, "")
    .replace(/^(?:the |a |an )?cta\s+/i, "")
    .trim();
};

function changeTarget(s: string, raw: string, o: DateOpts): { toDay: Entities["toDay"]; toTime: TimeOfDay | null; source: string } {
  // "Move all Friday posts to Saturday at 8 PM": the last " to " splits what is moved from where it goes.
  const cut = s.lastIndexOf(" to ");
  const dest = cut >= 0 ? raw.slice(cut + 4) : raw.match(/\bat\b.*$/i)?.[0] ?? "";
  const source = cut >= 0 ? raw.slice(0, cut) : raw.replace(/\bat\b.*$/i, "");
  const day = dest ? resolveDay(dest, o) : null;
  return { toDay: day ? { ...day.day, name: day.name } : null, toTime: dest ? parseTime(` at ${dest.replace(/^at\s+/i, "")}`) ?? parseTime(dest) : null, source };
}

const CREATE = /\b(?:create|write|draft|make|compose|generate|prepare|upload|post|publish|schedule)\b (?:me )?(?:a|an|one|some|new|another|\d+|my|this|the attached)\b(?! (?:scheduled|draft|failed))/;

/* ---------- R1568: what the agent is asked to remember ---------- */

const PREF_WORD = "(cta|call to action|hashtags?|tags|posting times?|post times?|times?|accounts?|caption language|captions? language|language)";
const prefKey = (w: string): PrefKey => (/lang/.test(w) ? "language" : /cta|call/.test(w) ? "cta" : /tag/.test(w) ? "hashtags" : /time/.test(w) ? "times" : "accounts");
const MY = "(?:usual |default |saved |preferred |regular |normal |standard )?";
const MY_CTA = new RegExp(`\\b(?:my|our) ${MY}(?:cta|call to action)\\b`);
const MY_TAGS = new RegExp(`\\b(?:my|our) ${MY}(?:hashtags?|tags)\\b`);
const MY_TIME = /\b(?:my|our) (?:usual|default|saved|preferred|regular|normal) (?:posting |post )?times?\b/;

/** Words that only point at something else ("this", "it", "for later"): there is no value in the message itself. */
const pointsBack = (v: string) => /^(?:this|that|it|these|those|this one|that one|for (?:me|later|next time)|please|too|as well|from now on)?[.!]?$/i.test(v.trim());

/** "Remember this CTA: ...", "forget my hashtags", "what do you remember". Null when the message is not about memory. */
export function memoryTurn(text: string): MemoryTurn | null {
  const raw = text.trim().replace(/\s+/g, " ");
  const s = raw.toLowerCase();
  const bare = s.replace(/[.!?]+$/g, "").trim();
  if (/^(?:what do you remember|what have you (?:saved|remembered)|what did you (?:save|remember)|(?:show|list|see|view) (?:me )?(?:my |the )?(?:saved |agent )?(?:preferences|memory))\b/.test(bare)) return { kind: "memory", op: "show", pref: null, value: null };
  const what = bare.match(new RegExp(`^what(?:'s| is| are) (?:my|our) (?:saved |preferred |default |usual )?${PREF_WORD}$`));
  if (what) return { kind: "memory", op: "show", pref: prefKey(what[1]!), value: null };
  const forget =
    bare.match(new RegExp(`^(?:please )?forget (?:my |our |the )?(?:saved |preferred |default |usual )?(?:${PREF_WORD}|(preferences|everything)(?: you (?:remember|saved|know))?)$`)) ??
    bare.match(new RegExp(`^(?:please )?(?:clear|delete|remove) (?:my |our |the )?(?:saved|remembered|preferred|default) (?:${PREF_WORD}|(preferences))$`));
  if (forget) return { kind: "memory", op: "forget", pref: forget[1] ? prefKey(forget[1]) : null, value: null };
  // R1598: "always write captions in Telugu", "use Hindi for captions by default": the caption language to keep.
  const lang = languageIn(bare);
  if (lang && /\bcaptions?\b/.test(bare) && /\b(?:always|by default|from now on|every time|default|usually)\b/.test(bare)) return { kind: "memory", op: "remember", pref: "language", value: lang };
  const quoted = quotedIn(raw);
  const remember = raw.match(new RegExp(`^(?:please |can you |could you |pls )?remember (?:that )?(?:this |these |my |the |our |that |those )?(?:as (?:my|the|our) )?(?:preferred |default |usual |favou?rite )?${PREF_WORD}\\b\\s*(?:is|are|as|to be|=)?\\s*[:\\-–]?\\s*(.*)$`, "i"));
  if (remember) {
    const v = (quoted[0] ?? remember[2] ?? "").trim();
    return { kind: "memory", op: "remember", pref: prefKey(remember[1]!.toLowerCase()), value: pointsBack(v) ? null : v };
  }
  const saveAs = raw.match(new RegExp(`^(?:please |can you |could you |pls )?(?:save|set|use|keep|remember) (.+?) as (?:my|our|the) (?:preferred |default |usual |favou?rite )?${PREF_WORD}[.!]?$`, "i"));
  if (saveAs) {
    const v = (quoted[0] ?? saveAs[1] ?? "").trim();
    return { kind: "memory", op: "remember", pref: prefKey(saveAs[2]!.toLowerCase()), value: pointsBack(v) ? null : v };
  }
  return null;
}

/** "9 am and 6:30 pm" as HH:MM strings. `unclear` lists the parts that named no clear time ("8" with no AM or PM). */
export function timesIn(text: string): { times: string[]; unclear: string[] } {
  const times: string[] = [];
  const unclear: string[] = [];
  for (const part of text.split(/,|;|&|\band\b/i).map((p) => p.trim()).filter(Boolean)) {
    const t = parseTime(` at ${part.replace(/^at\s+/i, "")}`) ?? parseTime(part);
    if (!t || t.ambiguous) unclear.push(part);
    else times.push(`${String(t.h).padStart(2, "0")}:${String(t.min).padStart(2, "0")}`);
  }
  return { times: [...new Set(times)].sort(), unclear };
}

const BEST = /\b(?:best|top)(?:[- ]performing)?\b[^.?!]*\b(?:videos?|posts?|reels?|shorts?|clips?|content)\b|\b(?:videos?|posts?|reels?|shorts?|clips?) (?:that|which) (?:did|performed|got|has|had) (?:the )?(?:best|most)\b|\bmost[- ](?:viewed|watched|liked|popular)\b/;
const REUSE = /\b(?:draft|repost|re-?publish|re-?purpose|re-?use|cross-?post|adapt|prepare|share|post)\b/;
const ELSEWHERE = /\b(?:another|other|a different|a new|a second) (?:platform|account|channel|network|place)s?\b/;

/* ---------- R1568: a batch's name is a name, never a filter ---------- */

/** A quoted batch name is swapped for one private-use character per name, so nothing else reads its words. */
const HOLD = 0xe000;
const HELD = /\b(?:batch|campaign)(?: (?:named|called))? ([\uE000-\uE0FF])/i;
const BATCH_QUOTED = /\b(batch|campaign)((?: (?:named|called))?) (?:"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|'([^']{1,80})'(?![\p{L}\p{N}]))/giu;
const BATCH_PLAIN = /\b(?:batch|campaign)(?: (?:named|called))? ([^"“”'‘’,.\uE000-\uE0FF]{2,60}?)(?=$|[,.]| posts?\b| this\b| next\b)/i;

/** `batch "Week 3"`: the name is taken out of the text and kept aside ("Week 3" is not "3 posts", "Dec 21" not a date). */
export function holdBatchNames(raw: string): { text: string; names: string[] } {
  const names: string[] = [];
  const text = raw.replace(BATCH_QUOTED, (all: string, word: string, called: string, a?: string, b?: string, c?: string, d?: string) => {
    const name = (a ?? b ?? c ?? d ?? "").trim();
    if (!name || names.length >= 16) return all;
    names.push(name);
    return `${word}${called} ${String.fromCharCode(HOLD + names.length - 1)}`;
  });
  return { text, names };
}

/** R1598: caption verbs as they are typed, typos included ("wirte", "rewite"). */
const CAP_VERB = "(?:generate|write|wirte|wrtie|writte|create|add|fill in|draft|re-?write|rewite|rewirte|rewrtie|re-?do|regenerate|fix|improve)";
const REWRITE_VERB = "(?:re-?write|rewite|rewirte|rewrtie|re-?do|regenerate|fix|improve)";
const PART_WORDS = /\bparts?\s*0*\d{1,3}\b/gi;
/**
 * R1598: "the video is actually a skit about …": the creator telling the writer what the video is. It runs to the end of
 * the message, every sentence of it, unless a later sentence asks for the captions ("… Rewrite the caption.").
 */
export const NOTE_MAX = 600;
const VIDEO_NOTE = /((?:the|this|that|my|its|it's) (?:video|reel|clip|short)(?: is| was| shows)\b(?:(?![.!?]\s+(?:please\s+)?(?:re-?write|rewrite|write|redo|fix|generate|make)\b)[\s\S]){3,600})/i;
/** R1598: a note that opens the message ("the video is a skit: …", "no, the reel shows …"): a follow-up about the video. */
const NOTE_FIRST = /^(?:(?:no|nope|actually|ok|okay|so|wait|sorry|oh|and|also|fyi|btw|well|just so you know|note|context)[,.:!]?\s+){0,3}(?:the|this|that|my|its|it's) (?:video|reel|clip|short)(?: is| was| shows)\b/i;
/** A web address ("outlly.com/@yourname", "https://x.co/a"): an @ inside it is part of a link, never an account. */
export const withoutLinks = (s: string): string => s.replace(/(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}\/\S*|https?:\/\/\S+/giu, " ");
/**
 * R1598: words the creator's note says to keep out ("No traffic or podcast words", "don't mention podcasts", "avoid
 * the word growth"): told to the writer and checked in what it wrote.
 */
export function avoidOf(note: string | null | undefined): string[] {
  if (!note) return [];
  const out: string[] = [];
  const add = (list: string) => {
    for (const w of list.split(/\s*(?:,|;|\/|\bor\b|\band\b|\bnor\b)\s*/i)) {
      const t = w.replace(/["“”'‘’]/g, "").replace(/^(?:the|any|a|an)\s+/i, "").replace(/\s+(?:words?|mentions?|talk|references?|stuff|at all)$/i, "").trim();
      if (t.length >= 2 && t.length <= 40 && t.split(/\s+/).length <= 3 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
    }
  };
  for (const m of note.matchAll(/\bno ((?:["“'‘]?[\p{L}\p{N}-]+["”'’]?(?:\s*(?:,|\bor\b|\band\b|\/)\s*)?){1,8}?)\s+(?:words?|mentions?|talk|references?)\b/giu)) add(m[1]!);
  for (const m of note.matchAll(/\b(?:don'?t|do not|never|please don'?t) (?:mention|say|use|talk about|bring up)(?: the words?| anything about| any)?\s+([^.!?\n]{2,120})/giu)) add(m[1]!);
  for (const m of note.matchAll(/\bavoid(?: the words?| mentioning| saying| using)?\s+([^.!?\n]{2,120})/giu)) add(m[1]!);
  for (const m of note.matchAll(/\bwithout (?:the words?|mentioning|saying)\s+([^.!?\n]{2,120})/giu)) add(m[1]!);
  return out.slice(0, 10);
}
/** R1598: "in the title", "titled": the parts are looked for in the titles only. */
const inTitle = (rs: string) => /\b(?:in|on) (?:the |their |its )?titles?\b|\btitled\b/.test(rs);
/** R1598: "today's 10 PM post": a time inside a one-day range narrows it to the half hour either side of that time. */
function atTimeOf(sc: Partial<Entities>, rs: string, o: DateOpts): Partial<Entities> {
  const t = parseTime(rs);
  const r = sc.range;
  if (!t || t.ambiguous || !r || Date.parse(r.to) - Date.parse(r.from) > 36 * 3_600_000) return {};
  const at = atLocal(civilAt(new Date(r.from), o.tz), t, o.tz).getTime();
  return { range: { from: new Date(at - 30 * 60_000).toISOString(), to: new Date(at + 30 * 60_000).toISOString(), label: `${r.label} at ${timeLabel(t)}` } };
}
const LANG_FILLER = /\b(?:write|rewrite|redo|make|switch|change|turn|do|put|them|it|those|these|the|captions?|in|into|to|please|only|just|same|language|as|video|mixed|mix|and|with|plus|english|telugu|hindi|tamil)\b|[+&.,!?]/g;
const LONE_PART = /^(?:(?:only|just) )?(?:the )?(?:posts? |one )?(?:titled |called |named )?(?:(?:all |every )(?:the )?parts|parts? ?\d{1,3}(?: ?(?:,|and|&|or) ?(?:parts? ?)?\d{1,3})*)(?: only| ones?| posts?)?$/;

/** The series parts a message names: "part 1, part2" = [1, 2]. */
export function partsIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\bparts?\s*0*(\d{1,3})\b((?:\s*(?:,|and|&|or)\s*(?:parts?\s*)?0*\d{1,3}\b)*)/gi)) {
    for (const d of [m[1]!, ...(m[2]?.match(/\d{1,3}/g) ?? [])]) {
      const n = Number(d);
      if (n > 0 && !out.includes(n)) out.push(n);
    }
  }
  return out.slice(0, 20);
}

/** The search words for series parts (lib/agent/posts.ts partsOf reads them back): "Part 2", "Part 1, 2", "Part". */
export const partsQuery = (parts: number[] | "any", title = false): string => `${parts === "any" || !parts.length ? "Part" : `Part ${parts.join(", ")}`}${title ? " in the title" : ""}`;
export const isPartsQuery = (q: string | null | undefined): boolean => !!q && /^Part(?: \d{1,3}(?:, \d{1,3})*)?(?: in the title)?$/.test(q);

/** Filters named in the message, the same for a request and for a follow-up. `names` are the batch names held by holdBatchNames. */
function scopeWith(raw0: string, o: DateOpts, rangeText0: string, names: string[]): Partial<Entities> {
  const out: Partial<Entities> = {};
  let raw = raw0;
  let rangeText = rangeText0;
  const held = raw.match(HELD);
  if (held && names[held[1]!.charCodeAt(0) - HOLD]) out.batch = names[held[1]!.charCodeAt(0) - HOLD]!;
  else {
    // An unquoted name ("batch Week 3 posts") is read up to where the sentence goes on, then taken out of the
    // text, so the dates, counts, platforms and statuses below are read from the creator's words only.
    const plain = raw.match(BATCH_PLAIN);
    const name = plain?.[1]?.trim();
    if (name) {
      out.batch = name;
      raw = raw.replace(name, " ");
      rangeText = rangeText.replace(name, " ");
    }
  }
  const s = raw.toLowerCase();
  const st = statusesIn(s);
  if (st) out.statuses = st;
  const r = resolveRange(rangeText, o);
  if (r) out.range = { from: r.from.toISOString(), to: r.to.toISOString(), label: r.label };
  const p = platformsIn(raw);
  if (p.length) out.platforms = p;
  const lim = limitIn(s);
  if (lim) out.limit = lim;
  // "all accounts" clears a platform pick. "All scheduled posts" on its own names no dates (the agent asks which);
  // only words that say "no date limit" on purpose switch the question off.
  if (/\ball (?:accounts|platforms|profiles)\b|\bevery (?:account|platform)\b/.test(s)) out.platforms = out.platforms ?? [];
  if (!r && /\b(?:all of them|all dates|all time|all upcoming|everything|any date|no date (?:range|limit)|regardless of (?:the )?date|whenever)\b/.test(s)) out.allDates = true;
  // R1574: "on their existing dates", "across all weeks", "keep the same dates" say every date on purpose.
  if (!r && KEEP_DATES.test(s)) out.allDates = true;
  if (/\b(?:missing|no|without|empty|blank) (?:a |an |any )?captions?\b|\bcaptions? (?:is|are) (?:missing|empty|blank)\b/.test(s)) out.missingCaption = true;
  const acct = [...withoutLinks(raw).matchAll(/(?<![\p{L}\p{N}._/])@([A-Za-z0-9._]{2,40})/gu)].map((m) => m[1]!);
  if (acct.length && /\b(?:account|profile|handle|on @|for @|from @)\b/i.test(raw)) out.accountNames = acct;
  return out;
}

/** R1574: words that keep each post on its own date, or say every week on purpose. */
export const KEEP_DATES = /\b(?:all (?:the )?weeks|every week|each week|across (?:all |the |every )?(?:weeks|dates|days)|(?:their|the|its|each post'?s|on their) (?:existing|original|current|same|own|scheduled|planned)(?: scheduled| publishing| posting)? (?:dates?|days?)|(?:existing|original|same) (?:scheduled |publishing )?(?:dates?|days?)|keep(?:ing)? (?:their|the|its|all) (?:dates?|days?)|whatever (?:dates?|days?) they(?: are|'re) on)\b/;

/** R1588: "reels", "shorts", "videos" name a FORMAT here; a platform counts only when it is typed ("Instagram reels"). */
function videoScope(rest: string, out: Partial<Entities>): void {
  if (!/\b(?:reels?|shorts?|videos?|clips?|tiktoks?)\b/i.test(rest)) return;
  out.format = "video";
  const named = platformsIn(rest.replace(/\b(?:reels?|shorts)\b/gi, " "));
  if (named.length) out.platforms = named;
  else delete out.platforms;
}

/** "starting Monday", "from tomorrow": where the spread begins. It is never a filter on which posts. */
const START_AT = /\b(?:starting(?:\s+(?:from|on))?|start(?:ing)?\s+(?:from|on)|beginning(?:\s+(?:on|from))?|from)\s+((?:next\s+)?(?:today|tomorrow|tonight|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?)(?:\s+\d{1,2}(?:st|nd|rd|th)?)?|(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?(?:\s+(?:of\s+)?[a-z]{3,9})?|[a-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?)\b/i;

/** R1588: a redistribute request as entities. The rhythm, time and start day are words read by rules; dates come later. */
function spreadEntities(rest: string, o: DateOpts, scopeOf: (r: string, opts: DateOpts, rangeText?: string) => Partial<Entities>): Partial<Entities> {
  let text = rest;
  let toDay: Entities["toDay"] = null;
  const start = text.match(START_AT);
  if (start) {
    const d = resolveDay(start[1]!, o);
    if (d) {
      toDay = { ...d.day, name: d.name };
      text = text.replace(start[0], " ");
    }
  }
  const sc = scopeOf(text, o);
  const out: Partial<Entities> = { ...sc, statuses: ["scheduled"] };
  delete out.limit;
  videoScope(text, out);
  const freq = parseFrequency(text);
  if (freq) out.frequency = freq;
  const t = parseTime(text.toLowerCase());
  if (t) out.toTime = t;
  if (toDay) out.toDay = toDay;
  if (keepTimeAsk(text)) out.keepTime = true;
  if (onlyConflictsAsk(text)) out.onlyConflicts = true;
  // No dates named: every upcoming scheduled post in scope.
  if (!out.range) out.allDates = true;
  return out;
}

/**
 * Reads one message with rules only. "none" means the rules don't recognise it as work on existing posts or as a
 * follow-up: the caller may ask the model (IntentModel), and otherwise hands it to the content planner.
 */
const langOf = (s: string): { language?: CaptionLanguage; languages?: string[] } => {
  const l = languageIn(s);
  const ls = languagesIn(s);
  return { ...(l ? { language: l } : {}), ...(ls ? { languages: ls } : {}) };
};
/** R1602: language words between the verb and "captions" ("generate Telugu and English captions", "write bilingual captions"). */
const CAP_LANGS = `(?: (?:${LANG_WORDS})(?: ?(?:and|&|\\+|,|/) ?(?:${LANG_WORDS}))*| bilingual)?`;

export function parseTurn(text: string, o: DateOpts): Turn {
  const typed = text.trim().replace(/\s+/g, " ");
  if (!typed) return { kind: "none" };
  // R1568: quoted batch names are held aside first; everything below reads the rest of the message.
  const { text: raw, names: batchNames } = holdBatchNames(typed);
  const scopeOf = (r: string, opts: DateOpts, rangeText = r) => scopeWith(r, opts, rangeText, batchNames);
  const s = raw.toLowerCase();
  const quoted = quotedIn(raw);
  const bare = s.replace(/[.!?,]+$/g, "").trim();
  const refs: Refs = {};
  if (SAME.test(s)) refs.sameText = true;
  if (REMAINING.test(s)) refs.remaining = true;
  if (PREVIOUS.test(s)) refs.previousPosts = true;
  const mentionsPosts = new RegExp(`\\b${POSTS}\\b`).test(s) || /\b(?:calendar|schedule|queue|publishing jobs?|jobs)\b/.test(s);

  /* ---- R1568: what to remember comes first, so "remember this CTA: undo the doubt" is never read as an undo ---- */
  const memory = memoryTurn(typed);
  if (memory) return memory;

  /* ---- R1598: "the video is a skit: …" with no ask of its own: what the video is, for the captions in play ---- */
  const capAsk = new RegExp(`\\b${CAP_VERB}\\b[^.!?]{0,30}\\bcaptions?\\b`).test(s);
  if (NOTE_FIRST.test(raw) && !capAsk) {
    const note = VIDEO_NOTE.exec(raw)?.[1]?.trim();
    if (note) return { kind: "patch", patch: { note: note.slice(0, NOTE_MAX) }, refs: {}, negated: false };
  }

  /* ---- controls ---- */
  if (/\b(?:undo|revert|roll ?back|put (?:it|them|that) back|restore the (?:old|previous|original))\b/.test(s)) return { kind: "control", control: "undo", patch: scopeOf(raw, o) };
  if (/\b(?:show|list|see|view|which|what)\b.*\b(?:updated|changed|edited|modified|touched|moved|rescheduled)\b/.test(s) || /\bwhat (?:did you|have you) (?:change|do|update)\b/.test(s)) return { kind: "control", control: "show_changes", patch: {} };
  if (/^(?:please )?(?:cancel|stop|abort|halt)(?: (?:that|it|this|the|everything))?(?: (?:operation|task|job|edit|update|change|one))?$/.test(bare) || /^(?:never ?mind|forget it|forget that|scrap that|leave it)$/.test(bare)) return { kind: "control", control: "cancel", patch: {} };
  if (/^(?:please )?(?:continue|resume|go on|carry on|keep going|pick up where you left off)(?: (?:the|that|with the|with that))?(?: (?:previous|last|earlier))?(?: (?:task|operation|job|one))?$/.test(bare)) return { kind: "control", control: "continue", patch: {} };
  if (/^(?:please )?(?:try again|retry|try that again|try it again|again|retry that|retry it|retry (?:the )?failed(?: ones)?)$/.test(bare)) return { kind: "control", control: "retry", patch: {} };
  if (/^(?:yes|yep|yeah|yup|ok|okay|sure|go ahead|do it|approve|approved|confirm|confirmed|looks good|proceed|go for it|yes please|yes,? (?:go ahead|do it|approve))$/.test(bare)) return { kind: "control", control: "approve", patch: {} };
  // R1588: the card's button words, typed ("apply schedule", "apply the plan", "yes apply it").
  if (/^(?:(?:yes|ok|okay|sure),? )?(?:please )?(?:apply|apply it|apply them|apply that|apply (?:the |this |my |that )?(?:new )?(?:schedule|plan|changes?|spread)|apply and (?:publish|schedule))(?: please| now)?$/.test(bare)) return { kind: "control", control: "approve", patch: {} };
  if (/^(?:no|nope|nah|no thanks|no thank you|don'?t|do not|reject|not now)$/.test(bare)) return { kind: "control", control: "reject", patch: {} };

  const negated = /^(?:no|nope|nah|not that|not those|not those posts|wrong|actually|i meant|i mean|sorry)\b[,.:;!]?\s*/.test(s);
  const rest = negated ? raw.replace(/^(?:no|nope|nah|not that|not those posts|not those|wrong|actually|i meant|i mean|sorry)\b[,.:;!]?\s*/i, "") : raw;
  const rs = rest.toLowerCase();

  /* ---- R1628: the captions there are, in another language or style. First: "change ... to Tenglish" is no move, no list and no new content. ---- */
  const re = languagesIn(fixAskWords(rs)) ? null : rewriteAsk(rest);
  if (re) {
    const ps = partsIn(rs);
    const sc = scopeOf(fixAskWords(rest).replace(PART_WORDS, " ").replace(VIDEO_NOTE, " "), o);
    delete sc.missingCaption;
    // "All schedule captions": the calendar's posts, however the word was typed.
    if (!sc.statuses && /\bschedule captions?\b/.test(fixAskWords(rs))) sc.statuses = ["scheduled"];
    if (!sc.range && /\b(?:all|every|each)\b(?! (?:accounts?|platforms?|profiles?)\b)/.test(rs)) sc.allDates = true;
    const note = VIDEO_NOTE.exec(raw)?.[1]?.trim() ?? null;
    return { kind: "request", action: "rewrite_captions", entities: { ...sc, ...(ps.length ? { query: partsQuery(ps) } : {}), into: re.into, style: re.style, withTags: re.withTags, ...(note ? { note: note.slice(0, NOTE_MAX) } : {}) }, refs };
  }

  /* ---- R1568: the best post as a draft somewhere else. Before the "new content" rule: "prepare a draft" is a create verb. ---- */
  // "Write a post about my best video tips" is new content: a post ABOUT something is never this.
  if (!negated && BEST.test(rs) && REUSE.test(rs) && !/\b(?:about|explaining|on how|on why)\b/.test(rs)) {
    // Where it should go is what follows the last "for", "to" or "on"; a platform named earlier says where it came from.
    const cut = Math.max(rs.lastIndexOf(" for "), rs.lastIndexOf(" to "), rs.lastIndexOf(" on "), rs.lastIndexOf(" onto "));
    const named = cut >= 0 ? platformsIn(rest.slice(cut)) : [];
    if (named.length || ELSEWHERE.test(rs) || /\b(?:repost|re-?purpose|cross-?post|re-?publish)\b/.test(rs)) {
      const r = resolveRange(rest, o);
      return {
        kind: "request",
        action: "repurpose_best",
        entities: {
          statuses: ["published"],
          ...(named.length ? { platforms: named } : {}),
          ...(r ? { range: { from: r.from.toISOString(), to: r.to.toISOString(), label: r.label } } : {}),
          ...(/\b(?:videos?|reels?|shorts?|clips?)\b/.test(rs) ? { format: "video" as const } : {}),
        },
        refs: {},
      };
    }
  }

  /* ---- R1588: spreading content over days, and questions about the calendar. Before "new content": "schedule my reels one per day" moves posts that exist. ---- */
  const making = CREATE.test(s) && /\b(?:create|write|draft|compose|generate|prepare|make|upload|film|record)\b/.test(s) && !/\b(?:scheduled|existing|upcoming|already|calendar|queued|planned)\b/.test(s);
  if (!making) {
    if (wantsRedistribute(rest)) return { kind: "request", action: "redistribute", entities: spreadEntities(rest, o, scopeOf), refs };
    const cal = scheduleQuestion(rest);
    if (cal) {
      const sc = scopeOf(rest, o);
      const ents: Partial<Entities> = { ...sc, statuses: ["scheduled"], ...(cal.limit ? { frequency: cal.limit } : {}) };
      // "Do I have two posts today?": two is what is asked about, not how many to read.
      delete ents.limit;
      videoScope(rest, ents);
      if (!ents.range) ents.allDates = true;
      return { kind: "request", action: "check_schedule", entities: ents, refs: {} };
    }
    // "Include weekends": no rhythm of its own, but it lifts the day rule of the plan in play (task-core merges it).
    const freq = parseFrequency(rest) ?? (anyDayAsk(rest) ? { perDay: null, everyDays: null, perWeek: null, days: null } : null);
    const n = normalizeAsk(rest);
    // "Two per day instead", "every other day", "weekdays only": a new rhythm for the plan in play, never a new task.
    if (freq && rest.split(" ").length <= 12 && !/^(?:how|why|what|who|when|where|is|are|can|could|do|does|did|should|will|would)\b/.test(n)) {
      const t = parseTime(rs);
      const named = platformsIn(rest.replace(/\b(?:reels?|shorts)\b/gi, " "));
      return { kind: "patch", patch: { frequency: freq, ...(t ? { toTime: t } : {}), ...(named.length ? { platforms: named } : {}), ...(keepTimeAsk(rest) ? { keepTime: true } : {}) }, refs: { ...refs, previousPosts: true }, negated };
    }
  }

  /* ---- new content is the planner's job, never an edit ---- */
  if (!negated && CREATE.test(s) && !/\b(?:scheduled|existing|upcoming|failed|all|every|tomorrow'?s|this week'?s)\b.*\bposts?\b/.test(s) && !/\bcaptions? for (?:all|every|the|my) /.test(s)) return { kind: "none" };

  /* ---- scheduling ---- */
  if (/\b(?:retry|re-?try|re-?run|re-?send|resend|re-?publish|try again)\b/.test(rs) && (/\bfailed\b/.test(rs) || mentionsPosts)) {
    return { kind: "request", action: "retry_failed", entities: { ...scopeOf(rest, o), statuses: ["failed"] }, refs };
  }
  if (/\b(?:unschedule|un-schedule|take .* off the (?:schedule|calendar)|(?:move|put|send|turn|convert) .* (?:back )?(?:to|into) drafts?|back to drafts?|pause (?:all |the |my )?.*posts?)\b/.test(rs) || (/\bcancel\b/.test(rs) && mentionsPosts)) {
    const sc = scopeOf(rest, o);
    return { kind: "request", action: "unschedule", entities: { ...sc, statuses: ["scheduled"] }, refs };
  }
  const moveVerb = /\b(?:move|reschedule|re-schedule|shift|push|postpone|bring forward|delay)\b/.test(rs);
  const changeTime = /\b(?:change|set|update|make)\b.*\b(?:to|at)\b/.test(rs) && !!(parseTime(rs) || /\bto (?:tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next )/.test(rs)) && !/\b(?:caption|title|hashtag|description|text)\b/.test(rs);
  // R1574 (spec 20): "change the publishing time of all scheduled posts", "keep their dates but publish everything at 8 AM".
  const retime = (/\b(?:change|update|set|adjust|fix|edit)\b.*\b(?:publishing|posting|publish|post|scheduled|schedule|upload)(?:ed)? times?\b/.test(rs) && (mentionsPosts || /\b(?:all|every|everything)\b/.test(rs)))
    || (KEEP_DATES.test(rs) && !!parseTime(rs) && /\b(?:publish|post|go out|goes out|run|send|schedule|set)\b/.test(rs) && !/\b(?:caption|title|hashtag|description|text)\b/.test(rs));
  if (moveVerb || changeTime || retime) {
    const tgt = changeTarget(rs, rest, o);
    const sc = scopeOf(tgt.source, o, tgt.source);
    const to: Partial<Entities> = { ...(tgt.toDay ? { toDay: tgt.toDay } : {}), ...(tgt.toTime ? { toTime: tgt.toTime } : {}) };
    const ents: Partial<Entities> = { ...sc, ...to };
    // R1568: "move them to my usual time": the time comes from what the creator asked the agent to remember.
    if (!tgt.toTime && MY_TIME.test(rs)) refs.myTime = true;
    if (!mentionsPosts && !moveVerb && !(retime && /\b(?:all|every|everything)\b/.test(rs))) return { kind: "patch", patch: { ...to, ...(sc.platforms ? { platforms: sc.platforms } : {}) }, refs: { ...refs, previousPosts: true }, negated };
    // R1574 (spec 20): "move ALL scheduled posts to 8 AM" names every date. Only a new time keeps each post on its day.
    if (!ents.range && !ents.toDay && ents.toTime && (KEEP_DATES.test(rs) || /\b(?:all|every|each)\b(?! accounts?\b| platforms?\b| profiles?\b)/.test(rs) || /\beverything\b/.test(rs))) ents.allDates = true;
    return { kind: "request", action: "reschedule", entities: ents, refs };
  }

  /* ---- captions for posts that have none ---- */
  // R1598: "wirte captions for them", "there was no captions … write captions", "rewite them": typed fast, still a caption ask.
  const capWrite = new RegExp(`\\b${CAP_VERB}\\b(?: (?:new|the|their|its|all|my|some|good|proper|real))?${CAP_LANGS} captions?\\b`).test(rs);
  const parts = partsIn(rs);
  // An edit that names its words, a find/replace, hashtags or a title is that edit, never "write captions".
  const namedEdit = quoted.length > 0 || /\b(?:replace|swap|hashtags?|titles?)\b/.test(inTitle(rs) ? rs.replace(/\b(?:in|on) (?:the |their |its )?titles?\b|\btitled\b/g, " ") : rs) || /#[\p{L}\p{N}_]/u.test(rs);
  const capRewrite = (/\bcaptions?\b/.test(rs) || parts.length > 0) && new RegExp(`\\b${REWRITE_VERB}\\b (?:them|those|these|it|all|(?:the |their |its )?captions?)\\b`).test(rs);
  if (!namedEdit && ((capWrite && (mentionsPosts || refs.previousPosts || parts.length > 0)) || (capRewrite && (mentionsPosts || parts.length > 0)))) {
    const sc = scopeOf(rest.replace(PART_WORDS, " ").replace(VIDEO_NOTE, " "), o);
    // R1598: "rewrite/redo/fix the caption" replaces the captions there are; "write captions" and "no captions" fill the empty ones.
    const rewrite = !sc.missingCaption && new RegExp(`\\b${REWRITE_VERB}\\b`).test(rs) && !/\b(?:generate|write|wirte|wrtie|writte|create|add|fill in|draft)\b/.test(rs.replace(new RegExp(`\\b${REWRITE_VERB}\\b`, "g"), " "));
    const note = VIDEO_NOTE.exec(raw)?.[1]?.trim() ?? null;
    return { kind: "request", action: "generate_captions", entities: { ...sc, ...atTimeOf(sc, rs, o), ...(parts.length ? { query: partsQuery(parts, inTitle(rs)) } : {}), ...langOf(rs), ...(rewrite ? { rewrite: true } : { missingCaption: true }), ...(note ? { note: note.slice(0, NOTE_MAX) } : {}) }, refs };
  }
  if (/\b(?:generate|write|create|add|fill in|draft)\b.*\bcaptions?\b.*\b(?:missing|no caption|without|empty|blank)\b/.test(rs) || /\b(?:generate|write|create|draft)\b (?:new )?captions? for (?:all|every|the|my)\b/.test(rs)) {
    return { kind: "request", action: "generate_captions", entities: { ...scopeOf(rest, o), ...langOf(rs), missingCaption: true }, refs };
  }

  /* ---- titles ---- */
  const title = rest.match(/\b(?:change|set|update|rename|make)\b.*\btitles?\b.*?\b(?:to|as)\b\s+(.+)$/i);
  if (title && /\btitles?\b/.test(rs)) {
    const t = quoted[quoted.length - 1] ?? title[1]!.trim().replace(/^["“']|["”'.]+$/g, "");
    return { kind: "request", action: "set_title", entities: { ...scopeOf(rest.slice(0, title.index! + title[0].length - title[1]!.length), o), title: t }, refs };
  }

  /* ---- caption and hashtag edits ---- */
  const tags = parseTags(rest.match(/#[\p{L}\p{M}\p{N}_]+/gu) ?? []);
  const scopeText = quoted.reduce((acc, q) => acc.replace(q, " "), rest);
  const hashtagWord = /\bhashtags?\b/.test(rs);
  const replace = rest.match(/\b(?:replace|swap|change)\s+(.+?)\s+(?:with|to|for)\s+(.+?)(?=\s+(?:in|on|for|across|from)\s+(?:the |all |my |every |each )|$)/i);
  if (/\b(?:replace|swap)\b/.test(rs) && replace) {
    const find = quoted[0] ?? stripRef(replace[1]!.replace(/^["“']|["”']$/g, ""));
    const withText = quoted[1] ?? replace[2]!.replace(/^["“']|["”'.]+$/g, "").trim();
    if (find && withText) return { kind: "request", action: "replace_caption", entities: { ...scopeOf(scopeText, o), find, text: withText }, refs: { ...refs, sameText: false } };
  }
  const removeVerb = /\b(?:remove|delete|strip|take out|drop|get rid of|take .* out)\b/.test(rs);
  if (removeVerb && (mentionsPosts || quoted.length || tags.length || refs.sameText || hashtagWord)) {
    if (/\b(?:delete|remove)\b (?:all |the |my |these |those )*(?:scheduled |draft |failed )?(?:posts?|drafts?)\b/.test(rs) && !quoted.length && !tags.length && !refs.sameText) return { kind: "none" };
    const sc = scopeOf(scopeText, o);
    if (tags.length && !quoted.length) return { kind: "request", action: "remove_hashtags", entities: { ...sc, tags }, refs: { ...refs, sameText: false } };
    const t = quoted[0] ?? (refs.sameText ? null : textAfterVerb(rest, "remove|delete|strip|take out|drop|get rid of"));
    return { kind: "request", action: "remove_caption", entities: { ...sc, text: t ? stripRef(t) || null : null }, refs: t ? { ...refs, sameText: false } : { ...refs, sameText: true } };
  }
  const addVerb = /\b(?:add|append|include|insert|put|attach|prepend|tack on)\b/.test(rs);
  // R1568: "add my CTA", "add my usual hashtags": the words come from what the creator asked the agent to remember.
  const myCta = addVerb && !quoted.length && MY_CTA.test(rs);
  const myTags = addVerb && !quoted.length && !tags.length && MY_TAGS.test(rs);
  if (myTags) return { kind: "request", action: "add_hashtags", entities: scopeOf(scopeText, o), refs: { ...refs, sameText: false, myTags: true } };
  if (myCta) {
    const start = /\b(?:prepend|at the (?:start|beginning|top)|to the (?:start|beginning|top)|before the caption|as the first line)\b/.test(rs);
    return { kind: "request", action: start ? "prepend_caption" : "append_caption", entities: { ...scopeOf(scopeText, o), text: null }, refs: { ...refs, sameText: false, myCta: true } };
  }
  if (addVerb && (mentionsPosts || quoted.length || tags.length || refs.sameText || refs.remaining)) {
    const sc = scopeOf(scopeText, o);
    const start = /\b(?:prepend|at the (?:start|beginning|top)|to the (?:start|beginning|top)|before the caption|as the first line)\b/.test(rs);
    const typed = quoted[0] ?? (refs.sameText ? null : textAfterVerb(rest, "add|append|include|insert|put|attach|prepend|tack on"));
    const onlyTags = !quoted.length && tags.length > 0 && (!typed || parseTags(typed.split(/\s+/)).length === typed.split(/\s+/).filter(Boolean).length || hashtagWord);
    if (onlyTags) return { kind: "request", action: "add_hashtags", entities: { ...sc, tags }, refs: { ...refs, sameText: false } };
    if (hashtagWord && refs.sameText) return { kind: "request", action: "add_hashtags", entities: sc, refs };
    const t = typed ? stripRef(typed) || null : null;
    if (t || refs.sameText || mentionsPosts) return { kind: "request", action: start ? "prepend_caption" : "append_caption", entities: { ...sc, text: t }, refs: t ? { ...refs, sameText: false } : { ...refs, sameText: true } };
  }
  const setCaption = rest.match(/\b(?:change|set|update|rewrite)\b.*\bcaptions?\b.*?\b(?:to|as)\b\s+(.+)$/i);
  if (setCaption && quoted.length) return { kind: "request", action: "set_caption", entities: { ...scopeOf(scopeText, o), text: quoted[quoted.length - 1]! }, refs };

  /* ---- reading ---- */
  if (/^(?:please )?(?:show|list|find|get|search|display|give me|see|view|check|pull up|look up|which|what|how many|do i have|are there|any)\b/.test(rs) && (mentionsPosts || /\b(?:scheduled|upcoming|drafts?|failed|published|calendar)\b/.test(rs)) && !/\b(?:analytics|performance|best|top performing|views|likes|comments|followers|insights|stats|engagement)\b/.test(rs)) {
    // R1598: "with part 1, part 2 in the title": the parts of a series, read as their own filter.
    const ps = partsIn(rs);
    const sc = scopeOf(ps.length ? scopeText.replace(PART_WORDS, " ") : scopeText, o);
    if (ps.length) return { kind: "request", action: "list", entities: { ...sc, query: partsQuery(ps, inTitle(rs)) }, refs };
    const q = quoted[0] ?? rest.match(/\b(?:about|containing|with the (?:word|text)|mentioning|that (?:say|mention|contain)s?)\s+["“']?([^"”']{2,80}?)["”']?\s*(?:$|[.?!]| in | on | from | this | next | last )/i)?.[1] ?? null;
    return { kind: "request", action: "list", entities: { ...sc, ...(q ? { query: q.trim() } : {}) }, refs };
  }

  /* ---- R1598: "in Telugu", "write them in Hindi", "Telugu + English": the language of the captions in play ---- */
  const lang = languageIn(rs);
  if (lang) {
    // Only a language ("Hindi", "write them in Telugu"), or a language with the parts ("part 2 in Telugu"); any other words are another ask.
    const left = rs.replace(LANG_FILLER, " ").replace(/\s+/g, " ").trim();
    // R1602: a pair ("Telugu and English") is one version each; a single language drops an earlier pair.
    const pair = languagesIn(rs);
    if (!left) return { kind: "patch", patch: { language: lang, ...(pair ? { languages: pair } : {}) }, refs, negated };
    if (LONE_PART.test(left)) {
      const ps = partsIn(left);
      return { kind: "patch", patch: { query: partsQuery(ps.length ? ps : "any"), language: lang, ...(pair ? { languages: pair } : {}) }, refs, negated };
    }
  }

  /* ---- R1598: "part 2", "only part 3 and 4": the posts of a series by their part, never an account's name ---- */
  if (LONE_PART.test(rs.replace(/[.!?]+$/g, "").trim())) {
    const ps = partsIn(rs);
    return { kind: "patch", patch: { query: partsQuery(ps.length ? ps : "any") }, refs, negated };
  }

  /* ---- a short follow-up: only a scope, a time or a count ---- */
  const sc = scopeOf(rest, o);
  const time = parseTime(rs);
  const words = rs.split(" ").length;
  const patch: Partial<Entities> = { ...sc, ...(time && !sc.range ? { toTime: time } : {}) };
  // "All scheduled posts" as a short answer to "which dates?" means all of them.
  if (words <= 8 && /^(?:all|every|everything)\b/.test(rs) && !sc.range && !/\b(?:accounts|platforms|profiles)\b/.test(rs)) patch.allDates = true;
  if (!sc.range && KEEP_DATES.test(rs)) patch.allDates = true;
  if (quoted.length === 1 && words <= 12 && !Object.keys(sc).length) return { kind: "patch", patch: { text: quoted[0]! }, refs, negated };
  // A question ("How did my posts do this week?") is not an answer, whatever date words it carries.
  if (!negated && /^(?:how|why|what|who|when|where|is|are|can|could|do|does|did|should|will|would)\b/.test(rs)) return { kind: "none" };
  const meaningful = Object.keys(patch).length > 0 || refs.remaining || refs.sameText || refs.previousPosts;
  if (meaningful && (words <= 8 || negated)) return { kind: "patch", patch, refs, negated };
  return { kind: "none" };
}

/* ---------- the model's answer, when the rules don't recognise a message ---------- */

const words = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
export const IntentModel = z.object({
  /** "other" = not about existing posts (new content, analytics, replies, chat). */
  kind: z.enum(["request", "control", "followup", "other"]),
  action: z.enum(ACTIONS).nullish().transform((v) => v ?? null),
  control: z.enum(CONTROLS).nullish().transform((v) => v ?? null),
  text: words(2000),
  find: words(2000),
  hashtags: z.array(z.string().max(80)).max(30).nullish().transform((v) => v ?? null),
  title: words(300),
  statuses: z.array(z.enum(POST_STATUSES)).max(4).nullish().transform((v) => v ?? null),
  platforms: z.array(z.enum(PLATFORMS)).max(PLATFORMS.length).nullish().transform((v) => v ?? null),
  /** The date words exactly as the creator meant them: "this week", "tomorrow", "between Monday and Friday". */
  dateWords: words(120),
  allDates: z.boolean().nullish().transform((v) => !!v),
  moveToDayWords: words(60),
  moveToTimeWords: words(40),
  limit: z.number().int().min(1).max(500).nullish().transform((v) => v ?? null),
  missingCaption: z.boolean().nullish().transform((v) => !!v),
  sameTextAsBefore: z.boolean().nullish().transform((v) => !!v),
  remainingPosts: z.boolean().nullish().transform((v) => !!v),
  batch: words(60),
  search: words(100),
  /** R1588: how often, in the creator's words ("one per day", "every other day", "weekdays only"). */
  rhythmWords: words(80),
  onlyConflicts: z.boolean().nullish().transform((v) => !!v),
  /** R1628: the language captions should be rewritten in, by name ("Tenglish"), and how they should read. */
  language: words(40),
  style: words(200),
  withTags: z.boolean().nullish().transform((v) => !!v),
});
export type IntentModelOut = z.output<typeof IntentModel>;

export const INTENT_SYSTEM = `You read ONE message a creator typed to the Outlly agent and say what it asks for, as JSON only.
Outlly keeps posts (drafts, scheduled, published, failed) with captions, hashtags, titles and scheduled times.
Return: {"kind":"request"|"control"|"followup"|"other","action":...,"control":...,"text":...,"find":...,"hashtags":[...],"title":...,"statuses":[...],"platforms":[...],"dateWords":...,"allDates":bool,"moveToDayWords":...,"moveToTimeWords":...,"limit":n,"missingCaption":bool,"sameTextAsBefore":bool,"remainingPosts":bool,"batch":...,"search":...,"rhythmWords":...,"onlyConflicts":bool,"language":...,"style":...,"withTags":bool}
kind "request": work on EXISTING posts. action is one of: ${ACTIONS.join(", ")}.
kind "control": the message only steers the task in progress. control is one of: ${CONTROLS.join(", ")}.
kind "followup": a short answer that narrows or corrects the task in progress (a date, a platform, a count, a time, the text).
kind "other": anything else (making new content, analytics, comments, questions). Use it whenever unsure.
Rules:
- rewrite_captions turns the captions posts already have into another language or style ("change captions to Tenglish", "make the captions funnier"). language is the language name; style is the creator's own words; withTags is true only when they ask for the hashtags too.
- Adding, removing or replacing words in captions of existing posts is a request, never new content.
- text is the exact text to add or remove, or the replacement; find is the text being replaced. Copy them character for character.
- dateWords are the creator's own date words for WHICH posts ("this week", "tomorrow"). Never write a date or a time yourself.
- moveToDayWords and moveToTimeWords are where posts should move to ("Saturday", "8 PM").
- redistribute spreads posts over DIFFERENT DAYS under a rhythm ("spread them out", "one reel per day", "fix the conflicts"); reschedule moves posts to ONE given day or time. rhythmWords are the creator's own words for how often; onlyConflicts is true when only the clashing posts should move.
- check_schedule is a question about the calendar ("do I have two posts today?", "is my calendar overcrowded?"), never a change.
- statuses: scheduled, draft, published, failed. platforms: ${PLATFORMS.join(", ")}.
- Never include ids, post names you were not given, or anything not in the message. Leave a field null when the message does not say it.`;

/** A model's answer as the same Turn the rules produce. Date and time words go through dates-core here. */
export function turnFromModel(m: IntentModelOut, o: DateOpts): Turn {
  if (m.kind === "other") return { kind: "none" };
  const patch: Partial<Entities> = {};
  if (m.statuses?.length) patch.statuses = m.statuses;
  if (m.platforms?.length) patch.platforms = m.platforms;
  if (m.dateWords) {
    const r = resolveRange(m.dateWords, o);
    if (r) patch.range = { from: r.from.toISOString(), to: r.to.toISOString(), label: r.label };
  }
  if (m.allDates && !patch.range) patch.allDates = true;
  if (m.limit) patch.limit = m.limit;
  if (m.missingCaption) patch.missingCaption = true;
  if (m.batch) patch.batch = m.batch;
  if (m.search) patch.query = m.search;
  if (m.text) patch.text = m.text;
  if (m.find) patch.find = m.find;
  if (m.title) patch.title = m.title;
  const tags = parseTags(m.hashtags ?? []);
  if (tags.length) patch.tags = tags;
  if (m.moveToDayWords) {
    const d = resolveDay(m.moveToDayWords, o);
    if (d) patch.toDay = { ...d.day, name: d.name };
  }
  if (m.moveToTimeWords) {
    const t = parseTime(` at ${m.moveToTimeWords}`) ?? parseTime(m.moveToTimeWords);
    if (t) patch.toTime = t;
  }
  if (m.rhythmWords) {
    const f = parseFrequency(m.rhythmWords);
    if (f) patch.frequency = f;
  }
  if (m.onlyConflicts) patch.onlyConflicts = true;
  if (m.action === "rewrite_captions") {
    const code = m.language ? langKey(m.language) : "";
    const into = m.language ? (targetLanguageIn(m.language) ?? languageOfWord(m.language) ?? (code && languageName(code) !== code ? code : null)) : null;
    if (into) patch.into = into;
    if (m.style) patch.style = m.style;
    if (m.withTags) patch.withTags = true;
  }
  if ((m.action === "redistribute" || m.action === "check_schedule") && m.kind === "request") {
    patch.statuses = ["scheduled"];
    if (!patch.range) patch.allDates = true;
  }
  const refs: Refs = { ...(m.sameTextAsBefore ? { sameText: true } : {}), ...(m.remainingPosts ? { remaining: true } : {}) };
  if (m.kind === "control" && m.control) return { kind: "control", control: m.control, patch };
  if (m.kind === "request" && m.action) return { kind: "request", action: m.action, entities: patch, refs };
  if (m.kind === "followup" && (Object.keys(patch).length || Object.keys(refs).length)) return { kind: "patch", patch, refs, negated: false };
  return { kind: "none" };
}

/** Is this worth asking the model about? Only messages that talk about existing posts, or any message while a task is open. */
export function looksOperational(text: string): boolean {
  const s = text.toLowerCase();
  if (/\b(?:spread|distribut\w*|redistribut\w*|stagger\w*|overlap\w*|conflict\w*|clash\w*|calendar|per day|a day|per week|a week)\b/.test(s)) return true;
  return new RegExp(`\\b${POSTS}\\b`).test(s) && /\b(?:scheduled|upcoming|drafts?|failed|published|existing|all|every|my|tomorrow|today|week|calendar|caption|hashtags?|title|move|reschedule|edit|update|change|remove|add)\b/.test(s);
}
