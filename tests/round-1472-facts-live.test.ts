import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LANDING_DEFAULT, LANDING_SECTIONS, hiddenAnchors, shown } from "../lib/landing";
import { FACT_TILES, feedRows, landDots } from "../lib/marketing/facts-live";
import { MAP_COLS, MAP_ROWS, mapPoint } from "../lib/marketing/facts-map";
import { CANDIDATES_MAX } from "../lib/clipper/settings-core";
import { MAX_SLIDES } from "../lib/formats";
import { LOOKAHEAD_DAYS, MAX_SLOTS } from "../lib/slots";
import { PLATFORM_META } from "../lib/domain";

const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
/** Source without comments, so a comment that names a banned thing does not fail the check. */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("R1472 registry and wiring", () => {
  test("Product facts sits after Features and before Time saved, on by default, with its own anchor", () => {
    const ids = LANDING_SECTIONS.map((s) => s.id);
    expect(ids.indexOf("facts")).toBe(ids.indexOf("features") + 1);
    expect(ids.indexOf("time")).toBe(ids.indexOf("facts") + 1);
    // The older pins stay where they were.
    expect([ids.indexOf("try"), ids.indexOf("usp"), ids.indexOf("how"), ids.indexOf("engine"), ids.indexOf("features")]).toEqual([1, 2, 3, 4, 5]);
    const f = LANDING_SECTIONS.find((s) => s.id === "facts")!;
    expect(f.anchor).toBe("facts");
    expect(f.label).toBe("Product facts");
    expect(shown(LANDING_DEFAULT, "facts")).toBe(true);
    expect(shown(null, "facts")).toBe(true);
    expect(hiddenAnchors({ ...LANDING_DEFAULT, sections: { ...LANDING_DEFAULT.sections, facts: false } })).toEqual(["facts"]);
  });

  test("the page renders it behind its switch, between the growth engine and Time saved, with the ticker's platform reads", () => {
    const page = read("app/(marketing)/page.tsx");
    const g = page.search(/\{on\("features"\) && <Panel><GrowthEngine \/><\/Panel>\}/);
    const f = page.indexOf('{on("facts") && <Panel><FactsLive live={live} keyed={keyed} /></Panel>}');
    const t = page.indexOf("<Panel><TimeSaved />");
    expect(g).toBeGreaterThan(0);
    expect(f).toBeGreaterThan(g);
    expect(t).toBeGreaterThan(f);
    expect(page).toContain("const live = publicLive(keyed);");
    expect(read("components/marketing/FactsLive.tsx")).toContain('id="facts"');
  });
});

describe("R1472 every number comes from the product", () => {
  test("tiles read the constants the product enforces", () => {
    expect(FACT_TILES.map((t) => t.value)).toEqual([CANDIDATES_MAX, MAX_SLIDES, MAX_SLOTS, LOOKAHEAD_DAYS / 7]);
    expect(FACT_TILES.every((t) => Number.isInteger(t.value) && t.value > 0)).toBe(true);
    const src = code("lib/marketing/facts-live.ts");
    expect(src).not.toMatch(/value:\s*\d/); // no typed-in numbers
  });

  test("feed: supported platforms only, none marked since Meta approved Threads and Facebook (R1599), never TikTok", () => {
    const live = ["instagram", "youtube", "x", "threads", "facebook", "linkedin"] as const;
    const all = feedRows([...live], [...live, "tiktok"]);
    expect(all.map((r) => r.platform)).toEqual([...live]);
    expect(all.filter((r) => r.note).map((r) => r.platform)).toEqual([]);
    expect(feedRows(["instagram", "youtube", "x", "linkedin"], ["instagram", "youtube", "x", "linkedin", "threads", "facebook"]).map((r) => r.platform)).toEqual(["instagram", "youtube", "x", "linkedin"]);
    expect(feedRows([...live], [...live]).map((r) => r.platform)).toEqual([...live]);
    expect(feedRows(["instagram", "youtube", "x"], ["instagram", "youtube", "x", "tiktok"]).map((r) => r.platform)).toEqual(["instagram", "youtube", "x"]);
  });

  test("feed facts carry the platform limits from lib/domain.ts, and X says paid plans", () => {
    const rows = feedRows(["instagram", "youtube", "x", "threads", "facebook", "linkedin"], []);
    const by = Object.fromEntries(rows.map((r) => [r.platform, r]));
    const fmt = (n: number) => n.toLocaleString("en-US");
    expect(by.instagram.fact).toContain(fmt(PLATFORM_META.instagram.captionLimit));
    expect(by.youtube.fact).toContain(`${PLATFORM_META.youtube.maxDurationSec / 60} minutes`);
    expect(by.youtube.fact).toContain(String(PLATFORM_META.youtube.titleLimit));
    expect(by.x.fact).toContain(String(PLATFORM_META.x.captionLimit));
    expect(by.x.fact).toContain(String(PLATFORM_META.x.maxDurationSec));
    expect(by.x.format).toContain("paid plans");
    expect(by.linkedin.fact).toContain(fmt(PLATFORM_META.linkedin.captionLimit));
    expect(by.threads.fact).toContain(fmt(PLATFORM_META.threads.captionLimit));
    expect(by.facebook.fact).toContain(fmt(PLATFORM_META.facebook.captionLimit));
  });
});

describe("R1472 the dotted map", () => {
  test("land dots stay inside the grid, look like a world and stay small", () => {
    const { runs, singles, dots } = landDots();
    const segs = [...(runs + singles).matchAll(/M(\d+) (\d+)h(\d+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
    expect(segs.length).toBeGreaterThan(50);
    expect(segs.reduce((n, [, , len]) => n + len + 1, 0)).toBe(dots);
    expect(dots).toBeGreaterThan(700);
    expect(dots).toBeLessThan(2600);
    expect(runs.length + singles.length).toBeLessThan(6000);
    expect(segs.every(([x, y, len]) => x >= 0 && x + len < MAP_COLS && y >= 0 && y < MAP_ROWS)).toBe(true);
    expect([...singles.matchAll(/h(\d+)/g)].every((m) => m[1] === "0")).toBe(true);
    expect([...runs.matchAll(/h(\d+)/g)].every((m) => m[1] !== "0")).toBe(true);
    expect(landDots()).toBe(landDots());
    expect(read("components/marketing/facts-live.module.css")).toContain(".mapSvg .runs { stroke-dasharray: 0 1; }");
  });
  test("places land where they should, and off-map places get no pin", () => {
    const k = mapPoint(22.57, 88.36)!;
    expect(k.x).toBeGreaterThan(70);
    expect(k.x).toBeLessThan(78);
    expect(k.y).toBeGreaterThan(30);
    expect(k.y).toBeLessThan(45);
    const ny = mapPoint(40.71, -74)!;
    expect(ny.x).toBeLessThan(35);
    expect(mapPoint(-80, 0)).toBeNull();
    expect(mapPoint(85, 0)).toBeNull();
  });
});

describe("R1472 honest by construction", () => {
  const server = code("components/marketing/FactsLive.tsx");
  const client = code("components/marketing/FactsLiveFx.tsx");
  const data = code("lib/marketing/facts-live.ts");
  test("no usage counts, no database, no simulated events", () => {
    for (const src of [server, client, data]) {
      expect(src).not.toMatch(/@\/lib\/db|prisma|trustCounts|trust-stats|\/api\/stats|useLiveView|waitlistCounts/);
      expect(src).not.toMatch(/Math\.random/);
      expect(src).not.toMatch(/\b(just now|ago|online now|creators on|users|testimonial|rating|reviews?)\b/i);
    }
  });
  test("the only live value is the visitor's own clock, and nothing is sent anywhere", () => {
    expect(client).toContain("Intl.DateTimeFormat().resolvedOptions().timeZone");
    expect(client).not.toMatch(/fetch\(|sendBeacon|XMLHttpRequest|localStorage|document\.cookie/);
  });
  test("plain copy: no em dashes, no unlimited, no Meta access line (R1599)", () => {
    for (const p of ["components/marketing/FactsLive.tsx", "components/marketing/FactsLiveFx.tsx", "lib/marketing/facts-live.ts", "lib/marketing/facts-map.ts"]) {
      expect(read(p)).not.toContain("\u2014");
      expect(read(p).toLowerCase()).not.toContain("unlimited");
    }
    expect(server).not.toContain("ACCESS_LIMITED_LINE");
    expect(server).toContain("X publishing is on paid plans.");
  });
});

describe("R1472 motion", () => {
  const css = read("components/marketing/facts-live.module.css");
  test("moves with transform and opacity only, never layout", () => {
    const transitions = [...css.matchAll(/transition:\s*([^;]+);/g)].map((m) => m[1].replace(/\([^)]*\)/g, ""));
    expect(transitions.length).toBeGreaterThan(3);
    for (const t of transitions) for (const part of t.split(",")) expect(part.trim()).toMatch(/^(none|transform|opacity|color)\b/);
    const keyframes = css.slice(css.indexOf("@keyframes"), css.indexOf("}", css.indexOf("to {")) + 1);
    expect(keyframes).not.toMatch(/\b(width|height|top|left|margin)\s*:/);
  });
  test("reduced motion and no-JS show every row once and every number at rest", () => {
    const rm = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(rm).toContain(".feedRow[data-copy] { display: none; }");
    expect(rm).toContain(".hereRing { animation: none;");
    expect(rm).toContain("transform: translate3d(0, calc(var(--d) * var(--wh) * -1), 0)");
    expect(css).toContain(":global(html:not(.js)) .feedRow[data-copy] { display: none; }");
    const fx = read("components/marketing/FactsLiveFx.tsx");
    expect(fx).toContain("reduced()");
    expect(fx).toContain('aria-hidden="true"');
    expect(fx).toContain('className="sr-only"');
  });
});
