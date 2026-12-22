/**
 * R1572: a chat's name, from the message that started it. Pure: the browser names a new chat with the same rules.
 * Rules first, for what people ask the agent most; anything else is the message itself, cleaned and shortened.
 * A short follow-up ("yes", "this week", "Instagram only") never names a chat: it is an answer, not a subject.
 */

const MAX = 60;

const PLATFORM_NAMES: [RegExp, string][] = [
  [/\binstagram\b|\binsta\b|\big\b/, "Instagram"],
  [/\byoutube\b|\byt\b/, "YouTube"],
  [/\bfacebook\b|\bfb\b/, "Facebook"],
  [/\btiktok\b|\btik tok\b/, "TikTok"],
  [/\blinkedin\b/, "LinkedIn"],
  [/\bthreads\b/, "Threads"],
  [/\bpinterest\b/, "Pinterest"],
  [/\bbluesky\b/, "Bluesky"],
  [/\btelegram\b/, "Telegram"],
  // A bare "x" is too often a placeholder ("project X"), so only these count.
  [/\btwitter\b|\bon x\b|\bx (?:posts?|account|only)\b/, "X"],
];
const PLATFORM_WORDS = "instagram|insta|ig|youtube|yt|facebook|fb|tiktok|tik tok|linkedin|threads|pinterest|bluesky|telegram|twitter|x";

const QUOTED = /"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^']*'(?!\w)|`[^`]*`/g;
const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|in|io|co|net|org|app|dev|ai|me|xyz)\b\S*/gi;

const platformOf = (s: string): string | null => PLATFORM_NAMES.find(([re]) => re.test(s))?.[1] ?? null;

/** "this week's", "next week's", "today's" ... for the time the message names, or "". */
function whenOf(s: string): string {
  const m = s.match(/\b(this|next|last) (week|month)\b|\b(today|tomorrow)\b/);
  if (!m) return "";
  return m[3] ? `${m[3]}'s ` : `${m[1]} ${m[2]}'s `;
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** Cut at a word boundary, never mid-word, and never ending on a joining word or punctuation. */
function fit(s: string): string {
  let out = s.trim();
  if (out.length > MAX) {
    const cut = out.slice(0, MAX + 1);
    const at = cut.lastIndexOf(" ");
    out = (at > 0 ? cut.slice(0, at) : out.slice(0, MAX)).trim();
  }
  // What was taken out (a link, a tag) can leave a sentence ending on "for and": that tail goes too.
  let prev = "";
  while (prev !== out) {
    prev = out;
    out = out.replace(/[\s.,;:!?\-\u2013\u2014\u2026]+$/u, "").replace(/\s+(?:a|an|the|to|and|or|of|for|in|on|at|with|my|our|your|from|by|about|into)$/i, "").trim();
  }
  return out;
}

function byRules(raw: string): string | null {
  const quoted = QUOTED.test(raw);
  QUOTED.lastIndex = 0;
  // What a person asked for, without the words they want added to posts.
  const s = raw.replace(QUOTED, " ").replace(URL_RE, " ").toLowerCase().replace(/\s+/g, " ").trim();
  const reading = /^(show|list|see|view|find|which|what|how many|review|check)\b/.test(s);
  const scheduled = /\bschedul(ed|e)\b|\bupcoming\b|\bqueued?\b/.test(s);

  if (/\bfail(ed|ing|ure|ures|s)?\b/.test(s) && /\b(posts?|publish(ing|es|ed)?|jobs?|uploads?)\b|\bfailed\b/.test(s)) {
    return reading && !/\b(retry|fix|repost|resend|try again)\b/.test(s) ? "Review failed posts" : "Fix failed publishing jobs";
  }
  if (/\bexport\b/.test(s)) return "Export a video project";
  if (/\brepl(y|ies|ying)\b|\brespond\b|\banswer\b/.test(s) && /\bcomments?\b|\bdms?\b|\bmessages?\b/.test(s)) return "Reply to comments";
  if (/#\w/.test(raw.replace(QUOTED, " ")) || /\bhashtags?\b/.test(s)) {
    if (/^(remove|delete|drop|strip|take)\b/.test(s)) return `Remove hashtags from ${scheduled ? "scheduled " : ""}posts`;
    if (/^(add|append|put|include|insert|use)\b/.test(s)) return `Add hashtags to ${scheduled ? "scheduled " : ""}posts`;
  }
  if (/\b(write|generate|create|draft|make|suggest)\b.*\bcaptions?\b/.test(s)) return "Write captions";
  const edits = /^(add|append|prepend|put|insert|remove|delete|replace|change|update|edit|rewrite|fix)\b/.test(s);
  if (edits && (/\bcaptions?\b/.test(s) || (quoted && /\bposts?\b/.test(s)))) return cap(`update ${whenOf(s)}${scheduled ? "scheduled " : ""}captions`);
  if (/\b(move|reschedule|re-schedule|shift|push|postpone|delay|bring forward)\b/.test(s) && /\bposts?\b|\bthem\b|\bscheduled\b/.test(s)) return "Reschedule posts";
  if (/\bdrafts?\b/.test(s) && (reading || /^(my|open)\b/.test(s))) return "Review drafts";
  if (/\bplan\b|\bplanning\b/.test(s) && /\b(content|posts?|week|month|calendar|schedule)\b/.test(s)) return cap(`plan ${whenOf(s)}content`);
  if (!/^(make|create|write|generate|draft|design|record|film|edit|post)\b/.test(s) && /\b(performance|perform(ed|ing|s)?|how (did|are|is|was|were)|doing|stats|statistics|analytics|insights|engagement|reach|views|metrics|top posts?|best posts?)\b/.test(s)) {
    const p = platformOf(s);
    return p ? `Review ${p} performance` : "Review post performance";
  }
  return null;
}

export function chatTitle(text: string): string {
  const raw = (text ?? "").trim();
  if (!raw) return "";
  const ruled = byRules(raw);
  if (ruled) return fit(ruled);
  let s = raw
    .replace(URL_RE, " ")
    .replace(/(^|\s)[#@][\p{L}\p{N}_.]+/gu, " ")
    .replace(/["“”‘’`]/g, "")
    .replace(/(^|\s)'|'(\s|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (s && s === s.toUpperCase() && /[A-Z]/.test(s)) s = s.toLowerCase();
  return cap(fit(s));
}

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december";
const DAYS = "mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const FOLLOW_UPS = new Set([
  "yes", "yeah", "yep", "yup", "y", "yes please", "no", "nope", "n", "no thanks", "ok", "okay", "k", "sure", "fine",
  "continue", "go ahead", "go on", "do it", "try again", "retry", "this week", "next week", "last week", "this month", "next month",
  "today", "tomorrow", "tonight", "all", "all of them", "all posts", "all accounts", "all upcoming posts", "all scheduled posts",
  "cancel", "stop", "thanks", "thank you", "ok thanks", "done", "approve", "approved",
]);
const FOLLOW_RE = [
  new RegExp(`^(?:(?:${PLATFORM_WORDS}) only|only (?:${PLATFORM_WORDS}))$`),
  /^\d+$/,
  /^\d{4}-\d{1,2}-\d{1,2}$/,
  /^\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?$/,
  new RegExp(`^(?:on )?(?:(?:${DAYS}) )?(?:\\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:${MONTHS})|(?:${MONTHS}) \\d{1,2}(?:st|nd|rd|th)?)(?: \\d{4})?$`),
  new RegExp(`^(?:on )?(?:this |next )?(?:${DAYS})$`),
  // The colon of "6:30" is gone by now (punctuation is read as a space).
  /^(?:at )?\d{1,2}(?: \d{2})? ?(?:am|pm)$/,
];

/** A short answer to the agent ("yes", "this week", "Instagram only", "24 Dec"): it never names or starts a chat on its own. */
export function isFollowUp(text: string): boolean {
  const s = (text ?? "")
    .toLowerCase()
    .replace(/[.!?,;:"“”‘’`()]+/g, " ")
    .replace(/(^|\s)'|'(\s|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return true;
  return FOLLOW_UPS.has(s) || FOLLOW_RE.some((re) => re.test(s));
}
