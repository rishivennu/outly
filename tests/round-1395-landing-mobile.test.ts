import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * Round 1395 (user, 12-05): the landing page's phone density pass. Less vertical scrolling on a phone with every
 * section, claim and call to action kept, nothing from 768px up changed. These pin the parts that are easy to undo:
 * no manual swipe rows (user 12-05: "i do not want manual swipe"; the galleries keep their scroll-driven row and the
 * growth cards stay a stack), and the phone CSS stays scoped (landing sheets only, phone widths only, no motion).
 */
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const page = read("app/(marketing)/page.tsx");
const css = read("app/(marketing)/landing-mobile.css");
const hs = read("lib/motion/hscroll.ts");
const scenes = read("components/marketing/ScrollScenes.tsx");
const growth = read("components/marketing/GrowthEngine.tsx");
const demo = read("components/marketing/DemoFlow.tsx");

/** Top-level CSS blocks: [prelude, body] pairs, comments removed. */
function blocks(src: string): Array<[string, string]> {
  const s = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Array<[string, string]> = [];
  let depth = 0;
  let start = 0;
  let head = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{") {
      if (depth === 0) {
        head = s.slice(start, i).trim();
        start = i + 1;
      }
      depth++;
    } else if (s[i] === "}") {
      depth--;
      if (depth === 0) {
        out.push([head, s.slice(start, i)]);
        start = i + 1;
      }
    }
  }
  return out;
}

describe("landing mobile (R1395)", () => {
  test("the landing page loads the phone CSS and no swipe-row helper", () => {
    expect(page).toContain('import "./landing-mobile.css";');
    expect(page).not.toContain("SwipeRows");
    // every retained section and conversion point is still on the page; the retired home sections are gone
    for (const s of ["<Hero ", "<Platforms ", "<HowItWorks ", "<TryIt />", "<Features />", "<Trust />", "<Pricing ", "<Faq ", "<WaitlistJoin "])
      expect(page).toContain(s);
    for (const s of ["<WhyOutlly ", "<IntelligenceEngine ", "<GrowthEngine ", "<TimeSaved ", "<Demo ", "<Difference ", "<Comparison ", "<FinalCta "])
      expect(page).not.toContain(s);
  });

  test("the phone CSS only applies under 768px and on the landing's own sheets", () => {
    const top = blocks(css);
    // the spacing pass under 640px, then R1397's card-stack board (only while a list is data-stk)
    expect(top.map(([h]) => h)).toEqual(["@media (max-width: 639px)", "@media (max-width: 767px)"]);
    for (const [head, body] of top) {
      expect(["@media (max-width: 639px)", "@media (max-width: 767px)"]).toContain(head);
      for (const [sel] of blocks(body)) for (const one of sel.split(",")) expect(one.trim().startsWith(".lp-panel")).toBe(true);
    }
    expect(css).toContain("/* end R1395 landing mobile */");
  });

  test("the phone CSS moves nothing: no transform, transition or animation", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toMatch(/\b(transform|transition|animation|translate|rotate|scale)\s*:/);
  });

  test("phones keep the scroll-driven galleries: the page scroll moves the row, no swipe mode", () => {
    // R1395 first shipped a phone swipe mode; the user wanted the scroll back (12-05), so it is gone again.
    expect(scenes).not.toContain("swipe: true");
    expect(scenes).toContain("const g = hscroll(el);");
    expect(scenes).toContain("holds.set(sheet, { screens: k, onHold: g.drive, bind: g.bind })");
    expect(hs).not.toContain("function swipe(");
    expect(hs).not.toContain("data-hs-swipe");
    expect(hs).toContain("dist = Math.max(0, track.scrollWidth - box.clientWidth)");
    expect(hs).toContain("return dist / innerHeight");
    // How it works and Demo still hold only from lg up
    expect(scenes).toContain("if (lg && how && howBox && fill && steps.length === 3 && fits(howBox))");
    expect(scenes).toContain("if (lg && demo && stage)");
  });

  test("the phone CSS makes no swipe row, leaves the galleries alone and never names the growth step hints", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toMatch(/\.hs-(box|hint|track)\b/);
    expect(rules).not.toContain("data-hs-swipe");
    expect(rules).not.toMatch(/overflow(-x)?\s*:\s*(auto|scroll)|scroll-snap/);
    // The growth loop's own step hints are .ge-hint (GrowthEngine, GrowthLoop, globals.css): the phone CSS never names them.
    expect(css).not.toMatch(/\.ge-hint\b/);
  });

  test("the growth cards stay a stack on phones: no swipe row, no swipe hint", () => {
    expect(growth).toContain('className="mt-12 grid gap-5 sm:mt-14 md:grid-cols-2 md:gap-6 lg:mt-0 lg:flex lg:flex-col lg:gap-0">');
    expect(growth).not.toContain("ge-list");
    expect(growth).not.toContain("ge-swipe-hint");
    expect(growth).toContain('<span className="ge-hint mt-1 block');
    // The growth loop left the home page, so the phone CSS no longer styles it.
    expect(css).not.toContain("#growth");
  });

  test("Demo: phones read the format in the card head instead of a repeated file row", () => {
    expect(demo).toContain('<span className="font-medium la-mute sm:hidden"> · {FORMAT[p]}</span>');
    expect(demo).toContain('className="relative mt-3 grid grid-cols-2 gap-3 max-sm:hidden"');
    expect(demo).toContain("max-sm:mt-3 max-sm:min-h-[6.5rem]");
  });

  test("tighter spacing is phone-only, every pinned section keeps its padding, and only retained sections are styled", () => {
    const phone = blocks(css).find(([h]) => h === "@media (max-width: 639px)")?.[1] ?? "";
    expect(phone).toContain(".lp-panel > section[id]:not(#join) { padding-top: 48px; padding-bottom: 48px; }");
    expect(phone).toContain(".lp-panel > #platforms {");
    expect(phone).toContain(".lp-panel #how ol { margin-top: 32px; }");
    // Only the hero, platforms and How it works sheets stay pinned; no rule is left for a retired or unpinned section.
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const id of ["#why-outlly", "#intelligence", "#growth", "#time-saved", "#demo", "#why", "#compare", "#trust", "#features", "#pricing", "#faq", "#try", ".lt"]) expect(rules).not.toMatch(new RegExp(`${id.replace(".", "\\.")}(?![\\w-])`));
  });
});
