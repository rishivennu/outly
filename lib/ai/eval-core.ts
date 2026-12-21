/**
 * R1546: how good a caption is, as a number the golden set and the admin quality page can track over time.
 * 100 is a specific, grounded caption in the creator's voice; generic AI copy, invented numbers, nothing from the
 * post and a voice that is not theirs take points off. Pure: tested in tests/round-1546-caption-quality.test.ts.
 */
import { clicheHits } from "./cliche-core";
import { contentWords, groundingProblem } from "./grounding-core";
import { bodyOf, profileOf } from "./voice-profile-core";

export interface CaptionScore {
  score: number;
  cliches: string[];
  /** Distinct telling words the caption shares with the post. */
  specifics: number;
  /** groundingProblem's answer, or null. */
  grounding: string | null;
  /** 0 to 1, how close it sits to the creator's voice profile; null without one. */
  voice: number | null;
}

export interface ScoreContext {
  sources?: readonly (string | null | undefined)[];
  /** The creator's own captions (voice memory). */
  samples?: readonly string[];
  avoid?: readonly string[];
}

const EMOJI = /\p{Extended_Pictographic}/u;

/** 0 to 1: length, emoji habit and casing against the creator's profile. */
export function voiceMatch(caption: string, samples: readonly string[]): number | null {
  const p = profileOf(samples);
  if (!p) return null;
  const body = bodyOf(caption);
  const len = body.length;
  const lenFit = p.length ? Math.max(0, 1 - Math.abs(Math.log((len || 1) / p.length)) / Math.log(3)) : 1;
  const emojiFit = EMOJI.test(body) ? (p.emojiShare > 0 ? 1 : 0) : p.emojiShare >= 0.8 ? 0.5 : 1;
  const lower = /\p{Ll}/u.test(body) && !/\p{Lu}/u.test(body);
  const caseFit = p.lowercase >= 0.6 ? (lower ? 1 : 0.3) : lower ? 0.5 : 1;
  return Math.round(((lenFit * 2 + emojiFit + caseFit) / 4) * 100) / 100;
}

export function scoreCaption(caption: string, ctx: ScoreContext = {}): CaptionScore {
  const sources = (ctx.sources ?? []).filter((s): s is string => !!s && !!s.trim());
  const cliches = clicheHits(caption, ctx.avoid ?? [], sources);
  const want = new Set(contentWords(sources.join("\n")));
  const specifics = new Set(contentWords(caption).filter((w) => want.has(w))).size;
  const grounding = groundingProblem([caption], sources);
  const voice = ctx.samples ? voiceMatch(caption, ctx.samples) : null;
  let score = 100;
  score -= Math.min(60, cliches.length * 30);
  if (grounding?.startsWith("invented")) score -= 30;
  else if (grounding) score -= 25;
  else if (want.size >= 4 && specifics < 2) score -= 10;
  if (voice !== null) score -= Math.round((1 - voice) * 20);
  const len = bodyOf(caption).length;
  if (len < 30 || len > 1200) score -= 10;
  return { score: Math.max(0, Math.min(100, score)), cliches, specifics, grounding, voice };
}
