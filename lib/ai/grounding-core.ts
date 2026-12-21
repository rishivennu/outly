/**
 * R1542: grounding. A caption is about THIS post: it uses a specific from what the creator said, showed or wrote, and
 * never brings a number nobody said (a price, a percentage, "3 tips" for a video with two). The specifics are pulled
 * from the post's own words and listed in the prompt; an answer that uses none of them, or invents a number, is
 * turned down inside the model race (soft, so the least bad answer is still used when every model misses).
 * Pure: no server-only, tested directly (tests/round-1541-cliche-grounding.test.ts).
 */

/** Words that say nothing about a post: English and the Hinglish fillers creators mix in. */
const STOP = new Set(
  (
    "a an the and or but so if then than that this these those there their they them its it's it is are was were be been being am " +
    "i me my mine we us our you your yours he she him her his hers to of in on at by for from with without about into onto over under " +
    "up down out off just very really much many more most some any all every each no not nor only own same too can could would should " +
    "will shall may might must do does did done doing have has had having get got gets make made makes like also even still yet again " +
    "here when where what which who whom whose why how one two three thing things stuff something anything everything nothing " +
    "video reel post caption today day time way lot lots guys everyone people know think want need see look watch let lets " +
    "hai hain ho tha thi the ka ki ke ko se me mein aur ye yeh wo woh kya nahi nahin toh bhi ek kar karo karna jo bas hi na"
  ).split(" "),
);

/** One spelling for a word's forms, so "editing", "edits" and "edit" meet. */
export function stem(w: string): string {
  let s = w.toLowerCase().replace(/['’]s$/, "");
  if (!/^[a-z]+$/.test(s)) return s;
  if (s.length > 5 && s.endsWith("ies")) s = s.slice(0, -3) + "y";
  else if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith("es")) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  return s;
}

const WORD = /[\p{L}\p{M}][\p{L}\p{M}\p{N}'’]*/gu;

/** The words of `text` worth matching: no fillers, no hashtags or @handles, Latin words 4+ letters, other scripts 2+. */
export function contentWords(text: string): string[] {
  const clean = text.replace(/(^|\s)[#@][\p{L}\p{N}_.]+/gu, " ").replace(/https?:\/\/\S+/g, " ");
  const out: string[] = [];
  for (const m of clean.matchAll(WORD)) {
    const w = m[0].toLowerCase().replace(/['’]+$/, "");
    if (STOP.has(w)) continue;
    const latin = /^[a-z'’]+$/.test(w);
    if (latin ? w.length < 4 : w.length < 2) continue;
    out.push(stem(w));
  }
  return out;
}

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  ek: 1, do: 2, teen: 3, char: 4, paanch: 5, das: 10, bees: 20, pachaas: 50,
};
/**
 * Hindi number words that are everyday English words too ("what do you do", "teen", "char-grilled", "bees"): a
 * number only when an amount follows ("do hazaar", "teen sau rupaye", "das din").
 */
const HINDI = new Set(["ek", "do", "teen", "char", "paanch", "das", "bees", "pachaas"]);
const AMOUNT = new Set(["sau", "hazaar", "hazar", "lakh", "lac", "crore", "rupaye", "rupay", "rupees", "rupee", "rs", "din", "saal", "minute", "ghante", "log"]);
const SCALES: Record<string, number> = { hundred: 100, sau: 100, thousand: 1e3, hazaar: 1e3, hazar: 1e3, lakh: 1e5, lac: 1e5, million: 1e6, crore: 1e7 };
/** What a short or spoken scale after digits multiplies by: "10k", "5 lakh", "2 thousand". */
const SUFFIX: Record<string, number> = { k: 1e3, thousand: 1e3, hazaar: 1e3, hazar: 1e3, l: 1e5, lakh: 1e5, lac: 1e5, m: 1e6, million: 1e6, cr: 1e7, crore: 1e7 };
const DIGITS = /\d[\d,]*(?:\.\d+)?\s*(k|m|l|lakh|lac|cr|crore|thousand|million|hazaar|hazar)?\b/gi;

/** One number written in digits: as written ("10k"), bare ("10") and its value ("10000"), so "2k" and "2,000" meet. */
function digitForms(raw: string): { shown: string; plain: string; value: string | null } {
  const n = raw.replace(/,/g, "").replace(/\s+/g, "").toLowerCase();
  const plain = n.replace(/[a-z]+$/, "");
  const mult = SUFFIX[n.slice(plain.length)];
  const value = mult && plain ? String(Math.round(parseFloat(plain) * mult)) : null;
  return { shown: n, plain, value };
}

/**
 * The numbers spelled out in `text`: each word ("two", "thousand") and each whole run ("two thousand five hundred" is
 * 2500); only the runs with `runs`.
 */
function spelledNumbers(text: string, runs = false): string[] {
  const out: string[] = [];
  let total = 0;
  let cur = 0;
  let open = false;
  const flush = () => {
    if (open) out.push(String(total + cur));
    total = 0;
    cur = 0;
    open = false;
  };
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (HINDI.has(w) && !AMOUNT.has(words[i + 1] ?? "")) {
      flush();
      continue;
    }
    if (w in UNITS) {
      const v = UNITS[w];
      // "twenty five" and "hundred and two" join; "two three" are two numbers.
      const joins = cur === 0 || (cur % 100 === 0 && v < 100) || (cur % 10 === 0 && cur % 100 !== 0 && v < 10);
      if (!joins) flush();
      if (!runs) out.push(String(v));
      cur += v;
      open = true;
    } else if (w in SCALES) {
      const s = SCALES[w];
      if (!runs) out.push(String(s));
      if (s === 100) cur = (cur || 1) * 100;
      else {
        total += (cur || 1) * s;
        cur = 0;
      }
      open = true;
    } else if (!(w === "and" && open)) flush();
  }
  flush();
  return out;
}

/**
 * The numbers in `text`, as digits ("3", "1500", "50", "10k" with its "10" and "10000"), spelled ones too when
 * `spelled` ("two thousand" is 2, 1000 and 2000); times and dates split.
 */
export function numbersOf(text: string, spelled = false): string[] {
  const clean = text.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ");
  const out = new Set<string>();
  for (const m of clean.matchAll(DIGITS)) {
    const f = digitForms(m[0]);
    out.add(f.shown);
    out.add(f.plain);
    if (f.value) out.add(f.value);
  }
  if (spelled) for (const n of spelledNumbers(clean)) out.add(n);
  return [...out].filter(Boolean);
}

export interface PostFacts {
  /** The most telling words of the post, most used first (names and things said more than once rise). */
  terms: string[];
  numbers: string[];
}

/** What the post itself says: the specifics a caption can use. `sources` are the creator's words, transcript, what was seen. */
export function factsOf(sources: readonly (string | null | undefined)[], max = 12): PostFacts {
  const text = sources.filter((s): s is string => !!s && !!s.trim()).join("\n");
  const count = new Map<string, number>();
  const shown = new Map<string, string>();
  for (const m of text.replace(/(^|\s)[#@][\p{L}\p{N}_.]+/gu, " ").matchAll(WORD)) {
    const raw = m[0].replace(/['’]+$/, "");
    const [w] = contentWords(raw);
    if (!w) continue;
    // A capitalised word mid-sentence is most likely a name (a place, brand or person): it counts double.
    const name = /^\p{Lu}/u.test(raw) && m.index! > 0 && !/[.!?\n]\s*$/.test(text.slice(Math.max(0, m.index! - 3), m.index!));
    count.set(w, (count.get(w) ?? 0) + (name ? 2 : 1));
    if (!shown.has(w)) shown.set(w, raw);
  }
  const terms = [...count.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([w]) => shown.get(w)!);
  // Listed the way the post wrote them ("10k", "5lakh"), so the writer is never pointed at a bare "10" for "10k"; amounts
  // said in words count too ("two thousand rupees" lists 2000), but not a lone "one".
  const clean = text.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ");
  const said = spelledNumbers(clean, true).filter((n) => Number(n) > 1);
  const numbers = [...new Set([...[...clean.matchAll(DIGITS)].map((m) => digitForms(m[0]).shown), ...said])];
  return { terms, numbers: numbers.filter(Boolean).slice(0, 8) };
}

/** The prompt block that points the writer at this post's specifics ("" when the post gave too little to list). */
export function factsBlock(f: PostFacts): string {
  if (f.terms.length < 2) return "";
  const nums = f.numbers.length ? `\nNumbers it really has: ${f.numbers.join(", ")}. No other number.` : "\nIt has no numbers: write none (no prices, percentages or counts).";
  return `\nSpecifics from THIS post (build on at least one of them, invent nothing else): ${f.terms.join(", ")}.${nums}`;
}

/** Below this many telling words the post says too little to check a caption against. */
const MIN_TERMS = 4;

/**
 * Why `copy` is not about this post, or null: a number none of the sources has, or (when the post says enough)
 * not one of its words. `copy` is every piece of text the answer would put on the post.
 */
export function groundingProblem(copy: readonly string[], sources: readonly (string | null | undefined)[]): string | null {
  const src = sources.filter((s): s is string => !!s && !!s.trim()).join("\n");
  const text = copy.filter(Boolean).join("\n");
  if (!src.trim() || !text.trim()) return null;
  const have = new Set(numbersOf(src, true));
  // A number in the copy is the post's when the post has it in any form: "₹2,000" for "two thousand", "2k" for "2000".
  for (const m of text.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ").matchAll(DIGITS)) {
    const f = digitForms(m[0]);
    if (!f.plain) continue;
    // "10k" is ten thousand: the post's "10 plates" does not make it true. A bare number may match a "10k" there.
    if (f.value ? have.has(f.value) || have.has(f.shown) : have.has(f.plain)) continue;
    return `invented number ${f.value ?? f.plain}`;
  }
  const words = new Set(contentWords(src));
  if (words.size < MIN_TERMS) return null;
  return contentWords(text).some((w) => words.has(w)) ? null : "nothing from this post in it";
}
