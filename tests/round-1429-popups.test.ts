/** R1429: the NavIntro card and the DeviceHint tip never cover something the person needs to press or read. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CHECK_EVERY, GAP, blockersFor, bottomBar, ceilingFor, clearLift, raise, type Box } from "../lib/client/clear-spot";

const read = (p: string) => readFileSync(p, "utf8");
const b = (top: number, left: number, bottom: number, right: number): Box => ({ top, left, bottom, right });

// The desktop card: 340 x 190 at the bottom right of a 1280 x 1000 screen.
const card = b(786, 916, 976, 1256);
const CEIL = ceilingFor(1000);

describe("clearLift", () => {
  test("nothing under the card: it stays where it is", () => {
    expect(clearLift(card, [], CEIL)).toBe(0);
    expect(clearLift(card, [b(900, 300, 944, 600)], CEIL)).toBe(0);
  });
  test("a control just beside the card, inside the gap, still counts", () => {
    expect(clearLift(card, [b(900, 916 - GAP - 1, 944, 916 - GAP + 3)], CEIL)).not.toBe(0);
    expect(clearLift(card, [b(900, 800, 944, 916 - GAP)], CEIL)).toBe(0);
  });
  test("a bottom bar under the card: the card sits just above it", () => {
    const bar = b(914, 284, 984, 1100);
    expect(clearLift(card, [bar], CEIL)).toBe(976 - (914 - GAP));
  });
  test("a bar plus a button right above it: the card clears both, at the lowest clear spot", () => {
    const bar = b(914, 284, 984, 1100);
    const btn = b(850, 1040, 894, 1084);
    expect(clearLift(card, [bar, btn], CEIL)).toBe(976 - (850 - GAP));
  });
  test("a clear slot between two controls is used when the card fits in it", () => {
    const low = b(930, 1000, 974, 1100);
    const high = b(500, 1000, 544, 1100);
    expect(clearLift(card, [low, high], 0)).toBe(976 - (930 - GAP));
  });
  test("controls all the way up to the ceiling: no spot, so the card does not show", () => {
    const column = Array.from({ length: 12 }, (_, i) => b(960 - i * 60, 1000, 1004 - i * 60, 1100));
    expect(clearLift(card, column, CEIL)).toBeNull();
  });
  test("the card never rises past the lower half of the screen", () => {
    const tall = b(560, 900, 990, 1260);
    expect(clearLift(card, [tall], CEIL)).toBeNull();
    expect(clearLift(card, [tall], 0)).toBe(976 - (560 - GAP));
  });
  test("empty boxes are ignored", () => {
    expect(clearLift(card, [b(900, 1000, 900, 1100)], CEIL)).toBe(0);
  });
});

describe("bottomBar", () => {
  test("sticky in the lower half and short: a bar (booking bar, Post actions, Selected posts)", () => {
    expect(bottomBar(b(914, 284, 984, 1100), "sticky", false, 1000)).toBe(true);
  });
  test("fixed counts only with a region, toolbar or nav role (the phone tab bar), never a toast", () => {
    expect(bottomBar(b(760, 0, 844, 390), "fixed", true, 844)).toBe(true);
    expect(bottomBar(b(760, 0, 844, 390), "fixed", false, 844)).toBe(false);
  });
  test("not stuck, in the top half, or taller than a third of the screen: not a bar", () => {
    expect(bottomBar(b(914, 284, 984, 1100), "static", true, 1000)).toBe(false);
    expect(bottomBar(b(0, 0, 64, 1280), "sticky", true, 1000)).toBe(false);
    expect(bottomBar(b(400, 0, 1000, 300), "sticky", true, 1000)).toBe(false);
  });
});

describe("raise and pace", () => {
  test("a lift moves the card's bottom offset, nothing else", () => {
    expect(raise("max(24px, var(--sa-b))", 0)).toBeUndefined();
    expect(raise("max(24px, var(--sa-b))", 78)).toEqual({ bottom: "calc(max(24px, var(--sa-b)) + 78px)" });
  });
  test("re-checks come at most once a second", () => {
    expect(CHECK_EVERY).toBeGreaterThanOrEqual(1000);
  });
});

/* A few DOM-shaped objects stand in for the page, so the collector runs without a browser. */
type Fake = {
  rect: Box;
  pos?: string;
  role?: string;
  parent?: Fake | null;
  hidden?: boolean;
  inert?: boolean;
};
const made = new Map<Fake, object>();
// One object per fake, like a real element, so the collector's per-element caches see the same bar twice.
const el = (f: Fake): object => made.get(f) ?? (made.set(f, mk(f)), made.get(f)!);
const mk = (f: Fake) => ({
  ...f,
  getBoundingClientRect: () => ({ ...f.rect, width: f.rect.right - f.rect.left, height: f.rect.bottom - f.rect.top }),
  get parentElement() {
    return f.parent ? el(f.parent) : null;
  },
  closest: () => (f.inert ? {} : null),
  checkVisibility: () => !f.hidden,
  matches: () => !!f.role,
  contains: (o: { rect?: Box }) => o?.rect === f.rect,
});

describe("blockersFor", () => {
  const saved: Record<string, unknown> = {};
  const g = globalThis as Record<string, unknown>;
  const bar: Fake = { rect: b(914, 284, 984, 1100), pos: "sticky" };
  const toast: Fake = { rect: b(930, 500, 980, 800), pos: "fixed" };
  const page = [
    { rect: b(930, 950, 974, 1090), parent: bar }, // Schedule, inside the booking bar
    { rect: b(930, 300, 974, 400), parent: bar }, // another control in the same bar
    { rect: b(940, 700, 970, 730), parent: toast }, // a toast's close button
    { rect: b(600, 1000, 644, 1100) }, // a row's button on the page
    { rect: b(600, 1000, 644, 1100), hidden: true }, // a hidden one
    { rect: b(600, 1000, 644, 1100), inert: true }, // inside an inert subtree
    { rect: b(-80, 1000, -36, 1100) }, // scrolled off the top
  ];
  const self: Fake = { rect: card };
  beforeAll(() => {
    for (const k of ["window", "document", "getComputedStyle"]) saved[k] = g[k];
    g.window = { innerWidth: 1280, innerHeight: 1000 };
    g.document = { body: null, documentElement: null, querySelectorAll: () => page.map(el) };
    g.getComputedStyle = (x: { pos?: string }) => ({ position: x.pos ?? "static" });
  });
  afterAll(() => {
    for (const k of Object.keys(saved)) g[k] = saved[k];
  });
  test("a bottom bar is one box, floating layers and hidden or off-screen controls are left out", () => {
    const got = blockersFor(el(self) as unknown as Element);
    expect(got).toEqual([bar.rect, b(600, 1000, 644, 1100)]);
  });
});

describe("wiring", () => {
  const intro = read("components/shell/NavIntro.tsx");
  const hint = read("components/shared/DeviceHint.tsx");
  const spot = read("lib/client/clear-spot.ts");
  test("one implementation: both cards use the shared hook", () => {
    expect(intro).toContain('import { raise, useClearSpot } from "@/lib/client/clear-spot";');
    expect(hint).toContain('import { raise, useClearSpot } from "@/lib/client/clear-spot";');
  });
  test("NavIntro waits behind a covered spot on its own rhythm, and steps aside without counting as dismissed", () => {
    expect(intro).toContain("const spot = useClearSpot(card, showing, () => setOpen(false));");
    expect(intro).toMatch(/if \(popupUp\(\)\) return retry\(\);\s+\/\/ R1429[^\n]*\n\s+probe\(\(rise\) => \{\s+if \(!live\) return;\s+if \(rise === null\) return retry\(\);\s+decided\.current = true;\s+markSeen\(\);/);
    expect(intro).toContain("if (!shown && !spot.probing) return null;");
    expect(intro).toContain('!shown && "invisible"');
    expect(intro).toContain('style={raise("max(24px, var(--sa-b))", spot.rise)}');
  });
  test("DeviceHint retries a few seconds later and on the next page, a handful of times, and only closing stores the key", () => {
    expect(hint).toContain("const TRIES = 4;");
    expect(hint).toContain("const RETRY_EVERY = 4000;");
    expect(hint).toContain("const spot = useClearSpot(card, show, () => {");
    expect(hint).toMatch(/if \(!armed \|\| show \|\| done\.current \|\| tries\.current >= TRIES \|\| path\.startsWith\("\/admin"\)\) return;/);
    expect(hint).toContain("}, [armed, show, path, probe]);");
    expect(hint).toContain('!show && "invisible animate-none"');
    expect(hint).toContain('...raise(lift ? "var(--sa-float)" : "max(12px, var(--sa-b))", spot.rise)');
    expect(hint.match(/localStorage\.setItem\(DEVICE_HINT_KEY/g)?.length).toBe(1);
  });
  test("moves gently and only with motion allowed; never takes focus", () => {
    for (const s of [intro, hint]) {
      expect(s).toContain("motion-safe:transition-[bottom] motion-safe:duration-300");
      expect(s).not.toMatch(/\.focus\(\)|autoFocus/);
    }
  });
  test("cheap: watching starts only while open, nothing faster than a second, everything removed on close", () => {
    expect(spot).toMatch(/useEffect\(\(\) => \{\s+if \(!open\) return;/);
    expect(spot).not.toContain("setInterval");
    expect(spot).not.toContain("requestAnimationFrame");
    for (const s of ["watch.disconnect();", 'window.removeEventListener("scroll", soon, { capture: true });', 'window.removeEventListener("resize", soon);', "clearTimeout(timer);"]) expect(spot).toContain(s);
  });
});
