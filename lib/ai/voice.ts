import "server-only";
import { db } from "../db";
import { checkPerkOn, entitlements } from "../billing/entitlements";
import { hasPerk } from "../billing/plan-rules";
import { HttpError } from "../http";
import { PLATFORM_META, type Platform } from "../domain";
import { addPlatformSamples, addSamples, pastedSamples, parseVoice, sampleKey, VOICE_MIN_LEN, voicePrompt, type VoiceState } from "./voice-core";
import { composeVoice, type BrandKit, type PerfLift } from "./voice-note-core";
import { parseLearned, type Learned } from "./learn-core";

const key = (userId: string) => `voice:${userId}`;
/** R1544: what the creator's edits and redos taught Outlly (lib/ai/signals.ts writes it after each launch or redo). */
export const learnedKey = (userId: string) => `voice-learn:${userId}`;

export async function getVoice(userId: string): Promise<VoiceState> {
  const row = await db.setting.findUnique({ where: { key: key(userId) } });
  return parseVoice(row?.value);
}

export async function getLearned(userId: string): Promise<Learned> {
  const row = await db.setting.findUnique({ where: { key: learnedKey(userId) } });
  return parseLearned(row?.value);
}

async function save(userId: string, v: VoiceState) {
  const value = JSON.stringify(v);
  await db.setting.upsert({ where: { key: key(userId) }, create: { key: key(userId), value }, update: { value } });
}

const allowed = async (userId: string) => hasPerk(await entitlements(userId), "voice-memory");

/** A launched destination's words: the caption, or on YouTube (where the caption is empty) the description. */
export type LaunchedCopy = { platform: string; caption?: string | null; description?: string | null };

/**
 * Called when a post launches. Only for plans with voice memory, and only while the creator has it on. Never throws.
 * R1549: given each destination's platform, its words are also kept per platform.
 */
export async function recordVoice(userId: string, captions: (string | LaunchedCopy | null | undefined)[]) {
  try {
    const text = captions.map((c) => (typeof c === "string" ? c : c?.caption)).filter((c): c is string => !!c && !!c.trim());
    const placed = captions.flatMap((c) => (c && typeof c === "object" && (c.caption || c.description)?.trim() ? [{ platform: c.platform, text: (c.caption || c.description)! }] : []));
    if ((!text.length && !placed.length) || !(await allowed(userId))) return;
    const v = await getVoice(userId);
    if (!v.on) return;
    const samples = addSamples(v.samples, text);
    const byPlatform = placed.length ? addPlatformSamples(v.byPlatform, placed) : v.byPlatform;
    if (samples.join("\u0000") === v.samples.join("\u0000") && JSON.stringify(byPlatform ?? {}) === JSON.stringify(v.byPlatform ?? {})) return;
    await save(userId, { on: true, samples, updatedAt: new Date().toISOString(), ...(byPlatform && Object.keys(byPlatform).length ? { byPlatform } : {}) });
  } catch (e) {
    console.error("[voice]", e);
  }
}

export interface VoiceForOpts {
  /** The post being written (the creator's words or transcript): the closest of their captions are shown. */
  about?: string | null;
  /** The places being written for: how the creator writes there, when it differs from their voice overall. */
  platforms?: readonly Platform[];
  /** "reply": comment and DM replies, which only take the voice samples (no caption habits, results or brand kit). */
  kind?: "caption" | "reply";
}

/**
 * The note to add to the AI's system prompt, or "". Voice memory (plan perk, switched on) brings the creator's
 * captions, their voice in numbers and what their edits taught Outlly; the brand kit, what worked on their own posts
 * and what they never want said count on every plan (R1543-R1549, lib/ai/voice-note-core.ts). Never throws.
 */
export async function voiceFor(userId: string, opts: VoiceForOpts = {}) {
  try {
    const [perk, v] = await Promise.all([allowed(userId), getVoice(userId)]);
    const style = perk && v.on;
    if (opts.kind === "reply") return style ? voicePrompt(v.samples) : "";
    const [learned, brand, profile] = await Promise.all([
      style ? getLearned(userId).catch(() => null) : null,
      import("../intelligence/memory").then((m) => m.getBrandProfile(userId, "")).catch(() => null),
      import("../intelligence/profile").then((m) => m.getProfiles(userId, "")).then((ps) => ps.find((p) => p.platform === "") ?? null).catch(() => null),
    ]);
    const kit: BrandKit | null = brand ? { name: brand.name, tone: brand.tone, audience: brand.audience, pillars: brand.pillars, avoid: brand.avoid } : null;
    return composeVoice({
      style,
      samples: v.samples,
      byPlatform: v.byPlatform as Partial<Record<Platform, string[]>> | undefined,
      learned,
      brand: kit,
      lifts: (profile?.data.lifts ?? null) as PerfLift[] | null,
      level: profile?.level ?? null,
      about: opts.about,
      platforms: (opts.platforms ?? []).map((id) => ({ id, name: PLATFORM_META[id]?.name ?? id })),
    });
  } catch {
    return "";
  }
}

export async function setVoiceOn(userId: string, on: boolean) {
  const v = await getVoice(userId);
  await save(userId, { on, samples: on ? v.samples : [], updatedAt: new Date().toISOString(), ...(on && v.byPlatform ? { byPlatform: v.byPlatform } : {}) });
  // Switched off means forgotten: what the edits taught goes too.
  if (!on) await db.setting.deleteMany({ where: { key: learnedKey(userId) } });
}

/**
 * R1480: captions the creator pastes in, kept in the same list the published ones go to, so voiceFor works right
 * away. Pasting turns voice memory on. The same paste twice changes nothing.
 */
export async function pasteVoice(userId: string, captions: readonly string[]) {
  checkPerkOn(await entitlements(userId), "voice-memory");
  const text = pastedSamples(captions);
  if (!text.length) throw new HttpError(400, `Each caption needs at least ${VOICE_MIN_LEN} characters.`, "VOICE_SHORT");
  const v = await getVoice(userId);
  const have = new Set(v.samples.map(sampleKey));
  if (v.on && text.every((t) => have.has(sampleKey(t)))) return;
  await save(userId, { on: true, samples: addSamples(v.samples, text), updatedAt: new Date().toISOString(), ...(v.byPlatform ? { byPlatform: v.byPlatform } : {}) });
}

export const clearVoice = (userId: string) => db.setting.deleteMany({ where: { key: { in: [key(userId), learnedKey(userId)] } } });

export async function voiceStatus(userId: string) {
  const [perk, v, learned] = await Promise.all([allowed(userId), getVoice(userId), getLearned(userId)]);
  return {
    perk,
    on: v.on,
    samples: v.samples.length,
    ready: v.samples.length >= 2,
    updatedAt: v.updatedAt,
    preview: v.samples.slice(0, 3),
    // R1544: what Outlly learned from the creator's edits, shown on the voice card so it is never a black box.
    learned: v.on ? { rules: learned.rules, avoid: learned.avoid, from: learned.from } : { rules: [], avoid: [], from: 0 },
  };
}
