/**
 * R1484: Publish switched CreateWorkspace to its publishing view and crashed the page (React #300) because a hook,
 * useCaptionStyled, ran below the `if (phase !== "edit") return` branch. Every hook in the component runs above it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = readFileSync("components/create/CreateWorkspace.tsx", "utf8").replace(/\r\n/g, "\n");
const start = src.indexOf("export function CreateWorkspace(");
const early = src.indexOf('\n  if (phase !== "edit") {', start);

describe("R1484 CreateWorkspace hook order", () => {
  test("the early return for the publishing and scheduled views exists", () => {
    expect(start).toBeGreaterThan(-1);
    expect(early).toBeGreaterThan(start);
  });
  test("no top-level hook call sits below it", () => {
    const after = src.slice(early).split("\n").filter((l) => /^ {2}(const|let) .*\buse[A-Z]\w*\(|^ {2}use[A-Z]\w*\(/.test(l));
    expect(after).toEqual([]);
  });
  test("useCaptionStyled runs right after the caption store", () => {
    expect(src.indexOf("const capStyledNow = useCaptionStyled(capStore);")).toBeGreaterThan(src.indexOf("const capStore = useCaptionWorkspace();"));
    expect(src.indexOf("const capStyledNow = useCaptionStyled(capStore);")).toBeLessThan(early);
  });
});
