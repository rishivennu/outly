import { DEFAULT_TEXT, FONTS, type FontName, type TextStyle } from "./doc-core";
import METRICS from "./font-metrics.json";

/**
 * R1563: the Editor's one text layout engine. A text clip becomes an SVG string here, and both sides draw that same
 * string: the browser preview loads it as an image, the export rasterises it with sharp at the export size. Nothing is
 * left to the renderer to decide: every line is broken here and placed with its own x and y, the stroke is a second
 * copy of the words under the fill, the shadow is a blurred third copy, italic is a fixed 12 degree slant.
 *
 * Line breaking uses real advance widths read from the font files (scripts/editor-font-metrics.mjs writes
 * lib/editor/font-metrics.json with @pdf-lib/fontkit). The table is the only measure on both sides, so the browser and
 * the server break a line at the same word. What it does not know: kerning and the joined shapes of Telugu and other
 * Indic conjuncts (each character is counted at its own width, which is a little wide, so a line may break a word
 * early but never spills past its box), and characters no shipped font has (emoji: counted 0.6 em, drawn by whatever
 * font the machine has).
 *
 * Sizes: `layoutText` and the SVG's viewBox are in CANVAS pixels (the 1080-wide canvas of doc-core). `scale` only sets
 * the pixel size of the image (preview: preview width / canvas width; export: export width / canvas width).
 *
 * The block (the picture this file makes) is the lines plus a margin on every side, see `layoutText`. The frame maths
 * (lib/editor/frame-core.ts) puts the block's centre at the canvas centre plus the clip's transform, so a text clip
 * moves, scales and turns exactly like a photo of that size.
 */

export type FontWeight = 400 | 500 | 700 | 900;
export type FontFile = { family: FontName; weight: FontWeight; file: string; dir: "lib/editor/fonts" | "lib/clipper/fonts" };

/** Every font file the Editor ships. The export machine needs the same files installed (or passed to the rasteriser). */
export const FONT_FILES: readonly FontFile[] = [
  { family: "Poppins", weight: 400, file: "Poppins-Regular.ttf", dir: "lib/editor/fonts" },
  { family: "Poppins", weight: 500, file: "Poppins-Medium.ttf", dir: "lib/editor/fonts" },
  { family: "Poppins", weight: 700, file: "Poppins-Bold.ttf", dir: "lib/clipper/fonts" },
  { family: "Poppins", weight: 900, file: "Poppins-Black.ttf", dir: "lib/editor/fonts" },
  { family: "Bebas Neue", weight: 400, file: "BebasNeue-Regular.ttf", dir: "lib/editor/fonts" },
  { family: "Noto Sans Telugu", weight: 700, file: "NotoSansTelugu-Bold.ttf", dir: "lib/clipper/fonts" },
];

/** The weights a family really has, lightest first (the inspector only offers these). */
export const fontWeights = (family: FontName): FontWeight[] => FONT_FILES.filter((f) => f.family === family).map((f) => f.weight);

/** The file drawn for a family at a weight: the nearest weight it ships; a tie goes to the heavier one. */
export function fontFile(family: FontName, weight: number): FontFile {
  const own = FONT_FILES.filter((f) => f.family === family);
  const pool = own.length ? own : FONT_FILES.filter((f) => f.family === DEFAULT_TEXT.font);
  let best = pool[0]!;
  for (const f of pool) {
    const d = Math.abs(f.weight - weight);
    const b = Math.abs(best.weight - weight);
    if (d < b || (d === b && f.weight > best.weight)) best = f;
  }
  return best;
}

type Metric = { upem: number; ascent: number; descent: number; lineGap: number; capHeight: number; missing: number; space: number; runs: number[][] };
const RAW = METRICS as unknown as Record<string, Metric>;
const tables = new Map<string, Map<number, number>>();

function table(file: string): Map<number, number> {
  let t = tables.get(file);
  if (!t) {
    t = new Map();
    for (const run of RAW[file]?.runs ?? []) for (let i = 1; i < run.length; i++) t.set(run[0]! + i - 1, run[i]!);
    tables.set(file, t);
  }
  return t;
}

export const fontMetric = (file: string): Metric | undefined => RAW[file];
export const hasGlyph = (file: string, cp: number) => table(file).has(cp);

/** Joiners and variation selectors: no width of their own. */
const ZERO = (cp: number) => cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0x2060 || (cp >= 0xfe00 && cp <= 0xfe0f);
const MARK = /\p{M}/u;
/** Viramas: the next consonant joins the one before (Devanagari, Bengali, Gurmukhi, Gujarati, Tamil, Telugu, Kannada, Malayalam). */
const VIRAMA = new Set([0x094d, 0x09cd, 0x0a4d, 0x0acd, 0x0bcd, 0x0c4d, 0x0ccd, 0x0d4d]);

/** The file one character is drawn with: the chosen one when it has the glyph, else the first shipped font that does. */
function fileFor(cp: number, main: FontFile): FontFile {
  if (hasGlyph(main.file, cp)) return main;
  for (const family of FONTS) {
    if (family === main.family) continue;
    const f = fontFile(family, main.weight);
    if (hasGlyph(f.file, cp)) return f;
  }
  return main;
}

/** One character's width in em (1 = the font size). */
function cpEm(cp: number, main: FontFile): number {
  if (ZERO(cp)) return 0;
  const f = fileFor(cp, main);
  const m = RAW[f.file];
  if (!m) return 0.6;
  const w = table(f.file).get(cp);
  if (w !== undefined) return w / m.upem;
  return MARK.test(String.fromCodePoint(cp)) ? 0 : m.missing / m.upem;
}

/** The pieces a word may be broken between: a character with the marks, joiners and joined consonants that follow it. */
export function clusters(s: string): string[] {
  const out: string[] = [];
  let join = false;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    const glue = out.length > 0 && (join || ZERO(cp) || MARK.test(ch));
    if (glue) out[out.length - 1] += ch;
    else out.push(ch);
    join = cp === 0x200d || VIRAMA.has(cp);
  }
  return out;
}

/** A string's width in canvas pixels at `size`, with `letter` em added after every character but the last. */
export function measure(s: string, style: Pick<TextStyle, "font" | "weight" | "size" | "letter">): number {
  const main = fontFile(style.font, style.weight);
  let em = 0;
  let n = 0;
  for (const ch of s) {
    em += cpEm(ch.codePointAt(0)!, main);
    n++;
  }
  return (em + (style.letter ?? 0) * Math.max(0, n - 1)) * style.size;
}

/** A style with every optional field filled, as both renderers read it. */
export function fullStyle(style: TextStyle | undefined): Required<Omit<TextStyle, "bg" | "stroke">> & { bg: string | null; stroke: string | null } {
  const s = { ...DEFAULT_TEXT, ...(style ?? {}) };
  return {
    font: s.font,
    size: s.size,
    weight: s.weight,
    color: s.color,
    align: s.align,
    bg: s.bg ?? null,
    bgOpacity: s.bgOpacity ?? 1,
    stroke: s.stroke ?? null,
    strokeW: s.stroke ? (s.strokeW ?? 0) : 0,
    shadow: s.shadow ?? false,
    upper: s.upper ?? false,
    italic: s.italic ?? false,
    lineHeight: s.lineHeight ?? 1.15,
    letter: s.letter ?? 0,
    maxW: s.maxW ?? 0.86,
    animIn: s.animIn ?? "none",
    animOut: s.animOut ?? "none",
  };
}

export type TextRun = { text: string; family: FontName; weight: FontWeight; file: string };
export type TextLine = { text: string; width: number; runs: TextRun[] };
export type TextLayout = {
  lines: TextLine[];
  /** The widest line, in canvas pixels. */
  textW: number;
  /** One line's height: size x lineHeight. */
  lineH: number;
  /** From a line's top to its baseline. */
  baseline: number;
  /** The margin between the block's edge and the words: `fx` (room for stroke, shadow and slant) plus the box's own padding. */
  padX: number;
  padY: number;
  fx: number;
  /** The block: what the SVG draws and what the frame maths places. Whole canvas pixels. */
  width: number;
  height: number;
  /** The font files the lines use (the preview embeds exactly these). */
  files: string[];
};

/** The words exactly as drawn: upper case when asked, tabs as spaces, no control characters. */
export function shownText(text: string, upper: boolean): string {
  const clean = text.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[\u0000-\u0009\u000b-\u001f\u007f\ufffe\uffff]/g, "");
  return upper ? clean.toUpperCase() : clean;
}

function runsOf(line: string, main: FontFile): TextRun[] {
  const runs: TextRun[] = [];
  for (const ch of line) {
    const cp = ch.codePointAt(0)!;
    const last = runs[runs.length - 1];
    // Spaces, marks and joiners stay with the run they are in, so a fallback run is not cut at every space.
    const f = last && (ch === " " || ZERO(cp) || MARK.test(ch)) ? null : fileFor(cp, main);
    if (last && (!f || f.file === last.file)) last.text += ch;
    else if (f) runs.push({ text: ch, family: f.family, weight: f.weight, file: f.file });
    else runs.push({ text: ch, family: main.family, weight: main.weight, file: main.file });
  }
  return runs;
}

/**
 * Breaks the words into lines no wider than maxW x canvasWidth and sizes the block.
 *
 * Rules: "\n" always starts a line (an empty line keeps its height). Inside a paragraph words are split at single
 * spaces and packed greedily; the space a line breaks at is dropped. A word wider than a whole line is cut between
 * characters (never inside a character and its marks). Widths come from the metrics table only.
 */
export function layoutText(text: string, style: TextStyle | undefined, canvasWidth: number): TextLayout {
  const s = fullStyle(style);
  const main = fontFile(s.font, s.weight);
  const max = Math.max(s.size, s.maxW * canvasWidth);
  const w = (str: string) => measure(str, s);
  const raw: string[] = [];
  for (const para of shownText(text, s.upper).split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      const next = line ? `${line} ${word}` : word;
      if (w(next) <= max) {
        line = next;
        continue;
      }
      if (line.trim()) raw.push(line.trimEnd());
      line = "";
      if (w(word) <= max) {
        line = word;
        continue;
      }
      for (const c of clusters(word)) {
        if (line && w(line + c) > max) {
          raw.push(line);
          line = c;
        } else line += c;
      }
    }
    raw.push(line.trimEnd());
  }
  const lines: TextLine[] = raw.map((t) => ({ text: t, width: w(t), runs: runsOf(t, main) }));
  const textW = lines.reduce((m, l) => Math.max(m, l.width), 0);
  const metric = RAW[main.file];
  const k = s.size / (metric?.upem ?? 1000);
  const asc = (metric?.ascent ?? 1000) * k;
  const desc = -(metric?.descent ?? -300) * k;
  const lineH = s.size * s.lineHeight;
  const baseline = (lineH - (asc + desc)) / 2 + asc;
  const shadow = s.shadow ? SHADOW_BLUR * s.size * 3 + SHADOW_DY * s.size : 0;
  const fx = Math.ceil(Math.max(s.strokeW, shadow) + (s.italic ? s.size * 0.22 : 0) + 2);
  const padX = fx + (s.bg ? Math.round(s.size * BG_PAD_X) : 0);
  const padY = fx + (s.bg ? Math.round(s.size * BG_PAD_Y) : 0);
  const files = [...new Set(lines.flatMap((l) => l.runs.map((r) => r.file)))];
  if (!files.length) files.push(main.file);
  return { lines, textW, lineH, baseline, padX, padY, fx, width: Math.ceil(textW + 2 * padX), height: Math.ceil(lines.length * lineH + 2 * padY), files };
}

/** The box behind the words: its padding and corner radius, as shares of the font size. */
export const BG_PAD_X = 0.32;
export const BG_PAD_Y = 0.16;
export const BG_RADIUS = 0.2;
/** The shadow: straight down by SHADOW_DY x size, blurred with a standard deviation of SHADOW_BLUR x size, 55% black. */
export const SHADOW_DY = 0.05;
export const SHADOW_BLUR = 0.05;
export const SHADOW_ALPHA = 0.55;
/** Italic is a slant of this many degrees (no italic font files ship). */
export const ITALIC_DEG = 12;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n2 = (n: number) => String(Math.round(n * 100) / 100);

export type TextSvg = {
  svg: string;
  /** The block in canvas pixels (the same numbers as layoutText). */
  width: number;
  height: number;
  /** The image's pixel size: the block x scale, at least 1. */
  pxWidth: number;
  pxHeight: number;
  files: string[];
};

/**
 * The picture of a text clip: one SVG, `width x height` canvas pixels drawn at `scale`.
 *
 * `fontCss` is put in a <style> first. The browser passes @font-face rules with the font files inlined (an SVG shown
 * as an image can't reach the page's fonts); the export passes nothing and relies on the files being installed.
 * Order, bottom to top: box, shadow, stroke, fill.
 */
export function textSvg(text: string, style: TextStyle | undefined, canvasWidth: number, scale = 1, o: { fontCss?: string } = {}): TextSvg {
  const s = fullStyle(style);
  const L = layoutText(text, style, canvasWidth);
  const anchor = s.align === "left" ? "start" : s.align === "right" ? "end" : "middle";
  const x = s.align === "left" ? L.padX : s.align === "right" ? L.width - L.padX : L.width / 2;
  const main = fontFile(s.font, s.weight);
  const slant = s.italic ? ` skewX(-${ITALIC_DEG})` : "";
  const letter = s.letter ? ` letter-spacing="${n2(s.letter * s.size)}"` : "";
  const body = (paint: string) =>
    L.lines
      .map((l, i) => {
        if (!l.text) return "";
        const y = L.padY + i * L.lineH + L.baseline;
        const spans = l.runs.map((r) => (r.file === main.file ? esc(r.text) : `<tspan font-family="${esc(r.family)}" font-weight="${r.weight}">${esc(r.text)}</tspan>`)).join("");
        return `<text xml:space="preserve" transform="translate(${n2(x)} ${n2(y)})${slant}" text-anchor="${anchor}"${paint}>${spans}</text>`;
      })
      .join("");
  const parts: string[] = [];
  const pxWidth = Math.max(1, Math.round(L.width * scale));
  const pxHeight = Math.max(1, Math.round(L.height * scale));
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${pxWidth}" height="${pxHeight}" viewBox="0 0 ${L.width} ${L.height}">`);
  const blur = SHADOW_BLUR * s.size;
  if (o.fontCss || s.shadow) {
    parts.push("<defs>");
    if (o.fontCss) parts.push(`<style>${o.fontCss}</style>`);
    if (s.shadow) parts.push(`<filter id="sh" filterUnits="userSpaceOnUse" x="0" y="0" width="${L.width}" height="${L.height}"><feGaussianBlur stdDeviation="${n2(blur)}"/></filter>`);
    parts.push("</defs>");
  }
  if (s.bg) parts.push(`<rect x="${L.fx}" y="${L.fx}" width="${L.width - 2 * L.fx}" height="${L.height - 2 * L.fx}" rx="${n2(s.size * BG_RADIUS)}" fill="${s.bg}" fill-opacity="${n2(s.bgOpacity)}"/>`);
  parts.push(`<g font-family="${esc(main.family)}" font-weight="${main.weight}" font-size="${n2(s.size)}"${letter} style="font-kerning:none">`);
  if (s.shadow) parts.push(`<g filter="url(#sh)" opacity="${SHADOW_ALPHA}" transform="translate(0 ${n2(SHADOW_DY * s.size)})">${body(` fill="#000000"${s.strokeW > 0 ? ` stroke="#000000" stroke-width="${n2(2 * s.strokeW)}" stroke-linejoin="round"` : ""}`)}</g>`);
  if (s.stroke && s.strokeW > 0) parts.push(body(` fill="none" stroke="${s.stroke}" stroke-width="${n2(2 * s.strokeW)}" stroke-linejoin="round"`));
  parts.push(body(` fill="${s.color}"`));
  parts.push("</g></svg>");
  return { svg: parts.join(""), width: L.width, height: L.height, pxWidth, pxHeight, files: L.files };
}

/** @font-face rules for the given files; `src` gives each file's address (the preview passes data: URLs). */
export function fontFaceCss(files: readonly string[], src: (file: string) => string | null | undefined): string {
  return files
    .map((file) => {
      const f = FONT_FILES.find((x) => x.file === file);
      const url = f && src(file);
      return f && url ? `@font-face{font-family:"${f.family}";font-weight:${f.weight};font-style:normal;src:url("${url}") format("truetype");}` : "";
    })
    .join("");
}
