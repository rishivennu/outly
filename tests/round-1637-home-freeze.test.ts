/**
 * R1637: the landing page no longer freezes for a second or more while its scroll scenes are built.
 *
 * GSAP copies 21 computed styles from every pinned sheet to its spacer one at a time, and each write restyled the whole
 * sheet again. The spacers now get those values first, all together, so GSAP writes what is already there. The build also
 * waits until the headline has its final font and is on screen, unless the visitor moves first, and the last scene (the
 * final call to action) is built in a turn of its own.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const panels = code(src("lib/motion/panels.ts"));
const scenes = code(src("components/marketing/ScrollScenes.tsx"));

describe("R1637 the pinned sheets", () => {
  const start = panels.slice(panels.indexOf("const SPACER_START"), panels.indexOf("export type PanelHold"));

  test("every style GSAP copies to a spacer is set first, all but the hold's bottom margin", () => {
    // Read from the GSAP that is installed, so an update that copies another style is noticed here.
    const line = /_propNamesToCopy = \[([^\]]+)\]/.exec(src("node_modules/gsap/ScrollTrigger.js"))?.[1] ?? "";
    const word = (v: string) => v.replace(/^_/, "").replace(/"/g, "");
    const names = line.split(",").map((v) => v.trim().split(" + ").map(word).join(""));
    expect(names.length).toBeGreaterThan(15);
    expect(names).toContain("marginBottom");
    const ours = Array.from(start.matchAll(/(\w+): "/g), (m) => m[1]);
    expect(ours.sort()).toEqual(names.filter((n) => n !== "marginBottom").sort());
  });

  test("the window height is read before anything is written, and the pins are made after all of it", () => {
    const at = (s: string) => {
      const i = panels.indexOf(s);
      expect(i).toBeGreaterThan(-1);
      return i;
    };
    expect(at("const vh = innerHeight;")).toBeLessThan(at("p.style.marginBottom = `${Math.round(k * vh)}px`"));
    expect(at("  space();")).toBeLessThan(at("Object.assign(s.style, SPACER_START)"));
    expect(at("Object.assign(s.style, SPACER_START)")).toBeLessThan(at('p.setAttribute("data-sheet"'));
    expect(at('p.setAttribute("data-sheet"')).toBeLessThan(at("gsap.timeline({"));
    expect(panels).toContain('ScrollTrigger.addEventListener("refreshInit", space);');
    expect(panels).toContain('ScrollTrigger.removeEventListener("refreshInit", space);');
  });

  test("taking the stack down clears the spacers again", () => {
    const down = panels.slice(panels.indexOf('removeEventListener("refreshInit"'));
    expect(down).toContain("Object.keys(SPACER_START)");
  });
});

describe("R1637 the visitor keeps their place while the sheets go up", () => {
  test("the sheet on screen is remembered before the writes and put back before any pin is made", () => {
    const body = panels.slice(panels.indexOf("export function stackPanels"));
    const at = (s: string) => {
      const i = body.indexOf(s);
      expect(i).toBeGreaterThan(-1);
      return i;
    };
    expect(at("const back = keepPlace(panels);")).toBeLessThan(at("  space();\n  const spacers"));
    expect(at('p.setAttribute("data-sheet"')).toBeLessThan(at("  back();"));
    expect(at("  back();")).toBeLessThan(at("gsap.timeline({"));
  });

  test("a visit that starts at the top measures nothing extra", () => {
    expect(panels).toMatch(/function keepPlace\([^)]*\)[^{]*\{\s*if \(window\.scrollY <= 0\) return \(\) => \{\};/);
  });

  test("a jump past the page end Lenis knows measures the page first, so it is never cut short", () => {
    const smooth = code(src("components/marketing/SmoothScroll.tsx"));
    expect(smooth).toMatch(/if \(now && y > l\.limit\) l\.resize\(\);\s*l\.scrollTo\(y, \{ immediate: !!now, force: true \}\);/);
  });
});

describe("R1637 arriving at a section", () => {
  test("the browser's own place keeping is off while the section is held, and back on when it lets go", () => {
    const smooth = code(src("components/marketing/SmoothScroll.tsx"));
    const hold = smooth.slice(smooth.indexOf("function holdAnchor"), smooth.indexOf("export function whenLenis"));
    expect(hold).toMatch(/const quit = \(\) => \{\s*done = true;\s*page\.style\.overflowAnchor = "";/);
    expect(hold).toMatch(/page\.style\.overflowAnchor = "none";\s*ro\.observe\(document\.body\);/);
  });
});

describe("R1637 when the scenes are built", () => {
  const boot = scenes.slice(scenes.indexOf("const queue = () => void build();"));

  test("after the fonts and a painted frame, or as soon as the visitor moves, and never later than the cap", () => {
    expect(scenes).toContain('const MOVES = ["scroll", "wheel", "touchstart", "pointerdown", "keydown"] as const;');
    expect(boot).toContain("document.fonts?.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(go)))");
    expect(boot).toContain("window.setTimeout(go, FONT_WAIT)");
    expect(boot).toContain("if (window.scrollY > 0 || window.location.hash) go();");
    expect(boot).toContain("{ timeout: 700 }");
  });

  test("it is built once, and leaving the page before that cancels it", () => {
    expect(boot).toMatch(/function go\(\) \{\s*if \(!open\) return;\s*shut\(\);/);
    const leave = boot.slice(boot.indexOf("return () => {"));
    expect(leave).toMatch(/shut\(\);\s*window\.clearTimeout\(wait\);/);
    expect(leave).toContain("mm.revert();");
  });

  test("the final call to action comes after the one full re-measure, in its own turn, inside the same media set", () => {
    const measure = scenes.indexOf("ScrollTrigger.sort();\n      ScrollTrigger.refresh();");
    const finale = scenes.indexOf("const finale = window.setTimeout(() => ctx.add(() => {");
    expect(measure).toBeGreaterThan(-1);
    expect(finale).toBeGreaterThan(measure);
    expect(scenes.indexOf(".fc-stage")).toBeGreaterThan(finale);
    expect(scenes).toContain("undo.push(() => clearTimeout(finale));");
  });
});
