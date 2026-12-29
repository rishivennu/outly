/**
 * R1541: the cliche guard. Generic AI copy ("Ready to level up?", "Zero chaos", "game-changer") reads the same on
 * every creator's post, so captions that use it are turned down inside the model race (a soft verdict, see
 * lib/ai/llm.ts) and the next model is asked; when every model writes one, the least bad answer is still used.
 * The same list goes into the system prompts, so most models never write them at all.
 * A phrase the creator used themselves (in their story, transcript or own captions) is never flagged: it is theirs.
 * Pure: no server-only, tested directly (tests/round-1541-cliche-grounding.test.ts).
 */

export interface Cliche {
  /** Shown in the prompt and in the admin quality page. */
  label: string;
  re: RegExp;
}

const c = (label: string, re: RegExp): Cliche => ({ label, re });

export const CLICHES: readonly Cliche[] = [
  c("Ready to ...?", /(^|[.!?\n]\s*)(are you )?ready to\b[^.!?\n]{0,60}\?/im),
  c("zero chaos", /\b(zero|no more) (chaos|stress|hassle)\b/i),
  c("game-changer", /\bgame[\s-]?chang(er|ers|ing)\b/i),
  // R1622: a real door, phone or lock is not the cliche ("the owner unlocked the door").
  c("unlock", /\bunlock(s|ing|ed)?\b(?!(?:\s+[\w']+){0,2}\s+(?:doors?|gates?|rooms?|house|car|bikes?|phones?|screens?|locks?|safe|lockers?)\b)/i),
  c("unleash", /\bunleash(es|ing|ed)?\b/i),
  c("elevate", /\belevat(e|es|ing)\b/i),
  c("level up", /\blevel(ing|ling)?[\s-]up\b/i),
  c("next level", /\bnext[\s-]level\b/i),
  c("supercharge", /\bsupercharg(e|es|ed|ing)\b/i),
  c("skyrocket", /\bskyrocket(s|ing|ed)?\b/i),
  c("stop wasting time", /\bstop wasting (your )?(time|hours|money)\b/i),
  c("let's dive in", /\b(let'?s|let us) (dive|jump|get) (in|into)\b|\bdeep[\s-]dive\b|\bdive (deep|right) in(to)?\b/i),
  c("delve", /\bdelv(e|es|ing)\b/i),
  c("in today's fast-paced world", /\bin (today'?s|this) (fast[\s-]paced|digital|modern|busy) (world|age|era)\b/i),
  c("in a world where", /\b(in a world where|imagine a world)\b/i),
  c("look no further", /\blook no further\b/i),
  c("say goodbye to", /\bsay (goodbye|bye) to\b/i),
  c("it's time to", /(^|[.!?\n]\s*)it'?s (time|high time) to\b/im),
  c("you won't believe", /\byou won'?t believe\b/i),
  c("transform your", /\btransform(s|ing)? your\b/i),
  c("revolutionise", /\brevolutioni[sz](e|es|ing|ed)\b/i),
  c("seamless", /\bseamless(ly)?\b/i),
  c("effortless", /\beffortless(ly)?\b/i),
  c("must-see", /\bmust[\s-](see|watch|have|try)\b/i),
  c("don't miss out", /\bdon'?t miss (out|this)\b/i),
  c("stay tuned", /\bstay tuned\b/i),
  c("buckle up", /\bbuckle up\b/i),
  c("harness the power", /\b(harness|unlock) the power\b/i),
  c("embark on", /\bembark(s|ing)? on\b/i),
  c("whether you're a ... or a ...", /\bwhether you'?re an? [\w-]+( [\w-]+)? or an?\b/i),
  c("like a pro", /\blike a pro\b/i),
  c("cutting-edge", /\b(cutting[\s-]edge|state[\s-]of[\s-]the[\s-]art)\b/i),
  c("a testament to", /\b(a testament to|tapestry|in the realm of)\b/i),
  c("kickstart", /\bkick[\s-]?start(s|ing|ed)?\b/i),
  c("the ultimate guide", /\bthe ultimate (guide|hack|secret)\b/i),
];

/** A plain phrase as a whole-word, case-blind pattern (an empty or one-letter phrase matches nothing). */
function phraseRe(p: string): RegExp | null {
  const t = p.trim().replace(/\s+/g, " ");
  if (t.length < 2) return null;
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}(?=$|[^\\p{L}\\p{N}])`, "iu");
}

/**
 * The cliches (and the creator's own never-say phrases, `avoid`) in `text`, by label, each once.
 * `own`: the creator's words for this post; a phrase that is in them too is theirs, so never counted.
 */
export function clicheHits(text: string, avoid: readonly string[] = [], own: readonly string[] = []): string[] {
  const mine = own.join("\n");
  const out = new Set<string>();
  for (const k of CLICHES) if (k.re.test(text) && !k.re.test(mine)) out.add(k.label);
  for (const p of avoid) {
    const re = phraseRe(p);
    if (re && re.test(text) && !re.test(mine)) out.add(p.trim());
  }
  return [...out];
}

/** Marks the creator's never-say line inside the voice note, so the guard reads the same list the model was told. */
export const AVOID_PREFIX = "Never use these words or phrases (this creator turned them down):";

/** The line for the voice note; empty without phrases. Quotes keep phrases with commas or semicolons whole. */
export function avoidLine(phrases: readonly string[]): string {
  const list = [...new Set(phrases.map((p) => p.trim().replace(/"/g, "'")).filter((p) => p.length >= 2))].slice(0, 30);
  return list.length ? `${AVOID_PREFIX} ${list.map((p) => `"${p}"`).join(", ")}.` : "";
}

/** The phrases avoidLine put in a voice note (none when it has no such line). */
export function avoidFrom(voice: string | null | undefined): string[] {
  if (!voice) return [];
  const at = voice.indexOf(AVOID_PREFIX);
  if (at < 0) return [];
  const line = voice.slice(at + AVOID_PREFIX.length).split("\n")[0];
  return [...line.matchAll(/"([^"\n]{2,80})"/g)].map((m) => m[1]);
}

/** The rule for every caption writer's system prompt. */
export const CLICHE_RULE = `Never write generic AI copy. Banned: ${CLICHES.slice(0, 24)
  .map((k) => `"${k.label}"`)
  .join(", ")}, and anything like them. Say the specific thing this post is about instead, in plain words a person would text a friend.`;
