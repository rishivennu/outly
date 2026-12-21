/**
 * R1543-R1549: everything Outlly knows about how this creator writes, as one note for the caption writer's system
 * prompt: their closest captions and their voice in numbers (R1543), what they keep changing in Outlly's captions
 * (R1544) and why they turned captions down (R1545), what has worked on their own posts (R1548), their brand kit and
 * how they write on each platform (R1549), and the phrases they never want (read back by the cliche guard).
 * Pure: tested in tests/round-1543-voice-learning.test.ts. lib/ai/voice.ts loads the pieces.
 */
import type { Platform } from "../domain";
import { voicePrompt } from "./voice-core";
import { closestSamples, platformNote, profileNote, profileOf } from "./voice-profile-core";
import { avoidLine } from "./cliche-core";
import type { Learned } from "./learn-core";

export interface BrandKit {
  name?: string | null;
  tone?: string | null;
  audience?: string | null;
  pillars?: readonly string[];
  avoid?: readonly string[];
}

/** One of the creator's measured lifts (lib/intelligence/profile-core.ts Lift). */
export interface PerfLift {
  trait: string;
  label: string;
  metric: string;
  liftPct: number;
}

/** The lifts that are about the words of a caption; the rest (cover, timing, length of video) are not the writer's. */
const COPY_TRAITS = new Set(["hasHook", "hasQuestion", "hasCta", "longCaption", "manyTags"]);

/** R1548: what has worked on the creator's own posts, from their measured lifts ("" without a personal profile). */
export function perfNote(lifts: readonly PerfLift[] | null | undefined, level: string | null | undefined): string {
  if (!lifts?.length || (level !== "personal" && level !== "blended")) return "";
  const top = lifts
    .filter((l) => COPY_TRAITS.has(l.trait) && Number.isFinite(l.liftPct) && l.liftPct !== 0)
    .sort((a, b) => Math.abs(b.liftPct) - Math.abs(a.liftPct))
    .slice(0, 3);
  if (!top.length) return "";
  const said = top.map((l) => `posts with ${l.label} got ${Math.abs(Math.round(l.liftPct))}% ${l.liftPct > 0 ? "more" : "fewer"} ${l.metric === "engagementRate" ? "engagement" : l.metric}`);
  return `From this creator's own results: ${said.join("; ")}. Lean on what works for them, without forcing it where the post does not fit.`;
}

/** R1549: the brand kit (the brand profile in Settings): tone, audience and what they post about. */
export function brandNote(b: BrandKit | null | undefined): string {
  if (!b) return "";
  const t = (s: string | null | undefined, max: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const lines = [
    t(b.name, 80) ? `Brand: ${t(b.name, 80)}.` : "",
    t(b.tone, 200) ? `Brand tone: ${t(b.tone, 200)}.` : "",
    t(b.audience, 200) ? `They talk to: ${t(b.audience, 200)}.` : "",
    b.pillars?.length ? `What they post about: ${b.pillars.map((p) => t(p, 60)).filter(Boolean).slice(0, 6).join(", ")}.` : "",
  ].filter(Boolean);
  return lines.join(" ");
}

export interface VoiceInputs {
  /** Voice memory is on for this creator (plan perk and their switch): samples, profile and learned habits count. */
  style: boolean;
  samples: readonly string[];
  byPlatform?: Partial<Record<Platform, readonly string[]>>;
  learned?: Learned | null;
  brand?: BrandKit | null;
  lifts?: readonly PerfLift[] | null;
  level?: string | null;
  /** The post being written (story, transcript): the closest samples are picked for it. */
  about?: string | null;
  /** The places being written for, with their display names: their own voice there, when it differs. */
  platforms?: readonly { id: Platform; name: string }[];
}

/** The note for the system prompt ("" when Outlly knows nothing yet). */
export function composeVoice(i: VoiceInputs): string {
  const parts: string[] = [];
  const avoid: string[] = [];
  if (i.style) {
    const close = closestSamples(i.samples, i.about, 4);
    const shown = voicePrompt(close);
    const all = profileOf(i.samples);
    const about: string[] = [];
    if (all) about.push(`Their voice in numbers: ${profileNote(all)}`);
    for (const p of i.platforms ?? []) {
      const note = platformNote(p.name, profileOf(i.byPlatform?.[p.id] ?? []), all);
      if (note) about.push(note);
    }
    for (const r of i.learned?.rules ?? []) about.push(r);
    avoid.push(...(i.learned?.avoid ?? []));
    if (shown) parts.push(shown.trim());
    if (about.length) parts.push(`How this creator writes (from their captions and their edits to Outlly's):\n- ${about.join("\n- ")}`);
  }
  const brand = brandNote(i.brand);
  if (brand) parts.push(brand);
  const perf = perfNote(i.lifts, i.level);
  if (perf) parts.push(perf);
  avoid.push(...(i.brand?.avoid ?? []));
  const never = avoidLine(avoid);
  if (never) parts.push(never);
  return parts.length ? `\n\n${parts.join("\n\n")}` : "";
}
