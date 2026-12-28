/**
 * R1526: no dark frame around the side rail on Create. Create's backdrop glow sat inside the page column, where the
 * shell's overflow-x-clip cut it off in a hard vertical line beside the rail. On desktop the glow layer is fixed to the
 * screen behind everything, so it fades on under the rail's glass, and the lime glow keeps its place by the page edge.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const ws = readFileSync("components/create/CreateWorkspace.tsx", "utf8").replace(/\r\n/g, "\n");
const glow = ws.slice(ws.indexOf("function Glow() {"), ws.indexOf("}\n", ws.indexOf("function Glow() {")));

describe("R1526 Create glow under the rail", () => {
  test("on desktop the layer is fixed behind everything; phones keep it in the page", () => {
    // R1609: on a phone the layer also runs up behind the see-through top bar.
    expect(glow).toContain('<div className="pointer-events-none absolute inset-0 overflow-hidden max-lg:-top-32 lg:fixed lg:z-[-1]" aria-hidden="true">');
  });
  test("the lime glow starts 160px before the page edge, folded (104px) and open (264px)", () => {
    expect(glow).toContain("blur-[120px] dark:opacity-[0.1] lg:left-[-56px] lg:[html[data-rail=open]_&]:left-[104px]");
  });
  test("the second glow still hangs from the top, never the bottom (R1223)", () => {
    expect(glow).toContain("absolute right-0 top-[60dvh] h-[480px] w-[480px]");
    expect(glow).not.toContain("bottom-");
  });
});
