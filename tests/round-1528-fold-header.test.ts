import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * R1528: on a phone the Analytics cards with a pill switch ("Reach and performance", "Recent videos", "Views over
 * time") squeezed their title and description into a one-word column, because the switch sat on the same row. The
 * card header now wraps: the title keeps at least 14rem, the switch drops under it, and the chevron stays top right.
 */
const fold = readFileSync("components/analytics/Fold.tsx", "utf8");
const card = fold.slice(fold.indexOf("export function FoldCard"), fold.indexOf("export function FoldGroup"));
const view = readFileSync("components/analytics/AnalyticsView.tsx", "utf8");

describe("R1528 Analytics card header on phones", () => {
  test("the header row wraps and keeps room for the pinned chevron", () => {
    expect(card).toContain('"group relative flex min-h-11 flex-wrap items-start gap-3", !empty && "pr-9"');
  });
  test("the title has a 14rem floor, so a switch wraps under it instead of squeezing it", () => {
    expect(card).toContain('className="min-w-0 flex-[1_1_14rem]"');
    expect(card).not.toContain('<div className="min-w-0 flex-1">');
  });
  test("the switch can never be wider than the card", () => {
    expect(card).toContain("relative z-[1] flex min-w-0 max-w-full flex-wrap");
  });
  test("the chevron is pinned top right, not pushed by the switch", () => {
    expect(card).toContain('<FoldChevron open={f.open} className="absolute -right-1.5 -top-0.5" />');
  });
  test("the overview metric switch scrolls instead of overflowing on a narrow phone", () => {
    const seg = view.slice(view.indexOf('aria-label="Chart metric"'), view.indexOf("layoutId=\"chart-metric\""));
    expect(seg).toContain("max-w-full gap-1 overflow-x-auto");
    expect(seg).toContain("shrink-0 whitespace-nowrap");
  });
});
