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
  // R1607d: Telugu, Hindi and the other Indian scripts put the ending on the word ("అయిపోయింది", "అయిపోయాయి"): the
  // first five letters and signs stand for it, so a caption in fresh words still meets what was said.
  if (/^[\u0900-\u0DFF]+$/.test(s)) return [...s].length > 5 ? [...s].slice(0, 5).join("") : s;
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
/**
 * R1607d: Telugu (in its script and typed in English letters) and Hindi in Devanagari, so a reel that says "ఆరు వేల
 * నాలుగు వందలు" has 6400 and a caption may say ₹6400. Their small numbers are everyday words too ("ఒక" is "a",
 * "दो" is "give", "edu" is not always seven), so like the Hindi ones above they count only before an amount.
 */
const INDIAN_UNITS: Record<string, number> = {
  "ఒక": 1, "ఒకటి": 1, "రెండు": 2, "మూడు": 3, "నాలుగు": 4, "ఐదు": 5, "ఆరు": 6, "ఏడు": 7, "ఎనిమిది": 8, "తొమ్మిది": 9, "పది": 10,
  "ఒకటో": 1, "ఇరవై": 20, "ముప్పై": 30, "ముప్పా": 30, "యోకటి": 1, "నలభై": 40, "యాభై": 50, "అరవై": 60, "డెబ్బై": 70, "ఎనభై": 80, "తొంభై": 90,
  okka: 1, okati: 1, rendu: 2, moodu: 3, mudu: 3, nalugu: 4, naalugu: 4, aidu: 5, aidhu: 5, padhi: 10, aaru: 6, edu: 7, enimidi: 8, tommidi: 9, padi: 10, iravai: 20, muppai: 30, yabhai: 50,
  "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पांच": 5, "पाँच": 5, "छह": 6, "सात": 7, "आठ": 8, "नौ": 9, "दस": 10, "बीस": 20, "तीस": 30, "चालीस": 40, "पचास": 50,
};
const INDIAN_SCALES: Record<string, number> = {
  "వంద": 100, "వందల": 100, "వందలు": 100, "వెయ్యి": 1e3, "వేలు": 1e3, "వేల": 1e3, "లక్ష": 1e5, "లక్షల": 1e5, "లక్షలు": 1e5, "కోటి": 1e7, "కోట్లు": 1e7,
  vanda: 100, vandala: 100, vandalu: 100, veyyi: 1e3, velu: 1e3, vela: 1e3, laksha: 1e5, lakshalu: 1e5, koti: 1e7,
  "सौ": 100, "हज़ार": 1e3, "हजार": 1e3, "लाख": 1e5, "करोड़": 1e7, "करोड": 1e7,
};
const INDIAN_AMOUNT = ["రూపాయలు", "రూపాయి", "రూపాయల", "మంది", "రోజులు", "రోజుల", "గంట", "గంటలు", "గంటల", "గంటలకు", "గంటలకి", "గంటల్లో", "నిమిషం", "నిమిషాలు", "నిమిషాల", "నిమిషాలకి", "నిమిషాలకు", "నిమిషాల్లో", "తేదీ", "తేది", "తేదీన", "ganta", "gantalu", "gantala", "gantalaki", "gantalaku", "gantallo", "nimishalu", "nimishala", "nimishallo", "tedi", "tedhi", "rupayala", "rupayalu", "rupai", "mandi", "rojulu", "रुपये", "रुपए", "दिन", "लोग", "साल"];
const nfc = (w: string) => w.normalize("NFC");
const HINDI = new Set(["ek", "do", "teen", "char", "paanch", "das", "bees", "pachaas", ...Object.keys(INDIAN_UNITS).map(nfc)]);
const AMOUNT = new Set(["sau", "hazaar", "hazar", "lakh", "lac", "crore", "rupaye", "rupay", "rupees", "rupee", "rs", "din", "saal", "minute", "ghante", "log", ...Object.keys(INDIAN_SCALES).map(nfc), ...INDIAN_AMOUNT.map(nfc)]);
for (const [w, v] of Object.entries(INDIAN_UNITS)) UNITS[nfc(w)] = v;
const SCALES: Record<string, number> = { hundred: 100, sau: 100, thousand: 1e3, hazaar: 1e3, hazar: 1e3, lakh: 1e5, lac: 1e5, million: 1e6, crore: 1e7 };
for (const [w, v] of Object.entries(INDIAN_SCALES)) SCALES[nfc(w)] = v;
/** What a short or spoken scale after digits multiplies by: "10k", "5 lakh", "2 thousand". */
const SUFFIX: Record<string, number> = { k: 1e3, thousand: 1e3, hazaar: 1e3, hazar: 1e3, l: 1e5, lakh: 1e5, lac: 1e5, m: 1e6, million: 1e6, cr: 1e7, crore: 1e7 };
const DIGITS = /\d[\d,]*(?:\.\d+)?\s*(k|m|l|lakh|lac|cr|crore|thousand|million|hazaar|hazar)?\b/gi;

/**
 * R1622: Telugu 11 to 19 and 31, by how the word starts, since the ending changes with its use ("పదకొండు", "పదకొండికి",
 * "పదకొండింటికి") and the recogniser spells it loosely ("పదకుండు"). None of these is an everyday word for anything else.
 */
const TELUGU_TEENS: readonly [RegExp, number][] = [
  [/^పదక[ొుో]ండ|^padh?ak[ou]nd/u, 11],
  [/^పన్నె?ండ|^pann?end[uir]/u, 12],
  [/^పద(మూ|మూ)డ|^padh?am(oo|u)d/u, 13],
  [/^ప(ద్|ధ్|ద్ధ్|ద)నాలుగ|^padh?na+lug/u, 14],
  [/^పది?హే?ను|^padh?ihen/u, 15],
  [/^పదహార|^padh?aha+r/u, 16],
  [/^పదిహేడ|^padh?ihed/u, 17],
  [/^పద్దెనిమిద|^padh?dh?enimid/u, 18],
  [/^ప[ంన్]+[దత]ొమ్మిద|^pan[dt]h?ommidh?i/u, 19],
  [/^ముప్ప[^\s]{0,3}[ఒయగొో]*[కగ]టి/u, 31],
];
const teluguTeen = (w: string) => (w.length < 5 ? undefined : TELUGU_TEENS.find(([re]) => re.test(w))?.[1]);

/**
 * R1622: digits with a Telugu or Hindi scale after them ("23 వేలు", "23 వేలరూపాయలు", "5 लाख"): 23000 was said, so "23k" in
 * a caption is not invented.
 */
const DIGITS_INDIC = /(\d[\d,]*(?:\.\d+)?)\s*(వంద|వేల|వేలు|లక్ష|కోటి|కోట్ల|हज़ार|हजार|लाख|करोड़|करोड|सौ|velu\b|vela\b|lakshalu\b)/giu;
const indicAmounts = (text: string) => [...text.normalize("NFC").matchAll(DIGITS_INDIC)].map((m) => {
  const w = m[2].toLowerCase();
  const by = w === "కోట్ల" ? 1e7 : SCALES[nfc(w)];
  return by ? String(Math.round(parseFloat(m[1].replace(/,/g, "")) * by)) : "";
}).filter(Boolean);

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
  const words = text.toLowerCase().normalize("NFC").split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const teen = teluguTeen(w);
    if (teen) {
      flush();
      if (!runs) out.push(String(teen));
      cur = teen;
      open = true;
      continue;
    }
    // R1622: "ముప్పై ఒకటి" (thirty one) is one number: a tens word and the unit after it vouch for each other.
    const pair = (a: string | undefined, b: string | undefined) => !!a && !!b && HINDI.has(a) && HINDI.has(b) && UNITS[a] >= 20 && UNITS[b] < 10 && /[^a-z]/.test(a + b);
    if (HINDI.has(w) && !AMOUNT.has(words[i + 1] ?? "") && !pair(w, words[i + 1]) && !pair(words[i - 1], w)) {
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
  for (const n of indicAmounts(clean)) out.add(n);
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
  const nums = f.numbers.length ? `\nNumbers it really has: ${f.numbers.join(", ")}. No other number.` : /[\u0900-\u0DFF]/.test(f.terms.join("")) ? "\nNumbers: only ones really said or written above, never a new one." : "\nIt has no numbers: write none (no prices, percentages or counts).";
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
