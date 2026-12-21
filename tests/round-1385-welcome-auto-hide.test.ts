import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const w = readFileSync(join(import.meta.dir, "..", "components/shell/PwaWelcome.tsx"), "utf8");
const effect = (() => {
  const at = w.indexOf("// R1385: hide on its own after WELCOME_AUTO_MS");
  expect(at).toBeGreaterThan(-1);
  return w.slice(at, w.indexOf("  }, [phase]);", at) + 14);
})();

describe("R1385 the greeting steps aside on its own after 1.5 s", () => {
  test("1.5 s, exported so the timing is one number", () => {
    expect(w).toContain("export const WELCOME_AUTO_MS = 1_500;");
  });

  test("only while it shows, it leaves the same way Get started does (remembered for the entry, same exit)", () => {
    expect(effect).toContain('if (phase !== "show" || !me) return;');
    // R1556: the 1.5 s count from when the head script showed it (tests/round-1556-first-open.test.ts)
    expect(effect).toContain('const t = window.setTimeout(() => leaveRef.current("start"), welcomeAutoLeft(WELCOME_AUTO_MS, Date.now(), shownAt.current));');
    expect(w).toContain("const leaveRef = useRef<(how: Exit) => void>(() => {});");
    expect(w).toContain("leaveRef.current = leave;");
    // leave() is the one exit: it stores the seen flags and only runs from "show", so a late timer does nothing.
    const leave = w.slice(w.indexOf("const leave = (how: Exit) => {"), w.indexOf("leaveRef.current = leave;"));
    expect(leave).toContain('if (phase !== "show") return;');
    expect(leave).toContain('sessionStorage.setItem(WELCOME_SESSION_KEY, "1");');
  });

  test("reaching for it first keeps it open until they pick", () => {
    expect(w).toContain('const HOLD = ["pointerdown", "keydown", "focusin", "pointerover"] as const;');
    expect(effect).toContain("window.clearTimeout(t);");
    expect(effect).toContain("for (const k of HOLD) me.addEventListener(k, hold);");
    // The dialog focuses itself when it shows; only focus or the pointer on one of its buttons or links counts.
    expect(effect).toContain('if ((e.type === "focusin" || e.type === "pointerover") && !(e.target instanceof Element && e.target !== me && e.target.closest("button, a"))) return;');
  });

  test("the timer and listeners are cleaned up when it leaves or unmounts", () => {
    expect(effect).toContain("return () => {\n      window.clearTimeout(t);\n      for (const k of HOLD) me.removeEventListener(k, hold);\n    };");
    expect(effect.endsWith("  }, [phase]);")).toBe(true);
  });

  test("no em or en dashes in the new notes", () => {
    for (const s of [effect, w.slice(w.indexOf("R1385: the welcome"), w.indexOf("export const WELCOME_AUTO_MS"))]) expect(s).not.toMatch(/[\u2013\u2014]/);
  });
});
