// R1456: the UI Stacks style charts (components/ui/stacks) and where they sit in the admin and studio dashboards.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clampNum, facing, funnelStats, greatArc, movement, nextVisit, pctText, runningTotal, sameItem, sankeyLayout, sankeyOrder, signed, squarify, sumAfter, treemapLayout, vec, visitIndex } from "../components/ui/stacks/core";
import { buildAnalytics, parseWindow, type AnalyticsInput } from "../lib/admin/analytics-core";
import { countryMarkers, signupFlow } from "../lib/admin/analytics-stacks";
import { spendTree } from "../lib/costs/core";
import { countryCode, followerMarkers } from "../lib/live/follower-globe";

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");

describe("shared helpers", () => {
  test("pctText keeps slivers visible and rounds sensibly", () => {
    expect(pctText(0, 10)).toBe("0%");
    expect(pctText(5, 0)).toBe("0%");
    expect(pctText(1, 1000)).toBe("<1%");
    expect(pctText(55, 1000)).toBe("5.5%");
    expect(pctText(5, 100)).toBe("5%");
    expect(pctText(42, 100)).toBe("42%");
    expect(pctText(2, 3)).toBe("67%");
  });
  test("signed uses a real minus sign", () => {
    expect(signed(5, String)).toBe("+5");
    expect(signed(-3, String)).toBe("\u22123");
    expect(signed(0, String)).toBe("0");
    expect(clampNum(9, 0, 4)).toBe(4);
    expect(clampNum(-1, 0, 4)).toBe(0);
  });
});

describe("treemap", () => {
  test("squarify: areas match values, input order kept, nothing outside the box", () => {
    const vals = [6, 6, 4, 3, 2, 2, 1];
    const rs = squarify(vals, { x: 0, y: 0, w: 6, h: 4 });
    expect(rs).toHaveLength(vals.length);
    rs.forEach((r, i) => {
      expect(r.w * r.h).toBeCloseTo(vals[i], 6);
      expect(r.x).toBeGreaterThanOrEqual(-1e-9);
      expect(r.y).toBeGreaterThanOrEqual(-1e-9);
      expect(r.x + r.w).toBeLessThanOrEqual(6 + 1e-9);
      expect(r.y + r.h).toBeLessThanOrEqual(4 + 1e-9);
    });
  });
  test("squarify: zero, negative and NaN values get an empty box", () => {
    const rs = squarify([3, 0, -2, Number.NaN, 1], { x: 0, y: 0, w: 4, h: 1 });
    expect(rs[1].w * rs[1].h).toBe(0);
    expect(rs[2].w * rs[2].h).toBe(0);
    expect(rs[3].w * rs[3].h).toBe(0);
    expect(rs[0].w * rs[0].h).toBeCloseTo(3, 6);
  });
  test("layout: frames for parents, ranks by size, total is the sum of leaves", () => {
    const { tiles, total } = treemapLayout(
      [
        { label: "Small", value: 10 },
        { label: "Big", value: 0, children: [{ label: "B1", value: 50 }, { label: "B2", value: 30 }] },
      ],
      600,
      400,
    );
    expect(total).toBe(90);
    const big = tiles.find((t) => t.label === "Big")!;
    expect(big.leaf).toBe(false);
    expect(big.rank).toBe(0);
    expect(tiles.filter((t) => t.parent === "Big").map((t) => t.label)).toEqual(["B1", "B2"]);
    expect(tiles.find((t) => t.label === "Small")!.rank).toBe(1);
    expect(treemapLayout([], 600, 400).tiles).toEqual([]);
    expect(treemapLayout([{ label: "x", value: 5 }], 0, 400).tiles).toEqual([]);
  });
});

describe("sankey", () => {
  const nodes = [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "m", label: "Mid" }, { id: "y", label: "Yes" }, { id: "n", label: "No" }, { id: "lone", label: "Unused" }];
  const links = [{ source: "a", target: "m", value: 6 }, { source: "b", target: "m", value: 4 }, { source: "m", target: "y", value: 3 }, { source: "m", target: "n", value: 7 }, { source: "a", target: "a", value: 9 }];
  const L = sankeyLayout(nodes, links, 600, 300);

  test("columns by longest path; unused nodes and self links dropped", () => {
    const col = Object.fromEntries(L.nodes.map((n) => [n.id, n.col]));
    expect(col).toEqual({ a: 0, b: 0, m: 1, y: 2, n: 2 });
    expect(L.columns).toBe(3);
    expect(L.total).toBe(10);
    expect(L.links).toHaveLength(4);
  });
  test("flow is conserved and ribbons fit inside their bars", () => {
    const m = L.nodes.find((n) => n.id === "m")!;
    expect(m.inValue).toBe(10);
    expect(m.outValue).toBe(10);
    for (const l of L.links) {
      const s = L.nodes.find((n) => n.id === l.source)!;
      const t = L.nodes.find((n) => n.id === l.target)!;
      expect(l.sy).toBeGreaterThanOrEqual(s.y - 1e-6);
      expect(l.sy + l.th).toBeLessThanOrEqual(s.y + s.h + 1e-6);
      expect(l.ty + l.th).toBeLessThanOrEqual(t.y + t.h + 1e-6);
      expect(l.path.startsWith("M")).toBe(true);
    }
    for (const n of L.nodes) expect(n.y + n.h).toBeLessThanOrEqual(300 + 1e-6);
  });
  test("keyboard order walks the flow column by column", () => {
    const order = sankeyOrder(L.nodes, L.links);
    expect(order).toHaveLength(L.nodes.length + L.links.length);
    expect(order[0].type).toBe("node");
    const firstLink = order.findIndex((o) => o.type === "link");
    expect(order.slice(0, firstLink).every((o) => o.type === "node")).toBe(true);
    expect(sameItem({ type: "node", id: "a" }, { type: "node", id: "a" })).toBe(true);
    expect(sameItem({ type: "link", source: "a", target: "m" }, { type: "link", source: "a", target: "y" })).toBe(false);
    expect(sameItem(null, { type: "node", id: "a" })).toBe(false);
  });
  test("a cycle in bad data cannot hang the layout", () => {
    const c = sankeyLayout([{ id: "p", label: "P" }, { id: "q", label: "Q" }], [{ source: "p", target: "q", value: 1 }, { source: "q", target: "p", value: 1 }], 200, 100);
    expect(c.nodes).toHaveLength(2);
  });
});

describe("funnel", () => {
  test("shares, losses and the worst step", () => {
    const f = funnelStats([{ label: "Seen", value: 100 }, { label: "Tried", value: 40 }, { label: "Kept", value: 10 }]);
    expect(f.rows.map((r) => r.ofFirst)).toEqual([1, 0.4, 0.1]);
    expect(f.rows.map((r) => r.ofPrev)).toEqual([null, 0.4, 0.25]);
    expect(f.rows.map((r) => r.lost)).toEqual([60, 30, null]);
    expect(f.worst).toBe(1);
    expect(f.conversion).toBeCloseTo(0.1, 9);
  });
  test("empty and flat funnels claim no drop", () => {
    expect(funnelStats([]).conversion).toBeNull();
    expect(funnelStats([{ label: "a", value: 0 }, { label: "b", value: 0 }]).worst).toBeNull();
    expect(funnelStats([{ label: "a", value: 5 }, { label: "b", value: 5 }]).worst).toBeNull();
    expect(funnelStats([{ label: "a", value: -3 }]).rows[0].value).toBe(0);
  });
});

describe("since last visit", () => {
  const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
  const data = days.map((date, i) => ({ date, value: [5, 7, 4, 9, 12][i] }));

  test("a new day moves the visit back and clears seen; the same day keeps it", () => {
    expect(nextVisit(null, "2026-12-11")).toEqual({ cur: "2026-12-11", prev: null, seen: false });
    expect(nextVisit({ cur: "bad" }, "2026-12-11")).toEqual({ cur: "2026-12-11", prev: null, seen: false });
    expect(nextVisit({ cur: "2026-12-10", prev: "2026-12-01", seen: true }, "2026-12-11")).toEqual({ cur: "2026-12-11", prev: "2026-12-10", seen: false });
    expect(nextVisit({ cur: "2026-12-11", prev: "2026-12-10", seen: true }, "2026-12-11")).toEqual({ cur: "2026-12-11", prev: "2026-12-10", seen: true });
    expect(nextVisit({ cur: "2026-12-12", prev: null, seen: false }, "2026-12-11").cur).toBe("2026-12-12");
  });
  test("the visit point is the last day on or before it, pinned when older", () => {
    expect(visitIndex(data, "2026-12-09")).toEqual({ index: 2, clamped: false });
    expect(visitIndex(data, "2026-11-01")).toEqual({ index: 0, clamped: true });
    expect(visitIndex(data, "2026-12-11")).toBeNull();
    expect(visitIndex(data, null)).toBeNull();
    expect(visitIndex(data.slice(0, 1), "2026-12-01")).toBeNull();
  });
  test("movement, running totals and sums after the visit", () => {
    expect(movement(data, "today", null)).toBe(3);
    expect(movement(data, "since", 2)).toBe(8);
    expect(movement(data, "since", null)).toBe(3);
    expect(movement(data.slice(0, 1), "today", null)).toBe(0);
    expect(runningTotal(data).map((d) => d.value)).toEqual([5, 12, 16, 25, 37]);
    expect(sumAfter(data.map((d) => d.value), 2)).toBe(21);
  });
});

describe("globe", () => {
  test("vectors, facing and arcs", () => {
    const v = vec(0, 0);
    expect(v[0]).toBeCloseTo(0, 9);
    expect(v[1]).toBeCloseTo(0, 9);
    expect(v[2]).toBeCloseTo(1, 9);
    expect(vec(90, 0)[1]).toBeCloseTo(1, 9);
    expect(facing(10, 20).yaw).toBeCloseTo((-20 * Math.PI) / 180, 9);
    expect(facing(89, 0).tilt).toBe(1.2);
    const a = vec(19, 72.8), b = vec(51.5, -0.1);
    const arc = greatArc(a, b, 20);
    expect(arc).toHaveLength(21);
    arc[0].forEach((x, i) => expect(x).toBeCloseTo(a[i], 9));
    arc[20].forEach((x, i) => expect(x).toBeCloseTo(b[i], 9));
    const mid = Math.hypot(...arc[10]);
    expect(mid).toBeGreaterThan(1);
  });
});

/* ------------------------------ placements data ----------------------------- */

const NOW = new Date("2026-11-17T12:00:00Z");
const DAY = 86_400_000;
const at = (n: number) => new Date(Date.parse(new Date(NOW.getTime() - n * DAY).toISOString().slice(0, 10) + "T10:00:00Z"));
const cn = (c: string | null) => (c === "IN" ? "India" : c === "US" ? "United States" : c ? c : "Unknown");
function input(): AnalyticsInput {
  return {
    users: [
      { id: "a", email: "a@x.dev", createdAt: at(1), signupSource: "instagram/social/launch", locCountry: "IN" },
      { id: "b", email: "b@x.dev", createdAt: at(2), signupSource: null, locCountry: "in " },
      { id: "c", email: "c@x.dev", createdAt: at(3), signupSource: "referral", locCountry: null },
      { id: "d", email: "d@x.dev", createdAt: at(3), signupSource: "referral", locCountry: "US" },
      { id: "e", email: "e@x.dev", createdAt: at(4), signupSource: "referral", locCountry: "XX1" },
    ],
    connected: ["a", "b"],
    publishers: ["a"],
    paying: ["a", "d"],
    waitlist: [],
    accountEmails: ["a@x.dev", "b@x.dev", "c@x.dev", "d@x.dev", "e@x.dev"],
    activity: [],
    published: [],
  };
}

describe("admin analytics: sign-up flow and countries", () => {
  const r = buildAnalytics(input(), parseWindow({ d: "7" }, NOW), cn, (p) => p, NOW);

  test("connectedPaid is the overlap of connected and paying, per source and in total", () => {
    const tot = r.sources.reduce((t, s) => ({ cp: t.cp + s.connectedPaid, p: t.p + s.paid, c: t.c + s.connected }), { cp: 0, p: 0, c: 0 });
    expect(tot).toEqual({ cp: 1, p: 2, c: 2 });
    for (const s of r.sources) expect(s.connectedPaid).toBeLessThanOrEqual(Math.min(s.connected, s.paid));
  });
  test("countryCodes are clean two-letter codes, biggest first", () => {
    expect(r.countryCodes).toEqual([{ code: "IN", count: 2 }, { code: "US", count: 1 }]);
    const m = countryMarkers(r.countryCodes);
    expect(m.map((x) => x.id)).toEqual(["IN", "US"]);
    expect(m[0].value).toBe(2);
    expect(Math.abs(m[0].lat)).toBeLessThanOrEqual(90);
    expect(countryMarkers([{ code: "ZZ", count: 3 }])).toEqual([]);
  });
  test("signupFlow: every account lands in exactly one end, nothing invented", () => {
    const f = signupFlow(r.sources);
    const into = (id: string) => f.links.filter((l) => l.target === id).reduce((t, l) => t + l.value, 0);
    const outOf = (id: string) => f.links.filter((l) => l.source === id).reduce((t, l) => t + l.value, 0);
    expect(into("pay") + into("free")).toBe(r.totals.signups);
    expect(into("pay")).toBe(2);
    expect(into("con")).toBe(outOf("con"));
    expect(into("nocon")).toBe(outOf("nocon"));
    expect(f.links.every((l) => l.value > 0)).toBe(true);
    expect(f.highlight.length).toBeGreaterThan(0);
    const empty = signupFlow([]);
    expect(empty.links).toEqual([]);
    expect(empty.highlight).toEqual([]);
  });
});

describe("costs: spend by category then provider", () => {
  test("groups, nets credits inside a provider, drops what cannot be drawn", () => {
    const t = spendTree([
      { category: "ai", provider: "gemini", inrMinor: 5000 },
      { category: "ai", provider: "openrouter", inrMinor: 2000 },
      { category: "ai", provider: "gemini", inrMinor: 1000 },
      { category: "hosting", provider: "render", inrMinor: 9000 },
      { category: "email", provider: "resend", inrMinor: 300 },
      { category: "email", provider: "resend", inrMinor: -500 },
      { category: "storage", provider: "r2", inrMinor: Number.NaN },
    ]);
    expect(t.map((g) => g.key)).toEqual(["hosting", "ai"]);
    expect(t[1].label).toBe("AI (text)");
    expect(t[1].inrMinor).toBe(8000);
    expect(t[1].children.map((c) => [c.key, c.inrMinor])).toEqual([["gemini", 6000], ["openrouter", 2000]]);
    expect(spendTree([])).toEqual([]);
  });
});

describe("studio: follower countries on the globe", () => {
  test("countryCode accepts only two letters", () => {
    expect(countryCode("in")).toBe("IN");
    expect(countryCode(" US ")).toBe("US");
    expect(countryCode("USA")).toBeUndefined();
    expect(countryCode(undefined)).toBeUndefined();
    expect(countryCode(null)).toBeUndefined();
  });
  test("markers keep the list order and skip unknown places", () => {
    const m = followerMarkers([{ label: "India", value: 50, code: "IN" }, { label: "Nowhere", value: 9, code: "ZZ" }, { label: "Old cache", value: 4 }, { label: "Brazil", value: 3, code: "br" }]);
    expect(m.map((x) => [x.id, x.label, x.value])).toEqual([["IN", "India", 50], ["BR", "Brazil", 3]]);
  });
});

/* -------------------------------- placements -------------------------------- */

describe("placements", () => {
  test("admin overview: since your last visit, in both overview layouts", () => {
    expect(src("app/admin/(panel)/page.tsx")).toContain("<AdminSinceVisit ");
    expect(src("components/admin/aurora/Overview.tsx")).toContain("<AdminSinceVisit ");
    const a = src("components/admin/AdminSinceVisit.tsx");
    expect(a.startsWith('"use client"')).toBe(true);
    expect(a).toContain('storageKey="admin.overview"');
  });
  test("studio analytics: since last visit, treemap and sankey before the standouts", () => {
    const v = src("components/analytics/AnalyticsView.tsx");
    // R1514: the old AnalyticsStacks block is split across the Overview and Performance groups.
    expect(v).toContain("<GrowthSince data={data}");
    for (const c of ["<GrowthSince", "<ViewsByAccount", "<InteractionsFlow"]) expect(v.indexOf(c)).toBeLessThan(v.indexOf("<Standouts"));
    const p = src("components/analytics/StacksPanels.tsx");
    for (const c of ["<SinceLastVisit", "<Treemap", "<Sankey"]) expect(p).toContain(c);
    const a = src("lib/analytics.ts");
    for (const k of ["likes", "comments", "shares", "saves"]) expect(a).toContain(k);
  });
  test("admin analytics: where sign-ups go and the countries globe", () => {
    const p = src("app/admin/(panel)/analytics/page.tsx");
    expect(p).toContain("Where sign-ups go");
    expect(p).toContain("<Sankey ");
    expect(p).toContain("<DotGlobeLazy");
    expect(p).toContain("signupFlow(");
    expect(p).toContain("countryMarkers(");
  });
  test("admin costs: the spend treemap above the breakdowns, only with spend", () => {
    const p = src("app/admin/(panel)/costs/page.tsx");
    expect(p).toContain("<SpendTreemap ");
    expect(p.indexOf("<SpendTreemap")).toBeLessThan(p.indexOf('<Breakdown title="By provider"'));
    expect(p).toContain("o.totalMinor > 0 && (o.byCategoryProvider?.length ?? 0) > 0");
    expect(src("lib/costs/overview.ts")).toContain("byCategoryProvider: spendTree(rows)");
    expect(src("components/admin/costs/SpendTreemap.tsx").startsWith('"use client"')).toBe(true);
  });
  test("activation and auto-reply funnels use the stacks Funnel", () => {
    const f = src("components/admin/ActivationFunnel.tsx");
    expect(f).toContain("<Funnel");
    expect(f).not.toMatch(/import[^;]*FunnelChart/);
    expect(f).not.toContain("<FunnelChart");
    // R1552: each automation shows its own compact flow (RuleCard) instead of one big funnel on the page.
    expect(src("components/auto-replies/AutoRepliesView.tsx")).not.toContain("<Funnel");
    expect(src("components/auto-replies/RuleCard.tsx")).toContain("ruleFlow(");
    // Step 2 names its share of step 1 once, in the chart and in the list.
    expect(src("components/ui/stacks/Funnel.tsx")).toContain("if (i > 1) parts.push(`${pctText(r.ofFirst, 1)} of ${first}`);");
    expect(f).toContain("{s.stepRate !== null && i > 1 && <>");
  });
  test("platform dashboard: the follower countries globe sits in the countries card", () => {
    const d = src("components/analytics/PlatformDashboardView.tsx");
    expect(d).toContain("followerMarkers(b.items)");
    expect(d).toContain("<DotGlobeLazy");
    expect(src("lib/live/instagram.ts")).toContain("code: countryCode(r.dimension_values[0])");
  });
  test("server pages hand the client charts plain data, never functions", () => {
    for (const f of ["app/admin/(panel)/page.tsx", "app/admin/(panel)/analytics/page.tsx", "app/admin/(panel)/costs/page.tsx"]) {
      const s = src(f);
      expect(s.startsWith('"use client"')).toBe(false);
      for (const tag of ["Sankey", "DotGlobeLazy", "SpendTreemap", "AdminSinceVisit", "Treemap", "Funnel"]) {
        const re = new RegExp(`<${tag}\\b[^>]*\\b(format|formatDetail|formatDate|onSelect|onViewChange|onSeenChange|changes)=\\{`, "s");
        expect(re.test(s)).toBe(false);
      }
    }
    for (const f of ["lib/admin/analytics-stacks.ts", "lib/live/follower-globe.ts"]) {
      for (const line of src(f).split("\n").filter((l) => l.includes('from "@/components/'))) expect(line.startsWith("import type ")).toBe(true);
    }
  });
});

describe("stacks components", () => {
  const files = ["core.ts", "Funnel.tsx", "Sankey.tsx", "Treemap.tsx", "SinceLastVisit.tsx", "DotGlobe.tsx", "DotGlobeLazy.tsx", "Title.tsx"].map((f) => `components/ui/stacks/${f}`);
  const added = [...files, "components/admin/AdminSinceVisit.tsx", "components/analytics/StacksPanels.tsx", "components/admin/costs/SpendTreemap.tsx", "lib/admin/analytics-stacks.ts", "lib/live/follower-globe.ts"];

  test("every animated chart respects reduced motion", () => {
    for (const f of ["Funnel.tsx", "Sankey.tsx", "Treemap.tsx", "SinceLastVisit.tsx", "DotGlobe.tsx"]) expect(src(`components/ui/stacks/${f}`)).toContain("useReducedMotion");
  });
  test("the globe only loads on the client", () => {
    const l = src("components/ui/stacks/DotGlobeLazy.tsx");
    expect(l).toContain("ssr: false");
    expect(l).toContain("maxWidth: s.size");
  });
  test("public repo hygiene: no dashes for punctuation, no local paths", () => {
    for (const f of added) {
      const s = src(f);
      expect(/[\u2013\u2014]/.test(s)).toBe(false);
      expect(/[A-Z]:[\\/]Users[\\/]/i.test(s)).toBe(false);
    }
  });
});
