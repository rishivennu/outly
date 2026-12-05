/** R1389: the welcome's art is a sticker collage (WELCOME in cut-paper chips on a torn ruled strip, Volume One stickers). */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { COLLAGE_LETTERS, COLLAGE_PAD, COLLAGE_STICKERS, STICKER_WIDTHS } from "../lib/welcome-collage";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const w = src("components/shell/PwaWelcome.tsx");
const art = src("components/shell/WelcomeCollage.tsx");
const css = src("app/globals.css");
const block = css.slice(css.indexOf("/* 1100 first launch from the Home Screen (PwaWelcome)"), css.indexOf("@keyframes wc-pop"));
const moving = block.slice(block.indexOf("@media (prefers-reduced-motion: no-preference)"), block.indexOf("@media (prefers-reduced-motion: reduce)"));
const still = block.slice(block.indexOf("@media (prefers-reduced-motion: reduce)"), block.indexOf("@keyframes pw-fade"));

/** A WebP's canvas size (VP8X: 24-bit little-endian width-1 and height-1 at bytes 24 and 27). */
function webpSize(p: string) {
  const b = readFileSync(p);
  expect(b.subarray(12, 16).toString("ascii")).toBe("VP8X"); // has alpha
  return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
}

describe("R1389 the word", () => {
  test("seven chips spell WELCOME, each a fixed rough polygon round its glyph", () => {
    expect(COLLAGE_LETTERS.map((l) => l.ch).join("")).toBe("WELCOME");
    for (const l of COLLAGE_LETTERS) {
      expect(l.chip).toMatch(/^M(-?\d+ -?\d+ ){7}-?\d+ -?\d+Z$/);
      const nums = l.chip.slice(1, -1).split(" ").map(Number);
      const xs = nums.filter((_, i) => i % 2 === 0);
      const ys = nums.filter((_, i) => i % 2 === 1);
      // the chip covers the glyph and stays within 2 units of the letter's box (glyph plus COLLAGE_PAD on every side;
      // the svg shows overflow, so the rough edge and its white stroke may spill a little)
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(-COLLAGE_PAD - 2);
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(-COLLAGE_PAD - 2);
      expect(Math.max(...xs)).toBeLessThanOrEqual(l.w + COLLAGE_PAD + 2);
      expect(Math.max(...ys)).toBeLessThanOrEqual(l.h + COLLAGE_PAD + 2);
      // corners: points 0, 6, 7 are the left edge, 2, 3, 4 the right; 1 and 5 the middles of the top and bottom edges
      for (const i of [0, 6, 7]) expect(xs[i]).toBeLessThan(0);
      for (const i of [2, 3, 4]) expect(xs[i]).toBeGreaterThan(l.w);
      for (const i of [0, 1, 2]) expect(ys[i]).toBeLessThan(0);
      for (const i of [4, 5, 6]) expect(ys[i]).toBeGreaterThan(l.h);
      expect(Math.abs(l.rot)).toBeLessThanOrEqual(8);
    }
    // the desktop unit spans the whole word: the boxes add up to the 1633 in --u
    expect(COLLAGE_LETTERS.reduce((n, l) => n + l.w + 2 * COLLAGE_PAD, 0)).toBe(1633);
    expect(block).toContain(".wc-word { --u: calc(76cqw / 1633);");
  });
  test("phones set it WEL / COME", () => {
    expect(art).toContain("const BREAK_AT = 3;");
    expect(COLLAGE_LETTERS.slice(0, 3).map((l) => l.ch).join("")).toBe("WEL");
    expect(block).toMatch(/@media \(max-width: 639px\) \{[^@]*\.wc-br \{ display: block; \}/);
  });
});

describe("R1389 the stickers", () => {
  test("nine on a desktop, six on a phone; local WebP at both widths with their real sizes", () => {
    expect(COLLAGE_STICKERS.length).toBe(9);
    expect(COLLAGE_STICKERS.filter((s) => s.phone).length).toBe(6);
    for (const s of COLLAGE_STICKERS) {
      for (const width of STICKER_WIDTHS) expect(existsSync(`public/brand/welcome/stk-${s.name}-${width}.webp`)).toBe(true);
      expect(webpSize(`public/brand/welcome/stk-${s.name}-400.webp`)).toEqual({ w: s.w, h: s.h });
      expect(webpSize(`public/brand/welcome/stk-${s.name}-240.webp`).w).toBe(240);
    }
    expect(block).toMatch(/@media \(max-width: 639px\) \{[^@]*\.wc-desk \{ display: none; \}/);
  });
  test("decoration only: hidden from screen readers, empty alt, lazy (preloaded when it greets), never dragged or in the way of a tap", () => {
    expect(art).toContain('<div className="wc-stage" aria-hidden="true">');
    for (const k of ['alt=""', 'loading="lazy"', 'decoding="async"', "draggable={false}", "width={s.w}", "height={s.h}"]) expect(art).toContain(k);
    expect(art).not.toMatch(/https?:\/\//);
    expect(block).toMatch(/\.wc-stage \{[^}]*user-select: none; pointer-events: none;/);
    expect(block).toMatch(/@media \(forced-colors: active\) \{[^@]*\.wc-stage \{ forced-color-adjust: none; \}/);
  });
});

describe("R1389 the screen", () => {
  test("the collage sits between the top bar and the greeting; the old art and its pixel font are gone", () => {
    const at = (k: string) => w.indexOf(k);
    expect(at("</header>")).toBeLessThan(at("<WelcomeCollage />"));
    expect(at("<WelcomeCollage />")).toBeLessThan(at('<p id="pw-title" className="pw-title pw-b">'));
    expect(w).toContain('<span className="pw-hl" suppressHydrationWarning>');
    expect(w).toContain('import { X } from "lucide-react";');
    expect(w).not.toMatch(/WelcomeArt|welcomeFont|pw-say|"pw-br"|Rocket|Link2|PlayCircle/);
    for (const f of ["components/shell/WelcomeArt.tsx", "components/shell/welcome-font.ts"]) expect(existsSync(f)).toBe(false);
    for (const n of ["kiki", "koko"]) expect(existsSync(`public/brand/welcome/${n}-480.webp`)).toBe(true); // the workshops page
  });
  test("short screens shrink the collage and type, and keep 44px targets", () => {
    expect(block).toMatch(/@media \(max-height: 700px\) and \(max-width: 1023px\) \{[^@]*\.pw-cta \{ height: 48px; \}/);
    expect(block).toMatch(/@media \(max-height: 600px\) and \(max-width: 1023px\) \{[^@]*\.pw-cta \{ height: 46px; \}/);
    expect(block).toMatch(/\.pw-x \{[^}]*width: 44px; height: 44px/);
  });
  test("from 640px the word is one row, so the band takes the desktop shape (no empty ruled lines under it)", () => {
    expect(block).toMatch(/@media \(min-width: 640px\) \{\s*\.wc-stage \{ padding: 11% 0 13\.5%; \}\s*\.wc-band \{ left: 3%; right: 3%; top: 20%; bottom: 18%; \}/);
    // after the short-screen tiers, so their phone paddings never reach the one-row layout
    expect(block.indexOf("@media (min-width: 640px) {")).toBeGreaterThan(block.indexOf("@media (max-height: 600px) and (max-width: 1023px)"));
  });
  test("the greeting is the site's Bricolage at 800, centred", () => {
    expect(block).toMatch(/\.pw-title \{[^}]*text-align: center;[^}]*font-family: var\(--font-bricolage\),[^}]*font-weight: 800;/);
  });
  test("the screen's colour is opaque on its own, so the status bar can match it (lib/theme/statusbar.ts)", () => {
    expect(block).toMatch(/html\[data-welcome\] \.pwa-welcome \{[^}]*background-color: var\(--pw-bg\);\s*background-image: var\(--wc-grain\), radial-gradient/);
    for (const m of block.matchAll(/--pw-bg: (hsl\([^)]*\))/g)) expect(m[1]).not.toContain("/");
    expect(block).not.toMatch(/html(\.dark)?\[data-welcome\] \.pwa-welcome \{[^}]*\bbackground: /);
  });
  test("the entrance starts within .25s and settles well before the screen steps aside on its own", () => {
    const letter = /\.wc-l \{ animation: wc-drop \.(\d+)s[^}]*calc\((\d+)ms \+ var\(--i\) \* (\d+)ms\)/.exec(moving)!;
    const sticker = /\.wc-s \{ animation: wc-pop \.(\d+)s[^}]*calc\((\d+)ms \+ var\(--j\) \* (\d+)ms\)/.exec(moving)!;
    const lastLetter = Number(letter[2]) + (COLLAGE_LETTERS.length - 1) * Number(letter[3]);
    const lastSticker = Number(sticker[2]) + (COLLAGE_STICKERS.length - 1) * Number(sticker[3]);
    expect(Math.max(lastLetter, lastSticker)).toBeLessThanOrEqual(250);
    expect(lastSticker + Number(sticker[1]) * 100).toBeLessThan(1500 / 2); // WELCOME_AUTO_MS
    expect(w).toContain("export const WELCOME_AUTO_MS = 1_500;");
    // reduced motion: the plain fade only
    expect(still).not.toMatch(/wc-(band|drop|pop)/);
  });
  test("no en or em dashes in the new files", () => {
    for (const f of ["lib/welcome-collage.ts", "components/shell/WelcomeCollage.tsx"]) expect(src(f)).not.toMatch(/[\u2013\u2014]/);
    expect(block).not.toMatch(/[\u2013\u2014]/);
  });
});
