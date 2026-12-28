import "server-only";
import { llmText, type LlmOpts } from "./llm";
import { cleanJson, partialArray, partialString, type Verdict } from "./llm-core";
import { PLATFORM_META, platformCut, type Platform } from "../domain";
import { DEFAULT_RULES, enginePrompt, polish, type EngineWhy } from "./caption-engine";
import { captionRules } from "./engine-store";
import { ASK_KEYS, PIP_ASK_RULE, type PipAsk } from "./pip-asks";
import { guardVerdict, type GuardContext } from "./caption-guard-core";
import { CLICHE_RULE } from "./cliche-core";
import { NATURAL_VOICE } from "./natural-voice";
import { factsBlock, factsOf } from "./grounding-core";

export type Tone = "default" | "punchier" | "professional" | "genz";

export interface Hook {
  text: string;
  angle: string; // short label: "The twist", "The number", ...
}

export interface HookResult {
  understood: string; // "Oh, I get what you're going for." + paraphrase
  insight: string; // "Your idea is strong. I think the opening can hit harder."
  original: string; // plain version of the creator's idea
  hooks: Hook[];
  source: "gemini" | "studio";
}

export interface PlatformCopy {
  platform: Platform;
  title?: string;
  caption: string;
  description?: string;
  hashtags: string;
  note: string; // assistant's line on the platform card
  /** Caption engine breakdown: which formula, hook and signal this copy was written for. */
  why?: EngineWhy;
}

/* ------------------------------------------------------------------ */
/* Story understanding (offline)                                       */
/* ------------------------------------------------------------------ */

interface Story {
  firstPerson: boolean;
  subject: string; // "my bakery" · "Airbnb" · "budget travel"
  noun: string; // "bakery" · "Airbnb"
  proper: boolean;
  from?: string;
  to?: string;
  result?: string; // "10k followers"
  method?: string; // "filming 5am bread runs"
  number?: string;
  keywords: string[];
  summary: string;
}

const STOP = new Set(
  "the a an and or but of to in on at for with from into by about how why what who when it its it's is was were be been this that these those video my our their his her they them we you i me so just like really very going went go grew got made built started turned became hit reached".split(
    " ",
  ),
);

const PAST: Record<string, string> = { becoming: "became", going: "went", turning: "turned", growing: "grew", making: "made", building: "built", getting: "got", losing: "lost", winning: "won", starting: "started" };
const NOT_NAMES = ["I", "I'm", "I've", "It", "It's", "This", "The", "How", "Why", "What", "My", "We", "Our", "Nobody", "Stop", "Watch", "When", "From"];

function clean(s: string) {
  return s.replace(/\s+/g, " ").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim();
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const article = (w: string) => (/^[aeiou]/i.test(w) ? "an " : "a ") + w;
/** Echo the creator's words back to them: "my bakery" -> "your bakery". */
const toYou = (s: string) => s.replace(/\bmy\b/gi, "your").replace(/\bour\b/gi, "your").replace(/\bI'm\b/g, "you're").replace(/\bI\b/g, "you");
const SMALL = new Set(["a", "an", "the", "to", "of", "in", "on", "for", "and", "by", "at", "from"]);
const titleCase = (s: string) => s.split(" ").map((w, i) => (i > 0 && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : /^[a-z]/.test(w) ? cap(w) : w)).join(" ");
const WEAK_TAGS = new Set(["followers", "views", "filming", "channel", "company", "billion", "million", "video", "videos", "routine"]);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") : s);

function understand(raw: string): Story {
  const text = clean(raw).replace(/^(it'?s|this is|this video is|the video is)\s+(about|on)\s+/i, "");
  const firstPerson = /\b(i|i'm|i've|my|we|we're|our)\b/i.test(text);
  const caps = [...text.matchAll(/\b([A-Z][a-zA-Z0-9&'.-]+(?:\s+[A-Z][a-zA-Z0-9&'.-]+)*)/g)].map((m) => {
      const ws = m[1].replace(/[.]$/, "").split(/\s+/);
      while (ws.length && NOT_NAMES.includes(ws[0])) ws.shift();
      return ws.join(" ");
    })
    .filter((w) => w && !NOT_NAMES.includes(w));
  const keywords = [...new Set(text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w) && !/^\d/.test(w)))].slice(0, 8);

  // "my bakery to 10k" -> "bakery": stop at the first function word or number
  const poss = text.match(/\b(my|our)\s+([a-z][\w'-]*(?:\s+[a-z][\w'-]*){0,2})/i);
  const possWords: string[] = [];
  for (const w of poss?.[2].split(/\s+/) ?? []) {
    if (STOP.has(w.toLowerCase()) || /^\d/.test(w) || possWords.length === 3) break;
    possWords.push(w.toLowerCase());
  }
  const proper = caps.length > 0;
  const noun = caps[0] ?? (possWords.join(" ") || keywords.slice(0, 2).join(" ") || "this");
  const subject = caps[0] ?? (possWords.length ? `${poss![1].toLowerCase()} ${possWords.join(" ")}` : noun);

  const method = text.match(/\bby\s+(.+?)(?:[.!?,;]|\s+and\s+(?:then|now)\b|$)/i)?.[1]?.trim();
  const ft = text.match(/\bfrom\s+(.+?)\s+(?:to|into)\s+(.+?)(?:\s+by\s|[.!?]|,|$)/i);
  const result = (ft ? undefined : text.match(/\b(?:to|hit|hitting|reached|reaching|past|over)\s+(\$?\d[\d,.]*\s?(?:k|m|bn|billion|million|thousand|%|x)?(?:\s+[a-z]+)?)/i)?.[1]) ?? undefined;
  const number = text.match(/\$?\d[\d,.]*\s?(?:billion|million|thousand|k|m|bn|%|x)?|\b(?:billion|million)[- ]dollar\b/i)?.[0];
  let to = ft?.[2]?.trim();
  if (to) to = to.replace(/^(\w+)/, (w) => PAST[w.toLowerCase()] ?? w);
  return {
    firstPerson,
    subject,
    noun,
    proper,
    from: ft?.[1]?.trim(),
    to,
    result: result?.trim(),
    method: method ? clip(method, 60) : undefined,
    number: number?.trim(),
    keywords,
    summary: text.replace(/\.$/, ""),
  };
}

function originalLine(s: Story) {
  return s.summary.length > 90 ? s.summary.slice(0, 88).replace(/\s+\S*$/, "") + "…" : s.summary + ".";
}

/** Every hook is built only from what the creator told us. No invented facts. */
function baseHooks(s: Story): Hook[] {
  const fp = s.firstPerson && !s.proper;
  const sub = s.subject;
  const them = fp ? article(s.noun) : sub; // "a bakery" when it's yours, "Airbnb" when it isn't
  const out: Hook[] = [];
  if (s.from && s.to) {
    out.push({ angle: "The twist", text: `From ${s.from} to ${s.to}.\nHere's the part nobody talks about. 🤯` });
    out.push({ angle: "The origin", text: fp ? `It started with ${s.from}.\nI had no idea where it would go.` : `${cap(sub)} started with ${s.from}.\nAlmost nobody remembers why it worked.` });
    out.push({ angle: "The question", text: fp ? `How do you go from ${s.from} to ${s.to}?\nThis is exactly how it went.` : `How did ${sub} go from ${s.from} to ${s.to}?` });
    out.push({ angle: "The stakes", text: fp ? `If you're stuck at ${s.from}, watch this.` : `One stretch took ${sub} from ${s.from} to ${s.to}.\nHere's what happened.` });
    out.push({ angle: "The contrarian", text: fp ? `Everyone overcomplicates this.\nHere's the simple version.` : `Everyone studies where ${sub} ended up.\nAlmost nobody studies the start.` });
    return out;
  }
  if (s.result || s.method) {
    if (s.method) out.push({ angle: "The twist", text: `What actually worked for ${sub}?\n${cap(s.method)}. 👀` });
    if (s.result) out.push({ angle: "The number", text: `${s.result.toUpperCase()}.\n${s.method ? `All from ${s.method}.` : "Here's exactly how it happened."}` });
    out.push({
      angle: "The question",
      text: s.result && s.method ? `Can ${s.method} really get ${them} to ${s.result}?` : s.result ? `How does ${them} get to ${s.result}?` : `Why does ${s.method} work so well?`,
    });
    out.push({ angle: "The stakes", text: fp ? `Got ${article(s.noun)}? Watch this before you post again.` : `Watch this before you copy ${sub}.` });
    out.push({ angle: "The contrarian", text: `Stop overthinking it.\n${s.method ? `${cap(s.method)} is what worked.` : "This is what worked."}` });
    return out;
  }
  out.push({ angle: "The twist", text: fp ? `I wish someone told me this about ${sub} sooner.` : `Nobody tells you this about ${sub}…\nand it changes everything.` });
  out.push({ angle: "The question", text: `Why does ${sub} work when so much else doesn't?` });
  out.push({ angle: "The reveal", text: `Here's what nobody shows you about ${s.noun}.` });
  out.push({ angle: "The contrarian", text: `Stop doing ${s.keywords[0] ?? "it"} the way everyone told you to.` });
  out.push({ angle: "The stakes", text: `Watch this before you ${s.keywords[1] ? `touch ${s.keywords[1]}` : "try it yourself"}.` });
  return out;
}

function applyTone(h: Hook, tone: Tone): Hook {
  let t = h.text;
  switch (tone) {
    case "punchier":
      t = t.split("\n")[0].replace(/…$/, "").replace(/\b(really|actually|almost|just|ever)\s/gi, "").replace(/\s*[🤯👀]/gu, "");
      t = t.length > 60 ? t.slice(0, 58).replace(/\s+\S*$/, "") + "." : t;
      return { angle: h.angle, text: t + (t.endsWith("?") ? "" : " 👀") };
    case "professional":
      return {
        angle: h.angle,
        text: t
          .replace(/\s*[🤯👀💀🔥✨]/gu, "")
          .replace(/\n/g, " ")
          .replace(/…/g, ",")
          .replace(/\bThey\b/, "The team")
          .replace(/\bthat's\b/i, "that is")
          .replace(/\bHere's\b/, "Here is")
          .replace(/\bGot\b/, "Run")
          .trim(),
      };
    case "genz":
      return {
        angle: h.angle,
        text: ("no because " + t.charAt(0).toLowerCase() + t.slice(1))
          .replace(/\n/g, " ")
          .replace(/[.!]$/u, "")
          .replace(/\s*[🤯👀✨]/gu, "")
          .concat(" 💀"),
      };
    default:
      return h;
  }
}

function offlineHooks(story: string, tone: Tone, exclude: string[]): HookResult {
  const s = understand(story);
  const ex = new Set(exclude.map((e) => e.trim()));
  let hooks = baseHooks(s).map((h) => applyTone(h, tone)).filter((h) => !ex.has(h.text.trim()));
  if (hooks.length < 3) hooks = baseHooks(s).map((h) => applyTone(h, tone)).reverse();
  const you = toYou(s.subject);
  const understood =
    s.from && s.to
      ? `A glow-up story about ${you}, from ${toYou(s.from)} to ${toYou(s.to)}. Underdog energy, big payoff.`
      : s.result || s.method
        ? `A story about ${you}${s.result ? ` hitting ${s.result}` : ""}${s.method ? `, all from ${toYou(s.method)}` : ""}. Real, behind-the-scenes energy.`
        : `A story about ${you}, told from the inside.`;
  return {
    understood,
    insight: "Your idea is strong.\nI think the opening can hit harder.",
    original: originalLine(s),
    hooks: hooks.slice(0, 3),
    source: "studio",
  };
}

function tagify(words: string[]) {
  return [...new Set(words.map((w) => "#" + w.replace(/[^a-zA-Z0-9]/g, "").toLowerCase()))].filter((w) => w.length > 2);
}

/**
 * R1371: pieces of the offline engine's stock lines below. The studio shows them as a starting point the creator
 * edits; the public Try it box (lib/try.ts) never shows a draft that carries one, since a visitor reads it as the
 * AI's answer (12-04 audit: the same filler under every topic).
 */
const STOCK = ["took a while to make", "worth 30 seconds of your day", "Tell me below", "next time you're stuck", "whole story in under a minute"];
export const isStockCopy = (text: string) => STOCK.some((s) => text.includes(s));

function offlineCopy(story: string, hook: string, platforms: Platform[]): PlatformCopy[] {
  const s = understand(story);
  const fp = s.firstPerson && !s.proper;
  const hookOne = hook.replace(/\n/g, " ").replace(/\s+/g, " ").trim();
  const nounTag = s.noun.replace(/[^a-zA-Z0-9]/g, "");
  const kw = s.keywords.filter((k) => k.toLowerCase() !== nounTag.toLowerCase() && !WEAK_TAGS.has(k));
  const business = /\b(business|bakery|shop|store|brand|startup|company|cafe|restaurant|customers|sales|revenue)\b/i.test(story);
  const niche = business ? (fp ? ["#smallbusiness", "#behindthescenes"] : ["#startupstory", "#businesstips"]) : ["#creatorsofinstagram", "#behindthescenes"];
  return platforms.map((p): PlatformCopy => {
    if (p === "instagram") {
      const body =
        s.from && s.to
          ? `${fp ? "We" : cap(s.subject)} went from ${s.from} to ${s.to}. This is the part that made the difference.`
          : s.method
            ? `${cap(s.method)}. ${fp ? "That's honestly the whole strategy." : "That's the whole strategy."}`
            : `This one took a while to make, and I think it's worth 30 seconds of your day.`;
      return {
        platform: p,
        caption: `${hookOne}\n\n${body}\n\nWould you try it? Tell me below 👇\n\nSave this for the next time you're stuck.`,
        hashtags: [...tagify([nounTag, ...kw.slice(0, 3)]), ...niche].slice(0, 5).join(" "),
        note: "Instagram is ready ✨",
      };
    }
    if (p === "youtube") {
      const title =
        s.from && s.to
          ? titleCase(`How ${fp ? "I" : s.subject} Went From ${s.from} to ${s.to}`) + " #Shorts"
          : fp && s.result
            ? titleCase(`How ${/^our\b/i.test(s.subject) ? "We" : "I"} Got ${s.subject} to ${s.result}${s.method ? ` by ${s.method}` : ""}`) + " #Shorts"
            : titleCase(clip(s.summary, 88)) + " #Shorts";
      return {
        platform: p,
        title: title.length > 100 ? clip(title.replace(/ #Shorts$/, ""), 90) + " #Shorts" : title,
        caption: "",
        description: `${s.summary}.\n\nIn this Short: ${s.from ? `where it started (${s.from}), ` : ""}${s.method ? `what ${s.method} actually looks like, and how you can try it.` : "the full story, and what you can take from it."}\n\nSubscribe for a new one every week.`,
        hashtags: ["#Shorts", ...tagify([nounTag, ...kw.slice(0, 2)])].slice(0, 4).join(" "),
        note: "YouTube wants a stronger title 👀",
      };
    }
    const first = hook.split("\n")[0].replace(/…$/, "").trim();
    const x = `${first}${hook.includes("\n") ? "\n\n" + hook.split("\n")[1] : ""}\n\nThe whole story in under a minute ↓`;
    return { platform: p, caption: platformCut("x", x, 280), hashtags: "", note: "Let's make this impossible to ignore." };
  });
}

/* ------------------------------------------------------------------ */
/* Gemini (optional)                                                    */
/* ------------------------------------------------------------------ */

export type GeminiOpts = LlmOpts & {
  onModel?: (model: string) => void;
  /**
   * R1540: what a usable answer has, checked inside the model race: return why it is not usable, or null. An answer
   * that is not JSON is always turned down. Either way the next model is asked and the reply is never cached.
   */
  valid?: (answer: Record<string, unknown>) => Verdict;
};

/** R1540: the check every JSON answer passes before it can win: JSON, an object or array, and what `valid` asks. */
export function jsonCheck(valid?: GeminiOpts["valid"]) {
  return (text: string): Verdict => {
    let v: unknown;
    try {
      v = JSON.parse(cleanJson(text));
    } catch {
      return "not JSON";
    }
    if (!v || typeof v !== "object") return "not a JSON object";
    // A bare array is read as {"items": [...]}, the way the copy writers already take it.
    return valid ? valid(Array.isArray(v) ? { items: v } : (v as Record<string, unknown>)) : null;
  };
}

/** R1540: an item with some copy in it: a caption, title, description or hashtags. */
const hasCopy = (m: unknown) => !!m && typeof m === "object" && ["caption", "title", "description", "hashtags"].some((k) => asText((m as Record<string, unknown>)[k]));

/** R1540: a `valid` for copy answers, {"items": [...]} or one bare item: at least one item has words in it. */
export const copyAnswer = (a: Record<string, unknown>) => ((Array.isArray(a.items) ? a.items.some(hasCopy) : hasCopy(a)) ? null : "no copy in it");

/** R1541: the words a copy answer would put on the posts: every caption, title and description (hashtags are not words). */
export function copyTexts(a: Record<string, unknown>): string[] {
  const items = Array.isArray(a.items) ? a.items : [a];
  return items.flatMap((m) => (m && typeof m === "object" ? ["caption", "title", "description"].map((k) => asText((m as Record<string, unknown>)[k])) : [])).filter(Boolean);
}

/** R1541: copyAnswer, then the cliche and grounding guard (soft: the next model is asked, the first miss kept). */
export const guardedCopy =
  (ctx: GuardContext) =>
  (a: Record<string, unknown>): Verdict =>
    copyAnswer(a) ?? guardVerdict(copyTexts(a), ctx);

/** Pieces of a hook answer as they finish, in the order the model writes them. */
export type HookPart = { t: "understood"; text: string; insight: string } | { t: "original"; text: string } | { t: "hook"; i: number; hook: Hook };

const cleanHook = (h: Partial<Hook> | null | undefined): Hook => ({ angle: asText(h?.angle).slice(0, 40) || "Fresh angle", text: asText(h?.text).slice(0, 500) });

/**
 * One JSON answer from the fastest working model (lib/ai/llm.ts races Gemini models, and Kimi when it has
 * a key). Kept under its old name so every caller (replies, support, Pip, reviews) got the speed-up at once.
 */
export async function gemini<T>(system: string, prompt: string, opts: GeminiOpts = {}): Promise<T | null> {
  const { valid, ...rest } = opts;
  const own = jsonCheck(valid);
  const check = rest.check ? (t: string) => own(t) ?? rest.check!(t) : own;
  const r = await llmText(system, prompt, { ...rest, json: true, check }).catch(() => null);
  if (!r) return null;
  try {
    const out = JSON.parse(cleanJson(r.text)) as T;
    opts.onModel?.(r.model);
    return out;
  } catch {
    return null;
  }
}

const VOICE = `You are a warm, sharp creative collaborator for short-form video creators. Talk like a friend who is great at hooks. Never sound like a corporate tool. Use at most one emoji per line, and only when it adds energy.\n${CLICHE_RULE}`;

/** `opts` tunes the model call (the public Try it box passes a tight timeout and one model). */
export async function generateHooks(story: string, tone: Tone, exclude: string[], opts: GeminiOpts & { onPart?: (p: HookPart) => void; voice?: string } = {}): Promise<HookResult> {
  const fallback = offlineHooks(story, tone, exclude);
  const { onPart, voice, ...rest } = opts;
  let said = false;
  let told = false;
  let sent = 0;
  const call: GeminiOpts = !onPart
    ? rest
    : {
        ...rest,
        // R1540: a new model starts over, so its pieces are sent again and replace the turned-down one's.
        onRestart: () => {
          rest.onRestart?.();
          (said = false), (told = false), (sent = 0);
        },
        onText: (t) => {
          rest.onText?.(t);
          const u = said ? null : partialString(t, "understood");
          if (u) (said = true), onPart({ t: "understood", text: u, insight: fallback.insight });
          const o = told ? null : partialString(t, "original");
          if (o) (told = true), onPart({ t: "original", text: o });
          const hs = partialArray<Hook>(t, "hooks").map(cleanHook).filter((h) => h.text);
          for (; sent < Math.min(hs.length, 3); sent++) onPart({ t: "hook", i: sent, hook: hs[sent] });
        },
      };
  const toneLine = { default: "confident and curious", punchier: "shorter and sharper, under 10 words", professional: "polished and credible, no emoji, no slang", genz: "Gen Z voice, lowercase, playful, still clear" }[tone];
  const g = await gemini<{ understood: string; original: string; hooks: Hook[] }>(
    VOICE + (voice ?? ""),
    `Creator says the video is about: """${story}"""${factsBlock(factsOf([story]))}\nTone: ${toneLine}.\nEach hook stops the scroll in 5-10 words and uses a DIFFERENT hook type from: ${DEFAULT_RULES.hooks.join("; ")}. No engagement bait, no em dashes, no facts that are not in the story.\nAvoid these hooks: ${JSON.stringify(exclude)}\nReturn JSON {"understood": one-sentence paraphrase showing you get it, "original": the plain un-optimised title, "hooks": [{"angle": 2-word label like "The twist", "text": hook, may use one \\n line break}] x3}`,
    {
      ...call,
      valid: (a) => {
        const texts = (Array.isArray(a.hooks) ? a.hooks : []).map((h) => asText((h as Partial<Hook> | null)?.text)).filter(Boolean);
        return texts.length ? guardVerdict(texts, { sources: [story], voice }) : "no hooks";
      },
    },
  );
  const hooks = (Array.isArray(g?.hooks) ? g.hooks : []).map(cleanHook).filter((h) => h.text);
  if (!g || !hooks.length) return fallback;
  return { ...fallback, understood: asText(g.understood) || fallback.understood, original: asText(g.original) || fallback.original, hooks: hooks.slice(0, 3), source: "gemini" };
}

export async function generatePlatformCopy(story: string, hook: string, platforms: Platform[], opts: GeminiOpts & { onItem?: (c: PlatformCopy) => void; voice?: string } = {}): Promise<PlatformCopy[]> {
  const rules = await captionRules();
  const tidy = (c: PlatformCopy): PlatformCopy => {
    const { copy } = polish(c.platform, { title: c.title, caption: c.caption, description: c.description, hashtags: c.hashtags }, rules);
    return { ...c, ...copy, title: c.title === undefined ? undefined : copy.title, description: c.description === undefined ? undefined : copy.description };
  };
  const fallback = offlineCopy(story, hook, platforms).map(tidy);
  type Item = PlatformCopy & { formula?: unknown; hookType?: unknown; cta?: unknown; signal?: unknown };
  const shape = (f: PlatformCopy, m: Item): PlatformCopy => {
    // Models drift on shape (hashtags as an array, a number for a title...). Coerce every field to text.
    const caption = asText(m.caption) || f.caption;
    const formula = asText(m.formula).slice(0, 60);
    return tidy({
      ...f,
      title: f.title === undefined && m.title === undefined ? undefined : (asText(m.title) || f.title || "").slice(0, 200),
      description: f.description === undefined && m.description === undefined ? undefined : (asText(m.description) || f.description || "").slice(0, 5000),
      hashtags: asTags(m.hashtags) || f.hashtags,
      caption,
      note: f.note,
      why: formula ? { formula, hook: asText(m.hookType).slice(0, 40), cta: asText(m.cta).slice(0, 40), signal: asText(m.signal).slice(0, 60) } : undefined,
    });
  };
  const { onItem, voice, ...rest } = opts;
  const done = new Set<Platform>();
  const call: GeminiOpts = !onItem
    ? rest
    : {
        ...rest,
        onRestart: () => {
          rest.onRestart?.();
          done.clear();
        },
        onText: (t) => {
          rest.onText?.(t);
          for (const m of partialArray<Item>(t, "items")) {
            const f = fallback.find((x) => m && x.platform === m.platform);
            if (f && !done.has(f.platform)) done.add(f.platform), onItem(shape(f, m));
          }
        },
      };
  const raw = await gemini<{ items: Item[] } | Item[]>(
    `${VOICE}${voice ?? ""}\n\n${enginePrompt(rules, platforms)}`,
    `Video story: """${story}"""${factsBlock(factsOf([story]))}\nChosen hook: """${hook}"""\nWrite captions for: ${platforms.join(", ")}. Build each one on the chosen hook, adapted to that platform's rules, with a DIFFERENT formula each time. youtube needs "title" and "description" (caption may be empty); the others need "caption".\nReturn JSON {"items":[{"platform","title"?,"caption","description"?,"hashtags": "#a #b","formula": formula name,"hookType": hook type,"cta": the CTA type,"signal": the signal it optimises for}]}`,
    { ...call, valid: guardedCopy({ sources: [story, hook], voice }) },
  );
  // A bare array instead of {"items": [...]} (seen in the 10-30 benchmark) used to throw the AI copy away.
  const g = Array.isArray(raw) ? { items: raw } : raw;
  if (!Array.isArray(g?.items) || !g.items.length) return fallback;
  return fallback.map((f) => {
    const m = g.items.find((i) => i && i.platform === f.platform);
    return m ? shape(f, m) : f;
  });
}

/**
 * R1198: one of Pip's asks for ONE place, worked on the words that place has now. Null when no model answered:
 * the caller says so, and never falls back to template copy, since this is a suggestion the creator asked for.
 * Only the fields the ask may change come back changed (hashtags never touch the caption).
 */
export async function askPlatformCopy(
  story: string,
  platform: Platform,
  ask: PipAsk,
  current: { title: string; caption: string; description: string; hashtags: string },
  opts: GeminiOpts & { voice?: string } = {},
): Promise<PlatformCopy | null> {
  const rules = await captionRules();
  const { voice, ...rest } = opts;
  const yt = platform === "youtube";
  type Item = { title?: unknown; caption?: unknown; description?: unknown; hashtags?: unknown; why?: unknown };
  const raw = await gemini<Item | { items: Item[] }>(
    `${VOICE}${voice ?? ""}\n\n${enginePrompt(rules, [platform])}\n\nYou are editing ONE existing ${platform} caption on request. Never invent anything about the video that the creator's words do not say: no places, numbers, people or results that are not there.\nThe formulas and hooks above are shapes, never words to copy; it stays the creator's voice:\n${NATURAL_VOICE}`,
    `Creator's own words about the video: """${story}"""\nCurrent ${platform} copy:\n${yt ? `title: """${current.title}"""\ndescription: """${current.description}"""` : `caption: """${current.caption}"""`}\nhashtags: """${current.hashtags}"""\nRequest: ${PIP_ASK_RULE[ask]}\nLimit: ${PLATFORM_META[platform].name} allows ${PLATFORM_META[platform].captionLimit} characters; keep the ${yt ? "description" : "caption"} and its hashtags within that.\nReturn JSON {${yt ? '"title","description"' : '"caption"'},"hashtags": "#a #b","why": one short sentence saying what you changed}`,
    {
      ...rest,
      // R1540: the words this ask changes have to come back (the text ones first: a hashtag-only reply to "shorter" is not it).
      valid: (a) => {
        const it = (Array.isArray(a.items) ? a.items[0] : a) as Item | undefined;
        const want = ASK_KEYS[ask].filter((k) => (yt ? k !== "caption" : k !== "title" && k !== "description"));
        const words = want.filter((k) => k !== "hashtags");
        const need = words.length ? words : want;
        if (!need.some((k) => asText(it?.[k]))) return `no ${need.join(" or ")}`;
        // R1541: words the creator already has there are theirs; only what the model adds is checked.
        return guardVerdict(words.map((k) => asText(it?.[k])), { sources: [story, current.title, current.caption, current.description], voice });
      },
    },
  );
  const m: Item | undefined = raw && "items" in raw && Array.isArray(raw.items) ? raw.items[0] : (raw as Item | null) ?? undefined;
  if (!m) return null;
  const keys = ASK_KEYS[ask];
  const pick = (k: "title" | "caption" | "description", limit: number) => (keys.includes(k) ? asText(m[k]).slice(0, limit) || current[k] : current[k]);
  const next = {
    title: yt ? pick("title", 200) : current.title,
    caption: yt ? current.caption : pick("caption", 5000),
    description: yt ? pick("description", 5000) : current.description,
    // R1510: a rephrase brings hashtags to a place that has none; tags the place already has are kept.
    hashtags: keys.includes("hashtags") && !(ask === "rephrase" && current.hashtags.trim()) ? asTags(m.hashtags) || current.hashtags : current.hashtags,
  };
  const { copy } = polish(platform, next, rules);
  return { platform, title: yt ? copy.title : undefined, caption: copy.caption, description: yt ? copy.description : undefined, hashtags: copy.hashtags, note: asText(m.why).slice(0, 160) };
}

/** Any model value as plain text: arrays joined, objects dropped. */
export function asText(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(asText).filter(Boolean).join(" ");
  return "";
}

/** Hashtags as one "#a #b" string, whether the model sent a string, an array, or bare words. */
export function asTags(v: unknown): string {
  return asText(v)
    .split(/[\s,]+/)
    // \p{M}: Indic vowel signs are part of the word (#తెలుగు, #हिंदी), never stripped.
    .map((t) => t.replace(/^#+/, "").replace(/[^\p{L}\p{M}\p{N}_]/gu, ""))
    .filter(Boolean)
    .map((t) => `#${t}`)
    .slice(0, 30)
    .join(" ")
    .slice(0, 1000);
}
