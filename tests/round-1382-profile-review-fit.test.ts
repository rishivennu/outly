/**
 * R1382: Profile Review cards are only as tall as their content. The 12-column grid (whose rows stretched every
 * card to the tallest one beside it) became two independent column stacks on xl, one stack below that, so a short
 * card never grows to match a neighbour. Same cards, same data, same order for screen readers and the keyboard.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const review = src("components/analytics/ProfileReview.tsx");
const page = src("app/(studio)/profile-review/page.tsx");
const body = review.slice(review.indexOf("export function ProfileReview()"));
const tile = review.slice(review.indexOf("function Tile("), review.indexOf("function Shimmer("));

/** Index just past the `</div>` that closes the `<div` opened at `start`. */
function closeOf(s: string, start: number) {
  const re = /<div\b|<\/div>/g;
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    depth += m[0] === "</div>" ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
  }
  throw new Error("unbalanced div");
}
const open = (marker: string) => body.lastIndexOf("<div", body.indexOf(marker));

const CARDS = [
  '<Tile label="Overall score"',
  "<LiveViews delay",
  '<Tile label="Followers and engagement"',
  '<Tile label="What the score is made of"',
  '<Tile label="By platform"',
  '<Tile label="Do this next"',
  '<Tile label="Working for you"',
  '<Tile label="Holding you back"',
  '<Tile label="Audience and timing"',
  '<Tile label="How this is worked out"',
];

describe("grid: content-driven heights, no row stretch", () => {
  test("the outer grid aligns to the start and splits into two columns only on xl", () => {
    expect(body).toContain('<div className="mt-6 grid grid-cols-1 items-start gap-3 xl:grid-cols-2" data-testid="review-grid">');
    expect(review).not.toContain("lg:grid-cols-12");
  });

  test("no card carries a column span any more except the full-width fallbacks", () => {
    expect(review.match(/col-span-\d+/g)).toEqual(["col-span-2", "col-span-2"]);
    expect(body).toContain('!showNext && "xl:col-span-2 xl:grid xl:grid-cols-2 xl:items-start"');
    expect(body).toContain('<Tile label="Nothing to review yet" className="xl:col-span-2"');
  });

  test("the card shell sizes to its content: no fixed or minimum height, no stretch", () => {
    expect(tile).toContain('"glass relative h-auto min-w-0 overflow-hidden rounded-[28px] p-4 sm:p-5"');
    expect(tile).not.toMatch(/\bmin-h-|\bh-full\b|\bh-\[|\bflex-1\b|self-stretch|items-stretch/);
    for (const c of CARDS.slice(2)) expect(body).toContain(`${c} delay=`);
  });

  test("layout is plain CSS: nothing measures the DOM", () => {
    expect(review).not.toMatch(/ResizeObserver|getBoundingClientRect|offsetHeight|clientHeight|scrollHeight/);
  });

  test("the page wrapper adds no grid or height of its own", () => {
    expect(page).toContain('<div className="page-frame pb-20 pt-6 lg:pt-10">');
    expect(page).not.toMatch(/grid|h-full|min-h-/);
  });
});

describe("columns and reading order", () => {
  test("all ten cards are still there, in one logical DOM order: score, numbers, then insights", () => {
    const at = CARDS.map((c) => body.indexOf(c));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test("the numbers column holds the score, live views, key numbers, pillars and platforms", () => {
    const start = open('data-testid="review-numbers"');
    const end = closeOf(body, start);
    for (const c of CARDS.slice(0, 5)) {
      expect(body.indexOf(c)).toBeGreaterThan(start);
      expect(body.indexOf(c)).toBeLessThan(end);
    }
    expect(body.indexOf('data-testid="review-insights"')).toBeGreaterThan(end);
  });

  test("the insights column holds the five what-it-means cards; the empty state sits outside both", () => {
    const start = open('data-testid="review-insights"');
    const end = closeOf(body, start);
    for (const c of CARDS.slice(5)) {
      expect(body.indexOf(c)).toBeGreaterThan(start);
      expect(body.indexOf(c)).toBeLessThan(end);
    }
    expect(body.indexOf('<Tile label="Nothing to review yet"')).toBeGreaterThan(end);
    expect(body).toContain('{showNext && (\n          <div className="flex min-w-0 flex-col gap-3" data-testid="review-insights">');
  });

  test("working and holding pair up while the page is one stack, and never stretch to each other", () => {
    expect(body).toContain('<div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 xl:grid-cols-1">\n              <Tile label="Working for you"');
  });
});

describe("compact insides, same analytics", () => {
  test("inner grids follow the narrower xl column", () => {
    expect(body).toContain('<dl className="mt-3 grid grid-cols-2 gap-x-5 gap-y-4 md:grid-cols-3 lg:grid-cols-5 xl:grid-cols-2 2xl:grid-cols-3">');
    expect(body).toContain('<ul className="mt-3 grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2">');
    expect(body).not.toContain("xl:grid-cols-1\">{Array");
  });

  test("headings sit close to their content", () => {
    expect(body).not.toMatch(/className="mt-5\b/);
    expect(review).toContain('<ul className="mt-3 flex flex-col gap-2 text-[15px] leading-relaxed">');
    expect(body).toContain('<ol className="-mx-2 mt-2 flex flex-col gap-0.5">');
    expect(body).toContain('<dl className="mt-3 flex flex-col gap-3 text-[15px]">');
  });

  test("touch targets, entrance motion and reduced motion are kept", () => {
    expect(body).toContain('className="group flex min-h-11 gap-3 rounded-2xl p-2.5');
    expect(tile).toContain("transition={{ duration: reduce ? 0.2 : 0.5, ease: EASE, delay: reduce ? 0 : delay }}");
    expect(tile).toContain("initial={{ opacity: 0, y: 14 }}");
  });

  test("nothing shown was dropped", () => {
    for (const s of ["out of 100", "Based on {r.sample} posts", "They are never added together.", "From: {a.evidence}", "Who watches", "Best time", "Content mix", "<Method sample={r.sample} />", "<Delta value={s.delta} />", "aria-valuenow={p.score}"]) expect(body).toContain(s);
    expect(review).not.toMatch(/[\u2013\u2014]/);
  });
});
