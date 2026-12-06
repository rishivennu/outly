/**
 * R1404: one layout system for the Admin on phones, tablets and the desk (app/admin/admin-mobile.css + the kit in
 * components/admin/ui.tsx). Metric tiles take their columns from the grid's own width and never leave a tile alone
 * on a row when the count divides; complex cards, date ranges, button groups and phone table cards follow the
 * container rules; the foot of the page clears the tab bar; and the panel presses like the studio (usePressFx).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DateRange, Grid, MetricGrid, countTiles } from "../components/admin/ui";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read("app/admin/admin-mobile.css");
const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every top-level rule's selector list, with the selectors nested in @media / @container blocks. */
function selectors(src: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let buf = "";
  for (const ch of src) {
    if (ch === "{") {
      const head = buf.trim();
      if (!head.startsWith("@")) out.push(head);
      buf = "";
      depth++;
    } else if (ch === "}") {
      buf = "";
      depth--;
    } else if (ch === ";" ) {
      buf = "";
    } else buf += ch;
  }
  expect(depth).toBe(0);
  return out;
}

type Band = { lo: number; hi: number; rules: Map<number, { c: number; lastFrom?: number; last?: number }> };
const cols = (basis: string) => (basis === "100%" ? 1 : Number(/\/ (\d+)/.exec(basis)?.[1]));
function bands(): Band[] {
  const out: Band[] = [];
  const re = /@container ad-tiles ([^{]+)\{([\s\S]*?)\n\}/g;
  for (const m of noComments.matchAll(re)) {
    const lo = Number(/min-width: ([\d.]+)px/.exec(m[1])?.[1] ?? 0);
    const hi = Number(/max-width: ([\d.]+)px/.exec(m[1])?.[1] ?? Infinity);
    const rules = new Map<number, { c: number; lastFrom?: number; last?: number }>();
    for (const r of m[2].matchAll(/data-n="(\d+)"\] > \*(:nth-child\(n \+ (\d+)\))? \{ flex-basis: ([^;]+); \}/g)) {
      const n = Number(r[1]);
      const cur = rules.get(n) ?? { c: 0 };
      if (r[2]) Object.assign(cur, { lastFrom: Number(r[3]), last: cols(r[4]) });
      else cur.c = cols(r[4]);
      rules.set(n, cur);
    }
    out.push({ lo, hi, rules });
  }
  return out;
}

describe("R1404 metric tiles: balanced rows from the grid's own width", () => {
  const all = bands();
  test("the bands cover every width without gaps", () => {
    expect(all.length).toBeGreaterThanOrEqual(6);
    expect(all[0].lo).toBe(0);
    for (let i = 1; i < all.length; i++) expect(all[i].lo).toBeCloseTo(all[i - 1].hi + 0.02, 2);
    expect(all.at(-1)!.hi).toBe(Infinity);
  });
  test("two columns from 300px (the compact-metric rule), one below", () => {
    const at = (w: number) => all.find((b) => w >= b.lo && w <= b.hi)!;
    expect(at(290).rules.get(4)!.c).toBe(1);
    expect(at(300).rules.get(4)!.c).toBe(2);
    expect(at(328).rules.get(6)!.c).toBe(2);
  });
  test("every tile is at least 168px wide from three columns up, gap 12", () => {
    for (const b of all)
      for (const [, r] of b.rules) if (r.c >= 3) expect((b.lo - (r.c - 1) * 12) / r.c).toBeGreaterThanOrEqual(167.9);
  });
  test("a count that divides never leaves a short row (6 tiles: 6, 3 or 2 across)", () => {
    for (const b of all)
      for (const [n, r] of b.rules) {
        const fit = Math.max(...[...b.rules.values()].map((x) => x.c));
        const divisor = [...Array(fit).keys()].map((i) => fit - i).find((d) => d > 1 && n % d === 0);
        if (n <= fit) expect(r.c).toBe(n);
        else if (divisor) {
          expect(r.c).toBe(divisor);
          expect(r.lastFrom).toBeUndefined();
        }
      }
    const six = all.map((b) => b.rules.get(6)!.c);
    expect(six.every((c) => [1, 2, 3, 6].includes(c))).toBe(true);
  });
  test("a prime count takes the fewest rows, spread evenly (7 tiles: 4 + 3)", () => {
    const b = all.find((x) => x.rules.get(7)!.c === 4)!;
    expect(b.rules.get(7)).toEqual({ c: 4, lastFrom: 5, last: 3 });
  });
  test("equal width per row: flex-basis shares the row after the gaps, tiles stretch to one height", () => {
    expect(noComments).toContain(".admin-root .ad-tiles { container: ad-tiles / inline-size;");
    expect(noComments).toMatch(/\.ad-tiles-in \{ display: flex; flex-wrap: wrap; align-items: stretch; gap: var\(--ad-gap\); \}/);
    expect(noComments).toContain("flex-basis: calc((100% - 24px) / 3 - 0.1px)");
    // A flex item with a set height (h-full) is never stretched, so the kit resets it on the tile itself.
    expect(noComments).toContain(".admin-root .ad-tiles-in > * { flex: 0 1 100%; min-width: 0; height: auto; align-self: stretch; container-type: inline-size; }");
  });
  test("inside a tile: 2-line label, fluid value that never passes the edge, 2-line sub", () => {
    expect(noComments).toMatch(/\.ad-tile-label \{[^}]*-webkit-line-clamp: 2/);
    expect(noComments).toMatch(/\.ad-tile-value \{ font-size: clamp\(22px, \d+cqi, 32px\); max-width: 100%; overflow-wrap: anywhere; \}/);
    expect(noComments).toMatch(/\.ad-tile-sub \{[^}]*-webkit-line-clamp: 2/);
    const kpi = read("components/admin/motion/AdminKpi.tsx");
    expect(kpi).toContain('ad-tile-label');
    expect(kpi).toContain('"ad-tile-value');
    expect(kpi).toContain('title={sub} className={cn("ad-tile-sub');
    const health = read("components/admin/health/SystemHealth.tsx");
    expect(health).toContain('<MetricGrid className="mt-5">');
    expect(health).not.toContain("grid-cols-2 gap-3 lg:grid-cols-6");
  });
  test("MetricGrid writes the tile count on the server (fragments counted through)", () => {
    const html = renderToStaticMarkup(createElement(MetricGrid, null, createElement("div"), createElement(Fragment, null, createElement("div"), createElement("div")), false, createElement("div")));
    expect(html).toBe('<div class="ad-tiles"><div class="ad-tiles-in" data-n="4"><div></div><div></div><div></div><div></div></div></div>');
    expect(countTiles([null, "x", createElement("i")])).toBe(1);
  });
  test("the panel's metric grids use it", () => {
    for (const f of ["app/admin/(panel)/costs/page.tsx", "app/admin/(panel)/page.tsx", "app/admin/(panel)/analytics/page.tsx", "app/admin/(panel)/blog/page.tsx", "app/admin/(panel)/retention/page.tsx", "app/admin/(panel)/intelligence/page.tsx", "components/admin/app-analytics/parts.tsx", "components/admin/partners/PartnersPanel.tsx", "components/admin/workshops/WorkshopsPanel.tsx", "components/admin/WaitlistCampaign.tsx", "components/admin/WaitlistToggle.tsx", "components/admin/liveassist/LiveAssistConsole.tsx", "app/admin/(panel)/ai-usage/page.tsx", "app/admin/(panel)/subscriptions/_components/EconomicsReport.tsx", "app/admin/(panel)/subscriptions/_components/TrialsPanel.tsx", "components/admin/health/SystemHealth.tsx"])
      expect(read(f)).toContain("<MetricGrid");
    const ul = renderToStaticMarkup(createElement(MetricGrid, { as: "ul", "aria-label": "Totals" }, createElement("li"), createElement("li")));
    expect(ul).toBe('<div class="ad-tiles"><ul class="ad-tiles-in" data-n="2" aria-label="Totals"><li></li><li></li></ul></div>');
    expect(read("app/admin/(panel)/costs/page.tsx")).not.toContain("sm:grid-cols-2 xl:grid-cols-4");
  });
});

describe("R1404 grids, dates, actions, tables", () => {
  test("complex cards: one column under 400px of grid width, two only on opt-in, minmax(0, 1fr) tracks", () => {
    expect(noComments).toMatch(/@container ad-grid \(max-width: 719\.98px\) \{\s*\.admin-root \.ad-grid > \.ad-grid-in \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    expect(noComments).toMatch(/@container ad-grid \(min-width: 400px\) and \(max-width: 719\.98px\) \{\s*\.admin-root \.ad-grid\[data-two\] > \.ad-grid-in \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
    const html = renderToStaticMarkup(createElement(Grid, { cols: "md:grid-cols-2", two: true }, createElement("div")));
    expect(html).toBe('<div class="ad-grid" data-two=""><div class="ad-grid-in grid gap-3 md:grid-cols-2"><div></div></div></div>');
  });
  test("a grid without columns of its own cannot grow past its box (the weekday bars)", () => {
    expect(noComments).toContain(':where(.admin-root .admin-main) :where(.grid:not([class*="grid-flow-col"], [class*="auto-cols"])) { grid-template-columns: minmax(0, 1fr); }');
    expect(read("components/admin/ActiveDaysCard.tsx")).toContain("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6");
  });
  test("date range: side by side only when each field gets 140px; iOS date inputs may shrink", () => {
    expect(noComments).toMatch(/@container ad-dates \(min-width: 290px\)/);
    expect(2 * 140 + 10).toBe(290);
    expect(noComments).toMatch(/input\[type="date"\] \{ -webkit-appearance: none; appearance: none; min-width: 0; max-width: 100%; \}/);
    const html = renderToStaticMarkup(createElement(DateRange, null, createElement("label")));
    expect(html).toBe('<div role="group" aria-label="Date range" class="ad-dates"><div class="ad-dates-in"><label></label></div></div>');
    expect(read("app/admin/(panel)/costs/page.tsx")).toContain("<DateRange>");
  });
  test("button groups wrap into balanced rows on phones, an odd last action takes its own row", () => {
    expect(noComments).toMatch(/\.ad-actions \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
    expect(noComments).toContain(".admin-root .ad-actions > :last-child:nth-child(odd) { grid-column: 1 / -1; }");
    expect(read("app/admin/(panel)/costs/page.tsx")).toContain('actions={<div className="ad-actions');
    expect(read("components/admin/blog/ReviewDesk.tsx")).toContain('<div className="ad-actions flex flex-wrap gap-2">');
  });
  test("review desk tabs: one row that slides, with the studio's sliding pane", () => {
    const desk = read("components/admin/blog/ReviewDesk.tsx");
    expect(desk).toContain('<ScrollX label="Article views" focusable={false}');
    expect(desk).toContain('className="gseg flex w-max min-w-full');
    expect(desk).toContain('<AnimatedTabIndicator layoutId="review-desk-tab"');
    expect(desk).not.toContain("flex flex-wrap gap-1 rounded-full bg-secondary p-1");
  });
  test("phone table cards: the first column names the row where it is the name", () => {
    expect(read("app/admin/(panel)/blog/page.tsx")).toMatch(/<Table head=\{\["Article", [^\n]*label="Pending articles" minWidth/);
    expect(read("app/admin/(panel)/costs/page.tsx")).not.toMatch(/label="AI by model"[^\n]*lead=\{1\}/);
    expect(noComments).toMatch(/@container ad-table \(max-width: 299\.98px\) \{\s*\.admin-root \.atable--cards > table > tbody > tr \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  });
});

describe("R1404 shell: clearance, type, scope, press", () => {
  test("the foot clears the tab bar: bar height + its offset + the safe area + 24px", () => {
    expect(noComments).toContain("--ad-clear: calc(var(--ad-bar-h) + var(--ad-bar-gap) + var(--sa-b, 0px) + 24px);");
    expect(noComments).toContain("--ad-bar-h: 60px;");
    expect(noComments).toContain("--ad-bar-gap: 12px;");
    const g = read("app/globals.css");
    expect(g).toMatch(/\.mtab \{[^}]*height: 60px/);
    expect(g).toMatch(/\.mtab \{[^}]*bottom: calc\(var\(--sa-b\) \+ 12px\)/);
    expect(noComments).toMatch(/\.admin-root \.admin-main \{ padding-bottom: max\(var\(--ad-clear\)/);
  });
  test("page titles 28px on phones", () => {
    expect(read("components/admin/ui.tsx")).toContain('<h1 className="text-[28px] font-[650] leading-[1.2] tracking-[-0.01em] lg:text-[30px]">');
  });
  test("a card title's action drops under the title instead of pushing past the card; scroll strips bleed only as far as the page padding", () => {
    const ui = read("components/admin/ui.tsx");
    expect(ui).toContain('<div className="mb-4 flex flex-wrap items-start justify-between gap-3">');
    expect(ui).toContain('<div className="min-w-0 flex-[1_1_12rem]">');
    expect(read("components/admin/app-analytics/TabBar.tsx")).toContain("-mx-4 flex items-center gap-2 overflow-x-auto px-4");
  });
  test("every rule is scoped under .admin-root and the file is imported once by the panel layout", () => {
    for (const s of selectors(noComments)) for (const one of s.split(/,(?![^(]*\))/)) expect(one.trim()).toMatch(/^(:where\()?\.admin-root/);
    expect(read("app/admin/(panel)/layout.tsx")).toContain('import "@/app/admin/admin-mobile.css";');
  });
  test("touch screens: table links, compact fields and pill links reach 44px; sentence links keep their height", () => {
    const touch = noComments.slice(noComments.indexOf("@media (pointer: coarse) and (max-width: 1023.98px)"));
    expect(touch).toMatch(/:is\(td, th, \[role="cell"\]\) a:not\(\[class\*="h-"\]\) \{ display: inline-flex; align-items: center; justify-content: center; min-height: 44px; min-width: 44px; \}/);
    expect(touch).toMatch(/\.admin-main select, \.admin-root \.admin-main input:not\([^)]*\) \{ min-height: 44px; \}/);
    expect(touch).toContain('a.inline-flex[class*="min-h-"] { min-height: 44px; min-width: 44px; }');
    // R1378's chips size to their label (min-w-fit); the 44px floor must not override that.
    expect(touch).toContain('a.inline-flex[class*="h-11"]:not([class*="min-w-"]) { min-width: 44px; }');
    expect(touch).not.toMatch(/:is\(p, li\) a/);
    const parts = read("components/admin/app-analytics/parts.tsx");
    expect(parts).not.toContain('from "next/link"');
    expect(parts).toContain("<a key={k.kind} href={`${base}${base.includes(\"?\") ? \"&\" : \"?\"}export=${k.kind}`} data-press=\"\"");
  });
  test("no fixed pixel widths in the changed kit pieces", () => {
    for (const f of ["components/admin/ui.tsx", "app/admin/admin-mobile.css"]) {
      const src = read(f).split("\n").filter((l) => /R1404|ad-(tiles|grid|dates|actions|stat)/.test(l)).join("\n");
      expect(src).not.toMatch(/\bw-\[\d+px\]|[^-]width: \d+px/);
    }
  });
  test("the admin shell mounts the studio's press once (phone and desk); chips join it", () => {
    const shell = read("components/admin/AdminShell.tsx");
    expect(shell).toContain('import { usePressFx } from "@/lib/motion/useFluid";');
    expect(shell.match(/usePressFx\(\);/g)?.length).toBe(1);
    expect(read("components/admin/SearchBox.tsx").match(/data-press=""/g)?.length).toBe(2);
    const fx = read("lib/motion/useFluid.ts");
    expect(fx).toContain("if (reduced()) return;");
    expect(fx).toContain("a[data-press]");
  });
});

describe("R1404 KPI text values", () => {
  test("words and ids print as wrapping text; numbers keep the digit reel", async () => {
    const { AdminKpi } = await import("../components/admin/motion/AdminKpi");
    const html = (value: string) => renderToStaticMarkup(createElement(AdminKpi, { label: "L", value }));
    for (const v of ["Not measured yet", "baseline-ts-1", "—"]) {
      expect(html(v)).not.toContain('aria-hidden="true" class="inline-flex');
      expect(html(v)).toContain(`>${v}</span>`);
    }
    for (const v of ["₹1,234", "42%", "320 ms"]) expect(html(v)).toContain("data-strip=");
  });
});

describe("R1404 ticket customer card", () => {
  test("a long email wraps inside the card (Tailwind 3 has no wrap-anywhere utility)", () => {
    expect(read("app/admin/(panel)/tickets/[id]/page.tsx")).toContain('<p className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{t.email}</p>');
  });
});

describe("R1404 one-column card grids", () => {
  test("a spanning card stays inside the single track", () => {
    const css = read("app/admin/admin-mobile.css");
    const block = css.slice(css.indexOf("@container ad-grid (max-width: 719.98px)"));
    expect(block.slice(0, block.indexOf("}\n}") + 3)).toContain('.ad-grid-in > [class*="col-span-"] { grid-column: 1 / -1; }');
  });
});

describe("R1404 long strings and small stat rows", () => {
  test("a page head body with an email wraps; referrals and beta totals use the tile grid", () => {
    expect(read("components/admin/ui.tsx")).toContain("leading-relaxed text-muted-foreground [overflow-wrap:anywhere] sm:text-[15px]");
    for (const f of ["components/admin/ReferralsPanel.tsx", "components/admin/BetaPanel.tsx"]) {
      const src = read(f);
      expect(src).toContain('<MetricGrid as="dl">');
      expect(src).not.toContain('<dl className="grid grid-cols-3 gap-3">');
    }
  });
});

describe("R1404 page titles on the scale", () => {
  test("customer and ticket pages use the PageHead sizes (28px phones, 30px desk)", () => {
    expect(read("components/admin/users/CustomerOverview.tsx")).toContain('<h1 className="text-[28px] font-[650] leading-[1.2] lg:text-[30px]">Customer information</h1>');
    expect(read("components/admin/TicketThread.tsx")).toContain('<h1 className="text-[28px] font-[650] leading-[1.2] [overflow-wrap:anywhere] lg:text-[30px]">{t.subject}</h1>');
  });
});

describe("R1404 regenerate one section", () => {
  test("the section and note fields wrap onto their own rows instead of squeezing in the narrow write column", () => {
    const src = read("components/admin/blog/ReviewDesk.tsx");
    expect(src).toContain('<div className="mt-3 flex flex-wrap items-end gap-2">');
    expect(src.match(/grid min-w-0 flex-\[1_1_12rem\] gap-1\.5/g)?.length).toBe(2);
    expect(src).not.toContain("sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]");
  });
});
