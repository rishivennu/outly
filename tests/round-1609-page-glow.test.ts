/**
 * R1609: the glow at the top of Content and Create is one light on the page, never a band. Clipped to its box it
 * stopped in a hard line under the phone's see-through top bar, and on Content in another line under the tabs, so
 * the top of the page read as a separate frame. Now the layer starts behind the top bar and the Content glow fades
 * out before its header ends (and, on a desktop, before the rail).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const tabs = src("components/content/ContentTabs.tsx");
const header = tabs.slice(tabs.indexOf("export function ContentHeader"));
const css = src("app/globals.css");
const ws = src("components/create/CreateWorkspace.tsx");
const glow = ws.slice(ws.indexOf("function Glow() {"), ws.indexOf("}\n", ws.indexOf("function Glow() {")));

describe("R1609 page glow without a frame", () => {
  test("the Content header clips sideways only, so its glow can run up behind the top bar", () => {
    expect(header).toContain('<header className="frame-bleed relative -mt-8 overflow-x-clip pb-2 pt-6 lg:-mt-14 lg:pt-8">');
    expect(header).not.toMatch(/<header className="[^"]*\boverflow-hidden\b/);
  });
  test("the glow sits in its own fading layer that starts 128px higher, and the light keeps its place", () => {
    expect(header).toContain('<div className="band-glow pointer-events-none absolute inset-x-0 -top-32 bottom-0 overflow-hidden" aria-hidden="true">');
    // -170px from the header before, minus the 128px the layer moved up
    expect(header).toContain("absolute left-[-6%] top-[-42px] h-[280px] w-[min(720px,80%)] rounded-full bg-accent/15 blur-[90px] dark:bg-accent/20");
  });
  test("the fade is gone by the header's foot, and on a desktop it also fades in from the rail's side", () => {
    const rule = css.slice(css.indexOf(".band-glow {"), css.indexOf(".band-glow {") + 200);
    expect(rule).toContain("-webkit-mask-image: linear-gradient(to bottom, #000 40%, transparent)");
    expect(rule).toContain("mask-image: linear-gradient(to bottom, #000 40%, transparent)");
    const wide = css.slice(css.indexOf("@media (min-width: 1024px) {\n  .band-glow"));
    expect(wide).toContain("--sides: linear-gradient(to right, transparent, #000 72px)");
    expect(wide).toContain("mask-composite: intersect");
    expect(wide).toContain("-webkit-mask-composite: source-in");
  });
  test("on a phone Create's glow layer also starts behind the top bar, and both glows move down to match", () => {
    expect(glow).toContain("absolute inset-0 overflow-hidden max-lg:-top-32 lg:fixed lg:z-[-1]");
    expect(glow).toContain("-left-40 -top-40 h-[520px]");
    expect(glow).toContain("max-lg:-top-8");
    expect(glow).toContain("top-[60dvh] h-[480px] w-[480px]");
    expect(glow).toContain("max-lg:top-[calc(60dvh+8rem)]");
  });
});
