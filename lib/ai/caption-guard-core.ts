/**
 * R1541 + R1542: one check for every caption writer. An answer with generic AI copy (cliche-core) or one that is not
 * about this post (grounding-core) is turned down softly inside the model race: the next model is asked, and when
 * every model misses, the first such answer is still used (Verdict `keep`, lib/ai/llm.ts), since a so-so caption
 * beats none. Pure: tested in tests/round-1541-cliche-grounding.test.ts.
 */
import type { Verdict } from "./llm-core";
import { avoidFrom, clicheHits } from "./cliche-core";
import { groundingProblem } from "./grounding-core";
import { brokenSpeech, templateHits } from "./natural-voice";

export interface GuardContext {
  /** The creator's own words for this post (story, transcript, their edit): the facts, and phrases that are theirs. */
  sources?: readonly (string | null | undefined)[];
  /** The voice note sent to the model; its never-say line (avoidLine) is checked too. */
  voice?: string | null;
  /** Off for a post the guard can't read the facts of (photos, frames with nothing said): cliches only. */
  ground?: boolean;
}

/** Why this copy should be written again, or null. */
export function copyProblem(copy: readonly (string | null | undefined)[], ctx: GuardContext = {}): string | null {
  const text = copy.filter((s): s is string => !!s && !!s.trim());
  if (!text.length) return null;
  const own = (ctx.sources ?? []).filter((s): s is string => !!s);
  // R1607c: never "theirs" even when it is in the transcript: that is exactly where the junk comes from.
  if (text.some(brokenSpeech)) return "copies garbled speech";
  const hits = clicheHits(text.join("\n"), avoidFrom(ctx.voice), own);
  if (hits.length) return `cliche: ${hits.slice(0, 3).join(", ")}`;
  // R1607c: a marketing template ("here's why", "send this to a friend who") reads robotic in any language.
  const shaped = templateHits(text.join("\n"), own);
  if (shaped.length) return `reads like a template, not the creator: ${shaped.slice(0, 3).join(", ")}`;
  return ctx.ground === false ? null : groundingProblem(text, own);
}

/** copyProblem as a race verdict: soft (the input, not the model) and kept as the last resort. */
export function guardVerdict(copy: readonly (string | null | undefined)[], ctx: GuardContext = {}): Verdict {
  const why = copyProblem(copy, ctx);
  return why ? { why, soft: true, keep: true } : null;
}
