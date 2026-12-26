/**
 * R1569: what a chat message asks the agent to LOOK UP, as structure, and the words the answer is made of. Pure,
 * rules only. The lookups are the insight tools (lib/agent/tools/insights.ts): which posts did best, one post's
 * numbers, the best times to post, the Media Library, the agent's inbox, comment auto-replies (and switching one
 * off), the Clipper's jobs and clips.
 *
 * A message is taken here only when it starts like a lookup ("show", "which", "when", "how many") and names one of
 * those things. Anything that asks for a reason or advice ("and why?", "what should I change") is left to the
 * content planner, and so is everything that makes, edits or sends something. Nothing here names a post, a rule or
 * a job by id: the task layer (lib/agent/insight-task.ts) finds them in tool results.
 *
 * Every answer is built from a tool's result. A post's title can be the first words of its caption, so posts are
 * shown on the task's card and never written into a reply; comment and message text is never repeated either.
 */
import type { Platform } from "../domain";
import { resolveRange, type DateOpts } from "./dates-core";
import type { DiagnoseFocus } from "./diagnose-core";
import { memoryTurn, platformsIn, quotedIn } from "./intent-core";
import { scheduleQuestion, wantsRedistribute } from "./schedule-core";

export const INSIGHT_ACTIONS = ["top_posts", "post_numbers", "best_times", "media", "comments", "auto_replies", "pause_auto_reply", "clipper_status", "clips", "diagnose"] as const;
export type InsightAction = (typeof INSIGHT_ACTIONS)[number];

export type InsightAsk = {
  action: InsightAction;
  /** UTC bounds (ISO) from the creator's date words, with the label shown back. */
  range: { from: string; to: string; label: string } | null;
  platforms: Platform[] | null;
  /** top_posts: how many were asked for. */
  limit: number | null;
  format: "video" | null;
  /** Words as typed: a post's title or words from it, an auto-reply's name, or what to search the library for. */
  name: string | null;
  /** post_numbers: "my latest post". */
  latest: boolean;
  /** media: only this kind of file. */
  kind: "video" | "image" | "document" | null;
  /** comments: only items in this state (lib/agent/types.ts INBOX_STATUSES). */
  status: "new" | "drafted" | "awaiting_approval" | "replied" | "escalated" | "ignored" | "resolved" | "failed" | null;
  /** R1574 diagnose: why posts do badly, the weakest ones, or how to get more. */
  focus?: DiagnoseFocus | null;
};

/** The tool each lookup ends in. */
export const INSIGHT_TOOL: Record<InsightAction, string> = {
  top_posts: "get_top_performing_posts",
  post_numbers: "get_post_analytics",
  best_times: "get_best_posting_times",
  media: "list_media_assets",
  comments: "list_comments",
  auto_replies: "list_auto_reply_rules",
  pause_auto_reply: "pause_auto_reply_rule",
  clipper_status: "get_clipper_job_status",
  clips: "list_generated_clips",
  diagnose: "diagnose_content_performance",
};

export const isInsightIntent = (intent: string | null | undefined): boolean => !!intent && intent.startsWith("insight_");
export const insightIntent = (a: InsightAction) => `insight_${a}`;

const POLITE = "(?:please |pls |can you |could you |would you |hey |hi |ok |okay |and |also |now |then )*";
/** How a lookup starts. A message that starts with a verb that makes or changes something is never one. */
const LOOK = new RegExp(`^${POLITE}(?:show|list|see|view|get|give me|tell me|find|search|look for|look up|look in|look through|check|pull up|display|open|what|what's|whats|which|when|how many|how much|how is|how's|how are|how did|how has|how well|is|are|has|have|did|do i have|any|my|our|the|top|best|most|clipper|clip jobs?)\\b`);
const SWITCH_OFF = new RegExp(`^${POLITE}(?:pause|turn off|switch off|stop|disable|deactivate)\\b`);
/** Reasons and advice are the planner's: it reads more than one tool and writes an answer. */
const ADVICE = /\bwhy\b|\bwhat should\b|\bshould i (?:change|do|improve|try)\b|\bcompare\b|\banaly[sz]e\b|\bimprove\b|\badvice\b|\brecommend|\bsuggest|\btips\b/;
/** A second request in the same message ("... and add #sale to them") is not a lookup. */
const AND_ACT = /\b(?:and|then) (?:then )?(?:add|move|schedule|reschedule|post|publish|write|draft|make|create|delete|remove|reply|send|repost|repurpose)\b/;
const REUSE = /\b(?:draft|repost|re-?publish|re-?purpose|re-?use|cross-?post|adapt|prepare)\b/;
const POST_WORK = /\b(?:posts?|drafts?|scheduled|published|captions?|hashtags?|calendar)\b/;

const AUTO = /\bauto[- ]?(?:repl(?:y|ies)|responders?|responses?)\b|\bcomment (?:rules?|automations?)\b/;
const AUTO_WORDS = "(?:auto[- ]?(?:repl(?:y|ies)|responders?|responses?)|comment (?:rules?|automations?))";
const CLIPPER = /\bclipper\b|\bclip(?:ping)? jobs?\b|\b(?:my|the|our|generated|new|those|these|all|any) clips\b/;
const CLIP_STATE = /\b(?:status|progress|going|doing|coming along|done|ready|finished|complete|completed|running|stuck|failed|jobs?)\b/;
const INBOX = /\bcomments?\b|\bdms?\b|\bdirect messages?\b|\bmessages\b|\binbox\b/;
const MEDIA = /\bmedia library\b|\b(?:my|the|our) (?:media|library|files|assets)\b|\bmedia (?:files?|assets?)\b|\bin (?:my|the|our) (?:media )?library\b/;
const TIMES =
  /\b(?:best|good|right|ideal|optimal|peak) (?:posting |publishing )?(?:times?|hours?|slots?)\b[^.?!]*\b(?:post|posting|publish|publishing|upload|uploading|share|sharing)\b|\b(?:best|ideal|optimal|peak) (?:posting|publishing) (?:times?|hours?|slots?)\b|\bwhen (?:should|do|shall) (?:i|we) (?:post|publish|upload|share)\b|\bwhen (?:is|are) (?:it |the )?best (?:times? )?to (?:post|publish|upload|share)\b|\bwhen to (?:post|publish|upload)\b|\bwhat times? (?:should|do|shall) (?:i|we) (?:post|publish|upload)\b/;
const NUMBERS = /\b(?:analytics|stats|statistics|numbers|insights|performance|metrics|views|likes|comments|shares|saves|reach|engagement)\b/;
const ONE_POST = /\b(?:post|video|reel|short|upload)\b/;
const LATEST = /\b(?:my|our|the) (?:latest|last|newest|most recent|recent) (?:published )?(?:post|video|reel|short|upload)\b/;
const BEST =
  /\b(?:best|top)(?:[- ]performing)?\b[^.?!]*\b(?:videos?|posts?|reels?|shorts|content)\b|\b(?:videos?|posts?|reels?|shorts|content) (?:that |which )?(?:did|performed|got|has|had|have|is doing|are doing) (?:the )?(?:best|most)\b|\bmost[- ](?:viewed|watched|liked|popular|shared|commented)\b/;

const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const N = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)";

/* R1574: questions about how content performs. "perform" with its usual typos ("preforming", "performaming"). */
const PERF = /\bp(?:er|re)f(?:or|ro|o)?m\w*|\bunder-?perform\w*|\bflop\w*|\b(?:views|reach|engagement|likes|impressions|watch time)\b/;
const WHYISH = /\bwhy\b|\bwhat'?s wrong\b|\bwhat is wrong\b|\bwhat am i doing wrong\b|\bdiagnos\w*|\bwhat can i do\b/;
const LOWISH = /\b(?:low|lower|few|fewer|less|bad|badly|poor|poorly|weak|dropp?\w*|down|declin\w*|stuck|flat|dead|tank\w*|struggl\w*|wrong)\b|(?:\bnot|n't|\bnever) (?:doing|going|performing|getting|working|growing)\b/;
const MORE = /\b(?:how (?:can|do|could|should) (?:i|we)|how to|help me|what (?:can|should) (?:i|we) do to|ways? to|tips? to)\b[^.?!]{0,40}\b(?:get|gain|grow|increase|boost|improve|raise)\b[^.?!]{0,20}\b(?:views|reach|engagement|likes|watch time|impressions)\b/;
const WEAKEST = /\b(?:weakest|fewest|worst(?:[- ]performing)?|lowest[- ](?:performing|viewed)|least[- ](?:viewed|watched|liked|popular))\b/;
const CONTENT = /\b(?:content|posts?|videos?|reels?|shorts|uploads?)\b/;
const DOING = /\bdoing (?:well|badly|good|bad|great|poorly)\b/;
const WRONG_WITH = /\bwhat'?s (?:wrong|not working) with (?:my|our) (?:content|posts?|videos?|reels?|shorts|account|channel|page|instagram|youtube|tiktok|facebook|linkedin)\b/;
/** About the agent's own work (a failed change, an error, what it may do): the task layer explains those. */
const ABOUT_AGENT = /\bfail\w*|\berrors?\b|\bpermissions?\b|\bunable\b|\bblocked\b|\bnot allowed\b|\b(?:you|agent|it)\b[^.?!]{0,20}\b(?:can'?t|cannot|couldn'?t|didn'?t|won'?t|wouldn'?t)\b|\b(?:can'?t|cannot|couldn'?t|didn'?t|won'?t|wouldn'?t) (?:you|the agent|it)\b|\bchang(?:e|ed|ing) (?:it|them|that|those|these|this)\b|\bsync\w*|\bconnect\w*/;
const DO_FIRST = new RegExp(`^${POLITE}(?:draft|write|create|make|schedule|reschedule|post|publish|add|edit|delete|remove|move|reply|send|generate|caption|repurpose|repost|plan)\\b`);

/** R1574: "why aren't my videos performing well", "how can I get more views", "show my 3 weakest reels". Null otherwise. */
export function diagnoseAsk(raw: string, lowered: string): { focus: DiagnoseFocus; limit: number | null; platforms: Platform[] | null; format: "video" | null } | null {
  const s = lowered.replace(/[\u2018\u2019]/g, "'");
  if (ABOUT_AGENT.test(s) || DO_FIRST.test(s) || AND_ACT.test(s)) return null;
  let focus: DiagnoseFocus | null = null;
  if (WEAKEST.test(s) && CONTENT.test(s) && !/\b(?:times?|hours?|days?) to\b/.test(s)) focus = "worst";
  else if (MORE.test(s)) focus = "more";
  else if (WRONG_WITH.test(s) || (PERF.test(s) && (WHYISH.test(s) || LOWISH.test(s))) || (DOING.test(s) && CONTENT.test(s) && WHYISH.test(s))) focus = "why";
  if (!focus) return null;
  const m = s.match(new RegExp(`\\b${N} (?:weakest|worst|lowest|least)\\b`)) ?? s.match(new RegExp(`\\b(?:weakest|worst|lowest) ${N}\\b`));
  const n = m ? (/^\d+$/.test(m[1]!) ? Number(m[1]) : (NUM[m[1]!] ?? NaN)) : NaN;
  const p = platformsIn(raw);
  return { focus, limit: focus === "worst" && Number.isFinite(n) && n >= 1 ? Math.min(n, 10) : null, platforms: p.length ? p : null, format: /\b(?:videos?|reels?|shorts)\b/.test(s) && !/\bposts?\b/.test(s) ? "video" : null };
}
const tidy = (s: string) => s.trim().replace(/^["“'‘`]+|["”'’`.!?,]+$/g, "").trim();
/** Words that point at something without naming it. */
const POINTER = /^(?:it|this|that|them|those|these|one|this one|that one|all|every|everything|any|some|the|my|our|mine)?$/i;
const named = (s: string | null | undefined): string | null => {
  const n = tidy(s ?? "");
  return n && n.length <= 100 && !POINTER.test(n) ? n : null;
};

function kindIn(s: string): InsightAsk["kind"] {
  if (/\bvideos?\b|\bfootage\b|\brecordings?\b/.test(s)) return "video";
  if (/\b(?:images?|photos?|pictures?|pics)\b/.test(s)) return "image";
  if (/\b(?:documents?|docs|pdfs?)\b/.test(s)) return "document";
  return null;
}

function inboxStatusIn(s: string): InsightAsk["status"] {
  if (/\b(?:awaiting|waiting for|need(?:s|ing)?) (?:my )?approval\b|\bto approve\b/.test(s)) return "awaiting_approval";
  if (/\bescalated\b|\bflagged\b/.test(s)) return "escalated";
  if (/\bnew\b|\bunanswered\b|\bunread\b|\bneed(?:s|ing)? (?:a |an |my )?(?:reply|answer|response|me|attention)\b|\bnot (?:been )?(?:replied|answered)\b|haven'?t (?:replied|answered)\b/.test(s)) return "new";
  if (/\bfailed\b/.test(s)) return "failed";
  if (/\bdrafted\b|\bdraft replies\b/.test(s)) return "drafted";
  if (/\bignored\b/.test(s)) return "ignored";
  if (/\bresolved\b/.test(s)) return "resolved";
  if (/\breplied\b|\banswered\b/.test(s)) return "replied";
  return null;
}

/** Reads one message. Null when it is not a lookup the insight tools answer. */
export function parseInsightTurn(text: string, o: DateOpts): InsightAsk | null {
  const raw = text.trim().replace(/\s+/g, " ");
  if (!raw || raw.length > 400) return null;
  const s = raw.toLowerCase();
  // "What are my posting times" is about what the agent was asked to remember.
  if (memoryTurn(raw)) return null;
  // R1588: "how many reels go out tomorrow?", "spread them out" are about the calendar (lib/agent/task.ts), not a lookup.
  if (scheduleQuestion(raw) || wantsRedistribute(raw)) return null;
  const quoted = quotedIn(raw);
  // A post can be called "Best of 2026" or "5 tips": the words inside the quotes are its name, not the question.
  const outside = quoted.reduce((t, q) => t.replace(q.toLowerCase(), " "), s);
  const ask = (action: InsightAction, more: Partial<InsightAsk> = {}): InsightAsk => ({ action, range: null, platforms: null, limit: null, format: null, name: null, latest: false, kind: null, status: null, ...more });

  /* ---- switching a comment auto-reply off: the one change here, and it waits for a yes ---- */
  if (SWITCH_OFF.test(s) && AUTO.test(s)) {
    const after = raw.match(new RegExp(`\\b${AUTO_WORDS}(?: rule)?(?: (?:called|named|for|about))?\\s+(.+)$`, "i"))?.[1];
    const before = raw.match(new RegExp(`\\b(?:the|my|our)\\s+((?:(?!\\b(?:the|my|our)\\b)[^.,!?])+?)\\s+${AUTO_WORDS}\\b`, "i"))?.[1];
    return ask("pause_auto_reply", { name: named(quoted[0]) ?? named(after?.replace(/^(?:rule|rules|on|off|for now|please)\b\s*/i, "")) ?? named(before?.replace(/^(?:comment|instagram|ig)$/i, "")) });
  }

  // R1574: a question about how content performs is diagnosed here, before advice is left to the planner.
  const diag = diagnoseAsk(raw, outside);
  if (diag) return ask("diagnose", { focus: diag.focus, limit: diag.limit, platforms: diag.platforms, format: diag.format });

  if (!LOOK.test(s) || ADVICE.test(outside) || AND_ACT.test(outside)) return null;

  if (AUTO.test(s)) return ask("auto_replies");

  /* ---- the Clipper. The Editor's projects and exports have their own rules; posts made from clips are posts. ---- */
  if (CLIPPER.test(s) && !/\b(?:projects?|editor|export(?:s|ed)?|render(?:s|ed)?)\b/.test(s) && !POST_WORK.test(s) && !/\b(?:best|top|most)\b/.test(s)) {
    if (/\bclipper\b|\bclip(?:ping)? jobs?\b/.test(s) ? CLIP_STATE.test(s) || /^(?:how|is|are|has|have|did)\b/.test(s) || !/\bclips\b/.test(s) : CLIP_STATE.test(s) && /^(?:how|is|are|has|have|did|check|what's|whats)\b/.test(s)) return ask("clipper_status");
    if (/\bclips\b/.test(s)) return ask("clips");
  }

  /* ---- the agent's inbox. Comments ON a post are that post's numbers, further down. ---- */
  if (INBOX.test(s) && !/\b(?:posts?|videos?|reels?|shorts|drafts?|scheduled|captions?)\b/.test(s) && !/\brepl(?:y|ies) to\b/.test(s) && (/\bcomments?\b|\bdms?\b|\bdirect messages?\b/.test(s) || /\binbox\b/.test(s) || /^(?:show|list|see|view|check|any|do i have)\b.*\b(?:new |unread |unanswered )messages\b/.test(s))) {
    return ask("comments", { status: inboxStatusIn(s), platforms: platformsIn(raw).length ? platformsIn(raw) : null });
  }

  /* ---- the Media Library ---- */
  if (MEDIA.test(s) && !/\b(?:posts?|drafts?|scheduled|published|captions?|projects?)\b/.test(s)) {
    const lib = "(?:my|the|our) (?:media )?(?:library|files|media|assets)";
    const forWords = raw.match(new RegExp(`\\b(?:search|look in|look through|check) ${lib} for (.+)$`, "i"))?.[1];
    const inLib = raw.match(new RegExp(`\\b(?:find|search for|look for|look up|show|show me|list|get|pull up)\\s+(.+?)\\s+(?:in|from) ${lib}\\b`, "i"))?.[1];
    const called = raw.match(/\bfiles? (?:called|named|matching|containing|with the name)\s+(.+)$/i)?.[1];
    // "my videos", "all the images": a kind of file, not words to search for.
    const plain = (v: string | undefined) => {
      const n = named(v);
      return n && !/^(?:(?:all|my|our|the|every|any|some|what(?:'s| is)?|everything|me)\s*)*(?:of\s+)?(?:(?:my|our|the)\s+)?(?:videos?|images?|photos?|pictures?|pics|documents?|docs|pdfs?|files?|media|assets?|footage|recordings?|uploads?)?$/i.test(n) ? n : null;
    };
    const name = named(quoted[0]) ?? plain(forWords) ?? plain(called) ?? plain(inLib);
    return ask("media", { name, kind: kindIn(name ? s.replace(name.toLowerCase(), " ") : s) });
  }

  /* ---- the best times to post ---- */
  if (TIMES.test(s) && !/\b(?:schedule|reschedule|move|plan|shift)\b/.test(s)) return ask("best_times", { platforms: platformsIn(raw).length ? platformsIn(raw) : null });

  /* ---- one post's numbers: the post is named in quotes, by words from it, or as "my latest post" ---- */
  const about = raw.match(/\b(?:post|video|reel|short|upload) (?:about|called|named|titled|on|with the title)\s+(.+?)(?:\s+(?:do|did|doing|get|got|perform|performed|has|have)\b.*)?[?.!]*$/i)?.[1];
  const one = named(quoted[0]) ?? (about && !platformsIn(` on ${about}`).length ? named(about) : null);
  const latest = LATEST.test(s);
  // "Show the comments on my last post" asks to read them, which is not a number.
  const readComments = /\bcomments (?:on|under|for|from)\b/.test(s) && !/\bhow many\b/.test(s);
  if ((NUMBERS.test(s) || /^(?:how did|how has|how well|how is|how's)\b/.test(s)) && !readComments && !REUSE.test(s) && !/\b(?:best|top|most)\b/.test(outside) && (one || latest) && (ONE_POST.test(s) || !!quoted[0])) {
    return ask("post_numbers", { name: latest && !quoted[0] ? null : one, latest: latest && !quoted[0] });
  }

  /* ---- which posts did best ---- */
  if (BEST.test(s) && !REUSE.test(s) && !/\b(?:about|explaining|on how|on why)\b/.test(s) && !/\b(?:times?|hours?)\b/.test(s)) {
    const r = resolveRange(raw, o);
    const m = s.match(new RegExp(`\\btop ${N}\\b`)) ?? s.match(new RegExp(`\\b${N} (?:best|top|most)\\b`));
    const n = m ? (/^\d+$/.test(m[1]!) ? Number(m[1]) : (NUM[m[1]!] ?? NaN)) : NaN;
    const single = /\b(?:best|top)(?:[- ]performing)? (?:post|video|reel|short)\b|\bmost[- ](?:viewed|watched|liked|popular|shared|commented) (?:post|video|reel|short)\b|\bwhich (?:post|video|reel|short)\b/.test(s);
    const p = platformsIn(raw);
    return ask("top_posts", {
      range: r ? { from: r.from.toISOString(), to: r.to.toISOString(), label: r.label } : null,
      platforms: p.length ? p : null,
      limit: Number.isFinite(n) && n >= 1 ? Math.min(n, 30) : single ? 1 : null,
      format: /\b(?:videos?|reels?|shorts)\b/.test(s) && !/\bposts?\b/.test(s) ? "video" : null,
    });
  }
  return null;
}

/** A typed answer to "which post?" or "which auto-reply?": the name, without the words around it. */
export function insightAnswer(text: string): string | null {
  const q = quotedIn(text)[0];
  if (q) return named(q);
  const bare = tidy(text.trim().replace(/\s+/g, " "));
  const s = bare
    .replace(/^(?:the |my |our )?(?:one |post |video |reel |auto[- ]?reply |rule )?(?:called |named |about |titled )/i, "")
    .replace(/^(?:the |my |our )(?=.+\s(?:post|video|reel|auto[- ]?reply|rule|one)$)/i, "")
    .replace(/\s+(?:post|video|reel|auto[- ]?reply|rule|one)$/i, "");
  return named(s);
}

/* ------------------------------------------------------------------ the words of an answer */

export type Numbers = { views: number; likes: number; comments: number; shares: number; saves: number };
const fmt = (n: number) => Math.max(0, Math.round(n)).toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const PLATFORM: Record<string, string> = { instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok", facebook: "Facebook", linkedin: "LinkedIn", threads: "Threads", bluesky: "Bluesky", telegram: "Telegram", x: "X" };
const platformName = (p: string) => PLATFORM[p] ?? p;
const listOf = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const lower = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

/** "1,200 views, 80 likes, 5 comments": only what is not zero; "no numbers yet" when all of it is. */
export function numbersLine(n: Numbers): string {
  const bits = [n.views ? plural(n.views, "view") : "", n.likes ? plural(n.likes, "like") : "", n.comments ? plural(n.comments, "comment") : "", n.shares ? plural(n.shares, "share") : "", n.saves ? plural(n.saves, "save") : ""].filter(Boolean);
  return bits.length ? bits.join(", ") : "no numbers yet";
}

/** What was looked at, in words: "last week, on Instagram". Empty when the ask named neither. */
export function scopeWords(a: Pick<InsightAsk, "range" | "platforms">): string {
  // "This month (Thu 1 Jan to Sat 31 Jan 2026)" is said as "this month".
  const bits = [a.range ? lower(a.range.label.split(" (")[0]!) : "", a.platforms?.length ? `on ${listOf(a.platforms.map(platformName))}` : ""].filter(Boolean);
  return bits.join(", ");
}

export type TopOut = { posts: { numbers: Numbers }[]; rankedBy: "views" | "engagement" | null; looked: number; measured: number; truncated: boolean; notAllowed: number; unknownAccounts: string[] };

export function topPostsText(a: InsightAsk, out: TopOut): string {
  const scope = scopeWords(a);
  const where = scope ? ` (${scope})` : "";
  const what = a.format === "video" ? "video" : "post";
  const left = out.notAllowed ? ` ${plural(out.notAllowed, "more post")} ${out.notAllowed === 1 ? "is" : "are"} on accounts the agent isn't allowed to use, so ${out.notAllowed === 1 ? "it is" : "they are"} left out.` : "";
  if (!out.looked) return `I found no published ${what}s${where}, so there is nothing to rank yet.${left}`;
  if (!out.posts.length) return `I found ${plural(out.looked, `published ${what}`)}${where}, but Outlly holds no numbers for ${out.looked === 1 ? "it" : "any of them"} yet. Numbers arrive a while after a post goes out.${left}`;
  const by = out.rankedBy === "views" ? "views" : "likes, comments, shares and saves";
  const first = numbersLine(out.posts[0]!.numbers);
  const lead = out.posts.length === 1 ? `Your best ${what}${where}, by ${by}, is on the card below: ${first}.` : `Your top ${out.posts.length} ${what}s${where}, by ${by}, are on the card below. The best one has ${first}.`;
  const base = ` That is out of ${plural(out.looked, `published ${what}`)}${out.measured < out.looked ? `, ${fmt(out.measured)} with numbers so far` : ""}.`;
  return `${lead}${base}${left}`;
}

export type PostNumbersOut = { post: { title: string } | null; targets: { platform: string; account: string | null; status: string; numbers: Numbers | null }[]; total: Numbers };

export function postNumbersText(out: PostNumbersOut): string {
  if (!out.post) return "That post isn't there any more, or it is on an account the agent isn't allowed to use.";
  const went = out.targets.filter((t) => t.numbers);
  if (!out.targets.length) return "That post is on accounts the agent isn't allowed to use, so I can't read its numbers.";
  if (!went.length) return "That post (on the card below) hasn't gone out anywhere yet, so there are no numbers for it.";
  const per = went.map((t) => `${platformName(t.platform)}${t.account ? ` (${t.account})` : ""}: ${numbersLine(t.numbers!)}`);
  const rest = out.targets.length - went.length;
  const tail = rest ? ` ${plural(rest, "other destination")} ${rest === 1 ? "has" : "have"} not gone out, or ${rest === 1 ? "is" : "are"} practice.` : "";
  if (went.length === 1) return `The numbers Outlly holds for that post (on the card below). ${per[0]}.${tail}`;
  return `The numbers Outlly holds for that post (on the card below): ${numbersLine(out.total)} in total. ${per.join(". ")}.${tail}`;
}

const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;
export type TimesOut = { timezone: string; platforms: { platform: string; source: "yours" | "none"; peakHours: number[]; reason: string; samples: number; needed: number }[] };

export function bestTimesText(a: InsightAsk, out: TimesOut): string {
  if (!out.platforms.length) return a.platforms?.length ? `You have no connected ${listOf(a.platforms.map(platformName))} account the agent may use, so I have no best time for it.` : "You have no connected accounts the agent may use, so I have no best times yet. Connect one in Accounts.";
  const lines = out.platforms.map((p) => (p.source === "yours" && p.peakHours.length ? `${platformName(p.platform)}: around ${listOf(p.peakHours.slice(0, 3).map(hour))}. ${p.reason}` : `${platformName(p.platform)}: no suggestion yet. ${p.reason}`));
  const any = out.platforms.some((p) => p.source === "yours" && p.peakHours.length);
  return `${any ? `Best times to post, from your own published posts (times in ${out.timezone}).` : "I have no best times to suggest yet. They come from your own published posts, never from an industry guess."}\n${lines.join("\n")}`;
}

export type MediaOut = { files: { name: string; kind: string; duration: number | null; usedIn: number }[]; next: string | null };
const KIND_WORD: Record<string, string> = { video: "video", image: "image", document: "document" };
const length = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}` : `${s} s`;
};

export function mediaText(a: InsightAsk, out: MediaOut, show = 8): string {
  const kind = a.kind ? KIND_WORD[a.kind]! : "file";
  if (!out.files.length) return a.name ? `I found no ${kind} with "${a.name}" in its name in your Media Library. Check the name there, or ask for all of them: show my Media Library.` : `There ${a.kind ? `are no ${kind}s` : "is nothing"} in your Media Library yet. Upload a file in Create or Content, then ask again.`;
  const lines = out.files.slice(0, show).map((f) => `${f.name} (${KIND_WORD[f.kind] ?? f.kind}${f.kind === "video" && f.duration ? `, ${length(f.duration)}` : ""}${f.usedIn ? `, used in ${plural(f.usedIn, "post")}` : ", not used yet"})`);
  const more = out.files.length > show || out.next;
  const lead = a.name ? `${out.next ? "The newest" : "I found"} ${plural(out.files.length, kind)} with "${a.name}" in ${out.files.length === 1 ? "its" : "the"} name${out.next ? " (there are more)" : ""}.` : out.next ? `The newest ${plural(out.files.length, kind)} in your Media Library (there are more).` : `You have ${plural(out.files.length, kind)} in your Media Library.`;
  return `${lead}${more && out.files.length > show ? ` Here are the newest ${show}.` : ""}\n${lines.join("\n")}${more ? "\nOpen the Media Library in Content to see every file." : ""}`;
}

export type CommentsOut = { items: { platform: string; kind: "comment" | "dm"; category: string | null; status: string; practice: boolean }[]; next: string | null };
const INBOX_WORD: Record<string, string> = { new: "new", drafted: "with a drafted reply", awaiting_approval: "waiting for your approval", replied: "answered", escalated: "flagged for you", ignored: "ignored", resolved: "resolved", failed: "with a reply that failed" };
/** The states that read as one word in front of the noun ("2 new comments"); the others follow it. */
const INBOX_BEFORE = new Set(["new", "replied", "ignored", "resolved"]);

/** Counts only: what people wrote stays in the Inbox, where it is read. */
export function commentsText(a: InsightAsk, out: CommentsOut): string {
  const state = a.status ? INBOX_WORD[a.status]! : "";
  const items = a.platforms?.length ? out.items.filter((i) => (a.platforms as string[]).includes(i.platform)) : out.items;
  const where = a.platforms?.length ? ` on ${listOf(a.platforms.map(platformName))}` : "";
  if (!items.length) return `There is nothing${state ? ` ${state}` : ""} in the agent's inbox${where} right now. It holds the comments and messages Outlly has already read in; it does not fetch new ones when you ask.`;
  const comments = items.filter((i) => i.kind === "comment").length;
  const dms = items.length - comments;
  const before = a.status && INBOX_BEFORE.has(a.status) ? `${state} ` : "";
  const after = state && !before ? ` ${state}` : "";
  const what = [comments ? plural(comments, `${before}comment`) : "", dms ? plural(dms, `${before}message`) : ""].filter(Boolean).join(" and ");
  const by = new Map<string, number>();
  for (const i of items) by.set(i.platform, (by.get(i.platform) ?? 0) + 1);
  const perPlatform = by.size > 1 ? ` ${[...by].map(([p, n]) => `${fmt(n)} on ${platformName(p)}`).join(", ")}.` : by.size === 1 && !where ? ` All on ${platformName([...by.keys()][0]!)}.` : "";
  const states = new Map<string, number>();
  if (!a.status) for (const i of items) states.set(i.status, (states.get(i.status) ?? 0) + 1);
  const perState = states.size ? ` ${[...states].map(([st, n]) => `${fmt(n)} ${INBOX_WORD[st] ?? st}`).join(", ")}.` : "";
  const practice = items.filter((i) => i.practice).length;
  const lead = out.next ? `The newest ${what}${after} in the agent's inbox${where} (there are more).` : `The agent's inbox${where} has ${what}${after}.`;
  return `${lead}${perPlatform}${perState}${practice ? ` ${fmt(practice)} ${practice === 1 ? "is" : "are"} practice.` : ""} Open the Inbox tab on this page to read and answer them.`;
}

export type RuleLine = { id: string; name: string; active: boolean; matched: number; sent: number; failed: number };

export function rulesText(rules: RuleLine[], show = 10): string {
  if (!rules.length) return "You have no comment auto-replies yet. You can set one up in Auto-replies.";
  const on = rules.filter((r) => r.active).length;
  const lines = rules.slice(0, show).map((r) => `${r.name}: ${r.active ? "on" : "off"}, matched ${plural(r.matched, "comment")}, sent ${plural(r.sent, "reply", "replies")}${r.failed ? `, ${fmt(r.failed)} failed` : ""}`);
  return `You have ${plural(rules.length, "comment auto-reply", "comment auto-replies")}, ${fmt(on)} switched on.\n${lines.join("\n")}${rules.length > show ? `\nOpen Auto-replies to see the other ${fmt(rules.length - show)}.` : ""}${on ? '\nTo switch one off, say: pause the auto-reply "its name".' : ""}`;
}

export const pauseQuestion = (name: string) => `Switch the comment auto-reply "${name}" off? It stops answering new comments. Replies already sent stay, nothing is deleted, and you can switch it back on in Auto-replies. Nothing changes until you say yes.`;
export const pausedText = (name: string) => `Done: the comment auto-reply "${name}" is off and no longer answers new comments. Switch it back on in Auto-replies whenever you want.`;
export const alreadyOffText = (name: string) => `The comment auto-reply "${name}" is already off, so nothing was changed.`;

export type JobLine = { status: string; phase: string; progress: number; error: string | null; source: string | null; clips: { clips: number; rendered: number; rendering: number; failed: number } };
const JOB_WORD: Record<string, string> = { queued: "waiting for its turn", running: "running", ready: "ready", failed: "failed", cancelled: "cancelled" };

export function jobsText(jobs: JobLine[]): string {
  if (!jobs.length) return "The Clipper has no jobs yet. Start one in Clipper with a long video, then ask me how it is going.";
  const pct = (p: number) => `${Math.round(Math.min(1, Math.max(0, p > 1 ? p / 100 : p)) * 100)}%`;
  const line = (j: JobLine) => {
    const name = j.source ?? "A video";
    if (j.status === "running") return `${name}: running, ${pct(j.progress)} done${j.phase ? ` (${lower(j.phase)})` : ""}`;
    if (j.status === "failed") return `${name}: failed${j.error ? ` (${j.error.replace(/[.\s]+$/, "")})` : ""}`;
    if (j.status === "ready") return `${name}: ready, ${plural(j.clips.clips, "clip")}${j.clips.rendered ? `, ${fmt(j.clips.rendered)} rendered` : ""}${j.clips.rendering ? `, ${fmt(j.clips.rendering)} rendering` : ""}${j.clips.failed ? `, ${fmt(j.clips.failed)} failed` : ""}`;
    return `${name}: ${JOB_WORD[j.status] ?? j.status}`;
  };
  const busy = jobs.filter((j) => j.status === "running" || j.status === "queued").length;
  const lead = jobs.length === 1 ? "Your newest Clipper job." : `Your ${jobs.length} newest Clipper jobs${busy ? `, ${fmt(busy)} still working` : ""}.`;
  return `${lead}\n${jobs.map(line).join("\n")}\nOpen Clipper to see the clips.`;
}

export type ClipLine = { title: string; start: number; end: number; aspect: string; renderStatus: string; kept: boolean };
const RENDER_WORD: Record<string, string> = { done: "rendered", ready: "rendered", rendered: "rendered", rendering: "rendering", queued: "waiting to render", pending: "not rendered yet", none: "not rendered yet", failed: "render failed" };

export function clipsText(out: { jobId: string | null; clips: ClipLine[] }, show = 8): string {
  if (!out.jobId) return "The Clipper hasn't made any clips yet. Start a job in Clipper with a long video, then ask again.";
  if (!out.clips.length) return "The newest Clipper job has no clips left: they were discarded or deleted. Open Clipper to make more.";
  const lines = out.clips.slice(0, show).map((c) => `${c.title || "Untitled clip"} (${length(Math.max(0, c.end - c.start))}, ${c.aspect}, ${RENDER_WORD[c.renderStatus] ?? c.renderStatus}${c.kept ? ", kept" : ""})`);
  return `The Clipper made ${plural(out.clips.length, "clip")} from your newest video with clips.${out.clips.length > show ? ` Here are the first ${show}.` : ""}\n${lines.join("\n")}\nOpen Clipper to watch, edit or post them.`;
}
