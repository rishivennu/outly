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
import { captionRules } from "../ai/engine-store";
import { factsBlock, factsOf } from "../ai/grounding-core";
import { redoPrompt, type Redo } from "../ai/redo-core";
import { sameCaption } from "../ai/video-caption";
import { transcribeWav } from "../ai/transcribe";
import { entitlements } from "../billing/entitlements";
import { activeAiGrant } from "../ai/entitlements";
import { assertBudget, recordCost } from "../subscriptions/costs";
import { utcDay } from "../ai-quota";
import { languageName, LANG_RE } from "./languages";
import {
  cleanTags,
  DEFAULT_PLAN,
  detectLanguage,
  isPlanMode,
  mergeTags,
  nativeScript,
  parseDetection,
  splitStory,
  versionProblem,
  type CaptionPlan,
  type Detection,
  type Version,
} from "./multilingual-core";

/**
 * R1600: the shared multilingual caption service, server half. Every function works without a browser (from a stored
 * transcript, Media.analysis, a ClipTranscript or the post's own words), so Batch, Clipper, the Editor, scheduled posts,
 * the planner and the Agent call the same code in R1602. The pure half is ./multilingual-core.ts.
 */

const base = (c: string | null | undefined) => (c ?? "").trim().toLowerCase().split("-")[0] ?? "";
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
}
export interface VersionsResult {
  versions: Version[];
  /** Every version's tags merged, repeats across languages counted once. */
  tags: string[];
  model: string | null;
}

export const SOURCE_MAX = 6000;
const BUDGET_MS = 50_000;

const SYSTEM = `You write the caption a short-form video creator posts with their video, in more than one language.
Write every version natively, the way a creator who speaks that language would post it. Never translate word for word.
The video's own language keeps the way the speaker talks: English words they mix in stay, and it is written in that language's script (or in English letters when asked).
The English version says the same thing with the same meaning, context and tone, written for people who scroll in English, never a literal translation.
Sell the point of the video (the joke, the twist, the lesson or the feeling); never retell the plot or describe frames or scenes.
Use only what is really said or shown. Never invent names, relationships, places, numbers, prices, dates, products or claims, and never promise a link, a discount or a giveaway.
No em dashes. No hashtags inside a caption: each version has its own hashtags field with 3 to 6 topic tags for its audience, regional tags in that language's script for the video's language, English topic tags for English. Never generic reach tags like #viral #trending #fyp #foryou #explore #reels.
${CLICHE_RULE}`;

const scriptLine = (lang: string, script: "native" | "latin") => {
  const name = languageName(lang);
  if (base(lang) === "en") return `"${lang}": English`;
  if (script === "latin") return `"${lang}": ${name}, written in English letters the way the speaker types it`;
  return `"${lang}": ${name}${nativeScript(lang) ? `, in ${nativeScript(lang)} script` : ""}`;
};

/** Creator and transcript text sits inside """ fences: an inner """ would close the fence early (redo-core does the same). */
const fence = (t: string | null | undefined) => (t ?? "").trim().replace(/"""/g, "'");

export function versionsPrompt(input: VersionsInput, write: string[]): string {
  const main = input.languages[0] ?? "en";
  const s = input.sources;
  const heard = fence(s.transcript).slice(0, SOURCE_MAX);
  const story = fence(s.story).slice(0, SOURCE_MAX);
  const seen = (s.seen ?? "").trim().slice(0, 600);
  const keep = (input.keep ?? []).filter((v) => v.text.trim());
  const where = input.platform ? `\nIt is for ${PLATFORM_META[input.platform].name}: keep each caption well under ${PLATFORM_META[input.platform].captionLimit} characters.` : "\nKeep each caption between 120 and 300 characters.";
  const parts = [
    `The video is in ${languageName(main)}. Write these caption versions:\n${write.map((l) => "- " + scriptLine(l, base(l) === base(main) ? (input.script ?? "native") : "native")).join("\n")}`,
    heard ? `What is said in it, in order:\n"""\n${heard}\n"""` : "",
    seen ? `What the video shows: ${seen}` : "",
    story ? `The creator's caption for it:\n"""\n${story}\n"""` : "",
    keep.length ? `Already written (do not rewrite these; the new versions say the same thing):\n${keep.map((v) => `[${v.lang}] ${fence(v.text)}`).join("\n")}` : "",
    factsBlock(factsOf([heard, story, ...keep.map((v) => v.text)])),
  ].filter(Boolean);
  return `${parts.join("\n\n")}${where}${redoPrompt(input.redo)}

Answer in JSON only:
{"versions": [{"lang": string, "caption": string, "hashtags": string}]}`;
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

/** Why an answer can't be used: a version missing, too short or in the wrong script; then the cliche/grounding guard. */
export function versionsVerdict(write: { lang: string; script: "native" | "latin" }[], sources: readonly (string | null | undefined)[], voice?: string, previous?: string) {
  return (a: Record<string, unknown>): Verdict => {
    const got = readVersions(a);
    for (const w of write) {
      const v = got.find((x) => x.lang === base(w.lang));
      if (!v) return `no ${w.lang} caption`;
      const bad = versionProblem(w.lang, v.text, w.script);
      if (bad) return bad;
      if (previous && sameCaption(v.text, previous)) return { why: "same caption again", soft: true, keep: true };
    }
    const own = sources.filter((s): s is string => !!s && !!s.trim());
    return guardVerdict(got.map((v) => v.text), { sources: own, voice, ground: own.length > 0 });
  };
}

/**
 * ONE model call writes every missing version natively. A version in the wrong script, missing or too short is turned
 * down inside the model race (the next model is asked, nothing is cached); one more ask, uncached, when time is left.
 * Null when nothing usable came back.
 */
export async function generateVersions(input: VersionsInput, opts: GeminiOpts = {}): Promise<VersionsResult | null> {
  const langs = [...new Set(input.languages.map(base).filter(Boolean))];
  if (!langs.length) return null;
  const main = langs[0]!;
  const kept = (input.keep ?? []).filter((v) => v.text.trim() && langs.includes(base(v.lang)));
  const write = langs.filter((l) => !kept.some((v) => base(v.lang) === l));
  if (!write.length) return null;
  const want = write.map((lang) => ({ lang, script: lang === main ? (input.script ?? "native") : ("native" as const) }));
  const sources = [input.sources.transcript, input.sources.story, ...kept.map((v) => v.text)];
  const valid = versionsVerdict(want, sources, input.voice, input.redo?.previous);
  const began = Date.now();
  const left = (most: number) => Math.min(most, opts.timeoutMs ?? most, BUDGET_MS - (Date.now() - began));
  let model: string | null = null;
  const ask = (again: boolean) =>
    gemini<Record<string, unknown>>(SYSTEM + (input.voice ?? ""), versionsPrompt({ ...input, keep: kept }, write) + (again ? "\nEvery version listed must be there, in its own script." : ""), {
      temperature: input.redo ? 0.9 : 0.7,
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
  let a = await ask(false);
  if (!a && !opts.signal?.aborted && left(25_000) >= 8_000) a = await ask(true);
  if (!a) return null;
  const got = readVersions(a);
  if (write.some((l) => !got.some((v) => v.lang === l))) return null;
  const rules = await captionRules();
  const versions = write.map((l) => {
    const v = got.find((x) => x.lang === l)!;
    return { lang: l, text: v.text, tags: cleanTags(v.tags ?? "", rules).slice(0, 8).join(" ") };
  });
  const ordered = langs.map((l) => versions.find((v) => v.lang === l) ?? kept.find((v) => base(v.lang) === l)).filter((v): v is Version => !!v);
  return { versions, tags: mergeTags(ordered.map((v) => v.tags ?? ""), rules), model };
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
  return { det, heard: typeof l.heard === "string" ? l.heard.slice(0, HEARD_MAX) : "", at: typeof l.at === "string" ? l.at : "", ...(l.corrected === true ? { corrected: true } : {}) };
}

/** Saves the language beside whatever else the analysis holds (the agent's story, seen): merged, never overwritten. */
export async function saveLanguage(ownerId: string, mediaId: string, det: Detection, heard: string, corrected = false) {
  const m = await db.media.findFirst({ where: { id: mediaId, userId: ownerId }, select: { analysis: true } });
  if (!m) return null;
  const was = readJson(m.analysis);
  const entry: LanguageEntry = { det, heard: heard.slice(0, HEARD_MAX), at: new Date().toISOString(), ...(corrected ? { corrected: true } : {}) };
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
  const t = await transcribeWav(wav, 0, secs, { signal: opts.signal, deadline: Date.now() + 40_000 });
  await recordCost({ userId, category: "transcription", units: secs / 60, now }).catch(() => null);
  const heard = t.cues.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim().slice(0, HEARD_MAX);
  const out = { det: detectLanguage([{ text: heard, language: t.language, origin: "probe" }]), heard };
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
