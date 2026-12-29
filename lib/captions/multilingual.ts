import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../http";
import { PLATFORM_META, type Platform } from "../domain";
import { asTags, asText, gemini, type GeminiOpts } from "../ai/creative";
import { guardVerdict } from "../ai/caption-guard-core";
import type { Verdict } from "../ai/llm-core";
import { CLICHE_RULE } from "../ai/cliche-core";
import { copiesSpeech, NATURAL_VOICE, SPOKEN_REGISTER, TAGS_RULE, TRANSCRIPT_RULE, transliterated } from "../ai/natural-voice";
import { captionRules } from "../ai/engine-store";
import { factsBlock, factsOf } from "../ai/grounding-core";
import { redoPrompt, type Redo } from "../ai/redo-core";
import { sameCaption } from "../ai/video-caption";
import { transcribeWav } from "../ai/transcribe";
import { entitlements } from "../billing/entitlements";
import { activeAiGrant } from "../ai/entitlements";
import { assertBudget, recordCost } from "../subscriptions/costs";
import { utcDay } from "../ai-quota";
import { isLatinKey, langKey, languageName, LANG_RE } from "./languages";
import {
  cleanTags,
  DEFAULT_PLAN,
  detectLanguage,
  heardFor,
  isIndic,
  isPlanMode,
  letterShares,
  mainLanguage,
  MERGED_MAX,
  mergeKey,
  mergeTags,
  nativeScript,
  parseDetection,
  readsAsEnglish,
  splitStory,
  strayTenglish,
  versionProblem,
  VERSION_MIN,
  type CaptionPlan,
  type Detection,
  type Merged,
  type Version,
} from "./multilingual-core";

/**
 * R1600: the shared multilingual caption service, server half. Every function works without a browser (from a stored
 * transcript, Media.analysis, a ClipTranscript or the post's own words), so Batch, Clipper, the Editor, scheduled posts,
 * the planner and the Agent call the same code in R1602. The pure half is ./multilingual-core.ts.
 */

/** R1607: a version's key ("te", "te-Latn" for Tenglish). */
const base = (c: string | null | undefined) => langKey(c ?? "");
const bare = (c: string | null | undefined) => base(c).split("-")[0] ?? "";
const tidy = (s: string) => s.replace(/\s*[\u2014\u2013]\s*/g, ", ").replace(/[ \t]+\n/g, "\n").trim();

/* ---------------- writing the versions ---------------- */

export interface VersionsInput {
  /** Every version to write, main language first ("te", "en"). */
  languages: string[];
  /** How the main language is written: "latin" for romanised speech (Hinglish). */
  script?: "native" | "latin";
  /** What the video is about: what is said in it, what was seen, the creator's own story. */
  sources: { transcript?: string | null; seen?: string | null; story?: string | null };
  /** Versions already written (the watch's caption, the creator's edit): context, never rewritten. */
  keep?: Version[];
  platform?: Platform | null;
  /** Regenerate: the version the creator turned down, and why. */
  redo?: Redo | null;
  voice?: string;
  /** R1607: also write the one mixed caption from all the versions, in the same answer (no second request). */
  merge?: { room?: number } | null;
}
export interface VersionsResult {
  versions: Version[];
  /** Every version's tags merged, repeats across languages counted once. */
  tags: string[];
  model: string | null;
  /** R1607: the one mixed caption, when asked for and it came out right (else absent: the versions stand). */
  merged?: Merged;
}

export const SOURCE_MAX = 6000;
const BUDGET_MS = 50_000;

const SYSTEM = `You write the caption a short-form video creator posts with their video, in more than one language.
Write every version fresh from what is said and shown, the way a creator who speaks that language would post it. Never translate one version from another, word for word or line by line, and that includes the English one.
The video's own language keeps the way the speaker talks: English words they mix in stay, and it is written in that language's script (or in English letters when asked).
The English version reacts to the same moment with the same meaning and tone, written for people who scroll in English.
${SPOKEN_REGISTER}
${TRANSCRIPT_RULE}
React to the point of the video (the joke, the twist, the surprise or the feeling); never retell the plot or describe frames or scenes.
Use only what is really said or shown. Never invent names, relationships, places, numbers, prices, dates, products or claims, and never promise a link, a discount or a giveaway.
No em dashes. No hashtags inside a caption: each version has its own hashtags field. ${TAGS_RULE}
${NATURAL_VOICE}
${CLICHE_RULE}`;

/**
 * R1607: how Tenglish is written, for every prompt that asks for it. R1622: spellings only, no example sentence: a
 * model copied the old one word for word into a caption that was then scheduled.
 */
export const TENGLISH_RULE =
  "Tenglish is Telugu typed in English letters, the way Telugu creators type on Instagram and YouTube (spellings like raatri, chala, vachindi, ayyindi). Telugu words are spelled the way people type them, English words stay English, no Telugu script, no accents or diacritics, never a word-for-word translation of an English caption. Next to a Telugu-script version it is its own caption, with its own opening line and wording: never the Telugu one written out in English letters.";

const scriptLine = (lang: string, script: "native" | "latin") => {
  const name = languageName(lang);
  if (bare(lang) === "en") return `"${lang}": English`;
  if (bare(lang) === "te" && (script === "latin" || isLatinKey(lang))) return `"${lang}": Tenglish (Telugu in English letters, no Telugu script)`;
  if (script === "latin" || isLatinKey(lang)) return `"${lang}": ${languageName(bare(lang))}, written in English letters the way the speaker types it`;
  return `"${lang}": ${name}${nativeScript(lang) ? `, in ${nativeScript(lang)} script` : ""}`;
};

/** R1622: any caption here in an Indian language (Tenglish too), with the switch on: Gemini's light models write first. */
const indicFirst = (langs: readonly string[]) => env.INDIC_CAPTIONS_FIRST === "gemini" && langs.some((l) => isIndic(bare(l)));

/** Creator and transcript text sits inside """ fences: an inner """ would close the fence early (redo-core does the same). */
const fence = (t: string | null | undefined) => (t ?? "").trim().replace(/"""/g, "'");

/**
 * R1622: the language the video is really in. The first version asked for is usually it, but a creator can ask for
 * English first for a Telugu video; the prompt then said "The video is in English" over Telugu words.
 */
export function spokenIn(main: string, heard: string): string {
  if (!heard.trim()) return main;
  const d = detectLanguage([{ text: heard, language: bare(main) }]);
  return d.status === "ok" && d.script === "native" && nativeScript(d.language) !== "Latin" && d.language !== bare(main) ? d.language : main;
}

export function versionsPrompt(input: VersionsInput, write: string[]): string {
  const main = input.languages[0] ?? "en";
  const s = input.sources;
  const heard = fence(s.transcript).slice(0, SOURCE_MAX);
  const story = fence(s.story).slice(0, SOURCE_MAX);
  const seen = (s.seen ?? "").trim().slice(0, 600);
  const keep = (input.keep ?? []).filter((v) => v.text.trim());
  const where = input.platform ? `\nIt is for ${PLATFORM_META[input.platform].name}: keep each caption well under ${PLATFORM_META[input.platform].captionLimit} characters.` : "\nKeep each caption short and natural, about 40 to 220 characters.";
  const all = [...new Set([...input.languages.map(base), ...write.map(base)])];
  const tenglish = all.some((l) => bare(l) === "te" && (isLatinKey(l) || (l === base(main) && input.script === "latin")));
  const merge = input.merge
    ? `\nAlso write "merged": ONE caption that mixes ${all.map((l) => languageName(l)).join(" and ")} naturally, the way a bilingual creator posts it (not one version after the other, not a translation pair), in the same voice, under ${mergeRoom(input.merge.room)} characters, no hashtags inside it, and its own "hashtags" field (3 to 6 tags, each once).`
    : "";
  const parts = [
    `The video is in ${languageName(spokenIn(main, heard))}. Write these caption versions:\n${write.map((l) => "- " + scriptLine(l, base(l) === base(main) ? (input.script ?? "native") : "native")).join("\n")}${tenglish ? `\n${TENGLISH_RULE}` : ""}`,
    heard ? `What is said in it, in order:\n"""\n${heard}\n"""` : "",
    seen ? `What the video shows: ${seen}` : "",
    story ? `The creator's caption for it:\n"""\n${story}\n"""` : "",
    keep.length ? `Already written (do not rewrite these; the new versions react to the same moment in their own words, never these lines translated or written out in another script):\n${keep.map((v) => `[${v.lang}] ${fence(v.text)}`).join("\n")}` : "",
    factsBlock(factsOf([heard, story, ...keep.map((v) => v.text)])),
  ].filter(Boolean);
  return `${parts.join("\n\n")}${where}${merge}${redoPrompt(input.redo)}

Answer in JSON only, "lang" exactly as listed above:
{"versions": [{"lang": string, "caption": string, "hashtags": string}]${input.merge ? `, "merged": {"caption": string, "hashtags": string}` : ""}}`;
}

/** R1607: the room a mixed caption is written for: the shortest place it goes, never more than 1000 characters. */
const mergeRoom = (room?: number) => Math.max(140, Math.min(1000, room ?? 600));

/**
 * R1607: the versions an answer holds for the keys asked: the exact key first, then a version in the same language
 * the answer named without the script ("te" for "te-Latn"), when that one was not asked for itself.
 */
export function matchVersions(got: readonly Version[], keys: readonly string[]): Map<string, Version> {
  const out = new Map<string, Version>();
  const used = new Set<Version>();
  for (const k of keys) {
    const v = got.find((x) => x.lang === base(k));
    if (v) out.set(base(k), v), used.add(v);
  }
  for (const k of keys) {
    if (out.has(base(k))) continue;
    const v = got.find((x) => !used.has(x) && bare(x.lang) === bare(k) && !keys.some((o) => base(o) === x.lang));
    if (v) out.set(base(k), { ...v, lang: base(k) }), used.add(v);
  }
  return out;
}

/** The mixed caption in an answer: {"merged": {"caption", "hashtags"}} or {"merged": "text"}. */
export function readMerged(a: Record<string, unknown>): { text: string; tags: string } | null {
  const m = a.merged;
  const o = typeof m === "string" ? { caption: m } : m && typeof m === "object" && !Array.isArray(m) ? (m as Record<string, unknown>) : null;
  if (!o) return null;
  const split = splitStory(asText(o.caption) || asText(o.text));
  const text = tidy(split.text).replace(/(^|\s)#[\p{L}\p{N}\p{M}_]+/gu, "$1").replace(/[ \t]{2,}/g, " ").trim();
  return text ? { text, tags: [asTags(o.hashtags), split.tags].filter(Boolean).join(" ") } : null;
}

/**
 * R1607: why a mixed caption can't be used, or null. It must be really mixed: every script the versions are written in
 * is in it (Telugu letters and English letters), Tenglish words when a Tenglish version went in, and it is not just
 * one of the versions or the versions stacked.
 */
export function mergedProblem(text: string, versions: readonly Version[], room?: number): string | null {
  const t = (text ?? "").trim();
  if ([...t].length < VERSION_MIN) return "merged caption too short";
  if ([...t].length > mergeRoom(room) + 40) return "merged caption too long";
  const shares = letterShares(t);
  for (const v of versions) {
    const s = isLatinKey(base(v.lang)) ? "Latin" : nativeScript(v.lang);
    if (s && (shares[s] ?? 0) < 0.1) return `merged caption has no ${languageName(v.lang)}`;
    if (bare(v.lang) === "te" && isLatinKey(base(v.lang)) && [t, ...t.split(/[.!?\n]+/)].every((x) => readsAsEnglish((x.match(/[A-Za-z][A-Za-z\s,.!?']*/g) ?? []).join(" ")))) return "merged caption has no Tenglish";
  }
  const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  if (versions.some((v) => flat(v.text) === flat(t))) return "merged caption is one version";
  if (versions.length > 1 && versions.every((v) => flat(t).includes(flat(v.text)))) return "merged caption is the versions stacked";
  return null;
}

function mergedOf(a: Record<string, unknown> | null, versions: readonly Version[], room: number | undefined, rules: Awaited<ReturnType<typeof captionRules>>): Merged | undefined {
  const m = a ? readMerged(a) : null;
  if (!m || mergedProblem(m.text, versions, room)) return undefined;
  const tags = mergeTags([m.tags, ...versions.map((v) => v.tags ?? "")], rules).slice(0, 8).join(" ");
  return { text: m.text.slice(0, MERGED_MAX), tags, key: mergeKey(versions) };
}

/** The versions in a model answer: {"versions": [...]}, a bare array, or {"te": {...}}. */
export function readVersions(a: Record<string, unknown>): Version[] {
  const list = Array.isArray(a.versions) ? a.versions : Array.isArray(a.items) ? a.items : Object.entries(a).filter(([k, v]) => LANG_RE.test(k) && v && typeof v === "object").map(([k, v]) => ({ lang: k, ...(v as object) }));
  const out: Version[] = [];
  for (const m of list) {
    if (!m || typeof m !== "object") continue;
    const o = m as Record<string, unknown>;
    const lang = base(asText(o.lang) || asText(o.language));
    if (!lang || out.some((v) => v.lang === lang)) continue;
    const split = splitStory(asText(o.caption) || asText(o.text));
    out.push({ lang, text: tidy(split.text), tags: [asTags(o.hashtags), split.tags].filter(Boolean).join(" ") });
  }
  return out;
}

/**
 * R1622: the usable versions seen so far, whichever model wrote them, by language. One bad version (English for the
 * Tenglish one) used to throw the good ones next to it away, and three models in a row then answered with nothing.
 * `clean`: it also passed the cliche and grounding guard.
 */
export type VersionBank = Map<string, { v: Version; clean: boolean }>;

/** Why an answer can't be used: a version missing, too short or in the wrong script; then the cliche/grounding guard. */
export function versionsVerdict(write: { lang: string; script: "native" | "latin" }[], sources: readonly (string | null | undefined)[], voice?: string, previous?: string, kept: readonly Version[] = [], bank: VersionBank = new Map()) {
  return (a: Record<string, unknown>): Verdict => {
    const own = sources.filter((s): s is string => !!s && !!s.trim());
    const answer = matchVersions(readVersions(a), write.map((w) => w.lang));
    const got = new Map<string, Version>();
    let missing: Verdict = null;
    for (const w of write) {
      const k = base(w.lang);
      const v = answer.get(k);
      const problem: Verdict = !v ? `no ${w.lang} caption` : (versionProblem(w.lang, v.text, w.script) ?? (copiesSpeech(v.text, sources[0]) ? { why: `the ${w.lang} caption is the transcript copied out`, soft: true } : null));
      const was = bank.get(k);
      if (v && !problem) {
        if (previous && sameCaption(v.text, previous)) {
          if (!was) bank.set(k, { v, clean: false }); // still the last resort, as before
          return { why: "same caption again", soft: true, keep: true };
        }
        const clean = !strayTenglish(k, v.text) && !guardVerdict([v.text], { sources: own, voice, ground: own.length > 0 });
        // This answer's own version, unless it has a fault an earlier one does not.
        if (clean || !was?.clean) bank.set(k, { v, clean });
      }
      const use = bank.get(k);
      if (use) got.set(k, use.v);
      else missing ??= problem;
    }
    if (missing) return missing;
    // R1607d: a Tenglish version that is the Telugu one in English letters is the same caption twice, not two.
    const all = [...kept.map((v) => ({ lang: base(v.lang), text: v.text, mine: false })), ...[...got.entries()].map(([lang, v]) => ({ lang, text: v.text, mine: true }))];
    for (const l of all.filter((v) => isLatinKey(v.lang))) {
      const n = all.find((v) => !isLatinKey(v.lang) && bare(v.lang) === bare(l.lang) && (v.mine || l.mine));
      if (n && transliterated(n.text, l.text)) return { why: `the ${l.lang} caption is the ${n.lang} one in English letters`, soft: true, keep: true };
    }
    for (const [k, v] of got) if (strayTenglish(k, v.text)) return { why: `the ${k} caption has Telugu words in English letters`, soft: true, keep: true };
    return guardVerdict([...got.values()].map((v) => v.text), { sources: own, voice, ground: own.length > 0 });
  };
}

/**
 * ONE model call writes every missing version natively. A version in the wrong script, missing or too short is turned
 * down inside the model race (the next model is asked, nothing is cached); one more ask, uncached, when time is left.
 * R1622: the good versions of a turned-down answer are kept, so the next model only has to get the missing one right,
 * and the second ask names only what is still missing. Null when a version never came right: never half a pair.
 */
export async function generateVersions(input: VersionsInput, opts: GeminiOpts = {}): Promise<VersionsResult | null> {
  const langs = [...new Set(input.languages.map(base).filter(Boolean))];
  if (!langs.length) return null;
  const main = langs[0]!;
  // R1607b: an English translation "heard" for a Telugu video is not what was said: the writers never see it.
  input = { ...input, sources: { ...input.sources, transcript: heardFor(main, input.sources.transcript) } };
  const kept = (input.keep ?? []).filter((v) => v.text.trim() && langs.includes(base(v.lang)));
  const write = langs.filter((l) => !kept.some((v) => base(v.lang) === l));
  if (!write.length) return null;
  const want = write.map((lang) => ({ lang, script: lang === main ? (input.script ?? "native") : ("native" as const) }));
  const sources = [input.sources.transcript, input.sources.story, ...kept.map((v) => v.text)];
  const bank: VersionBank = new Map();
  const began = Date.now();
  const left = (most: number) => Math.min(most, opts.timeoutMs ?? most, BUDGET_MS - (Date.now() - began));
  let model: string | null = null;
  // Everything asked for is still checked together; `todo` is only what the prompt asks the model to write.
  const valid = versionsVerdict(want, sources, input.voice, input.redo?.previous, kept, bank);
  const ask = (again: boolean) => {
    const todo = again ? write.filter((l) => !bank.get(l)?.clean) : write;
    const ready = todo.length && todo.length < write.length ? write.filter((l) => bank.get(l)?.clean).map((l) => bank.get(l)!.v) : [];
    return gemini<Record<string, unknown>>(SYSTEM + (input.voice ?? ""), versionsPrompt({ ...input, keep: [...kept, ...ready] }, ready.length ? todo : write) + (again ? "\nEvery version listed must be there, in its own script." : ""), {
      temperature: input.redo ? 0.9 : 0.7,
      geminiFirst: indicFirst(langs),
      skipFast: langs.some((l) => isIndic(bare(l))),
      ...opts,
      timeoutMs: left(25_000),
      valid,
      onModel: (m) => {
        model = m;
        opts.onModel?.(m);
      },
      // A retry is never answered from the cache.
      ...(again || input.redo ? { cacheKey: undefined } : {}),
    });
  };
  let a = await ask(false);
  const short = () => write.some((l) => !bank.has(l));
  if (!a && short() && !opts.signal?.aborted && left(25_000) >= 8_000) a = await ask(true);
  // The answer the race settled on goes first: its own good versions over a later, turned-down model's.
  if (a) valid(a);
  // Versions that came right in different answers count too, also when the last model asked failed or ran out of time.
  if (short() || (!a && opts.signal?.aborted)) return null;
  const rules = await captionRules();
  const versions = write.map((l) => {
    const v = bank.get(l)!.v;
    return { lang: l, text: v.text, tags: cleanTags(v.tags ?? "", rules).slice(0, 8).join(" ") };
  });
  const ordered = langs.map((l) => versions.find((v) => v.lang === l) ?? kept.find((v) => base(v.lang) === l)).filter((v): v is Version => !!v);
  // R1607: the mixed caption rode in the same answer; a bad one is dropped and the versions still stand.
  const merged = a && input.merge && ordered.length > 1 ? mergedOf(a, ordered, input.merge.room, rules) : undefined;
  return { versions, tags: mergeTags(ordered.map((v) => v.tags ?? ""), rules), model, ...(merged ? { merged } : {}) };
}

/* ---------------- R1607: Combine = one AI-written mixed caption ---------------- */

const MERGE_SYSTEM = `You write the ONE caption a bilingual short-form video creator posts with their video, mixing their languages the way they really talk and type.
Never put one version after the other and never pair a sentence with its translation: one natural caption where both languages flow together, each line reading well to someone who speaks both.
Keep the meaning, the point and the tone of the versions given. Use only what is in them or in what is said in the video: never invent names, places, numbers, prices, dates, products or claims, and never promise a link, a discount or a giveaway.
No em dashes. No hashtags inside the caption: put the tags in the hashtags field, each once. ${TAGS_RULE}
${NATURAL_VOICE}
${CLICHE_RULE}`;

export function mergePrompt(versions: readonly Version[], sources: VersionsInput["sources"], room?: number): string {
  const heard = fence(sources.transcript).slice(0, SOURCE_MAX);
  const tenglish = versions.some((v) => bare(v.lang) === "te" && isLatinKey(base(v.lang)));
  return [
    `Mix these caption versions into one caption (${versions.map((v) => languageName(v.lang)).join(" + ")}):\n${versions.map((v) => `[${base(v.lang)}: ${scriptLine(v.lang, "native").replace(/^"[^"]+": /, "")}]\n"""\n${fence(v.text)}\n"""`).join("\n")}`,
    tenglish ? TENGLISH_RULE : "",
    heard ? `What is said in the video:\n"""\n${heard}\n"""` : "",
    factsBlock(factsOf([heard, ...versions.map((v) => v.text)])),
    `Keep it under ${mergeRoom(room)} characters.\n\nAnswer in JSON only:\n{"merged": {"caption": string, "hashtags": string}}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * R1607: Combine. ONE model call turns the versions into one natural mixed caption (the creator's voice and rules in
 * `voice`), turned down inside the race when it is not really mixed, too long, or a stack. Null when nothing usable came.
 */
export async function mergeVersions(input: { versions: Version[]; sources?: VersionsInput["sources"]; voice?: string; room?: number }, opts: GeminiOpts = {}): Promise<Merged | null> {
  const vs = input.versions.filter((v) => v.text.trim()).map((v) => ({ ...v, lang: base(v.lang) }));
  if (vs.length < 2) return null;
  const sources = { ...(input.sources ?? {}), transcript: heardFor(vs[0]!.lang, input.sources?.transcript) };
  const own = [sources.transcript, sources.story, ...vs.map((v) => v.text)].filter((s): s is string => !!s && !!s.trim());
  const valid = (a: Record<string, unknown>): Verdict => {
    const m = readMerged(a);
    if (!m) return "no merged caption";
    const bad = mergedProblem(m.text, vs, input.room);
    if (bad) return bad;
    return guardVerdict([m.text], { sources: own, voice: input.voice, ground: true });
  };
  const began = Date.now();
  const left = () => Math.min(25_000, opts.timeoutMs ?? 25_000, BUDGET_MS - (Date.now() - began));
  const ask = (again: boolean) =>
    gemini<Record<string, unknown>>(MERGE_SYSTEM + (input.voice ?? ""), mergePrompt(vs, sources, input.room) + (again ? "\nBoth languages must be in the one caption, mixed, not stacked." : ""), {
      temperature: 0.7,
      geminiFirst: indicFirst(vs.map((v) => v.lang)),
      skipFast: vs.some((v) => isIndic(bare(v.lang))),
      ...opts,
      timeoutMs: left(),
      valid,
      ...(again ? { cacheKey: undefined } : {}),
    });
  let a = await ask(false);
  if (!a && !opts.signal?.aborted && left() >= 8_000) a = await ask(true);
  if (!a) return null;
  return mergedOf(a, vs, input.room, await captionRules()) ?? null;
}

/** Rewrites ONE version, the others given as context so the meaning stays the same. */
export function regenerateVersion(version: { lang: string; script?: "native" | "latin"; previous?: string; reason?: Redo["reason"] }, others: Version[], input: Omit<VersionsInput, "languages" | "keep" | "redo" | "script">, opts: GeminiOpts = {}) {
  const prev = version.previous?.trim();
  return generateVersions(
    { ...input, languages: [version.lang], script: version.script, keep: others.filter((v) => base(v.lang) !== base(version.lang)), redo: prev ? { previous: prev, reason: version.reason ?? null } : null },
    opts,
  );
}

/* ---------------- the automatic pair rides on the watch's charge ---------------- */

/** How long a watch's ticket for the follow-up versions call stays good. */
export const TICKET_MS = 10 * 60_000;
export const TICKET_FEATURE = "caption-pair";

const sign = (body: string) => createHmac("sha256", env.AUTH_SECRET).update(`r1600-pair|${body}`).digest("base64url");

/**
 * The watch (video-caption) just paid for this video's caption: the call that writes the other version(s) right after
 * it is part of the same caption and costs nothing. Bound to the user and the draft, good once, for TICKET_MS.
 */
export function captionTicket(userId: string, ref: string, now = Date.now()): string {
  const exp = now + TICKET_MS;
  const nonce = randomBytes(9).toString("base64url");
  return `${exp}.${nonce}.${sign(`${userId}|${ref}|${exp}|${nonce}`)}`;
}

/** True once for a good ticket; a forged, expired, foreign or already used one is false (the call is then charged). */
export async function redeemTicket(userId: string, ref: string, ticket: string | null | undefined, now = new Date()): Promise<boolean> {
  const [expS, nonce, sig] = (ticket ?? "").split(".");
  const exp = Number(expS);
  if (!nonce || !sig || !Number.isFinite(exp) || exp < now.getTime() || exp > now.getTime() + TICKET_MS) return false;
  const want = Buffer.from(sign(`${userId}|${ref}|${exp}|${nonce}`));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
  try {
    await db.featureUse.create({ data: { userId, feature: TICKET_FEATURE, period: utcDay(new Date(exp)), ref: nonce } });
    return true;
  } catch {
    return false; // used already
  }
}

/* ---------------- the language cache on Media.analysis ---------------- */

export interface LanguageEntry {
  det: Detection;
  /** What was heard (the probe's text), for the writers. */
  heard: string;
  at: string;
  corrected?: boolean;
  /** R1607b: the saved words were a translation (dropped from `heard`): the audio probe hears the file again, once. */
  stale?: boolean;
  /** R1607b: heard again after a stale entry, so it is never re-heard a second time. */
  reheard?: boolean;
}
export const HEARD_MAX = 2000;

const readJson = (raw: string | null | undefined): Record<string, unknown> => {
  try {
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export function languageEntry(analysis: string | null | undefined): LanguageEntry | null {
  const l = readJson(analysis).language as Record<string, unknown> | undefined;
  const det = parseDetection(l?.det);
  if (!l || !det) return null;
  const raw = typeof l.heard === "string" ? l.heard.slice(0, HEARD_MAX) : "";
  const heard = heardFor(mainLanguage(det), raw);
  const stale = !!raw.trim() && !heard && l.reheard !== true;
  return { det, heard, at: typeof l.at === "string" ? l.at : "", ...(l.corrected === true ? { corrected: true } : {}), ...(stale ? { stale: true } : {}), ...(l.reheard === true ? { reheard: true } : {}) };
}

/** Saves the language beside whatever else the analysis holds (the agent's story, seen): merged, never overwritten. */
export async function saveLanguage(ownerId: string, mediaId: string, det: Detection, heard: string, corrected = false, reheard = false) {
  const m = await db.media.findFirst({ where: { id: mediaId, userId: ownerId }, select: { analysis: true } });
  if (!m) return null;
  const was = readJson(m.analysis);
  const entry: LanguageEntry = { det, heard: heard.slice(0, HEARD_MAX), at: new Date().toISOString(), ...(corrected ? { corrected: true } : {}), ...(reheard ? { reheard: true } : {}) };
  await db.media.updateMany({ where: { id: mediaId, userId: ownerId }, data: { analysis: JSON.stringify({ ...was, language: entry }) } });
  return entry;
}

/**
 * What is already known about a file's language, without reading it again: the cache, else a clipper transcript of the
 * same file (which is then cached). Null when nothing is known: the caller probes, or asks the creator.
 */
export async function knownLanguage(ownerId: string, mediaId: string): Promise<LanguageEntry | null> {
  const m = await db.media.findFirst({ where: { id: mediaId, userId: ownerId }, select: { analysis: true } });
  if (!m) return null;
  const hit = languageEntry(m.analysis);
  if (hit) return hit;
  const clip = await db.clipTranscript.findFirst({ where: { ownerId, job: { mediaId } }, orderBy: { createdAt: "desc" }, select: { language: true, cues: true } });
  if (!clip) return null;
  let text = "";
  try {
    const cues = JSON.parse(clip.cues) as { text?: unknown }[];
    text = cues.map((c) => (typeof c?.text === "string" ? c.text : "")).join(" ");
  } catch {
    return null;
  }
  const det = detectLanguage([{ text, language: clip.language, origin: "clip" }]);
  // R1607b: a clipper transcript that is a translation is not kept: the probe hears the file itself.
  if (text.trim() && !heardFor(mainLanguage(det), text)) return { det, heard: "", at: "", stale: true };
  return saveLanguage(ownerId, mediaId, det, text);
}

/**
 * R1602: a file made from others (an Editor export) speaks their language: the first source whose language is known
 * gives it to the new file, unless the new file has one already. Best effort, nothing is heard again.
 */
export async function inheritLanguage(ownerId: string, fromIds: readonly string[], toId: string): Promise<LanguageEntry | null> {
  const has = await db.media.findFirst({ where: { id: toId, userId: ownerId }, select: { analysis: true } });
  if (!has || languageEntry(has.analysis)) return null;
  for (const id of fromIds.slice(0, 8)) {
    if (id === toId) continue;
    const known = await knownLanguage(ownerId, id);
    if (known) return saveLanguage(ownerId, toId, known.det, known.heard, !!known.corrected);
  }
  return null;
}

/** R1602: words heard by another engine (the Editor's captions) go on the file, unless its language is known already. */
export async function rememberHeard(ownerId: string, mediaId: string, heard: string, language: string | null): Promise<LanguageEntry | null> {
  const text = heard.replace(/\s+/g, " ").trim();
  if (!text || (await knownLanguage(ownerId, mediaId))) return null;
  const det = detectLanguage([{ text, language, origin: "cues" }]);
  return det.status === "no_speech" ? null : saveLanguage(ownerId, mediaId, det, text);
}

/* ---------------- the probe ---------------- */

export const PROBE_MAX_S = 45;
export const PROBE_DAILY = 60;
export const PROBE_FEATURE = "language-probe";

const memo = new Map<string, { at: number; out: { det: Detection; heard: string } }>();
const MEMO_MS = 30 * 60_000;

/**
 * Who may probe: the plan's AI switch (or a transcription/caption grant). A probe is not a caption video and not one of
 * the plan's AI requests: it is metered as transcription minutes and capped per day.
 */
export async function assertProbe(userId: string, now = new Date()) {
  const [e, grant] = await Promise.all([entitlements(userId), activeAiGrant(userId, "captions", now)]);
  if (!e.aiCaptions && !grant) throw new HttpError(402, "Your plan doesn't include AI captions.", "PLAN_LIMIT", { feature: "ai", upgrade: "/billing" });
  await assertBudget(userId, "transcription", now);
}

export const audioHash = (wav: ArrayBuffer) => createHash("sha256").update(new Uint8Array(wav)).digest("hex").slice(0, 24);

/**
 * Hears up to PROBE_MAX_S seconds of a file's audio (16 kHz mono WAV) with the transcription engine and decides its
 * language. The same audio twice is free (remembered, and the day's count only takes new audio).
 */
export async function probeLanguage(userId: string, wav: ArrayBuffer, duration: number, opts: { signal?: AbortSignal; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const h = audioHash(wav);
  const key = `${userId}|${h}`;
  const hit = memo.get(key);
  if (hit && now.getTime() - hit.at < MEMO_MS) return hit.out;
  await assertProbe(userId, now);
  const period = utcDay(now);
  const seen = await db.featureUse.findUnique({ where: { userId_feature_period_ref: { userId, feature: PROBE_FEATURE, period, ref: h } } });
  if (!seen) {
    const n = await db.featureUse.count({ where: { userId, feature: PROBE_FEATURE, period } });
    if (n >= PROBE_DAILY) throw new HttpError(429, "That's a lot of new videos today. Pick the language yourself for now.", "PROBE_LIMIT");
    await db.featureUse.create({ data: { userId, feature: PROBE_FEATURE, period, ref: h } }).catch(() => {});
  }
  const secs = Math.max(0.1, Math.min(PROBE_MAX_S, duration));
  const t = await transcribeWav(wav, 0, secs, { signal: opts.signal, deadline: Date.now() + 40_000, payer: userId });
  await recordCost({ userId, category: "transcription", units: secs / 60, now }).catch(() => null);
  const heard = t.cues.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim().slice(0, HEARD_MAX);
  const out = { det: detectLanguage([{ text: heard, language: t.language, origin: "probe", logprob: t.logprob }]), heard };
  memo.set(key, { at: now.getTime(), out });
  if (memo.size > 500) memo.delete(memo.keys().next().value!);
  return out;
}

/* ---------------- the creator's saved default ---------------- */

export const prefsKey = (userId: string) => `caption-prefs:${userId}`;
export interface CaptionPrefs {
  plan: CaptionPlan;
  /** False until the creator saved one: the default (bilingual) is in use. */
  saved: boolean;
}

export function parsePrefs(raw: string | null | undefined): CaptionPrefs {
  const v = readJson(raw);
  if (!isPlanMode(v.mode)) return { plan: DEFAULT_PLAN, saved: false };
  const custom = typeof v.custom === "string" && LANG_RE.test(v.custom) ? v.custom : "";
  return { plan: v.mode === "custom" ? { mode: "custom", custom: custom || "en" } : { mode: v.mode }, saved: true };
}

export async function readPrefs(userId: string): Promise<CaptionPrefs> {
  const row = await db.setting.findUnique({ where: { key: prefsKey(userId) } });
  return parsePrefs(row?.value);
}

/** Only the fields sent change. */
export async function savePrefs(userId: string, patch: { mode?: CaptionPlan["mode"]; custom?: string }): Promise<CaptionPrefs> {
  const was = await readPrefs(userId);
  const mode = patch.mode ?? was.plan.mode;
  const custom = patch.custom ?? was.plan.custom ?? "";
  if (mode === "custom" && !custom) throw new HttpError(400, "Pick the language for Custom.", "BAD_LANG");
  const value = JSON.stringify(mode === "custom" ? { mode, custom } : { mode, ...(custom ? { custom } : {}) });
  await db.setting.upsert({ where: { key: prefsKey(userId) }, update: { value }, create: { key: prefsKey(userId), value } });
  return parsePrefs(value);
}
