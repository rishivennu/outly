import "server-only";
import { PLATFORM_META, platformCut, platformLength } from "./domain";
import { generateHooks, generatePlatformCopy, isStockCopy, type PlatformCopy } from "./ai/creative";
import type { Platform } from "./domain";
import { withBudget } from "./budget";

/**
 * The landing page's "Try it" box (10-28). One line from a visitor in, three real drafts out, written by
 * the same hook + caption engine the studio uses. Public, so it is small on purpose: a short topic, three
 * platforms, a hard time budget, and a cache so the same line never costs a second model call.
 */

export type TryKey = "instagram" | "youtube" | "x";
export type TryDrafts = Record<TryKey, string>;
/** "gemini": a model wrote all three drafts. "studio": a model wrote the hook, and the drafts it could not finish are that hook alone. */
export type TryResult = { drafts: TryDrafts; source: "gemini" | "studio" };

export const TRY_LIMIT: Record<TryKey, number> = {
  instagram: PLATFORM_META.instagram.captionLimit,
  youtube: PLATFORM_META.youtube.titleLimit ?? 100,
  x: PLATFORM_META.x.captionLimit,
};

export const TRY_BUDGET_MS = 12_000;
// Short timeouts, so both calls together end inside the budget (5 + 6.5 s), and a slow model is cut off instead of
// finishing (and billing) after the visitor already got a 504.
// R1371: light writers only (`fast`: NIM's NVIDIA_FAST_MODEL, then the two light Gemini models). Without it Nemotron
// 3 Ultra led every race and needed 5-6 s for the captions, so most answers were cut off (12-04 audit: 3 of 3 topics
// came back as template text). If the first is silent for 2.5 s the next races it (lib/ai/llm.ts).
const HOOK_CALL = { models: ["gemini-flash-lite-latest", "gemini-3.5-flash-lite"], fast: true, timeoutMs: 5_000, meter: { feature: "try" } };
const COPY_CALL = { models: ["gemini-flash-lite-latest", "gemini-3.5-flash-lite"], fast: true, timeoutMs: 6_500, meter: { feature: "try" } };
const TRY_PLATFORMS: TryKey[] = ["instagram", "youtube", "x"];

/**
 * Visitor text as one plain line: no control characters, no markup brackets, single spaces. Double quotes become
 * single and backticks go, so a topic can't close the prompt's triple-quote delimiter and write its own instructions.
 */
export function cleanTopic(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/[<>`]/g, "")
    .replace(/["\u201c\u201d]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** Cut at the last word that fits, never mid-word, never past the limit. With a platform, `limit` is in its own count (R1435: X weighs letters and links its own way). */
export function clampTo(s: string, limit: number, p?: string): string {
  const t = s.trim();
  if ((p ? platformLength(p, t) : t.length) <= limit) return t;
  const cut = p ? platformCut(p, t, Math.max(0, limit - 1)) : t.slice(0, limit - 1);
  const at = cut.search(/\s\S*$/);
  return `${(at > limit * 0.6 ? cut.slice(0, at) : cut).trimEnd()}\u2026`;
}

const firstLine = (s: string) => s.split("\n").map((l) => l.trim()).find(Boolean) ?? "";

/** Engine output to the three cards. Hashtags are added only where the caption has none yet. */
export function toDrafts(copies: PlatformCopy[], topic: string): TryDrafts {
  const by = (p: TryKey) => copies.find((c) => c.platform === p);
  const ig = by("instagram");
  const yt = by("youtube");
  const x = by("x");
  const withTags = (caption: string, tags: string, limit: number) => {
    const c = caption.trim();
    if (!tags || c.includes("#")) return clampTo(c, limit);
    const both = `${c}\n\n${tags.trim()}`;
    return both.length <= limit ? both : clampTo(c, limit);
  };
  return {
    instagram: withTags(ig?.caption || topic, ig?.hashtags ?? "", TRY_LIMIT.instagram),
    youtube: clampTo(firstLine(yt?.title || yt?.caption || topic), TRY_LIMIT.youtube),
    x: clampTo(x?.caption || topic, TRY_LIMIT.x, "x"),
  };
}

/**
 * R1371: a model wrote the hook but not this platform's caption (it ran out of time). The card gets that hook alone,
 * never the offline engine's stock lines ("This one took a while to make...", "Would you try it?"), which read as
 * the AI's work on the landing page. No hashtags: guessed ones split a topic into single words (#street #food).
 */
export function hookDraft(hook: string, key: TryKey): string {
  const lines = hook.replace(/\s*[\u2013\u2014]\s*/g, ", ").split("\n").map((l) => l.trim()).filter(Boolean);
  const text = key === "youtube" ? lines[0] ?? "" : lines.join("\n");
  return clampTo(text, TRY_LIMIT[key], key);
}

export { withBudget }; // moved to lib/budget.ts (1079), still exported here for older imports

const cache = new Map<string, TryResult>();
const CACHE_MAX = 300;

/**
 * Hook first, then captions built on it, all inside TRY_BUDGET_MS. Null when the budget runs out or no model wrote
 * anything: the box then shows its own quick version and says so, instead of passing the offline engine's template
 * off as an AI answer (R1371).
 */
export async function writeTry(topic: string, budgetMs = TRY_BUDGET_MS): Promise<TryResult | null> {
  const key = topic.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const work = (async (): Promise<TryResult | null> => {
    const hooks = await generateHooks(topic, "default", [], HOOK_CALL);
    const aiHook = hooks.source === "gemini" ? hooks.hooks[0]?.text?.trim() ?? "" : "";
    // Every caption the model finished, as it streams: one that lands before a timeout is kept (the engine itself
    // falls back to its template for all of them when the call as a whole runs out).
    const wrote = new Map<Platform, PlatformCopy>();
    const copies = await generatePlatformCopy(topic, aiHook || topic, TRY_PLATFORMS, { ...COPY_CALL, onItem: (c) => void wrote.set(c.platform, c) });
    // The final answer's copy where the model wrote it (`why` is set from the model's answer only), else the item
    // that streamed in before the cut-off. Anything else is the offline template, and never reaches a card.
    const byModel = TRY_PLATFORMS.map((p) => copies.find((c) => c.platform === p && c.why) ?? wrote.get(p)).filter((c): c is PlatformCopy => !!c);
    if (!byModel.length && !aiHook) return null;
    const drafts = toDrafts(byModel, topic);
    // A model item can still come back with the template's caption (an empty field is filled from it): same rule.
    for (const p of TRY_PLATFORMS) if (!byModel.some((c) => c.platform === p) || isStockCopy(drafts[p])) drafts[p] = hookDraft(aiHook || topic, p);
    return { drafts, source: aiHook && byModel.length === TRY_PLATFORMS.length ? "gemini" : "studio" };
  })();
  const out = await withBudget(work, budgetMs);
  if (out && out.source === "gemini") {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, out);
  }
  return out;
}
