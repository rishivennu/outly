import { ASPECT_INFO, US, clock, type Aspect } from "@/lib/editor/doc-core";

/**
 * R1562: pure words and shapes for the Editor's screens, shared by the dashboard, the project screen and the tests.
 * Times are only turned into words in the browser, after the first paint, so the server never prints a date in its
 * own time zone.
 */

export const SORT_LABEL = { edited: "Last edited", created: "Newest", name: "Name" } as const;

/** R1580: the share of the visible height the room under a phone's picture may be dragged to, kept to a tenth of a percent. */
export const SPLIT_MIN = 0.22;
export const SPLIT_MAX = 0.7;
export const clampSplit = (f: number) => (Number.isFinite(f) ? Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(f * 1000) / 1000)) : SPLIT_MIN);

/** "just now", "4 min ago", "3 h ago", "yesterday", "5 days ago", then a short date in the browser's own zone. */
export function ago(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: d > 300 ? "numeric" : undefined });
}

export const lengthWords = (ms: number) => clock(ms * (US / 1000));
export const clipsWords = (n: number) => (n === 0 ? "Empty" : n === 1 ? "1 clip" : `${n} clips`);

/** The card's second line. `now` null = before the first paint: no time words yet. */
export function cardLine(p: { editedAt: string; durationMs: number; clips: number }, now: number | null): string {
  const parts = [now === null ? null : `Edited ${ago(p.editedAt, now)}`, p.clips ? lengthWords(p.durationMs) : null, clipsWords(p.clips)];
  return parts.filter(Boolean).join(" · ");
}

/** CSS aspect-ratio for a canvas. */
export const ratio = (a: Aspect) => `${ASPECT_INFO[a].width} / ${ASPECT_INFO[a].height}`;

/** The little shape that stands for an aspect in the picker: fits a 28 px box. */
export function shapeBox(a: Aspect, box = 28): { width: number; height: number } {
  const { width, height } = ASPECT_INFO[a];
  const k = box / Math.max(width, height);
  return { width: Math.round(width * k), height: Math.round(height * k) };
}

/** A new idempotency key per create, so a double tap or a retry makes one project. */
export const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/* ------------------------------------------------------------------ R1563: the timeline and the preview */

/** "0:04:12": minutes, seconds and the frame inside the second. Hours appear when there are any. */
export function timecode(us: number, fps: number): string {
  const frame = Math.max(0, Math.round((us * fps) / US));
  const f = frame % fps;
  const s = Math.floor(frame / fps);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${h ? `${h}:${two(m)}` : m}:${two(s % 60)}:${two(f)}`;
}

/** "00:04": minutes and seconds, the way a player shows time (hours in front when there are any). Rounds down, or to the nearest second with `round`. */
export function shortTime(us: number, round = false): string {
  const all = Math.max(0, round ? Math.round(us / US) : Math.floor(us / US + 1e-6));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(all / 3600);
  const m = Math.floor((all % 3600) / 60);
  return h ? `${h}:${two(m)}:${two(all % 60)}` : `${two(m)}:${two(all % 60)}`;
}

/** "00:04, frame 12": the exact frame, where it matters. Frames count from 0 inside each second. */
export function frameWords(us: number, fps: number): string {
  const frame = Math.max(0, Math.round((us * fps) / US));
  return `${shortTime(Math.floor(frame / fps) * US)}, frame ${frame % fps}`;
}

/** Seconds with at most two decimals, for the inspector's number fields: 2, 2.5, 0.03. */
export const secs = (us: number) => Math.round(us / 10_000) / 100;

const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

/** The ruler's marks at a zoom: a label every `major` microseconds (at least 80 px apart), `minor` lines between. */
export function rulerStep(pxPerSecond: number): { major: number; minor: number } {
  const s = STEPS.find((x) => x * pxPerSecond >= 80) ?? 3600;
  const parts = s === 15 || s === 30 || s === 1800 ? 3 : s === 0.2 || s === 2 || s === 120 ? 2 : 5;
  return { major: Math.round(s * US), minor: Math.round((s * US) / parts) };
}

/** A ruler label: "0:05", or "0:05.5" when the marks are closer than a second. */
export function rulerLabel(us: number, major: number): string {
  if (major >= US) return clock(us);
  const whole = Math.floor(us / US);
  return `${clock(whole * US)}.${Math.round((us - whole * US) / 100_000)}`;
}

/**
 * Where each app draws its own buttons and captions over a vertical video, as shares of the frame. These are guides
 * (the apps move things between versions), close to what each platform publishes for 1080 x 1920.
 */
export type SafeArea = { id: string; label: string; top: number; bottom: number; left: number; right: number };
export const SAFE_AREAS: readonly SafeArea[] = [
  { id: "reels", label: "Reels", top: 0.14, bottom: 0.35, left: 0.06, right: 0.06 },
  { id: "shorts", label: "Shorts", top: 0.15, bottom: 0.35, left: 0.045, right: 0.18 },
  { id: "tiktok", label: "TikTok", top: 0.07, bottom: 0.25, left: 0.055, right: 0.11 },
];
/** For the other shapes: the classic title-safe margin. */
export const TITLE_SAFE: SafeArea = { id: "title", label: "Title safe", top: 0.1, bottom: 0.1, left: 0.1, right: 0.1 };
export const safeAreasFor = (a: Aspect): readonly SafeArea[] => (a === "9:16" ? SAFE_AREAS : [TITLE_SAFE]);
