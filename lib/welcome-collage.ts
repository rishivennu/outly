/**
 * R1389: the welcome's art, a sticker collage, as data. components/shell/WelcomeCollage.tsx draws it and globals.css
 * (.wc-*) lays it out. WELCOME is seven cut-paper chips, one letter on each, drawn as SVG paths at a 200-unit cap
 * height (outlines from Archivo Black, Bricolage Grotesque and Pixelify Sans, all SIL Open Font License), so the art
 * needs no web font. Every chip is a fixed rough polygon around its letter, so the server and the browser draw the
 * same shapes. The stickers are Outlly's own Volume One set, served from this origin as WebP at two widths.
 */

/** The collage's colours (globals.css .pwa-welcome --c-*): the same in light and dark, like real paper. */
export type CollageInk = "lime" | "ink" | "paper" | "purple" | "pink" | "lavender" | "cyan";

export interface CollageLetter {
  ch: string;
  /** The glyph's box, in path units. */
  w: number;
  h: number;
  /** Tilt in degrees and a small vertical offset, so the word looks pasted down by hand. */
  rot: number;
  dy: number;
  fill: CollageInk;
  line: CollageInk;
  /** The chip's paper. */
  card: CollageInk;
  chip: string;
  d: string;
}

/** Room around each glyph for its chip, in path units. */
export const COLLAGE_PAD = 30;

export const COLLAGE_LETTERS: readonly CollageLetter[] = [
  { ch: "W", w: 288, h: 200, rot: -7, dy: 4, fill: "lime", line: "ink", card: "paper",
    chip: "M-26 -23 141 -25 312 -27 309 117 309 220 140 226 -20 223 -24 83Z",
    d: "M170 200 144 78H143L117 200H47L0 0H67L90 113H91L114 0H177L201 113H202L224 0H288L241 200Z" }, // Archivo Black
  { ch: "E", w: 88, h: 200, rot: 4, dy: -6, fill: "paper", line: "ink", card: "purple",
    chip: "M-22 -24 46 -29 114 -20 115 103 111 221 35 231 -18 218 -22 92Z",
    d: "M0 200V0H47V200ZM33 200V162H88V200ZM33 116V81H81V116ZM33 38V0H88V38Z" }, // Bricolage Grotesque
  { ch: "L", w: 137, h: 185, rot: -3, dy: 8, fill: "ink", line: "paper", card: "lime",
    chip: "M-23 -20 78 -28 163 -21 164 94 155 207 67 209 -23 206 -22 92Z",
    d: "M25 185V161H0V0H36V147H101V122H137V161H112V185Z" }, // Pixelify Sans
  { ch: "C", w: 200, h: 207, rot: 6, dy: -3, fill: "pink", line: "ink", card: "lavender",
    chip: "M-21 -20 94 -21 220 -21 222 119 220 232 94 236 -24 234 -21 85Z",
    d: "M200 86H139Q139 68 130 58Q120 48 103 48Q84 48 75 60Q66 72 66 94V113Q66 134 75 147Q84 159 103 159Q122 159 131 149Q141 140 141 122H200Q200 163 175 185Q150 207 104 207Q53 207 26 181Q0 155 0 103Q0 52 26 26Q53 0 104 0Q148 0 174 22Q200 44 200 86Z" }, // Archivo Black
  { ch: "O", w: 184, h: 208, rot: -5, dy: 5, fill: "lime", line: "ink", card: "ink",
    chip: "M-28 -27 90 -24 203 -27 207 120 203 233 86 230 -23 230 -26 104Z",
    d: "M91 208Q70 208 53 202Q36 195 24 182Q12 169 6 150Q0 130 0 105Q0 69 12 46Q23 23 44 12Q65 0 93 0Q114 0 131 7Q148 13 160 26Q172 39 178 59Q184 78 184 104Q184 130 177 150Q171 169 159 182Q146 195 129 202Q112 208 91 208ZM93 168Q107 168 116 161Q125 155 129 141Q133 127 133 106Q133 84 129 69Q124 55 115 47Q105 40 92 40Q78 40 69 47Q60 54 55 68Q51 83 51 104Q51 120 53 132Q56 144 61 152Q67 160 75 164Q82 168 93 168Z" }, // Bricolage Grotesque
  { ch: "M", w: 179, h: 200, rot: 3, dy: -8, fill: "paper", line: "ink", card: "cyan",
    chip: "M-22 -24 94 -30 204 -24 205 103 200 221 77 228 -23 228 -25 84Z",
    d: "M0 200V0H77L92 158H92L105 0H179V200H135V42H135L113 200H67L45 42H44V200Z" }, // Bricolage Grotesque
  { ch: "E", w: 137, h: 185, rot: -6, dy: 2, fill: "lime", line: "ink", card: "pink",
    chip: "M-25 -23 60 -28 156 -28 161 94 158 210 52 212 -27 211 -23 77Z",
    d: "M25 185V161H0V25H25V0H112V25H137V63H101V39H36V73H87V112H36V147H101V122H137V161H112V185Z" }, // Pixelify Sans
];

/** Where a sticker sits: left and top in % of the stage, width in % of the stage width, tilt in degrees. */
export type StickerSpot = readonly [x: number, y: number, w: number, rot: number];

export interface CollageSticker {
  name: string;
  /** The 400 file's size (intrinsic ratio, no layout shift). */
  w: number;
  h: number;
  desk: StickerSpot;
  /** Phones (under 640px) move it here; null hides it there. */
  phone: StickerSpot | null;
  /** Sits under the paper band instead of on top. */
  under?: true;
}

export const COLLAGE_STICKERS: readonly CollageSticker[] = [
  { name: "rocket-badge", w: 400, h: 397, desk: [2, -4, 9.5, -10], phone: [1, -2, 19, -10] },
  { name: "star-cluster", w: 400, h: 373, desk: [19, -12, 8, 8], phone: [79, -6, 19, 8] },
  { name: "sparkle-oval", w: 400, h: 248, desk: [42, -9, 8.5, -6], phone: [41, 0, 20, -5], under: true },
  { name: "pixel-rocket", w: 400, h: 432, desk: [71, -12, 6, 9], phone: null },
  { name: "globe-orbit", w: 400, h: 288, desk: [84, -6, 13, 6], phone: null },
  { name: "pip-hi", w: 400, h: 375, desk: [0, 58, 14, -6], phone: [-2, 74, 31, -6] },
  { name: "liftoff", w: 400, h: 400, desk: [33, 68, 11, 8], phone: [70, 76, 26, 8] },
  { name: "post-on", w: 400, h: 397, desk: [61, 75, 8, -5], phone: [44, 84, 17, -5] },
  { name: "creator-mode", w: 400, h: 225, desk: [82, 70, 15, 5], phone: null },
];

export const STICKER_WIDTHS = [240, 400] as const;

/** Phones hide the stickers that have no phone spot, so the head script only preloads those on wider screens. */
export const stickerMedia = (s: Pick<CollageSticker, "phone">) => (s.phone ? "" : "(min-width: 640px)");

export const stickerSrcSet = (name: string) => STICKER_WIDTHS.map((w) => `/brand/welcome/stk-${name}-${w}.webp ${w}w`).join(", ");

/**
 * The width a sticker draws at, for its srcset: on a phone the stage is the screen less 40px of padding, on a tablet
 * it is 480px, on a desktop at most 1120px. A sticker hidden on phones asks for the smallest file there.
 */
export function stickerSizes(s: Pick<CollageSticker, "desk" | "phone">) {
  const phone = s.phone ? `calc((100vw - 40px) * ${s.phone[2] / 100})` : "1px";
  return `(max-width: 639px) ${phone}, (max-width: 1023px) ${Math.round(s.desk[2] * 4.8)}px, ${Math.round(s.desk[2] * 11.2)}px`;
}
