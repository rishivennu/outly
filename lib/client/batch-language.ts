import { api } from "./api";
import { probeAudio } from "./captions";
import { detectionLabel, isPlanMode, mainLanguage, parseDetection, planNeedsLanguage, planNeedsPick, planVersions, planWith, type CaptionPlan, type MultiMeta } from "../captions/multilingual-core";
import { languageName, TENGLISH, VERSION_LANGUAGES } from "../captions/languages";
import { emptyMeta, serializeMeta } from "@/components/create/story-meta";
import type { HeardLanguage } from "./bulk-captions";

/**
 * R1602: one batch video's spoken language, found on its own: what Outlly already knows of the uploaded file (its
 * cache, a Clipper transcript), else up to 45 s of this file heard once (/api/ai/language: never an AI request, the
 * daily probe cap applies). Any failure is "not known": the caption is still written, from the words.
 */
export async function heardLanguage(o: { mediaId: string | null; file: File | null }, signal: AbortSignal): Promise<HeardLanguage | null> {
  if (o.mediaId) {
    const known = await api<{ detection?: unknown; heard?: string; stale?: boolean }>("/api/ai/language", { method: "POST", json: { mediaId: o.mediaId }, signal, upsell: false }).catch(() => null);
    const det = parseDetection(known?.detection);
    // R1607b: stale = the saved words were a translation; the file is heard again (the server keeps a creator's pick).
    if (det && !known?.stale) return { det, heard: known?.heard ?? "" };
    if (det) return (await probeFile(o, signal)) ?? { det, heard: "" };
  }
  return probeFile(o, signal);
}

async function probeFile(o: { mediaId: string | null; file: File | null }, signal: AbortSignal): Promise<HeardLanguage | null> {
  if (!o.file || signal.aborted) return null;
  const clip = await probeAudio(o.file, signal).catch(() => null);
  if (!clip) return null;
  const q = `auto=1&duration=${clip.seconds.toFixed(1)}${o.mediaId ? `&mediaId=${encodeURIComponent(o.mediaId)}` : ""}`;
  const res = await fetch(`/api/ai/language?${q}`, { method: "POST", body: clip.wav, headers: { "content-type": "audio/wav" }, credentials: "same-origin", signal }).catch(() => null);
  if (!res?.ok) return null;
  const out = (await res.json().catch(() => null)) as { detection?: unknown; heard?: string } | null;
  const det = parseDetection(out?.detection);
  return det ? { det, heard: out?.heard ?? "" } : null;
}

/**
 * What a batch post keeps of its caption (Post.storyMeta), the way Create saves one: Outlly wrote it, in these versions.
 * `own`: the creator edited the words by hand, so they are kept as theirs ("Write my own"); the languages still go with it.
 */
export function batchStoryMeta(ml: MultiMeta, story: string, seen: string, own = false): string {
  // R1607: the row's spare ticket is for this tab only, never saved.
  const { ticket: _spare, ...kept } = ml;
  void _spare;
  return serializeMeta({ ...emptyMeta(own ? "own" : "generate"), generated: story, original: story, seen: seen.slice(0, 1000), ml: kept }, story);
}

/** R1607: a row's caption plan: the one picked on the row, else the batch's. */
export const rowPlan = (ml: MultiMeta | null | undefined, batch: CaptionPlan): CaptionPlan =>
  ml?.mode && isPlanMode(ml.mode) ? planWith(ml.mode, ml.custom || batch.custom) : batch;

export type RowLanguageState =
  /** Nothing known yet: the row is still being written. */
  | { state: "pending" }
  /** Unsure or no speech: the creator picks before anything is written in a language. */
  | { state: "ask"; why: string }
  /** missing: asked for but not written (the writer was busy), so the row says so instead of showing English as Telugu. */
  | { state: "ok"; spoken: string; label: string; langs: string[]; missing: string[] };

/** R1607 (L3): what a batch row says about its language: "Telugu + English", "Not sure", or nothing yet. */
export function rowLanguage(ml: MultiMeta | null | undefined, batch: CaptionPlan): RowLanguageState {
  if (!ml) return { state: "pending" };
  const plan = rowPlan(ml, batch);
  if (planNeedsPick(plan, ml.det, ml.pick)) return { state: "ask", why: ml.det?.status === "no_speech" ? "No clear speech" : "Not sure" };
  const spoken = mainLanguage(ml.det, ml.pick);
  const langs = planVersions(plan, spoken);
  const label = (plan.mode === "english" && spoken !== "en" ? "English only" : langs.map((l) => languageName(l)).join(" + ")) || (ml.pick ? languageName(ml.pick) : detectionLabel(ml.det));
  const missing = langs.filter((l) => !ml.versions[l]?.text.trim());
  return { state: "ok", spoken, label: plan.mode === "only" ? `${label} only` : label, langs, missing };
}

/** R1607: the "Write" choices for a row: both with English, the spoken one only, English only, and Telugu's two scripts. */
export function rowPlanChoices(spoken: string): { id: string; label: string; plan: CaptionPlan }[] {
  const name = languageName(spoken);
  const out: { id: string; label: string; plan: CaptionPlan }[] = [];
  if (spoken !== "en") out.push({ id: "bilingual", label: `${name} + English`, plan: { mode: "bilingual" } });
  out.push({ id: "original", label: `${name} only`, plan: { mode: "original" } });
  if (spoken !== "en") out.push({ id: "english", label: "English only", plan: { mode: "english" } });
  if (spoken === "te") out.push({ id: `custom:${TENGLISH}`, label: "Telugu + Tenglish", plan: { mode: "custom", custom: TENGLISH } });
  if (spoken === TENGLISH) out.push({ id: "custom:te", label: "Tenglish + Telugu", plan: { mode: "custom", custom: "te" } });
  // R1628: any ONE language, Tenglish first for a Telugu video ("Tenglish only" was asked for and could not be picked).
  const one = [...VERSION_LANGUAGES].filter((l) => l.code !== spoken && l.code !== "en");
  if (spoken === "te") one.sort((a, b) => Number(b.code === TENGLISH) - Number(a.code === TENGLISH));
  for (const l of one) out.push({ id: `only:${l.code}`, label: `${l.name} only`, plan: { mode: "only", custom: l.code } });
  return out;
}

export const planId = (p: CaptionPlan) => (planNeedsLanguage(p.mode) ? `${p.mode}:${p.custom ?? "en"}` : p.mode);
