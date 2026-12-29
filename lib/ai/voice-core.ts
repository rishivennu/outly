/**
 * Voice memory (1096), pure part. A short list of captions the creator actually shipped, newest first,
 * turned into a style note for the caption and hook prompts. Nothing here trains a model; it's a prompt.
 */

export const VOICE_MAX = 8;
export const VOICE_MIN_LEN = 20;
const MIN_LEN = VOICE_MIN_LEN;
const MAX_LEN = 600;
/** R1480: captions a new creator pastes in, so Pip has a voice before two posts have gone out. */
export const PASTE_MAX = 3;

export interface VoiceState {
  on: boolean;
  samples: string[];
  updatedAt: string | null;
  /** R1549: the newest captions per platform (PLATFORM_SAMPLES each), so each place's own voice can be told apart. */
  byPlatform?: Record<string, string[]>;
}

/** R1549: captions kept per platform. */
export const PLATFORM_SAMPLES = 4;
const PLATFORM_ID = /^[a-z]{1,20}$/;

export const VOICE_EMPTY: VoiceState = { on: true, samples: [], updatedAt: null };

export function parseVoice(raw: string | null | undefined): VoiceState {
  if (!raw) return { ...VOICE_EMPTY, samples: [] };
  try {
    const o = JSON.parse(raw) as Partial<VoiceState>;
    const by: Record<string, string[]> = {};
    if (o.byPlatform && typeof o.byPlatform === "object" && !Array.isArray(o.byPlatform))
      for (const [p, list] of Object.entries(o.byPlatform)) {
        const kept = Array.isArray(list) ? list.filter((s): s is string => typeof s === "string").slice(0, PLATFORM_SAMPLES) : [];
        if (PLATFORM_ID.test(p) && kept.length) by[p] = kept;
      }
    return {
      on: o.on !== false,
      samples: Array.isArray(o.samples) ? o.samples.filter((s): s is string => typeof s === "string").slice(0, VOICE_MAX) : [],
      updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : null,
      ...(Object.keys(by).length ? { byPlatform: by } : {}),
    };
  } catch {
    return { ...VOICE_EMPTY, samples: [] };
  }
}

/** Whitespace folded, links and @handles dropped (they say nothing about voice and could leak into copy). */
export function cleanSample(s: string) {
  return s
    .replace(/https?:\/\/\S+/g, "")
    .replace(/(^|\s)@[\w.]+/g, "$1")
    // R1622: the watch's own "Hashtags: #a #b" line is Outlly's label, not how the creator writes.
    .replace(/^[ \t]*hashtags?[ \t]*[:\uff1a].*$/gim, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_LEN);
}

/** Two captions that differ only in case or spacing are the same sample. */
export const sampleKey = (s: string) => s.toLowerCase().replace(/\s+/g, " ");

/** Adds new captions to the front, skipping short ones and repeats; keeps the newest VOICE_MAX. */
export function addSamples(current: readonly string[], incoming: readonly string[], max = VOICE_MAX) {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of [...incoming.map(cleanSample), ...current]) {
    if (s.length < MIN_LEN || seen.has(sampleKey(s))) continue;
    seen.add(sampleKey(s));
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** R1549: each platform's newest captions, the launched ones in front. Platforms with nothing new keep theirs. */
export function addPlatformSamples(current: Record<string, string[]> | undefined, incoming: readonly { platform: string; text: string }[]) {
  const out: Record<string, string[]> = { ...(current ?? {}) };
  for (const p of new Set(incoming.map((i) => i.platform))) {
    if (!PLATFORM_ID.test(p)) continue;
    const kept = addSamples(out[p] ?? [], incoming.filter((i) => i.platform === p).map((i) => i.text), PLATFORM_SAMPLES);
    if (kept.length) out[p] = kept;
  }
  return out;
}

/** R1480: what a paste keeps: cleaned, long enough to say something, each once, at most PASTE_MAX. */
export function pastedSamples(incoming: readonly string[]) {
  return addSamples([], incoming, PASTE_MAX);
}

/** The style note for the system prompt; empty until there are two samples (one caption is not a voice). */
export function voicePrompt(samples: readonly string[]) {
  if (samples.length < 2) return "";
  const list = samples.slice(0, VOICE_MAX).map((s, i) => `${i + 1}. """${s.replace(/"""/g, "'")}"""`).join("\n");
  return `\n\nThis creator's own voice, from captions they wrote:\n${list}\nMatch their sentence length, punctuation, casing, emoji habits and favourite words. Never copy a line from these, and never reuse their facts: the facts come only from the new story.`;
}
