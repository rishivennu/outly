/**
 * R1564 phase 3, the pure side of two timeline helpers the Editor asks the server for:
 *
 * SILENCE  ffmpeg's silencedetect over the part of a file one clip plays. The quiet stretches come back in timeline
 *          time (the clip's start, in-point and speed applied), shortened by PAD at each end so a cut never eats the
 *          edge of a word, and only when at least `minMs` is left. The Editor shows them and cuts the ones kept.
 * REFRAME  the Clipper's face framing (lib/clipper/auto-reframe.ts) over one video clip, for a 9:16, 1:1 or 16:9
 *          canvas. Each camera shot becomes one piece of the clip: a crop (shares of each edge, doc-core's Crop) that
 *          has the canvas's shape, so `fit: "cover"` fills the canvas with exactly that window. A shot with no steady
 *          face keeps the whole picture (`fit: "contain"`); a two-person "split" shot is framed on the middle of the two.
 *
 * Nothing here writes the project: the Editor applies the answer as ordinary edits, so Undo covers it.
 */
import type { Layout, Shot } from "../clipper/reframe-core";
import type { Crop } from "./doc-core";
import { US } from "./doc-core";

export const SILENCE_DB_DEFAULT = -35;
export const SILENCE_DB_MIN = -70;
export const SILENCE_DB_MAX = -15;
export const SILENCE_MIN_MS_DEFAULT = 700;
export const SILENCE_MIN_MS_MIN = 200;
export const SILENCE_MIN_MS_MAX = 10_000;
/** Kept at each end of a quiet stretch. */
export const SILENCE_PAD_US = 120_000;
/** The longest piece of a file one request reads (sound decodes fast; this is a few seconds of work). */
export const SILENCE_WINDOW_MAX_US = 60 * 60 * US;
/** The longest clip auto reframe looks at in one request (the Clipper's analysis budget is 45 s). */
export const REFRAME_WINDOW_MAX_US = 10 * 60 * US;
export const REFRAME_ASPECTS = ["9:16", "1:1", "16:9"] as const;
export type ReframeAspect = (typeof REFRAME_ASPECTS)[number];
export const isReframeAspect = (a: string): a is ReframeAspect => (REFRAME_ASPECTS as readonly string[]).includes(a);

export type Range = { start: number; end: number };

/** The clip's piece of its file, in source microseconds. */
export function sourceWindow(c: { in?: number; dur: number; speed?: number }, fileUs: number | null): Range {
  const start = Math.max(0, c.in ?? 0);
  const want = start + Math.round(c.dur * (c.speed ?? 1));
  return { start, end: fileUs && fileUs > start ? Math.min(want, fileUs) : want };
}

const sec = (us: number) => (us / US).toFixed(3);

/** silencedetect over [start, end) of `input`. Its findings go to stdout (ametadata), so a long file's are all kept. */
export function silenceArgs(input: string, format: string, w: Range, noiseDb: number, minMs: number): string[] {
  const http = /^https?:\/\//i.test(input);
  return [
    "-hide_banner", "-nostdin", "-v", "error", "-nostats",
    ...(http ? ["-rw_timeout", "15000000"] : []),
    "-ss", sec(w.start), "-t", sec(Math.max(1, w.end - w.start)),
    "-protocol_whitelist", http ? "http,https,tcp,tls,crypto" : "file",
    "-f", format, "-i", input,
    "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-af", `aresample=16000,aformat=channel_layouts=mono,silencedetect=n=${Math.round(noiseDb)}dB:d=${(minMs / 1000).toFixed(3)},ametadata=mode=print:file=-`,
    "-f", "null", "-",
  ];
}

/** Quiet stretches from silencedetect's lines, seconds from the window start -> source microseconds. An open end runs to the window's end. */
export function parseSilence(log: string, w: Range): Range[] {
  const len = w.end - w.start;
  const out: Range[] = [];
  let open: number | null = null;
  for (const m of log.matchAll(/silence_(start|end)[=:]\s*(-?[\d.]+)/g)) {
    const t = Math.round(Number(m[2]) * US);
    if (!Number.isFinite(t)) continue;
    if (m[1] === "start") open = Math.max(0, t);
    else if (open !== null) {
      out.push({ start: w.start + open, end: w.start + Math.min(len, Math.max(open, t)) });
      open = null;
    }
  }
  if (open !== null && open < len) out.push({ start: w.start + open, end: w.end });
  return out;
}

/** Source ranges -> timeline ranges for this clip, padded, clamped to the clip and dropped when under `minUs`. */
export function silenceOnTimeline(c: { start: number; dur: number; in?: number; speed?: number }, ranges: Range[], minUs: number, pad = SILENCE_PAD_US): Range[] {
  const inPt = c.in ?? 0;
  const speed = c.speed ?? 1;
  const end = c.start + c.dur;
  const out: Range[] = [];
  for (const r of ranges) {
    const a = c.start + Math.round((r.start - inPt) / speed);
    const b = c.start + Math.round((r.end - inPt) / speed);
    // The clip's own edges need no pad: nothing is heard beyond them.
    const s = Math.max(c.start, a <= c.start ? c.start : a + pad);
    const e = Math.min(end, b >= end ? end : b - pad);
    if (e - s >= minUs) out.push({ start: s, end: e });
  }
  return out;
}

/** The crop (shares of each edge) of a window with the canvas's shape, slid to (x, y) 0..1 as the Clipper's layouts are. */
export function cropFor(w: number, h: number, W: number, H: number, x: number, y: number): Crop | null {
  if (!(w > 0 && h > 0 && W > 0 && H > 0)) return null;
  const target = W / H;
  const cw = w / h > target ? (h * target) / w : 1;
  const ch = w / h > target ? 1 : w / target / h;
  // Already the canvas's shape, or so far from it that a crop would leave a sliver (cover crops the middle then).
  if ((cw > 0.999 && ch > 0.999) || cw < 0.06 || ch < 0.06) return null;
  const c01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.5));
  const l = (1 - cw) * c01(x);
  const t = (1 - ch) * c01(y);
  const r4 = (v: number) => Math.max(0, Math.round(v * 10_000) / 10_000);
  return { l: r4(l), t: r4(t), r: r4(1 - cw - l), b: r4(1 - ch - t) };
}

export type ReframePiece = { start: number; dur: number; in: number; fit: "cover" | "contain"; crop: Crop | null; kind: Layout["kind"] };

/** One piece of the clip per shot (seconds from the window start), in timeline time. Neighbours that frame alike merge. */
export function reframePieces(c: { start: number; dur: number; in?: number; speed?: number }, shots: Shot[], src: { width: number; height: number }, canvas: { width: number; height: number }): ReframePiece[] {
  const inPt = c.in ?? 0;
  const speed = c.speed ?? 1;
  const end = c.start + c.dur;
  const pieces: ReframePiece[] = [];
  const sorted = [...shots].sort((a, b) => a.from - b.from);
  for (const [i, s] of sorted.entries()) {
    const a = i === 0 ? c.start : Math.min(end, c.start + Math.round((s.from * US) / speed));
    const b = i === sorted.length - 1 ? end : Math.min(end, c.start + Math.round((s.to * US) / speed));
    if (b <= a) continue;
    const L = s.layout;
    const x = L.kind === "crop" ? L.x : L.kind === "split" ? (L.a + L.b) / 2 : 0.5;
    const y = L.kind === "crop" ? L.y : 0.5;
    const crop = L.kind === "blur" ? null : cropFor(src.width, src.height, canvas.width, canvas.height, x, y);
    const fit = L.kind === "blur" ? "contain" : "cover";
    const prev = pieces.at(-1);
    if (prev && prev.fit === fit && JSON.stringify(prev.crop) === JSON.stringify(crop)) {
      prev.dur = b - prev.start;
      continue;
    }
    pieces.push({ start: a, dur: b - a, in: inPt + Math.round((a - c.start) * speed), fit, crop, kind: L.kind });
  }
  return pieces.length ? pieces : [{ start: c.start, dur: c.dur, in: inPt, fit: "cover", crop: cropFor(src.width, src.height, canvas.width, canvas.height, 0.5, 0.5), kind: "crop" }];
}
