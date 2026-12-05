import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * Round 1397 (user, 12-05): "why cant we add scroll stack cards for mobile landing screen cards for the sections do not
 * any scroll animation cards". On phones the cards of Why Outlly, How it works and Growth engine now pile up on the
 * page's own scroll: each card sticks under the header and the next slides up over it (lib/motion/stack.ts). These pin
 * the parts that are easy to break: phones only, no swipe and no scrub, never a cut-off card, and the order against the
 * panel stack (the room a list adds must be in place before the sheet pins are measured).
 */
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const stack = read("lib/motion/stack.ts");
const scenes = read("components/marketing/ScrollScenes.tsx");
const css = read("app/(marketing)/landing-mobile.css");
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("R1397 phone card stacks", () => {
  test("stack.ts exports the stack and its step", () => {
    expect(stack).toContain("export const STACK_STEP = 12;");
    expect(stack).toContain("export function stackCards(list: HTMLElement, items: HTMLElement[], sheet: HTMLElement | null): CardStack | null");
    expect(stack).toContain("export type CardStack = {");
  });

  test("it never stacks a grid or a card that would not fit under its sticky line", () => {
    expect(stack).toContain("if (n < 2) return null;");
    expect(stack).toContain("if (items.some((el) => Math.abs(el.offsetLeft - left) > 1)) return null; // not one column");
    expect(stack).toContain("if (items.slice(0, -1).some((el, i) => el.offsetHeight > innerHeight - line(i) - 8)) return null;");
    // every place is read from layout (offsets), never from a box a transform has moved (scene 7 scales #how ol)
    expect(code(stack)).toContain("for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop;");
    expect(code(stack)).toContain("start: () => Math.round(pageTop(list) + at(i) - line(i))");
    expect(code(stack)).not.toContain("gsap.getProperty");
    // the checks come before anything is changed on the page
    expect(stack.indexOf("return null; // not one column")).toBeLessThan(stack.indexOf('list.setAttribute("data-stk", "")'));
  });

  test("the pile is CSS sticky on the page's own scroll: no scrub, no pin, no swipe", () => {
    const src = code(stack);
    expect(src).toContain('el.style.position = "sticky";');
    expect(src).not.toContain("scrub");
    expect(src).not.toMatch(/\bpin\s*:/);
    expect(src).not.toMatch(/touchstart|pointerdown|wheel|overflow-x|scroll-snap/);
    // the covered card eases back on time, both ways
    expect(src).toContain('toggleActions: "play none none reverse"');
    expect(src).toContain("scale: 0.94");
  });

  test("a list in a pinned sheet gets room for its last card, re-measured on every refresh, and kill undoes it all", () => {
    expect(stack).toContain('ScrollTrigger.addEventListener("refreshInit", room);');
    expect(stack).toContain('ScrollTrigger.removeEventListener("refreshInit", room);');
    expect(stack).toContain('list.removeAttribute("data-stk");');
    expect(stack).toContain('list.style.removeProperty("padding-bottom");');
    expect(stack).toContain('for (const prop of ["position", "top", "transition"]) el.style.removeProperty(prop);');
    expect(stack).toContain("tweens.forEach((tw) => tw.revert());");
    // the room is measured to the bottom of the sheet's content: a pin locks the sheet's own height inline, so its
    // offsetHeight would still hold the room given on the last refresh (the last card landed 80 to 150px late)
    const room = code(stack).slice(code(stack).indexOf("const room = () =>"), code(stack).indexOf("room();"));
    expect(room).toContain("for (const c of Array.from(sheet.children))");
    expect(room).toContain("const after = end - (pageTop(list) + list.offsetHeight);");
    expect(room).not.toContain("sheet.offsetHeight");
  });

  test("ScrollScenes builds the stacks on phones only, before the panel stack, and arms them after every pin", () => {
    const src = code(scenes);
    const build = src.indexOf("if (!wide) {");
    const call = src.indexOf("const s = stackCards(list, items, sheet && pinned.has(sheet) ? sheet : null);");
    const panels = src.indexOf("if (stack) undo.push(stackPanels(panels, holds));");
    const own = src.indexOf("ownPins.forEach((pin) => pin());");
    const arm = src.indexOf('cardStacks.forEach((s) => s.arm({ duration: secs("section"), ease: EASE }));');
    for (const i of [build, call, panels, own, arm]) expect(i).toBeGreaterThan(-1);
    expect(build).toBeLessThan(call);
    expect(call).toBeLessThan(panels);
    expect(panels).toBeLessThan(own);
    expect(own).toBeLessThan(arm);
    expect(src).toContain('[["#why-outlly .usp-grid", ".usp-card"], ["#how ol", ".how-step"], ["#growth .ge-scrolly > ul", ".ge-item"]]');
    expect(src).toContain("undo.push(s.kill);");
  });

  test("the phone CSS only splits How it works' board when the list is stacked", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).toContain("@media (max-width: 767px) {");
    expect(rules).toContain(".lp-panel #how ol[data-stk] { overflow: visible; gap: 12px; background: none; border: 0; border-radius: 0; }");
    expect(rules).toContain(".lp-panel #how ol[data-stk] > .how-step { border: 1px solid hsl(var(--border)); border-radius: 1.75rem; }");
    // the board split (overflow, border, background) is behind the attribute, so an unstacked board (desktop, reduced
    // motion, a phone where it does not fit) is untouched; R1395's spacing rule for the list stays as it was
    const split = rules.split("\n").filter((l) => l.includes("#how ol") && /overflow|border|background/.test(l));
    expect(split.length).toBe(2);
    for (const line of split) expect(line).toContain("[data-stk]");
  });
});
