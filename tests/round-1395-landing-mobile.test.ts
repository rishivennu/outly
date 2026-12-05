import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * Round 1395 (user, 12-05): the landing page's phone density pass. Less vertical scrolling on a phone with every
 * section, claim and call to action kept, nothing from 768px up changed. These pin the parts that are easy to undo:
 * the galleries swipe on phones instead of holding the page, the growth cards are one swipe row, and the phone CSS
 * stays scoped (landing sheets only, phone widths only, no motion properties).
 */
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const page = read("app/(marketing)/page.tsx");
const css = read("app/(marketing)/landing-mobile.css");
const hs = read("lib/motion/hscroll.ts");
const scenes = read("components/marketing/ScrollScenes.tsx");
const growth = read("components/marketing/GrowthEngine.tsx");
const demo = read("components/marketing/DemoFlow.tsx");
const rows = read("components/marketing/SwipeRows.tsx");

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
  test("the landing page loads the phone CSS and the swipe-row helper", () => {
    expect(page).toContain('import "./landing-mobile.css";');
    expect(page).toContain("<SwipeRows />");
    // every section and conversion point is still on the page
    for (const s of ["<Hero ", "<LogoTicker ", "<WhyOutlly ", "<TryIt />", "<HowItWorks ", "<IntelligenceEngine ", "<Features />", "<GrowthEngine />", "<TimeSaved />", "<Demo />", "<Difference ", "<Platforms ", "<Comparison ", "<Trust />", "<Pricing />", "<Faq ", "<FinalCta ", "<WaitlistJoin "])
      expect(page).toContain(s);
  });

  test("the phone CSS only applies under 768px and on the landing's own sheets", () => {
    const top = blocks(css);
    expect(top.map(([h]) => h)).toEqual(["@media (max-width: 767px)", "@media (max-width: 639px)"]);
    for (const [head, body] of top) {
      expect(["@media (max-width: 767px)", "@media (max-width: 639px)"]).toContain(head);
      for (const [sel] of blocks(body)) for (const one of sel.split(",")) expect(one.trim().startsWith(".lp-panel")).toBe(true);
    }
    expect(css).toContain("/* end R1395 landing mobile */");
  });

  test("the phone CSS moves nothing: no transform, transition or animation", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toMatch(/\b(transform|transition|animation|translate|rotate|scale)\s*:/);
  });

  test("phones swipe the galleries: no hold, no pin, the wide path untouched", () => {
    expect(scenes).toContain("if (!wide) {\n          const s = hscroll(el, { swipe: true });\n          if (s) undo.push(s.kill);\n          continue;\n        }\n        const g = hscroll(el);");
    expect(scenes).toContain("holds.set(sheet, { screens: k, onHold: g.drive, bind: g.bind })");
    // How it works and Demo still hold only from lg up
    expect(scenes).toContain("if (lg && how && howBox && fill && steps.length === 3 && fits(howBox))");
    expect(scenes).toContain("if (lg && demo && stage)");
  });

  test("swipe mode keeps the native row and its tab stop, and the cards still grow in as they arrive", () => {
    const sw = hs.slice(hs.indexOf("function swipe("), hs.indexOf("export function hscroll("));
    expect(sw).toContain('root.setAttribute("data-hs-swipe", "")');
    expect(sw).not.toContain("data-hs-on");
    expect(sw).not.toContain("removeAttribute(\"tabindex\")");
    expect(sw).toContain('box.addEventListener("scroll", frame, { passive: true })');
    expect(sw).toContain("screens: () => 0");
    expect(sw).toContain("const paint = arrival(items)");
    expect(sw).toContain('root.removeAttribute("data-hs-swipe")');
    expect(sw).toContain('root.addEventListener("hs:show", onShow)');
    expect(hs).toContain("if (opts.swipe) return swipe(root, box, track, items);");
    // the page-driven gallery is as it was
    expect(hs).toContain("dist = Math.max(0, track.scrollWidth - box.clientWidth)");
    expect(hs).toContain("return dist / innerHeight");
    expect(css).toContain(".lp-panel .hs-box { margin-inline: -32px; padding-inline: 32px;");
    expect(css).toContain(".lp-panel .hs-hint, .lp-panel .ge-swipe-hint { display: block;");
    // The growth loop's own step hints are .ge-hint (GrowthEngine, GrowthLoop, globals.css): the phone CSS never names them.
    expect(css).not.toMatch(/\.ge-hint\b/);
  });

  test("the growth cards are one swipe row on phones, a grid and the scrolly wider up", () => {
    expect(growth).toContain("mt-12 grid gap-5 sm:mt-14 md:grid-cols-2 md:gap-6 lg:mt-0 lg:flex lg:flex-col lg:gap-0 ge-list");
    expect(growth).toContain('<p className="ge-swipe-hint hidden" aria-hidden="true">Swipe or scroll sideways to see more</p>');
    expect(growth).toContain('<span className="ge-hint mt-1 block');
    expect(css).toMatch(/\.lp-panel \.ge-list \{ display: flex;[^}]*scroll-snap-type: x mandatory;/);
    expect(css).toContain(".lp-panel .ge-list > .ge-item { flex: none; width: min(380px, 84vw); scroll-snap-align: start; }");
    expect(rows).toContain(".lp-panel .ge-list");
    expect(rows).toContain("el.scrollWidth > el.clientWidth + 1");
    expect(rows).toContain('el.removeAttribute("tabindex")');
  });

  test("Demo: phones read the format in the card head instead of a repeated file row", () => {
    expect(demo).toContain('<span className="font-medium la-mute sm:hidden"> · {FORMAT[p]}</span>');
    expect(demo).toContain('className="relative mt-3 grid grid-cols-2 gap-3 max-sm:hidden"');
    expect(demo).toContain("max-sm:mt-3 max-sm:min-h-[6.5rem]");
  });

  test("tighter spacing is phone-only and every section keeps its padding", () => {
    const phone = blocks(css).find(([h]) => h === "@media (max-width: 639px)")?.[1] ?? "";
    expect(phone).toContain(".lp-panel > section[id]:not(#join) { padding-top: 48px; padding-bottom: 48px; }");
    expect(phone).toContain(".lp-panel > section.lt { padding-top: 32px; }");
    expect(phone).toContain(".lp-panel #trust .tr-digit { font-size: 3.5rem; }");
  });
});
