/*
 * R1356: phone start-up speed on the landing page, with every animation unchanged.
 * 1. framer-motion (about 120 KB) left the landing's first load: the FAQ's moving parts (FAQMotion.tsx) and the
 *    pricing price swap (PriceSwap.tsx) load when their section comes near. Until then they render the very markup
 *    framer renders at rest, so the server HTML and the screen are the same.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FAQ, StillBody, StillMark } from "../components/ui/easy/FAQ";
import { FaqBody, FaqMark } from "../components/ui/easy/FAQMotion";
import { PriceSwap } from "../components/marketing/PriceSwap";

const read = (p: string) => readFileSync(p, "utf8");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("framer stand-ins render what framer renders at rest", () => {
  for (const on of [true, false]) {
    test(`FAQ mark, ${on ? "open" : "closed"}`, () => {
      const cls = on ? "grid bg-lime" : "grid bg-secondary";
      expect(html(h(StillMark, { on, className: cls }))).toBe(html(h(FaqMark, { on, className: cls })));
    });
    test(`FAQ answer, ${on ? "open" : "closed"}`, () => {
      const kid = h("div", { className: "max-w-prose" }, "Answer text");
      expect(html(h(StillBody, { id: "b", head: "h", on }, kid))).toBe(html(h(FaqBody, { id: "b", head: "h", on }, kid)));
    });
  }
  test("FAQ server HTML: open row rotated and full height, closed rows folded and inert", () => {
    const out = html(h(FAQ, { items: [{ id: "a", question: "Q1", answer: "A1" }, { id: "b", question: "Q2", answer: "A2" }], defaultOpen: ["a"] }));
    expect(out).toContain('style="transform:rotate(45deg)"');
    expect(out).toContain('style="transform:none"');
    expect(out).toContain('style="height:auto;opacity:1"');
    expect(out).toContain('inert="" class="overflow-hidden" style="height:0px;opacity:0"');
    expect(out).toContain('id="faq-a"');
  });
  test("pricing: the stand-in span is framer's resting price span", () => {
    expect(html(h(PriceSwap, { label: "₹99" }, "₹99"))).toBe('<span class="block" style="opacity:1;filter:blur(0px);transform:none">₹99</span>');
    const cards = read("components/marketing/PricingCards.tsx");
    expect(cards).toContain('<span className="block" style={{ opacity: 1, filter: "blur(0px)", transform: "none" }}>');
  });
});

describe("the landing's first load is framer-free", () => {
  const importRe = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
  const resolve = (from: string, spec: string) => {
    const base = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? normalize(join(dirname(from), spec)) : null;
    if (base === null) return null;
    for (const c of [base, `${base}.tsx`, `${base}.ts`, join(base, "index.tsx"), join(base, "index.ts")]) if (existsSync(c) && !c.endsWith("/") && /\.tsx?$/.test(c)) return c;
    return null;
  };
  const framerFrom = (entry: string) => {
    const seen = new Set<string>();
    const hits: string[] = [];
    const stack = [entry];
    while (stack.length) {
      const f = stack.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      for (const m of read(f).matchAll(importRe)) {
        if (/^(framer-motion|motion)(\/|$)/.test(m[1])) hits.push(f);
        const r = resolve(f, m[1]);
        if (r && !seen.has(r)) stack.push(r);
      }
    }
    return { hits, files: seen.size };
  };
  test("no static import of framer-motion from the landing page or the marketing layout", () => {
    for (const entry of ["app/(marketing)/page.tsx", "app/(marketing)/layout.tsx"]) {
      const { hits, files } = framerFrom(entry);
      expect(files).toBeGreaterThan(40);
      expect(hits).toEqual([]);
    }
  });
  test("the moving parts are only reached through import()", () => {
    expect(read("components/ui/easy/FAQ.tsx")).toContain('import("./FAQMotion")');
    expect(read("components/ui/easy/FAQ.tsx")).not.toMatch(/from "framer-motion"/);
    expect(read("components/marketing/PricingCards.tsx")).toContain('import("./PriceSwap")');
    expect(read("components/marketing/PricingCards.tsx")).not.toMatch(/from "framer-motion"/);
  });
});
