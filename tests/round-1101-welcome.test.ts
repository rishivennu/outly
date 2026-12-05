/** 1101: the Home Screen welcome redesigned after the reference (headline, hero art, stacked actions, text link). */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { HEADLINE_NOWRAP, WELCOME_DEFAULT, WELCOME_OLD_TITLE, headlineParts, normalizeWelcome } from "../lib/pwa-welcome";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const w = src("components/shell/PwaWelcome.tsx");
const css = src("app/globals.css");
const block = css.slice(css.indexOf("/* 1100 first launch from the Home Screen (PwaWelcome)"), css.indexOf("@keyframes wc-pop"));

describe("1101 headline", () => {
  test("the new default, split per sentence, last word highlighted", () => {
    expect(WELCOME_DEFAULT.title).toBe("{greeting}, {name}. Let's get to it."); // 1142
    expect(headlineParts("Good morning, Maya. Let's get to it.")).toEqual({ lines: ["Good morning, Maya."], tail: "Let's get to", hl: "it." });
    expect(headlineParts("Hello")).toEqual({ lines: [], tail: "", hl: "Hello" });
    expect(headlineParts("Hi Maya. Ready? Go now.")).toEqual({ lines: ["Hi Maya.", "Ready?"], tail: "Go", hl: "now." });
  });
  test("short lines never break inside; long ones may wrap", () => {
    expect("Let's get to it.".length).toBeLessThanOrEqual(HEADLINE_NOWRAP);
    expect(w).toContain('t.length <= HEADLINE_NOWRAP && "pw-nowrap"');
    expect(block).toContain(".pw-nowrap { white-space: nowrap; }");
    // P2: on a narrow phone a long name must wrap, never widen the page past the close button.
    expect(block).toContain("@media (max-width: 420px) { .pw-nowrap { white-space: normal; overflow-wrap: anywhere; } }");
    expect(block).toContain("display: grid; grid-template-columns: minmax(0, 1fr);");
  });
  test("a saved copy of the old default follows the new one; a custom title stays", () => {
    expect(normalizeWelcome({ title: WELCOME_OLD_TITLE }).title).toBe(WELCOME_DEFAULT.title);
    expect(normalizeWelcome({ title: "Welcome! Let's get to it." }).title).toBe(WELCOME_DEFAULT.title);
    expect(normalizeWelcome({ title: "Hey {name}." }).title).toBe("Hey {name}.");
  });
  test("lime highlight (R1389): ink on a lime chip in both themes, plain text in forced colours", () => {
    expect(block).toMatch(/\.pw-hl \{[^}]*background: var\(--c-lime\); color: var\(--c-ink\)/);
    expect(block).toContain("--c-ink: #141416; --c-paper: #fffdf8; --c-lime: #aaff00;");
    expect(block).toMatch(/@media \(forced-colors: active\) \{[^@]*\.pw-hl \{ background: none; box-shadow: none; \}/);
  });
});

describe("1101 actions keep working", () => {
  test("four actions, each counts as seen; connect, tour and skip go where they say", () => {
    for (const k of ['leave("start")', 'leave("connect")', 'leave("tour")', 'leave("skip")']) expect(w).toContain(k);
    expect(w).toContain('if (how === "connect") router.push("/accounts")');
    expect(w).toContain('if (how === "skip" && location.pathname !== "/home") router.push("/home")');
    expect(w).toContain('if (how === "tour") startTour();');
    expect(w).toMatch(/const leave = \(how: Exit\) => \{\s*if \(phase !== "show"\) return;\s*try \{\s*sessionStorage\.setItem\(WELCOME_SESSION_KEY/);
  });
  test("close X and Escape both close it; Tab cycles inside the screen", () => {
    expect(w).toContain('aria-label="Close welcome"');
    expect(w).toContain('if (e.key === "Escape") leave("start")');
    expect(w).toMatch(/e\.key === "Tab"[\s\S]{0,500}items\[next\]\.focus\(\)/);
  });
  test("labels are admin-adjustable and validated", () => {
    const n = normalizeWelcome({ connect: "  ", tour: "x".repeat(99), skip: "Later" });
    expect(n.connect).toBe(WELCOME_DEFAULT.connect);
    expect(n.tour.length).toBe(28);
    expect(n.skip).toBe("Later");
    const r = src("app/api/admin/welcome/route.ts");
    for (const k of ["connect", "tour", "skip"]) expect(r).toContain(`${k}: z.string().trim().min(1).max(WELCOME_LIMITS.${k}).optional()`);
    const card = src("components/admin/WelcomeScreenSettings.tsx");
    expect(card).toContain('const WORDS = ["title", "body", "button", "connect", "tour", "skip"] as const;');
    expect(card).not.toContain("Ticked lines");
  });
});

describe("1101 look and motion", () => {
  test("follows the theme (R1389): warm paper in light, ink in dark; ink primary in light, lime primary in dark", () => {
    expect(block).toMatch(/--pw-bg: hsl\(40 38% 94%\);[^}]*--pw-cta-bg: var\(--c-ink\); --pw-cta-fg: var\(--c-paper\)/);
    expect(block).toMatch(/html\.dark\[data-welcome\] \.pwa-welcome \{\s*--pw-bg: hsl\(232 16% 7%\)[^}]*--pw-cta-bg: var\(--c-lime\); --pw-cta-fg: var\(--c-ink\)/);
    expect(w).toContain("<WelcomeCollage />");
  });
  test("timings from the brief", () => {
    // perf A8: shorter stagger, the greeting is readable on the first frame, nothing starts after .24s
    expect(block).toContain(".pw-a { animation: pw-fade .3s var(--pw-ease) both; }");
    expect(block).toContain(".pw-b { animation: pw-lift .45s var(--pw-ease) both; }");
    expect(block).toContain(".wc-l { animation: wc-drop .45s var(--pw-ease) both; animation-delay: calc(40ms + var(--i) * 30ms); }");
    expect(block).toContain(".wc-s { animation: wc-pop .4s var(--pw-ease) both; animation-delay: calc(100ms + var(--j) * 18ms); }");
    expect(block).toContain("calc(120ms + var(--i, 0) * 40ms)");
    expect(block).toContain("--pw-ease: var(--m-ease-out);"); // 1119: the shared token, same curve
    expect(block).toMatch(/\.pw-cta:not\(:disabled\):active, \.pw-x:not\(:disabled\):active, \.pw-link:not\(:disabled\):active \{ transform: scale\(\.96\); \}/);
    expect(block).toMatch(/transition: transform \.15s var\(--pw-ease\)/);
    expect(block).toContain('.pwa-welcome[data-phase="leaving"] { animation: pw-leave .3s var(--pw-ease) forwards;');
    expect(css).toContain("@keyframes pw-leave { to { opacity: 0; transform: translateY(24px); } }");
    expect(w).toContain("export const WELCOME_EXIT_MS = 300;");
  });
  test("reduced motion: no drop, no pop, no slide, no press scale", () => {
    const reduce = block.slice(block.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduce).toContain(".pw-cta:not(:disabled):active, .pw-x:not(:disabled):active, .pw-link:not(:disabled):active { transform: none; }");
    const moving = block.slice(block.indexOf("@media (prefers-reduced-motion: no-preference)"), block.indexOf("@media (prefers-reduced-motion: reduce)"));
    for (const k of ["wc-band", "wc-drop", "wc-pop"]) {
      expect(moving).toContain(`animation: ${k} `);
      expect(block.split(`animation: ${k} `).length).toBe(2); // only inside the no-preference block
    }
  });
  test("44px targets, safe areas, fits short phones", () => {
    expect(block).toMatch(/\.pw-x \{[^}]*width: 44px; height: 44px/);
    expect(block).toMatch(/\.pw-link \{[^}]*min-height: 44px/);
    for (const s of ["top", "right", "bottom", "left"]) expect(block).toContain(`var(--sa-${s[0]})`);
    expect(block).toContain("@media (max-height: 700px) and (max-width: 1023px)");
  });
  test("the art (R1389 collage) is decorative, local and sized", () => {
    const a = src("components/shell/WelcomeCollage.tsx");
    expect(a).toContain('<div className="wc-stage" aria-hidden="true">');
    // every sticker is decoration, from our own origin, with intrinsic sizes (no layout shift)
    expect(a.match(/alt=""/g)?.length).toBe(1);
    expect(a).toContain("width={s.w}");
    expect(a).toContain("height={s.h}");
    expect(a).not.toMatch(/https?:\/\//);
    // the R1180 characters stay on disk: the workshops page still shows them
    for (const n of ["kiki", "koko"]) for (const w of [480]) expect(existsSync(`public/brand/welcome/${n}-${w}.webp`)).toBe(true);
  });
});
