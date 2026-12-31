import "server-only";
import { chargeAi, refundAi } from "../ai-quota";
import { gemini, type GeminiOpts } from "../ai/creative";
import type { Verdict } from "../ai/llm-core";
import { CLICHE_RULE } from "../ai/cliche-core";
import { NATURAL_VOICE, SPOKEN_REGISTER, TAGS_RULE } from "../ai/natural-voice";
import { writerContext } from "../agent/tools/content";
import { HttpError } from "../http";
import { env } from "../env";
import type { Platform } from "../domain";
import { langKey } from "./languages";
import { heardFor } from "./multilingual-core";
import { TENGLISH_RULE } from "./multilingual";
import { isIndicTarget, itemsOf, placeRewrites, readRewrites, REWRITE_ITEMS, rewriteProblem, rewritePrompt, type RewritePlace } from "./rewrite-core";
import { verdictOf } from "../ai/llm-core";

/**
 * R1628: the ONE writer for "this caption, in another language", used by Quick Edit, the full editor, the calendar's
 * Captions sheet and the Agent. One AI request per post however many places it goes to, given back when nothing usable
 * came. It only writes words: saving them is the caller's (with what each place held before).
 */

const SYSTEM = `You rewrite a creator's own social media caption in the language asked for, the way a creator who speaks it types it.
It is the same caption: keep its point, its joke and tone, its names and its numbers (episode, part, price, date), its questions and its call to action, its emojis and its line breaks. Keep links and @handles exactly as they are.
Write it naturally, never word for word. English words that speakers of that language really use stay in English.
Never add a fact, a promise, a name, a hashtag or a call to action that is not in the caption, and never leave one out.
${SPOKEN_REGISTER}
No em dashes. ${NATURAL_VOICE}
${CLICHE_RULE}`;

export type Rewritten =
  | { ok: true; items: { id: string; text: string; hashtags?: string }[]; model: string | null }
  /** blocked: the plan's AI switch or allowance, said as it is. Null = the writer had nothing usable (refunded). */
  | { ok: false; blocked: HttpError | null };

export async function rewriteCaptions(
  ownerId: string,
  o: { language: string; places: RewritePlace[]; heard?: string | null; seen?: string | null; /** Hashtags too (only when asked). */ tags?: boolean; note?: string },
  opts: { chargeAs: "captions" | "agent"; payer?: string; now?: Date; signal?: AbortSignal; timeoutMs?: number },
): Promise<Rewritten> {
  const lang = langKey(o.language);
  if (!lang) return { ok: false, blocked: new HttpError(400, "Pick the language from the list.", "BAD_LANG") };
  const items = itemsOf(o.places).slice(0, REWRITE_ITEMS);
  if (!items.length) return { ok: false, blocked: null };
  const now = opts.now ?? new Date();
  const payer = opts.payer ?? ownerId;
  let charged: { used: number };
  try {
    charged = await chargeAi(payer, "ai", now, undefined, opts.chargeAs);
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, blocked: e };
    throw e;
  }
  const bank = new Map<string, { text: string; tags: string }>();
  let model: string | null = null;
  const valid = (a: Record<string, unknown>): Verdict => {
    const got = readRewrites(a, items);
    let first: Verdict = null;
    for (const i of items) {
      const g = got.get(i.key);
      const bad = g ? rewriteProblem(lang, i.text, g.text, i.room) : "no caption";
      // A caption that came out right is kept even when the one next to it did not.
      if (g && !bad) bank.set(i.key, g);
      else if (g && verdictOf(bad)?.soft && !bank.has(i.key)) soft.set(i.key, g);
      if (bad && !bank.has(i.key)) first ??= bad;
    }
    return first;
  };
  const soft = new Map<string, { text: string; tags: string }>();
  const began = Date.now();
  const most = opts.timeoutMs ?? 40_000;
  const left = () => Math.min(22_000, most - (Date.now() - began));
  try {
    const w = await writerContext(ownerId, items[0]!.text, [...new Set(o.places.map((p) => p.platform).filter((p): p is Platform => !!p))]).catch(() => ({ voice: "" }));
    const heard = heardFor(lang, o.heard);
    const ask = (again: boolean) => {
      const todo = again ? items.filter((i) => !bank.has(i.key)) : items;
      const g: GeminiOpts = {
        temperature: again ? 0.7 : 0.5,
        geminiFirst: env.INDIC_CAPTIONS_FIRST === "gemini" && isIndicTarget(lang),
        skipFast: isIndicTarget(lang),
        signal: opts.signal,
        cacheKey: undefined,
        meter: { feature: opts.chargeAs, userId: ownerId },
        timeoutMs: left(),
        valid,
        onModel: (m) => (model = m),
      };
      const rules = [lang === "te-Latn" ? TENGLISH_RULE : "", o.tags ? `Give each caption its own hashtags too. ${TAGS_RULE}` : "", o.note ?? ""].filter(Boolean).join("\n");
      return gemini<Record<string, unknown>>(SYSTEM + w.voice, rewritePrompt({ lang, items: todo, heard, seen: o.seen, tags: o.tags, note: rules }) + (again ? "\nEvery caption listed must be there, with its numbers, links and @handles." : ""), g);
    };
    const a = await ask(false);
    if (a) valid(a);
    if (items.some((i) => !bank.has(i.key)) && !opts.signal?.aborted && left() >= 7_000) {
      const b = await ask(true);
      if (b) valid(b);
    }
  } catch (e) {
    console.error("[rewrite]", e instanceof Error ? e.message : e);
  }
  for (const [k, v] of soft) if (!bank.has(k)) bank.set(k, v);
  const out = placeRewrites(o.places, items, bank, !!o.tags);
  if (!out.length) {
    await refundAi(payer, charged, "ai", now);
    return { ok: false, blocked: null };
  }
  return { ok: true, items: out, model };
}
