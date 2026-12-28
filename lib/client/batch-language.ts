import { api } from "./api";
import { probeAudio } from "./captions";
import { parseDetection, type MultiMeta } from "../captions/multilingual-core";
import { emptyMeta, serializeMeta } from "@/components/create/story-meta";
import type { HeardLanguage } from "./bulk-captions";

/**
 * R1602: one batch video's spoken language, found on its own: what Outlly already knows of the uploaded file (its
 * cache, a Clipper transcript), else up to 45 s of this file heard once (/api/ai/language: never an AI request, the
 * daily probe cap applies). Any failure is "not known": the caption is still written, from the words.
 */
export async function heardLanguage(o: { mediaId: string | null; file: File | null }, signal: AbortSignal): Promise<HeardLanguage | null> {
  if (o.mediaId) {
    const known = await api<{ detection?: unknown; heard?: string }>("/api/ai/language", { method: "POST", json: { mediaId: o.mediaId }, signal, upsell: false }).catch(() => null);
    const det = parseDetection(known?.detection);
    if (det) return { det, heard: known?.heard ?? "" };
  }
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
  return serializeMeta({ ...emptyMeta(own ? "own" : "generate"), generated: story, original: story, seen: seen.slice(0, 1000), ml }, story);
}
